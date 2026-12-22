import {test,expect} from '@playwright/test';
test('无表头井轨迹 TXT 可直接查看首尾测点',async({page})=>{
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'井轨迹.txt',mimeType:'text/plain',buffer:Buffer.from('100.25  0\t0\r\n120  2.5  327.18')});
 await page.locator('#description').fill('文件类型：TXT，行业：石油，存储信息：井轨迹测点');
 await page.locator('#process').click();await expect(page.locator('.analysis dt')).toHaveCount(8);
 await expect(page.locator('#data-view')).toBeHidden();await expect(page.locator('#process')).toHaveText('解析文件');
 await page.reload();await expect(page.locator('#process')).toHaveText('解析文件');await page.locator('#process').click();
 await expect(page.locator('#data-content')).toContainText('100.25');
 await expect(page.locator('#data-content')).toContainText('327.18');
 await expect(page.locator('#history')).not.toContainText(/invalid_plan_or_input|仅支持 json/);
});
test('空说明不上传，逐项补充和纠正不会触发解析',async({page})=>{
 await page.goto('/');let count=0;page.on('request',r=>{if(r.url().endsWith('/api/tasks')||r.url().endsWith('/parse'))count++;});
 await page.locator('#files').setInputFiles({name:'sample.txt',mimeType:'text/plain',buffer:Buffer.from('100 0 0\n120 1 35')});
 const action=page.locator('#process'),input=page.locator('#description');await action.click();
 await expect(page.locator('#notice')).toContainText('拒绝分析文件内容！！！');expect(count).toBe(0);
 for(const text of ['类型：TXT','行业：石油','存储信息：井轨迹测点','用途：井眼轨迹复核']){
  await input.fill(text);await expect(action).toHaveText('继续分析');await action.click();await expect(action).toBeEnabled();
 }
 await expect(page.locator('.analysis')).toContainText('井眼轨迹复核');expect(count).toBe(1);
 await expect(action).toHaveText('解析文件');await action.click();await expect(page.locator('#data-content')).toContainText('120');expect(count).toBe(2);
});
test('井轨迹 TXT 结构不规则时可直接交接',async({page})=>{
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'井轨迹.txt',mimeType:'text/plain',buffer:Buffer.from('1 2 3\n4 5')});
 await page.locator('#description').fill('文件类型：Txt,应用行业：石油行业，文件存储信息：井轨迹信息');
 await page.locator('#process').click();await expect(page.locator('#process')).toHaveText('解析文件');
 await expect(page.locator('#history')).toContainText('当前文件类型：TXT');
 await expect(page.locator('#history')).not.toContainText('请补充记录结构');
 await page.locator('#process').click();await expect(page.locator('#data-content')).toContainText('4 5');
});
test('深度歧义不阻塞交接，仍可主动纠正',async({page})=>{
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'well.csv',mimeType:'text/csv',buffer:Buffer.from('depth,value\n1,3\n2,4')});
 await page.locator('#description').fill('类型：CSV，行业：石油，存储信息：井深');await page.locator('#process').click();
 await expect(page.locator('#process')).toHaveText('解析文件');await page.reload();
 await expect(page.locator('.analysis')).toContainText('深度含义：未确定');
 await page.locator('#description').fill('是垂深');await page.locator('#process').click();
 await expect(page.locator('.analysis')).toContainText('深度含义：垂深');await page.locator('#process').click();
 await expect(page.locator('#data-content')).toContainText('value');
});
for(const render of [false,true])test(`${render?'渲染':'解析'}失败后主动提交才创建新任务`,async({page})=>{
 await page.goto('/');let count=0;
 page.on('request',r=>{if(r.url().endsWith('/follow-ups'))count++;});
 if(render)await page.evaluate(()=>{HTMLCanvasElement.prototype.getContext=()=>null;});
 await page.locator('#files').setInputFiles({name:render?'scene.json':'bad.csv',mimeType:render?'application/json':'text/csv',buffer:Buffer.from(render?'{"lines":[[[0,0,0],[1,1,1]]]}':'a,b\n1,2,3')});
 await page.locator('#description').fill(`类型：${render?'JSON':'CSV'}，行业：通用，存储信息：数据记录`);
 await page.locator('#process').click();await page.locator('#process').click();
 if(render){await expect(page.locator('#process')).toHaveText('渲染结果');await page.locator('#process').click();}
 await expect(page.locator('#respond')).toHaveText('补充并重新处理');
 if(!render){
  await expect(page.locator('#history')).toContainText('未交付解析代码');
  await expect(page.locator('#history')).not.toContainText(/请补充格式|分隔符或字段说明/);
 }
 if(render){await page.locator('#back').click();await expect(page.getByText('解析代码',{exact:true})).toBeVisible();await expect(page.locator('#render-download')).toBeHidden();}
 expect(count).toBe(0);await page.locator('#description').fill('用于记录数据');await page.locator('#respond').click();
 await expect(page.locator('#history')).toContainText('关联原任务');expect(count).toBe(1);
});
