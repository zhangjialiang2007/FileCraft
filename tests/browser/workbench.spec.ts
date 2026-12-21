import { test, expect } from '@playwright/test';

test('单文件网格、下载与重复加载基线',async({page},testInfo)=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto('/');await expect(page.getByRole('button',{name:/示例/})).toHaveCount(0);
 await page.locator('#files').setInputFiles({name:'input.json',mimeType:'application/json',buffer:Buffer.from('{"meshes":[{"positions":[[0,0,0],[1,0,0],[0,1,0]]}]}')});
 const baselines=[];
 for(let i=0;i<4;i++){
  const requestFinished=page.waitForResponse(r=>r.url().endsWith('/render-check')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'解析并查看结果'}).click();await requestFinished;await expect(page.locator('#scene-state')).toHaveText('已验证',{timeout:30000});await expect(page.locator('#process')).toBeEnabled();await expect(page.locator('.dataset')).toHaveCount(1);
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

test('仅解析与普通表格展示',async({page})=>{
 await page.goto('/');await page.locator('#files').setInputFiles({name:'table.json',mimeType:'application/json',buffer:Buffer.from('{"rows":[1,2]}')});await page.locator('#render').uncheck();await page.locator('#process').click();await expect(page.locator('#task-state')).toHaveText('已验证',{timeout:30000});await expect(page.locator('#scene-state')).toHaveText('未请求');
 await page.locator('#files').setInputFiles({name:'table.csv',mimeType:'text/csv',buffer:Buffer.from('east,north,height\n1,2,3\n2,3,4')});await page.locator('#render').check();await page.locator('#process').click();
 await expect(page.locator('#scene-state')).toHaveText('无空间数据',{timeout:30000});
 await expect(page.locator('#question')).toBeHidden();await expect(page.locator('#data-content')).toContainText('height');
});

test('任意二进制 MIME 上传保留字节并按 PNG 签名分析',async({page})=>{
 await page.goto('/');await page.locator('#files').setInputFiles({name:'wrong.csv',mimeType:'text/csv',buffer:Buffer.from([0x89,0x50,0x4e,0x47,13,10,26,10,0,255,32])});await page.locator('#render').uncheck();await page.locator('#process').click();await expect(page.locator('.dataset')).toHaveCount(1);await expect(page.locator('.dataset-info')).toContainText('png');await expect(page.locator('.dataset-info')).toContainText('冲突');await expect(page.locator('.dataset')).toContainText('已分析为 png');
});

test('下载关闭与跨站请求拒绝',async({request})=>{
 const response=await request.post('/api/tasks',{data:{files:[{name:'a.json',text:'{"lines":[[[0,0,0],[1,1,0]]]}'}],render:true}});const task=await response.json();expect((await request.get(`/api/tasks/${task.id}/render-code`)).status()).toBe(409);
 expect((await request.post('/api/tasks',{headers:{Origin:'https://untrusted.example'},data:{}})).status()).toBe(403);
});
