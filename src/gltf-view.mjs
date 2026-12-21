import { Box3, Color, DirectionalLight, DoubleSide, HemisphereLight, MeshBasicMaterial, PerspectiveCamera, Raycaster, Scene, Vector3, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { readModel } from './model.mjs';

export async function renderGltf(canvas,file,status,mode){
  const started=performance.now();
  const asset=await readModel(file,(manager,bytes)=>new GLTFLoader(manager).parseAsync(bytes,''));
  const root=asset.scene,json=asset.parser.json;
  if(!root)throw new Error('未找到模型默认场景');
  const scene=new Scene(),camera=new PerspectiveCamera(45,1,.01,1000);
  scene.background=new Color(0x090e16);
  const sun=new DirectionalLight(0xffffff,2);
  sun.position.set(3,5,4);
  scene.add(root,new HemisphereLight(0xffffff,0xcad8ff,1.8),sun);
  const meshes=[],resources=new Set(),maps=new Set();
  let vertices=0,missingUV=0;
  root.traverseVisible(node=>{
    if(!node.geometry)return;
    resources.add(node.geometry);
    const n=node.geometry.index?.count??node.geometry.attributes.position?.count??0;
    vertices+=n*(node.isInstancedMesh?node.count:1);
    for(const material of [node.material].flat()){
      resources.add(material);
      for(const value of Object.values(material))if(value?.isTexture)resources.add(value);
    }
    if(!node.isMesh)return;
    const original=node.material,map=original.map;
    const uv=node.geometry.getAttribute(map?.channel?`uv${map.channel}`:'uv');
    if(map&&uv)maps.add(map);
    if(map&&!uv)missingUV++;
    meshes.push({node,original,map:uv?map:null});
  });
  const box=new Box3().setFromObject(root),center=box.getCenter(new Vector3()),radius=box.getSize(new Vector3()).length()/2;
  if(!vertices||!Number.isFinite(radius)||!radius)throw new Error('模型顶点无效或没有可见图元');
  const gpu=new WebGLRenderer({canvas,antialias:true,preserveDrawingBuffer:true});
  gpu.setPixelRatio(Math.min(devicePixelRatio,2));
  const controls=new OrbitControls(camera,canvas);
  const draw=()=>gpu.render(scene,camera);
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    camera.aspect=w/h;camera.updateProjectionMatrix();gpu.setSize(w,h,false);draw();
  }
  function fit(){
    const distance=radius/Math.sin(Math.atan(Math.tan(Math.PI/8)*Math.min(1,canvas.clientWidth/canvas.clientHeight||1)));
    camera.near=radius/1000;camera.far=distance*100;
    camera.position.set(.35,.25,1).normalize().multiplyScalar(distance).add(center);
    controls.target.copy(center);controls.update();resize();
  }
  // 纹理检查模式绕过光照、金属度和底色乘法，不修改加载器的原始材质。
  function apply(next){
    mode=next;
    for(const item of meshes){
      const {node,original,map}=item;
      if(mode==='standard'||(mode==='texture'&&!map)){node.material=original;continue;}
      if(!item[mode]){
        item[mode]=new MeshBasicMaterial({map:mode==='texture'?map:null,color:mode==='texture'?0xffffff:0x4dccff,side:DoubleSide,wireframe:mode==='wire',transparent:original.transparent,alphaTest:original.alphaTest});
        resources.add(item[mode]);
      }
      node.material=item[mode];
    }
  }
  function diagnose(){
    const info=`当前场景：${json.images?.length||0} 张图片，${maps.size} 张可用基础色贴图。`;
    const warnings=[];
    if(missingUV)warnings.push(`${missingUV} 个网格缺少贴图所需的 UV 坐标，请补齐后重新导出。`);
    if(json.images?.some(image=>image.uri&&!/^data:/i.test(image.uri)))warnings.push('外部图片未加载，请将贴图嵌入 GLB。');
    if(!maps.size&&!warnings.length)warnings.push(json.materials?.some(m=>m.pbrMetallicRoughness?.baseColorTexture)?'当前场景未加载基础色贴图，请检查图片编码和材质绑定。':'未绑定基础色贴图，无法从白色材质还原原图，请带贴图重新导出。');
    if(maps.size)warnings.push(({standard:'正在使用原始材质。',texture:'正在直接显示基础色贴图，不受光照和底色影响。',basic:'基础色模式不显示贴图。',wire:'线框模式不显示贴图。'})[mode]);
    return info+warnings.join('');
  }
  function verify(start=started){
    draw();
    const gl=gpu.getContext(),pixels=new Uint8Array(canvas.width*canvas.height*4);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let visiblePixels=0;
    for(let i=0;i<pixels.length;i+=4)if(Math.abs(pixels[i]-9)>2||Math.abs(pixels[i+1]-14)>2||Math.abs(pixels[i+2]-22)>2)visiblePixels++;
    if(!visiblePixels||gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw new Error('未检测到可见图元或 WebGL 上下文异常');
    return {status:'success',mode,vertices,visiblePixels,firstFrameMs:performance.now()-start,textureCount:maps.size};
  }
  const observer=new ResizeObserver(resize);
  const lost=()=>status?.({status:'failed',diagnostic:'WebGL 上下文丢失，等待恢复'});
  function dispose(){
    observer.disconnect();controls.dispose();canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',draw);
    for(const resource of resources){resource.dispose();if(resource.isTexture)resource.image?.close?.();}
    gpu.dispose();
  }
  try{
    apply(mode);fit();observer.observe(canvas);controls.addEventListener('change',draw);
    canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',draw);
  }catch(error){dispose();throw error;}
  return {fit,verify,dispose,diagnose,
    change(next){
      const previous=mode,start=performance.now();
      try{apply(next);return verify(start);}
      catch(error){apply(previous);draw();throw error;}
    },
    pick(x,y){
      const ray=new Raycaster();ray.setFromCamera({x:2*x/canvas.clientWidth-1,y:1-2*y/canvas.clientHeight},camera);
      const hit=ray.intersectObject(root,true)[0];return hit&&{source:hit.point.toArray()};
    }
  };
}
