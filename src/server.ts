import express from 'express';
import Busboy from 'busboy';
import { readFile } from 'node:fs/promises';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { pidFile } from './service-control.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chat, newTask, processTask, loadTask, answerTask, saveTask } from './workflow.ts';
import { digest } from './execution.ts';
import { validateRendering } from './render-validation.ts';
import { asInputFile } from './file-detection.ts';

export const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) { res.status(403).json({ error: '不允许跨站请求' }); return; }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' data: blob:; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'");
  next();
});
app.use(express.json({ limit: '128mb' }));
const renderer = await readFile(new URL('../public/renderer.mjs', import.meta.url), 'utf8');
const rendererDigest = digest(renderer);
const locks = new Set<string>();
app.get('/api/health', (_req, res) => res.json({ status: 'ok', registeredParsers: ['json','csv','gltf'], arbitraryFileInput: true, rendererDigest }));
app.get('/api/chat', (_req,res)=>res.json({enabled:Boolean(process.env.OPENAI_API_KEY&&process.env.FILECRAFT_MODEL)}));
app.post('/api/chat', async (req,res)=>{
  const text=req.body?.text;
  if(typeof text!=='string'||!text.trim()||text.length>4000){res.status(400).json({error:'请输入 1 至 4000 字符'});return;}
  try{
    const preview=req.body?.preview===true;
    const reply=await chat(text,preview);
    const action=preview&&reply?.trim().match(/^ACTION:(diagnose|texture|standard|basic|wire|fit)$/)?.[1];
    res.json(action?{action}:{reply});
  }
  catch{res.status(503).json({error:'助手暂时不可用，仍可继续解析'});}
});
app.post('/api/tasks', async (req, res) => {
  let files: ReturnType<typeof asInputFile>[];let render:boolean;let description:string;let engine:string;
  if(req.is('multipart/form-data')){
    try {
      const parser=Busboy({headers:req.headers,defParamCharset:'utf8',limits:{files:1,fields:1,fieldSize:24576}});
      const pending:Promise<void>[]=[];const uploaded:ReturnType<typeof asInputFile>[]=[];let options:any={};let uploadError:string|undefined;
      parser.on('file',(field,stream,info)=>{if(field!=='files'){stream.resume();return;}const chunks:Buffer[]=[];let size=0;stream.on('data',chunk=>{size+=chunk.length;chunks.push(chunk);});pending.push(new Promise(resolve=>stream.on('end',()=>{if(!stream.truncated)uploaded.push(asInputFile(info.filename,info.mimeType,Buffer.concat(chunks,size)));resolve();})));});
      parser.on('field',(field,value)=>{if(field==='options'){try{options=JSON.parse(value);}catch{uploadError='任务选项无效';}}});
      parser.on('filesLimit',()=>{uploadError='每次仅支持一个文件';});parser.on('error',(error:Error)=>{uploadError=error.message;});
      req.pipe(parser);await new Promise<void>(resolve=>parser.on('close',resolve));await Promise.all(pending);
      if(uploadError){res.status(400).json({error:uploadError});return;}
      files=uploaded;render=options.render;description=options.description||'';engine=options.engine||'webgl';
    }catch(error){res.status(400).json({error:error instanceof Error?error.message:'multipart 上传无效'});return;}
  }else{
    const body=req.body||{};const legacy=body.files;render=body.render;description=body.description||'';engine=body.engine||'webgl';if(!Array.isArray(legacy)||legacy.length!==1||!legacy[0]){res.status(400).json({error:'每次仅支持一个文件'});return;}
    const [f]=legacy;
    files=[typeof f.bytes==='string'?{name:f.name,mimeType:f.mimeType||'application/octet-stream',size:Buffer.from(f.bytes,'base64').length,bytes:f.bytes}:asInputFile(f.name||'unnamed',f.mimeType||'text/plain',Buffer.from(f.text??''))];
  }
  if(files.length!==1||files.some(f=>typeof f.name!=='string'||!f.name||f.name.length>200)||typeof render!=='boolean'||typeof description!=='string'||description.length>4000||typeof engine!=='string'){res.status(400).json({error:'请提交一个文件，描述不超过 4000 字符'});return;}
  const task = await processTask(newTask(files, render, description, engine));
  if (task.rendering.status === 'pending') { task.rendering.digest = rendererDigest; await saveTask(task); }
  res.json(task);
});
app.get('/api/tasks/:id', async (req, res) => { res.json(await loadTask(req.params.id)); });
app.post('/api/tasks/:id/answer', async (req, res) => {
  if (locks.has(req.params.id)) { res.status(409).json({ error: '任务正在处理' }); return; }
  locks.add(req.params.id);
  try {
    if (typeof req.body.answer !== 'string' || req.body.answer.length > 4000) { res.status(400).json({ error: '答复无效' }); return; }
    const task = await answerTask(await loadTask(req.params.id), req.body.questionId, req.body.answer);
    if (task.rendering.status === 'pending') { task.rendering.digest = rendererDigest; await saveTask(task); }
    res.json(task);
  } finally { locks.delete(req.params.id); }
});
app.get('/api/tasks/:id/datasets/:dataset/code', async (req, res) => {
  const task = await loadTask(req.params.id), dataset = task.datasets.find(d => d.id === req.params.dataset);
  if (!dataset?.code || !dataset.digest || !['success','partial'].includes(dataset.status)) { res.status(404).json({ error: '无已验证代码' }); return; }
  res.setHeader('Content-Disposition', 'attachment; filename="parse.mjs"');res.type('application/javascript').send(dataset.code);
});
app.post('/api/tasks/:id/render-check', async (req, res) => {
  const task = await loadTask(req.params.id);
  if (!task.render || !['pending','success','partial','failed'].includes(task.rendering.status) || req.body.digest !== rendererDigest || task.rendering.digest !== rendererDigest) { res.status(409).json({ error: '渲染版本或状态不匹配' }); return; }
  try {
    const result = await validateRendering(renderer, task.datasets);
    task.rendering = { status: result.status, digest: rendererDigest, diagnostic: result.diagnostics.join('；') || undefined };
  } catch (error) {
    task.rendering = { status: 'failed', digest: rendererDigest, diagnostic: error instanceof Error ? error.message.slice(0,500) : '服务端绘制验证失败' };
  }
  await saveTask(task);res.json(task.rendering);
});
app.get('/api/tasks/:id/render-code', async (req, res) => {
  const task = await loadTask(req.params.id);
  if (!['success','partial'].includes(task.rendering.status) || task.rendering.digest !== rendererDigest) { res.status(409).json({ error: '渲染尚未通过浏览器实际绘制验证' }); return; }
  res.setHeader('Content-Disposition', 'attachment; filename="renderer.mjs"');res.type('application/javascript').send(renderer);
});
// 只从本地已锁定版本的 Three.js 官方加载器生成模块，不拼接文件内容或对话文本。
const loaders=new Map([['obj','OBJLoader'],['fbx','FBXLoader'],['gltf','GLTFLoader'],['glb','GLTFLoader'],['stl','STLLoader'],['ply','PLYLoader']]);
const bundles=new Map<string,Promise<string>>();
async function generateModelRenderer(loader:string,mode:string){
  const parse=loader==='OBJLoader'?'loader.parse(new TextDecoder().decode(bytes))':
    loader==='FBXLoader'?'loader.parse(bytes, "")':'new Mesh(loader.parse(bytes))';
  const contents=`import {${loader}} from 'three/addons/loaders/${loader}.js';
    import {Mesh} from 'three';
    import {loadModel} from './src/model.mjs';
    import {createRenderer} from './public/renderer.mjs';
    export async function render(canvas,file,status){
      const data=await loadModel(file,'${mode}',async (manager,bytes)=>{
        const loader=new ${loader}(manager);
        return ${parse};
      });
      return createRenderer(canvas,[data],status);
    }`;
  // glTF 直接绘制原始场景，避免转换成点列时丢失 UV、纹理和材质。
  const entry=loader==='GLTFLoader'?`import {renderGltf} from './src/gltf-view.mjs';
    export const render=(canvas,file,status)=>renderGltf(canvas,file,status,'${mode}');`:contents;
  const {build}=await import('esbuild');
  const output=await build({stdin:{contents:entry,resolveDir:process.cwd()},bundle:true,format:'esm',minify:true,write:false});
  return output.outputFiles[0].text;
}
app.get('/model/:format/:mode.mjs',async(req,res)=>{
  const loader=loaders.get(req.params.format),mode=req.params.mode;
  if(!loader||!['standard','basic','wire'].includes(mode)){res.sendStatus(404);return;}
  const key=`${loader}:${mode}`;
  if(!bundles.has(key))bundles.set(key,generateModelRenderer(loader,mode).catch(error=>{bundles.delete(key);throw error;}));
  res.type('application/javascript').send(await bundles.get(key));
});
app.use(express.static(path.resolve('public')));
app.use((error: Error & { status?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(error.code === 'ENOENT' ? 404 : error.status || 400).json({ error: error.code === 'ENOENT' ? '任务不存在' : error.message.slice(0,500) }); });
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, process.env.HOST || '127.0.0.1', () => {
    writeFileSync(pidFile, String(process.pid));
    console.log(`FileCraft http://127.0.0.1:${port}`);
  });
  // watch 重启时仅清理当前进程持有的记录。
  process.on('exit', () => {
    try {
      if (readFileSync(pidFile, 'utf8') === String(process.pid)) unlinkSync(pidFile);
    } catch {}
  });
}
