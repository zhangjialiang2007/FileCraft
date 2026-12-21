import { test, expect } from '@playwright/test';
const { BoxGeometry, Group, Mesh, MeshBasicMaterial, DataTexture, RGBAFormat, SRGBColorSpace } = await import('three' as string);

import {mkdir,writeFile} from 'node:fs/promises';
import {ZipWriter,Uint8ArrayReader,Uint8ArrayWriter} from '@zip.js/zip.js';

for(const mode of ['多选','文件夹','ZIP'])test(`${mode} 加载相对路径 glTF 缓冲和贴图`,async({page},info)=>{
 await page.goto('/');
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=2;const ctx=c.getContext('2d')!;ctx.fillStyle='red';ctx.fillRect(0,0,2,2);return c.toDataURL().split(',')[1];});
 const model={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},material:0}]}],buffers:[{uri:'./mesh.bin',byteLength:60}],bufferViews:[{buffer:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:24}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]},{bufferView:1,componentType:5126,count:3,type:'VEC2'}],images:[{uri:'../textures/red%20map.png'}],textures:[{source:0}],materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0}}]};
 const files=[{name:'models/mesh.bin',buffer:Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0,0,0,1,0,.5,1]).buffer)},{name:'textures/red map.png',buffer:Buffer.from(png,'base64')},{name:'models/main.gltf',buffer:Buffer.from(JSON.stringify(model))}];
 const picker=page.locator('#files'),mimeType='application/octet-stream';
 if(mode==='多选')await picker.setInputFiles(files.map(({name,buffer})=>({name:name.split('/')[1],buffer,mimeType})));
 else if(mode==='文件夹'){
  for(const {name,buffer} of files){await mkdir(info.outputPath('sample',name.split('/')[0]),{recursive:true});await writeFile(info.outputPath('sample',name),buffer);}
  await page.locator('#folder').setInputFiles(info.outputPath('sample'));
 }else{
  const zip=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false});
  await zip.add('other/main.gltf',new Uint8ArrayReader(files[2].buffer));
  for(const {name,buffer} of files)await zip.add(name,new Uint8ArrayReader(buffer));
  await picker.setInputFiles({name:'sample.zip',mimeType:'application/zip',buffer:Buffer.from(await zip.close())});
  await page.locator('#entry').selectOption({label:'models/main.gltf'});
 }
 await expect(page.locator('#file-list')).toContainText('main.gltf');
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#history')).toContainText('1 张可用基础色贴图');
 expect((await colors(page)).red).toBeGreaterThan(100);
 console.log(mode,await page.evaluate(()=>(window as any).filecraftMetrics.firstFrameMs));
});

async function colors(page:any){
 return page.evaluate(()=>{
  const canvas=document.querySelector('#scene') as HTMLCanvasElement,gl=canvas.getContext('webgl2')!,pixels=new Uint8Array(canvas.width*canvas.height*4);
  gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
  let red=0,green=0;
  for(let i=0;i<pixels.length;i+=4){if(pixels[i]>100&&pixels[i+1]<20)red++;if(pixels[i+1]>100&&pixels[i]<20)green++;}
  return {red,green};
 });
}

test('新格式 Three.js 场景保留分组、两份贴图和基础色，切换可恢复',async({page})=>{
 const make=(r:number,g:number)=>{
  const map=new DataTexture(new Uint8Array([r,g,0,255]),1,1,RGBAFormat);map.colorSpace=SRGBColorSpace;
  return new MeshBasicMaterial({color:0xffffff,map});
 };
 const red=make(255,0),green=make(0,255),root=new Group();
 root.add(new Mesh(new BoxGeometry(),[red,red,green,green,red,green]));
 await page.goto('/');
 await page.locator('#files').setInputFiles({name:'scene.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(root.toJSON()))});
 await page.locator('#process').click();await expect(page.locator('#history')).toContainText('Three.js Object');
 await page.locator('#process').click();await expect(page.locator('#history')).toContainText('2 张可用基础色贴图');
 for(const text of ['', '基础色','显示贴图','恢复原材质']){
  if(text){await page.locator('#description').fill(text);await page.locator('#description').press('Enter');}
  if(text==='基础色'){const p=await colors(page);expect(p.red+p.green).toBe(0);}
  else{await expect.poll(async()=>{const p=await colors(page);return Math.min(p.red,p.green);}).toBeGreaterThan(20);}
 }
 console.log('THREE_JSON_METRICS',await page.evaluate(()=>(window as any).filecraftMetrics));
});

test('PLY 顶点颜色从默认材质到基础色模式均保留',async({page})=>{
 const source='ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n-1 -1 0 255 0 0\n1 -1 0 255 0 0\n0 1 0 255 0 0\n3 0 1 2\n';
 await page.goto('/');await page.locator('#files').setInputFiles({name:'color.ply',mimeType:'application/octet-stream',buffer:Buffer.from(source)});
 await page.locator('#process').click();await page.locator('#process').click();
 await expect(page.locator('#history')).toContainText('1 个材质槽使用顶点颜色');
 expect((await colors(page)).red).toBeGreaterThan(100);
 await page.locator('#description').fill('基础色');await page.locator('#description').press('Enter');
 await expect.poll(async()=>(await colors(page)).red).toBeGreaterThan(100);
});
