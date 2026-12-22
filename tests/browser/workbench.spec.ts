import { test, expect } from '@playwright/test';

test('刷新后回到初始阶段且输入模板可保存复用',async({page})=>{
 await page.goto('/');await page.evaluate(()=>localStorage.removeItem('filecraft-input-templates'));
 await page.locator('#files').setInputFiles({name:'refresh.txt',mimeType:'text/plain',buffer:Buffer.from('name,value\\na,1')});
 await page.locator('#description').fill('类型：表格，行业：通用，存储信息：测试');await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#data-content')).toContainText('name');
 await page.locator('#description').fill('类型：LAS，行业：石油，存储信息：测井曲线');await page.locator('#save-template').click();await expect(page.locator('#notice')).toContainText('输入模板已保存');
 await page.locator('#description').fill('类型：表格，行业：地质，存储信息：井深');await page.locator('#save-template').click();await expect(page.locator('#template-picker')).toBeHidden();
 await page.locator('#description').clear();await page.locator('#use-template').click();await page.locator('.template-use').nth(0).click();await expect(page.locator('#description')).toHaveValue('类型：表格，行业：地质，存储信息：井深');
 await page.locator('#use-template').click();await page.locator('.template-delete').nth(1).click();await expect(page.locator('.template-row')).toHaveCount(1);await expect(page.locator('#template-picker')).toContainText('类型：表格，行业：地质，存储信息：井深');await expect(page.locator('#template-picker')).not.toContainText('类型：LAS');
 await page.reload();await page.locator('#use-template').click();await expect(page.locator('.template-row')).toHaveCount(1);await expect(page.locator('#template-picker')).toContainText('类型：表格，行业：地质，存储信息：井深');
 await page.reload();await expect(page.locator('#file-list')).toContainText('点击选择或拖入文件');await expect(page.locator('#description')).toHaveValue('');await expect(page.locator('#history')).toContainText('请填写文件类型');await expect(page.locator('#data-content')).toBeEmpty();
 await page.locator('#use-template').click();await expect(page.locator('#template-picker')).toBeVisible();await expect(page.locator('.template-row')).toHaveCount(1);await page.locator('.template-use').click();await expect(page.locator('#description')).toHaveValue('类型：表格，行业：地质，存储信息：井深');
});

test('案例跨任务复用在界面显示并保留当前输入验证',async({page})=>{
 await page.goto('/');
 const data={files:[{name:'seed.txt',text:'a^b\n1^2'}],render:false,description:'类型：表格，行业：通用，存储信息：记录，分隔符为^'};
 const analysis=await (await page.request.post('/api/tasks',{data})).json();
 const seeded=await (await page.request.post(`/api/tasks/${analysis.id}/parse`)).json();expect(seeded.datasets[0].agent.caseId).toBeTruthy();
 await page.locator('#files').setInputFiles({name:'reuse.txt',mimeType:'text/plain',buffer:Buffer.from('a^b\n3^4')});
 await page.locator('#description').fill(data.description);await page.locator('#process').click();
 await page.locator('#process').click();await expect(page.locator('#data-content')).toContainText('3');
 await expect(page.locator('#datasets')).toContainText('当前输入隔离复验通过');
 await page.getByText('资料、验证与复用记录',{exact:true}).click();await expect(page.locator('#datasets')).toContainText('公开入口 v1 契约通过');
});

test('单文件网格、下载与重复加载基线',async({page},testInfo)=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('/');await expect(page.getByRole('button',{name:/示例/})).toHaveCount(0);
 await page.locator('#files').setInputFiles({name:'input.json',mimeType:'application/json',buffer:Buffer.from('{"meshes":[{"positions":[[0,0,0],[1,0,0],[0,1,0]]}]}')});
 const baselines=[];
 for(let i=0;i<4;i++){
  const requestFinished=page.waitForResponse(r=>r.url().endsWith('/render-check')&&r.request().method()==='POST');
  if(i){
   await page.locator('#back').click();await page.locator('#back').click();
   await page.locator('#description').fill(`第 ${i} 次更新`);page.once('dialog',dialog=>dialog.accept());
  }
  if(!i)await page.locator('#description').fill('类型：JSON，行业：建筑，存储信息：网格');
  await page.locator('#process').click();await page.getByRole('button',{name:'解析文件'}).click();
  await expect(page.locator('#data-content')).toBeVisible();await expect(page.locator('#preview')).toBeHidden();
  await page.getByRole('button',{name:'渲染结果'}).click();await requestFinished;
  await expect(page.locator('#render-download')).toBeVisible();await expect(page.locator('#results')).toBeHidden();
  const metrics=await page.evaluate(()=> (window as any).filecraftMetrics);expect(metrics.visiblePixels).toBeGreaterThan(10);expect(metrics.vertices).toBe(3);expect(metrics.buffers).toBe(1);baselines.push(metrics);
 }
 await expect(page.locator('#layout')).toHaveCount(0);
 await expect(page.locator('#files[multiple], #folder[webkitdirectory]')).toHaveCount(2);
 await page.getByRole('button',{name:'适应窗口'}).click();
 await page.locator('canvas').hover();await page.mouse.wheel(0,-100);await page.setViewportSize({width:1000,height:800});
 await expect(page.locator('#data-content')).toContainText('meshes');
 const response=await page.request.get(await page.locator('#render-download').getAttribute('href') as string);expect(response.ok()).toBeTruthy();expect(await response.text()).toContain('export function createRenderer');
 const code=await page.request.get(await page.locator('.dataset a').first().getAttribute('href') as string);expect(await code.text()).toContain('export const parseFile');
 const baseline={runtime:process.version,loads:baselines};console.log('PERFORMANCE_BASELINE',JSON.stringify(baseline));
 expect(errors).toEqual([]);await testInfo.attach('performance-baseline',{body:JSON.stringify(baseline,null,2),contentType:'application/json'});await page.screenshot({path:'test-results/workbench.png',fullPage:true});
});

test('拒绝拖入或提交两个文件',async({page})=>{
 await page.goto('/');
 const status=await page.evaluate(async()=>{
  const dt=new DataTransfer(),form=new FormData();
  for(const name of ['a.json','b.json']){const f=new File(['{}'],name);dt.items.add(f);form.append('files',f);}
  document.querySelector('#dropzone')!.dispatchEvent(new DragEvent('drop',{dataTransfer:dt}));
  form.append('options',JSON.stringify({render:false}));
  return (await fetch('/api/tasks',{method:'POST',body:form})).status;
 });
 expect(status).toBe(400);await expect(page.locator('#notice')).toContainText('一个文件');
 const file={name:'a.json',text:'{}'};
 expect((await page.request.post('/api/tasks',{data:{files:[file,file],render:false}})).status()).toBe(400);
});

test('首屏、自动识别特殊分隔符、取消覆盖与导航',async({page})=>{
 await page.goto('/');await expect(page.locator('button:visible')).toHaveCount(1);
 const files=page.locator('#files'),action=page.locator('#process');
 await files.setInputFiles({name:'table.txt',mimeType:'text/plain',buffer:Buffer.from('name~height\na~3\nb~4')});await page.locator('#description').fill('类型：表格，行业：通用，存储信息：高度');await action.click();await action.click();
 await expect(page.locator('#respond')).toBeHidden();
 await expect(page.locator('#data-content')).toContainText('height');await expect(action).toHaveText('渲染结果');
 await page.locator('#back').click();page.once('dialog',d=>d.dismiss());
 await files.setInputFiles({name:'new.json',mimeType:'application/json',buffer:Buffer.from('{}')});
 await expect(page.locator('#file-list')).toHaveText('table.txt');await page.locator('#forward').click();await action.click();
 await expect(page.locator('#scene-state')).toContainText('没有可渲染');
});

test('GLB 原材质保留贴图，在线助手故障时对话仍能原位修复白模',async({page})=>{
 await page.route('**/api/chat',route=>route.fulfill(route.request().method()==='GET'?{json:{enabled:true}}:{status:503,json:{error:'助手暂时不可用'}}));
 await page.goto('/');
 const image=await page.evaluate(()=>{
  const c=document.createElement('canvas');c.width=2;c.height=1;const ctx=c.getContext('2d')!;
  ctx.fillStyle='red';ctx.fillRect(0,0,1,1);ctx.fillStyle='lime';ctx.fillRect(1,0,1,1);return c.toDataURL();
 });
 const data=Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0,0,0,1,0,.5,1]).buffer);
 const asset={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},material:0}]}],buffers:[{byteLength:data.length}],bufferViews:[{buffer:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:24}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]},{bufferView:1,componentType:5126,count:3,type:'VEC2'}],images:[{uri:image}],textures:[{source:0}],materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0}}]};
 const json=JSON.stringify(asset),n=Math.ceil(json.length/4)*4;
 const buffer=Buffer.concat([Buffer.from(new Uint32Array([0x46546c67,2,n+28+data.length,n,0x4e4f534a]).buffer),Buffer.from(json.padEnd(n)),Buffer.from(new Uint32Array([data.length,0x004e4942]).buffer),data]);
 await page.locator('#files').setInputFiles({name:'test.glb',mimeType:'model/gltf-binary',buffer});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#history')).toContainText('1 张可用基础色贴图',{timeout:15000});
 const colors=()=>page.evaluate(()=>{
  const c=document.querySelector<HTMLCanvasElement>('#scene')!,gl=c.getContext('webgl2')!,p=new Uint8Array(c.width*c.height*4);
  gl.readPixels(0,0,c.width,c.height,gl.RGBA,gl.UNSIGNED_BYTE,p);let red=0,green=0;
  for(let i=0;i<p.length;i+=4){if(p[i]>120&&p[i+1]<80)red++;if(p[i+1]>120&&p[i]<80)green++;}return Math.min(red,green);
 });
 const send=async(text:string)=>{await page.locator('#description').fill(text);await page.locator('#description').press('Enter');};
 expect(await colors()).toBeGreaterThan(10);
 await send('基础色');expect(await colors()).toBe(0);
 await send('glb为什么是纯白的，没有纹理');await expect(page.locator('#history p').last()).toContainText('基础色模式不显示贴图');
 await send('你来修改下，然后重新渲染');expect(await colors()).toBeGreaterThan(10);
 await send('线框');await send('解决没有纹理的问题，重新渲染');expect(await colors()).toBeGreaterThan(10);
 await send('恢复原材质');await expect(page.locator('#history p').last()).toContainText('正在使用原始材质');
 console.log('GLB_METRICS',await page.evaluate(()=>(window as any).filecraftMetrics));
});

for(const scenario of ['cdn','local','failure'])test(`外部缓冲区 ${scenario} 加载与归档`,async({page})=>{
 const bytes=Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0]).buffer);
 let downloads=0,archives=0;
 await page.route('https://cdn.jsdelivr.net/**',route=>scenario==='cdn'?route.fulfill({body:bytes,contentType:'application/octet-stream',headers:{'Access-Control-Allow-Origin':'*'}}):route.abort());
 await page.route('**/api/model/resources/download',route=>{downloads++;return route.fulfill({json:{id:'test',url:'/resource-test.bin'}});});
 await page.route('**/resource-test.bin',route=>scenario==='failure'?route.fulfill({status:404}):route.fulfill({body:bytes,contentType:'application/octet-stream'}));
 await page.route('**/api/model/resources/archive',route=>{archives++;return route.fulfill({json:{archived:1}});});
 await page.goto('/');
 const asset={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{uri:'https://cdn.jsdelivr.net/npm/example@1/model.bin',byteLength:36}],bufferViews:[{buffer:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]}]};
 await page.locator('#files').setInputFiles({name:'external.gltf',mimeType:'model/gltf+json',buffer:Buffer.from(JSON.stringify(asset))});
 await page.locator('#process').click();await page.locator('#process').click();
 if(scenario==='failure'){await expect(page.locator('#scene-state')).toContainText('渲染失败');expect(archives).toBe(0);expect(downloads).toBe(2);}
 else{await expect(page.locator('#metrics')).toContainText('3 顶点');expect(downloads).toBe(scenario==='local'?1:0);expect(archives).toBe(scenario==='local'?1:0);}
});

test('渲染模块语法错误只自动重试一次，用户可用对话切换线框',async({page})=>{
 const urls:string[]=[];
 await page.route('**/model/obj/*.mjs*',route=>{
  urls.push(route.request().url());
  return urls.length<=2?route.fulfill({contentType:'application/javascript',body:'export const broken = ;'}):route.continue();
 });
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.dat',mimeType:'application/octet-stream',buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#scene-state')).toContainText('渲染失败');expect(urls).toHaveLength(2);
 await page.locator('#description').fill('线框');await page.locator('#description').press('Enter');
 await expect(page.locator('#metrics')).toContainText('6 顶点');expect(urls).toHaveLength(3);
});

test('对话重新加载可恢复失败的默认模块且不复用失败缓存',async({page})=>{
 const urls:string[]=[];
 await page.route('**/model/obj/*.mjs*',route=>{
  urls.push(route.request().url());
  return urls.length<=2?route.fulfill({contentType:'application/javascript',body:'export const broken = ;'}):route.continue();
 });
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.obj',mimeType:'text/plain',buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#scene-state')).toContainText('渲染失败');
 expect(await page.evaluate(()=>(window as any).filecraftMetrics)).toBeUndefined();
 await page.locator('#description').fill('修改渲染问题，重新渲染');await page.locator('#description').press('Enter');
 await expect(page.locator('#metrics')).toContainText('3 顶点');
 expect(urls).toHaveLength(3);expect(urls[0]).not.toBe(urls[2]);
 expect(new URL(urls[2]).pathname).toContain('/standard.mjs');
});

test('材质修改失败保留错误和经验证的旧画面',async({page})=>{
 await page.route('**/model/obj/*.mjs*',route=>route.fulfill({contentType:'application/javascript',body:`
 export async function render(){return {verify(){return {vertices:3,firstFrameMs:1}},diagnose(){return '原材质'},dispose(){},change(){throw Error('材质测试错误')}}}
 `}));
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.obj',mimeType:'text/plain',buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#metrics')).toContainText('3 顶点');
 await page.locator('#description').fill('线框');await page.locator('#description').press('Enter');
 await expect(page.locator('#scene-state')).toContainText('材质修改失败');
 await expect(page.locator('#scene-state')).toContainText('旧画面验证通过');
 await expect(page.locator('#notice')).toContainText('材质测试错误');
});

for(const remote of [false,true])test(`FBX 一次绘制：${remote?'HTTPS 贴图解码':'跳过缺失贴图且不请求本地路径'}`,async({page})=>{
 const fbx=`; FBX 7.4.0 project file
FBXHeaderExtension:  {
\tFBXVersion: 7400
}
Objects:  {
\tGeometry: 1, "Geometry::Triangle", "Mesh" {
\t\tVertices: *9 {
\t\t\ta: -1,-1,0,1,-1,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *3 {
\t\t\ta: 0,1,-3
\t\t}
\t}
\tModel: 2, "Model::Triangle", "Mesh" {
\t}
\tMaterial: 3, "Material::Paint", "" {
\t\tShadingModel: "phong"
\t}
\tTexture: 4, "Texture::Paint", "" {
\t\tFileName: "paint.png"
\t}
\tVideo: 5, "Video::Paint", "Clip" {
\t\tRelativeFilename: "textures/paint.png"
\t}
}
Connections:  {
\tC: "OO",1,2
\tC: "OO",2,0
\tC: "OO",3,2
\tC: "OP",4,3,"DiffuseColor"
\tC: "OO",5,4
}`;
 let renders=0,requests=0;
 page.on('request',r=>{if(r.url().endsWith('/api/model/render'))renders++;if(/paint\.png|\/api\/model\/resources\//.test(r.url()))requests++;});
 await page.goto('/');
 const url='https://cdn.jsdelivr.net/example/paint.png';
 if(remote){
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]);
  await page.route(url,r=>r.fulfill({body:Buffer.from(png,'base64'),contentType:'image/png',headers:{'Access-Control-Allow-Origin':'*'}}));
 }
 const buffer=Buffer.from(remote?fbx.replace('textures/paint.png',url):fbx);
 await page.locator('#files').setInputFiles({name:'mesh.fbx',mimeType:'application/octet-stream',buffer});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#metrics')).toContainText('3 顶点');
 await expect(page.locator('#history')).toContainText(remote?'缺少贴图所需的 UV':'已跳过 1 张不可用贴图');
 expect(renders).toBe(1);expect(requests).toBe(remote?2:0);
 console.log('FBX 首帧 ms',await page.evaluate(()=>(window as any).filecraftMetrics.firstFrameMs));
});

test('OBJ 直接预览不提交解析任务',async({page})=>{
 let tasks=0;page.on('request',r=>{if(r.url().endsWith('/api/tasks'))tasks++;});await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.obj',mimeType:'text/plain',buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await expect(page.locator('#message')).toContainText('当前文件为模型文件');
 await page.locator('#process').click();await expect(page.locator('#metrics')).toContainText('3 顶点');expect(tasks).toBe(0);
 await page.locator('#back').click();await page.locator('#forward').click();await expect(page.locator('#scene')).toBeVisible();
});

test('对话重写场景代码后重新编译并改变实际像素',async({page})=>{
 const ids:string[]=[];
 page.on('request',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/model/'))ids.push(u.searchParams.get('id')!);});
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.dat',mimeType:'application/octet-stream',buffer:Buffer.from('v -1 -1 0\nv 1 -1 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#metrics')).toContainText('3 顶点');
 const pixel=()=>page.evaluate(()=>{const c=document.querySelector<HTMLCanvasElement>('#scene')!,gl=c.getContext('webgl2')!,p=new Uint8Array(4);gl.readPixels(c.width/2,c.height/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);return Array.from(p);});
 expect((await pixel())[1]).toBeGreaterThan(20);
 await page.locator('#description').fill('重写代码，改为红色，正视');await page.locator('#description').press('Enter');
 await expect(page.locator('#history pre').last()).toContainText('setRGB(1,0,0)');
 await expect(page.locator('#description')).toBeEnabled();
 expect(ids).toHaveLength(2);expect(ids[1]).not.toEqual(ids[0]);
 const [red,green,blue]=await pixel();expect(red).toBeGreaterThan(100);expect(Math.max(green,blue)).toBeLessThan(5);
});

test('任意二进制 MIME 上传保留字节并按 PNG 签名分析',async({page})=>{
 await page.goto('/');await page.locator('#files').setInputFiles({name:'wrong.csv',mimeType:'text/csv',buffer:Buffer.from([0x89,0x50,0x4e,0x47,13,10,26,10,0,255,32])});await page.locator('#description').fill('类型：PNG，行业：摄影，存储信息：二进制');await page.locator('#process').click();await expect(page.locator('.dataset')).toHaveCount(1);await expect(page.locator('.dataset-info')).toContainText('png');await expect(page.locator('.dataset-info')).toContainText('冲突');
 await expect(page.locator('#history')).toContainText('当前文件类型：PNG');
 await expect(page.locator('#process')).toHaveText('解析文件');await page.locator('#process').click();
 await expect(page.locator('.dataset')).toContainText('已分析为 png');
});

test('下载关闭与跨站请求拒绝',async({request})=>{
 const response=await request.post('/api/tasks',{data:{files:[{name:'a.json',text:'{"lines":[[[0,0,0],[1,1,0]]]}'}],render:true}});const task=await response.json();expect((await request.get(`/api/tasks/${task.id}/render-code`)).status()).toBe(409);
 expect((await request.post('/api/tasks',{headers:{Origin:'https://untrusted.example'},data:{}})).status()).toBe(403);
});
