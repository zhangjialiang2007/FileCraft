import express from 'express';
import Busboy from 'busboy';
import { readFile } from 'node:fs/promises';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { pidFile } from './service-control.ts';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chat, newTask, processTask, parseAnalyzedTask, loadTask, answerTask, saveTask } from './workflow.ts';
import { digest } from './execution.ts';
import { validateRendering } from './render-validation.ts';
import { asInputFile } from './file-detection.ts';
import { followUpTask } from './follow-ups.ts';
import { resourcePlan, downloadResource, resourceFile, archiveResources } from './render-resources.ts';
import { prepareRendering, recordRenderVerification } from './render-agent.ts';

export const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}` && origin !== `https://${req.headers.host}`) { res.status(403).json({ error: '不允许跨站请求' }); return; }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const resourceHosts=['cdn.jsdelivr.net','unpkg.com',...(process.env.FILECRAFT_RESOURCE_HOSTS||'').split(',')].map(x=>x.trim()).filter(x=>/^[a-z0-9.-]+$/i.test(x)).map(x=>`https://${x}`).join(' ');
  res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self' data: blob: ${resourceHosts}; img-src 'self' data: blob:; media-src 'self' data:; object-src 'none'; frame-ancestors 'none'`);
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
    const diagnostic=preview&&typeof req.body?.diagnostic==='string'?req.body.diagnostic.slice(0,2000):'';
    const reply=await chat(text,preview,diagnostic);
    const action=preview&&reply?.trim().match(/^ACTION:(diagnose|texture|standard|basic|wire|fit|rebuild)$/)?.[1];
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
app.post('/api/tasks/:id/resume-analysis',async(req,res)=>{
 const id=req.params.id;
 if(locks.has(id)){res.status(409).json({error:'任务正在处理'});return;}
 locks.add(id);
 try{
  const task=await loadTask(id);
  if(task.status==='waiting'&&task.question?.stage==='confirm'&&task.analysis&&task.question.id===req.body?.questionId){
   delete task.question;
   task.analysis.revision++;
   task.phase='analysis';task.status='pending';
   res.json(await processTask(task));return;
  }
  res.json(task);
 }finally{locks.delete(id);}
});
app.post('/api/tasks/:id/parse', async (req,res)=>{
 if(locks.has(req.params.id)){res.status(409).json({error:'任务正在处理'});return;}
 locks.add(req.params.id);
 try{
  const current=await loadTask(req.params.id);
  if(req.body?.revision!==undefined&&req.body.revision!==current.analysis?.revision)throw new Error('分析结论已更新，请刷新后确认');
  const task=await parseAnalyzedTask(current);
  if(task.rendering.status==='pending'){task.rendering.digest=rendererDigest;await saveTask(task);}
  res.json(task);
 }catch(error){res.status(409).json({error:error instanceof Error?error.message:'分析结论已变化'});}
 finally{locks.delete(req.params.id);}
});
app.post('/api/tasks/:id/follow-ups', async (req, res) => {
  const { description, requestId, bytes } = req.body || {};
  if (typeof description !== 'string' || !description.trim() || description.length > 4000 || typeof requestId !== 'string' || !requestId.trim() || requestId.length > 200 || (bytes !== undefined && typeof bytes !== 'string')) { res.status(400).json({ error: '请提交补充说明、请求标识及可选 base64 文件' }); return; }
  const task = await followUpTask(await loadTask(req.params.id), description, requestId, bytes);
  if (task.rendering.status === 'pending' && task.status !== 'waiting') { task.rendering.digest = rendererDigest; await saveTask(task); }
  res.json(task);
});
app.post('/api/tasks/:id/answer', async (req, res) => {
  if (locks.has(req.params.id)) { res.status(409).json({ error: '任务正在处理' }); return; }
  locks.add(req.params.id);
  try {
    if (typeof req.body.answer !== 'string' || req.body.answer.length > 4000) { res.status(400).json({ error: '答复无效' }); return; }
    const current = await loadTask(req.params.id);
    const correction=current.status==='analyzed'&&current.analysis&&req.body.revision===current.analysis.revision&&req.body.questionId===undefined;
    if (!correction && (current.status !== 'waiting' || !current.question || current.question.id !== req.body.questionId || current.question.answer !== undefined || (current.analysis ? current.question.revision !== current.analysis.revision : current.answer !== undefined))) { res.status(409).json({ error: '问题已过期或已答复' }); return; }
    const task = await answerTask(current, req.body.questionId, req.body.answer);
    if (task.rendering.status === 'pending') { task.rendering.digest = rendererDigest; await saveTask(task); }
    res.json(task);
  } finally { locks.delete(req.params.id); }
});
app.get('/api/tasks/:id/datasets/:dataset/code', async (req, res) => {
  const task = await loadTask(req.params.id), dataset = task.datasets.find(d => d.id === req.params.dataset);
  if (!dataset?.code || !dataset.digest || digest(dataset.code) !== dataset.digest || !['success','partial'].includes(dataset.status)) { res.status(404).json({ error: '无已验证代码' }); return; }
  res.setHeader('Content-Disposition', 'attachment; filename="parse.mjs"');res.type('application/javascript').send(dataset.code);
});
app.post('/api/tasks/:id/render-instructions', async (req, res) => {
  if (locks.has(req.params.id)) { res.status(409).json({ error: '任务正在处理' }); return; }
  locks.add(req.params.id);
  try {
    const current = await loadTask(req.params.id);
    if (!current.render || !['success', 'partial'].includes(current.status)) { res.status(409).json({ error: '当前任务尚未完成解析' }); return; }
    const task = await prepareRendering(current, req.body?.instructions);
    task.rendering.digest = rendererDigest;
    await saveTask(task); res.json(task);
  } catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : '渲染规则无效' }); }
  finally { locks.delete(req.params.id); }
});
app.post('/api/tasks/:id/render-check', async (req, res) => {
  const task = await loadTask(req.params.id);
  if (task.status === 'waiting' || locks.has(req.params.id) || !task.render || !task.rendering.instructions || !['pending','success','partial','failed'].includes(task.rendering.status) || req.body.digest !== rendererDigest || task.rendering.digest !== rendererDigest) { res.status(409).json({ error: '请先填写渲染规则，或渲染版本、状态不匹配' }); return; }
  if (req.body.clientFailure !== undefined) {
    if (typeof req.body.clientFailure !== 'string' || !req.body.clientFailure.trim() || req.body.clientFailure.length > 500) { res.status(400).json({ error: '渲染失败诊断应为 1 至 500 字符' }); return; }
    if (task.rendering.status !== 'pending' || !['success','partial'].includes(task.status) || !task.datasets.some(dataset => ['success','partial'].includes(dataset.status) && dataset.parsed)) { res.status(409).json({ error: '当前任务不能报告浏览器绘制失败' }); return; }
    task.rendering = { ...recordRenderVerification(task, 'failed', req.body.clientFailure.trim()).rendering, status: 'failed', digest: rendererDigest, diagnostic: req.body.clientFailure.trim() };
    await saveTask(task);res.json(task.rendering);return;
  }
  try {
    const result = await validateRendering(renderer, task.datasets);
    task.rendering = { ...recordRenderVerification(task, result.status, result.diagnostics.join('；')).rendering, status: result.status, digest: rendererDigest, diagnostic: result.diagnostics.join('；') || undefined };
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
import { generateModel, modelBundle } from './model-agent.ts';
app.post('/api/model/render',async(req,res)=>res.json(await generateModel(req.body)));
app.get('/model/:format/:mode.mjs',async(req,res)=>{
  const {format,mode}=req.params;
  const id=req.query.id??(await generateModel({format,mode},false)).id;
  const code=modelBundle(format,mode,id);
  if(!code){res.sendStatus(404);return;}
  res.type('application/javascript').send(await code);
});
app.post('/api/model/resources/plan',(req,res)=>res.json(resourcePlan(req.body?.url)));
app.post('/api/model/resources/download',async(req,res)=>res.json(await downloadResource(req.body?.url)));
app.post('/api/model/resources/archive',async(req,res)=>res.json(await archiveResources(req.body?.ids)));
app.get('/api/model/resources/:id',async(req,res)=>{
  const file=await resourceFile(req.params.id);
  res.type('application/octet-stream').sendFile(file);
});
app.get('/vendor/zip.mjs',(_req,res)=>res.sendFile(path.resolve('node_modules/@zip.js/zip.js/index-native.min.js')));
app.use(express.static(path.resolve('public')));
app.use((error: Error & { status?: number; code?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(error.code === 'ENOENT' ? 404 : error.status || 400).json({ error: error.code === 'ENOENT' ? '任务不存在' : error.message.slice(0,500), ...(error.code && error.code !== 'ENOENT' ? { code: error.code } : {}) }); });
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
