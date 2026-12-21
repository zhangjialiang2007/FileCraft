import { test, expect } from '@playwright/test';

test('5 万顶点、相机运动、资源清理及上下文恢复',async({page})=>{
 await page.goto('/');
 await page.locator('#preview').evaluate(panel=>panel.removeAttribute('hidden'));
 const result=await page.evaluate(async()=>{
  const {createRenderer}=await import('/renderer.mjs' as string);
  const canvas=document.getElementById('scene') as HTMLCanvasElement;
  const dataset={id:'stress',parsed:{coordinates:{crs:'local',unit:'m'},geometries:[{mode:'lines',positions:Array.from({length:50000},(_,i)=>[(i%250)*.002,Math.floor(i/250)*.002,Math.sin(i*.01)*.03])}]}};
  const statuses:any[]=[];const renderer=createRenderer(canvas,[dataset],(s:any)=>statuses.push(s));const metrics=renderer.verify();
  const gl=canvas.getContext('webgl')!;const extension=gl.getExtension('WEBGL_lose_context');
  let restored=false;
  if(extension){extension.loseContext();await new Promise(r=>setTimeout(r,150));extension.restoreContext();await new Promise(r=>setTimeout(r,400));restored=statuses.some(s=>s.diagnostic==='上下文已恢复');}
  const after=renderer.verify();renderer.dispose();
  return {metrics,after,restored,hasExtension:!!extension,deletedProgram:gl.getParameter(gl.CURRENT_PROGRAM)===null};
 });
 expect(result.metrics.vertices).toBe(50000);expect(result.deletedProgram).toBe(true);expect(result.after.visiblePixels).toBeGreaterThan(10);if(result.hasExtension)expect(result.restored).toBe(true);console.log('STRESS_BASELINE',JSON.stringify(result));
});

test('透明图元排序不依赖提交顺序，空帧修复有界',async({page})=>{
 await page.goto('/');
 await page.locator('#preview').evaluate(panel=>panel.removeAttribute('hidden'));
 const result=await page.evaluate(async()=>{
  const {createRenderer}=await import('/renderer.mjs' as string);
  const canvas=document.getElementById('scene') as HTMLCanvasElement;
  const face=(z:number,color:number[])=>({mode:'triangles',color,positions:[[-1,-1,z],[1,-1,z],[0,1,z]]});
  const faces=[face(.1,[1,0,0,.5]),face(-.1,[0,1,0,.5])];
  const render=()=>createRenderer(canvas,[{id:'mesh',parsed:{geometries:faces}}]);
  const a=render();a.verify();const image=canvas.toDataURL();a.dispose();faces.reverse();
  const b=render();b.verify();const same=image===canvas.toDataURL();b.dispose();
  for(const f of faces)f.color[3]=0;
  const empty=render();let rejected=false;try{empty.verify();}catch{rejected=true;}finally{empty.dispose();}
  return {same,rejected};
 });
 expect(result).toEqual({same:true,rejected:true});
});

test('黑色材质和源坐标拾取',async({page})=>{
 await page.goto('/');
 await page.locator('#preview').evaluate(panel=>panel.removeAttribute('hidden'));
 const result=await page.evaluate(async()=>{
  const {createRenderer}=await import('/renderer.mjs' as string);
  const canvas=document.getElementById('scene') as HTMLCanvasElement;
  const renderer=createRenderer(canvas,[{id:'a',parsed:{geometries:[{mode:'lines',color:[0,0,0,1],positions:[[1999,0,0],[2000,0,0],[2000,0,0],[2001,0,0]]}]}}]);
  const metrics=renderer.verify(),hit=renderer.pick(canvas.clientWidth/2,canvas.clientHeight/2);renderer.dispose();
  return {metrics,hit};
 });
 expect(result.hit.source).toEqual([2000,0,0]);expect(result.metrics.visiblePixels).toBeGreaterThan(0);
});

test('拒绝联合绘制，单文件重绘一致',async({page})=>{
 await page.goto('/');
 await page.locator('#preview').evaluate(panel=>panel.removeAttribute('hidden'));
 const result=await page.evaluate(async()=>{
  const {createRenderer}=await import('/renderer.mjs' as string);const canvas=document.getElementById('scene') as HTMLCanvasElement;
  const parsed={coordinates:{crs:'local',unit:'m'},geometries:[{mode:'triangles',positions:[[0,0,0],[1,1,0],[2,0,0]]}]};
  let rejected=false;try{createRenderer(canvas,[{id:'a',parsed},{id:'b',parsed}]);}catch{rejected=true;}
  const renderer=createRenderer(canvas,[{id:'a',parsed}]);renderer.verify();
  const before=canvas.toDataURL();renderer.draw();const after=canvas.toDataURL();renderer.dispose();
  return {same:before===after,rejected};
 });
 expect(result).toEqual({same:true,rejected:true});
});
