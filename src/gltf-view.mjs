import { Box3, Color, DoubleSide, MeshBasicMaterial, Raycaster, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// 加载、场景布局和灯光由每次生成的入口提供，统一管理交互、验证与释放。
export function renderScene(canvas,status,mode,started,root,json,scene,camera,view,antialias){
  scene.background=new Color(0x090e16);
  const meshes=[],resources=new Set(),maps=new Set();
  let vertices=0,meshVertices=0,missingUV=0,materialCount=0,vertexColorCount=0;
  let expectsPrimaryColor=false;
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
    meshVertices+=n*(node.isInstancedMesh?node.count:1);
    const original=node.material;
    const slots=[original].flat().map(material=>{
      materialCount++;
      if(material.color&&!material.map&&!material.vertexColors){
        const [dominant,next]=material.color.toArray().sort((a,b)=>b-a);
        expectsPrimaryColor ||= dominant>.25&&dominant>next*3;
      }
      if(material.vertexColors&&node.geometry.hasAttribute('color'))vertexColorCount++;
      const map=material.map,uv=node.geometry.getAttribute(map?.channel?`uv${map.channel}`:'uv');
      if(map&&uv)maps.add(map);
      if(map&&!uv)missingUV++;
      return {material,map:uv?map:null};
    });
    meshes.push({node,original,slots});
  });
  const box=new Box3().setFromObject(root),center=box.getCenter(new Vector3()),radius=box.getSize(new Vector3()).length()/2;
  if(!vertices||!Number.isFinite(radius)||!radius)throw new Error('模型顶点无效或没有可见图元');
  const gpu=new WebGLRenderer({canvas,antialias,preserveDrawingBuffer:true});
  gpu.setPixelRatio(Math.min(devicePixelRatio,2));
  const controls=new OrbitControls(camera,canvas);
  const draw=()=>gpu.render(scene,camera);
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h)return;
    camera.aspect=w/h;camera.updateProjectionMatrix();gpu.setSize(w,h,false);draw();
  }
  function fit(){
    const distance=radius/Math.sin(Math.atan(Math.tan(camera.fov*Math.PI/360)*Math.min(1,canvas.clientWidth/canvas.clientHeight||1)));
    camera.near=radius/1000;camera.far=distance*100;
    camera.position.set(...view).normalize().multiplyScalar(distance).add(center);
    controls.target.copy(center);controls.update();resize();
  }
  // 纹理检查模式绕过光照、金属度和底色乘法，不修改加载器的原始材质。
  function apply(next){
    mode=next;
    for(const item of meshes){
      const {node,original,slots}=item;
      if(mode==='standard'){node.material=original;continue;}
      if(!item[mode]){
        // 保持材质槽顺序，geometry.groups 的 materialIndex 始终指向原来的分组。
        const materials=slots.map(({material,map})=>{
          if(mode==='texture'&&!map)return material;
          const direct=mode==='texture';
          const derived=new MeshBasicMaterial({map:direct?map:null,color:direct?0xffffff:mode==='wire'?0x4dccff:material.color??0xffffff,vertexColors:!direct&&mode!=='wire'&&material.vertexColors,side:material.side??DoubleSide,wireframe:mode==='wire',transparent:material.transparent,opacity:material.opacity,alphaTest:material.alphaTest,depthWrite:material.depthWrite});
          resources.add(derived);return derived;
        });
        item[mode]=Array.isArray(original)?materials:materials[0];
      }
      node.material=item[mode];
    }
  }
  function diagnose(){
    const fbx=root.fbxTextures;
    const info=`当前场景：${fbx?.total??root.modelImageCount??json.images?.length??0} 张图片，${maps.size} 张可用基础色贴图。`;
    const warnings=[];
    if(fbx?.missing)warnings.push(`FBX 已跳过 ${fbx.missing} 张不可用贴图，保留几何和可用材质。请一起选择模型和贴图，检查相对路径或 HTTPS 地址，也可在导出时嵌入媒体。`);
    if(missingUV)warnings.push(`${missingUV} 个网格缺少贴图所需的 UV 坐标，请补齐后重新导出。`);
    if(!maps.size&&json.images?.some(image=>image.uri&&!/^data:/i.test(image.uri)))warnings.push('外部图片未绑定为可用基础色贴图，请检查材质绑定。');
    warnings.push(`保留 ${materialCount} 个材质槽，${vertexColorCount} 个材质槽使用顶点颜色。`);
    if(root.materialLibraries?.length)warnings.push('OBJ 引用了外部 MTL，当前单文件未提供材质库，无法还原其中的颜色与贴图。');
    if(!maps.size)warnings.push(json.materials?.some(m=>m.pbrMetallicRoughness?.baseColorTexture)?'当前场景未加载基础色贴图，请检查图片编码和材质绑定。':'当前使用材质基础色或顶点颜色，没有可用基础色贴图。');
    if(maps.size)warnings.push(({standard:'正在使用原始材质。',texture:'正在直接显示基础色贴图，不受光照和底色影响。',basic:'基础色模式不显示贴图。',wire:'线框模式不显示贴图。'})[mode]);
    return info+warnings.join('');
  }
  function verify(start=started){
    draw();
    const gl=gpu.getContext(),pixels=new Uint8Array(canvas.width*canvas.height*4);
    gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    let visiblePixels=0,redPixels=0,greenPixels=0,bluePixels=0;
    for(let i=0;i<pixels.length;i+=4){
      const [r,g,b]=pixels.subarray(i,i+3);
      if(Math.abs(r-9)>2||Math.abs(g-14)>2||Math.abs(b-22)>2)visiblePixels++;
      if(r>90&&r>g*1.35&&r>b*1.35)redPixels++;
      if(g>90&&g>r*1.35&&g>b*1.35)greenPixels++;
      if(b>90&&b>r*1.35&&b>g*1.35)bluePixels++;
    }
    if(!visiblePixels||gl.isContextLost()||gl.getError()!==gl.NO_ERROR)throw new Error('未检测到可见图元或 WebGL 上下文异常');
    return {status:'success',mode,expectsPrimaryColor,modelVertices:vertices,vertices:mode==='wire'?vertices+meshVertices:vertices,visiblePixels,redPixels,greenPixels,bluePixels,firstFrameMs:performance.now()-start,textureCount:maps.size,materialCount,vertexColorCount,missingUV};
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
