import { test, expect } from '@playwright/test';

test('案例跨任务复用在界面显示并保留当前输入验证',async({page})=>{
 await page.goto('/');
 const data={files:[{name:'seed.txt',text:'a^b\n1^2'}],render:false,description:'分隔符为^'};
 const seeded=await (await page.request.post('/api/tasks',{data})).json();expect(seeded.datasets[0].agent.caseId).toBeTruthy();
 await page.locator('#files').setInputFiles({name:'reuse.txt',mimeType:'text/plain',buffer:Buffer.from('a^b\n3^4')});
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
  await page.getByRole('button',{name:'解析文件'}).click();
  await expect(page.locator('#data-content')).toBeVisible();await expect(page.locator('#preview')).toBeHidden();
  await page.getByRole('button',{name:'渲染结果'}).click();await requestFinished;
  await expect(page.locator('#render-download')).toBeVisible();await expect(page.locator('#results')).toBeHidden();
  const metrics=await page.evaluate(()=> (window as any).filecraftMetrics);expect(metrics.visiblePixels).toBeGreaterThan(10);expect(metrics.vertices).toBe(3);expect(metrics.buffers).toBe(1);baselines.push(metrics);
 }
 await expect(page.locator('#layout, #files[multiple]')).toHaveCount(0);await page.getByRole('button',{name:'适应窗口'}).click();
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

test('首屏、补充信息继续解析、取消覆盖与导航',async({page})=>{
 await page.goto('/');await expect(page.locator('button:visible')).toHaveCount(1);
 const files=page.locator('#files'),action=page.locator('#process');
 await files.setInputFiles({name:'table.txt',mimeType:'text/plain',buffer:Buffer.from('name~height\na~3\nb~4')});await action.click();
 await expect(page.locator('#message')).toContainText('文件尚未完成解析');
 await page.locator('#description').fill('分隔符为~');await page.locator('#description').press('Enter');
 await expect(page.locator('#history')).toContainText('分隔符为~');await action.click();
 await expect(page.locator('#data-content')).toContainText('height');await expect(action).toHaveText('渲染结果');
 await page.locator('#back').click();page.once('dialog',d=>d.dismiss());
 await files.setInputFiles({name:'new.json',mimeType:'application/json',buffer:Buffer.from('{}')});
 await expect(page.locator('#file-list')).toHaveText('table.txt');await page.locator('#forward').click();await action.click();
 await expect(page.locator('#scene-state')).toContainText('没有可渲染');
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

test('OBJ 直接预览不提交解析任务',async({page})=>{
 let tasks=0;page.on('request',r=>{if(r.url().endsWith('/api/tasks'))tasks++;});await page.goto('/');
 await page.locator('#files').setInputFiles({name:'mesh.obj',mimeType:'text/plain',buffer:Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')});
 await page.locator('#process').click();await expect(page.locator('#message')).toContainText('当前文件为模型文件');
 await page.locator('#process').click();await expect(page.locator('#metrics')).toContainText('3 顶点');expect(tasks).toBe(0);
 await page.locator('#back').click();await page.locator('#forward').click();await expect(page.locator('#scene')).toBeVisible();
});

test('任意二进制 MIME 上传保留字节并按 PNG 签名分析',async({page})=>{
 await page.goto('/');await page.locator('#files').setInputFiles({name:'wrong.csv',mimeType:'text/csv',buffer:Buffer.from([0x89,0x50,0x4e,0x47,13,10,26,10,0,255,32])});await page.locator('#process').click();await expect(page.locator('.dataset')).toHaveCount(1);await expect(page.locator('.dataset-info')).toContainText('png');await expect(page.locator('.dataset-info')).toContainText('冲突');await expect(page.locator('.dataset')).toContainText('已分析为 png');
});

test('下载关闭与跨站请求拒绝',async({request})=>{
 const response=await request.post('/api/tasks',{data:{files:[{name:'a.json',text:'{"lines":[[[0,0,0],[1,1,0]]]}'}],render:true}});const task=await response.json();expect((await request.get(`/api/tasks/${task.id}/render-code`)).status()).toBe(409);
 expect((await request.post('/api/tasks',{headers:{Origin:'https://untrusted.example'},data:{}})).status()).toBe(403);
});
