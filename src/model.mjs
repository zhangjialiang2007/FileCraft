import { DoubleSide, LoadingManager, Mesh, MeshStandardMaterial, Texture, TextureLoader, Vector3 } from 'three';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';

// 几何加载器已经处理颜色空间，此处保留顶点色及 STL 透明度，不重复转换。
export function geometryModel(geometry){
  if(!geometry.hasAttribute('normal'))geometry.computeVertexNormals();
  const opacity=Number.isFinite(geometry.alpha)?Math.max(0,Math.min(1,geometry.alpha)):1;
  return new Mesh(geometry,new MeshStandardMaterial({side:DoubleSide,vertexColors:geometry.hasAttribute('color'),opacity,transparent:opacity<1}));
}

// FBXLoader 同步创建材质，先记录纹理引用，解析完成后再异步填充图片，不重复解析几何。
async function readFBX(manager,bytes,parse,prepare){
  const loader=new TextureLoader(manager),references=new Map(),missing=new Set(),resourceIds=[];
  loader.load=uri=>{
    const texture=new Texture();
    references.set(texture.source,uri);
    return texture;
  };
  manager.addHandler(/^\./,loader);
  try{
    const root=await parse(manager,bytes),bindings=new Map();
    root.traverse(node=>{
      for(const material of [node.material].flat()){
        if(!material)continue;
        for(const [key,texture] of Object.entries(material)){
          if(!texture?.isTexture||texture.image)continue;
          const uri=references.get(texture.source);
          if(!bindings.has(uri))bindings.set(uri,[]);
          bindings.get(uri).push({material,key,texture});
        }
      }
    });
    let external=0;
    for(const [uri,slots] of bindings){
      try{
        let url=uri,id;
        if(!/^(data:|blob:)/i.test(uri)){
          if(!uri||(/^https:\/\//i.test(uri)&&++external>32))throw Error('贴图地址不可用');
          ({url,id}=await prepare(uri));
        }
        const image=new Image();image.src=url;await image.decode();
        for(const {texture} of slots){texture.image=image;texture.needsUpdate=true;}
        if(id)resourceIds.push(id);
      }catch{
        // 只移除失败的纹理槽，保留原材质颜色、其他贴图及几何。
        for(const {material,key,texture} of slots){material[key]=null;texture.dispose();}
        missing.add(uri);
      }
    }
    root.resourceIds=resourceIds;
    root.fbxTextures={total:bindings.size,missing:missing.size};
    return root;
  }finally{
    for(const uri of references.values())if(/^blob:/i.test(uri))URL.revokeObjectURL(uri);
  }
}

async function readOBJ(manager,bytes,resolveLocal,objects){
  const text=new TextDecoder().decode(bytes),references=[...text.matchAll(/^\s*mtllib\s+(.+)$/gim)].flatMap(match=>match[1].trim().split(/\s+/));
  const loaded=new Promise((resolve,reject)=>{manager.onLoad=resolve;manager.onError=url=>reject(Error(`OBJ 材质资源加载失败：${url}`));});
  loaded.catch(()=>{});
  const loader=new MTLLoader(manager);loader.setMaterialOptions({side:DoubleSide});
  for(const uri of references){
    const materialFile=resolveLocal?.(uri);
    if(!materialFile)throw Error(`OBJ 缺少 MTL 材质库 ${uri}，请一起选择 OBJ、MTL 和纹理文件`);
    const source=await materialFile.text(),base=uri.replaceAll('\\\\','/').split('/').slice(0,-1).join('/');
    const creator=loader.parse(source,base?`${base}/`:'');
    creator.preload();
    manager.setURLModifier(url=>{
      const path=url.replaceAll('\\\\','/');
      if(/^(data:|blob:)/i.test(path))return path;
      const relative=path.startsWith(base?`${base}/`:'')?path.slice(base?base.length+1:0):path;
      const texture=resolveLocal(relative);
      if(!texture)return url;
      const object=URL.createObjectURL(texture);objects.push(object);return object;
    });
    const objLoader=new (await import('three/addons/loaders/OBJLoader.js')).OBJLoader(manager);
    objLoader.setMaterials(creator);
    const root=objLoader.parse(text);
    root.materialLibraries=references;return root;
  }
  return new (await import('three/addons/loaders/OBJLoader.js')).OBJLoader(manager).parse(text);
}

export async function readModel(file,parse,format,resolveLocal){
  const bytes=await file.arrayBuffer(),manager=new LoadingManager(),urls=new Map(),objects=[],resourceIds=[];
  const api=async(endpoint,body)=>{
    const response=await fetch(`/api/model/resources/${endpoint}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await response.json();if(!response.ok)throw Error(data.error||'资源处理失败');return data;
  };
  async function prepare(uri){
      if(!/^https:\/\//i.test(uri)){
        const local=resolveLocal?.(uri);
        if(!local)throw Error(`缺少本地依赖 ${uri}，请一起选择模型和依赖文件，或选择完整文件夹或 ZIP`);
        const url=URL.createObjectURL(local);objects.push(url);return {url};
      }
      const plan=await api('plan',{url:uri});
      let blob,id;
      try{
        const response=await fetch(plan.cdn,{signal:AbortSignal.timeout(8000),credentials:'omit',referrerPolicy:'no-referrer'});
        if(!response.ok)throw Error('CDN 不可用');
        const reader=response.body.getReader(),chunks=[];let size=0;
        try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>32*1024*1024)throw Error('资源超过 32 MiB');chunks.push(value);}}finally{await reader.cancel();}
        if(!size)throw Error('CDN 响应为空');blob=new Blob(chunks,{type:response.headers.get('content-type')||'application/octet-stream'});
      }catch{
        const local=await api('download',{url:uri});
        const response=await fetch(local.url);if(!response.ok)throw Error('本地临时资源读取失败');
        blob=await response.blob();id=local.id;
      }
      const url=URL.createObjectURL(blob);objects.push(url);return {url,id};
  }
  try{
    if(format==='obj'){
      const root=await readOBJ(manager,bytes,resolveLocal,objects);
      if(manager.itemsTotal)await loaded;
      Object.defineProperty(root,'resourceIds',{value:[]});return root;
    }
    if(format==='fbx')return await readFBX(manager,bytes,parse,prepare);
    // glTF/GLB 必须在解析前准备缓冲区，不能按可选贴图降级。
    let json;
    try{
      const view=new DataView(bytes);
      if(bytes.byteLength>=20&&view.getUint32(0,true)===0x46546c67){
        const length=view.getUint32(12,true);json=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,length)));
      }else json=JSON.parse(new TextDecoder().decode(bytes));
    }catch{}
    const references=format==='three-json'?(json?.images||[]).flatMap(image=>Array.isArray(image.url)?image.url:[image.url]):[...(json?.buffers||[]),...(json?.images||[])].map(x=>x.uri);
    const external=[...new Set(references.filter(uri=>typeof uri==='string'&&!/^(data:|blob:)/i.test(uri)))];
    if(external.filter(uri=>/^https:\/\//i.test(uri)).length>32)throw Error('外部资源数量超过 32');
    for(const uri of external){
      const {url,id}=await prepare(uri);urls.set(uri,url);if(id)resourceIds.push(id);
    }
    manager.setURLModifier(url=>{
      if(urls.has(url))return urls.get(url);
      if(/^(data:|blob:)/i.test(url))return url;
      throw Error('模型引用了未准备的外部资源，请提供自包含模型或允许的完整 HTTPS 资源地址');
    });
    const loaded=new Promise((resolve,reject)=>{manager.onLoad=resolve;manager.onError=url=>reject(Error(`资源加载失败：${url}`));});
    // 某些加载器先返回场景再异步加载贴图，等待 LoadingManager 后才能交给首帧验证。
    let started=false;manager.onStart=()=>{started=true;};
    loaded.catch(()=>{});
    const asset=await parse(manager,bytes);
    if(started)await loaded;
    if(format==='three-json')asset.modelImageCount=json?.images?.length||0;
    Object.defineProperty(asset,'resourceIds',{value:resourceIds});
    return asset;
  }finally{for(const url of objects)URL.revokeObjectURL(url);}
}

export async function loadModel(file,mode,parse){
  const root=await readModel(file,parse);
  if(!root)throw new Error('未找到模型默认场景');
  root.updateMatrixWorld(true);
  const geometries=[],v=new Vector3();
  // 将模型的静态世界空间顶点交给已有的 WebGL 视图，保留相机和拾取交互。
  root.traverseVisible(node=>{
    if(!node.isMesh&&!node.isLine)return;
    const {index,attributes}=node.geometry,attr=attributes.position;
    if(!attr)return;
    const n=index?.count??attr.count,strip=node.isLine&&!node.isLineSegments;
    const wire=node.isMesh&&mode==='wire';
    const positions=[];
    for(let i=0;i<n;i++){
      v.fromBufferAttribute(attr,index?index.getX(i):i).applyMatrix4(node.matrixWorld);
      if(!Number.isFinite(v.x+v.y+v.z))throw new Error('模型顶点无效');
      if(strip&&i>1)positions.push(positions.at(-1));
      positions.push(v.toArray());
      // 线框保留每个面的三条边，退化为线的面也能检查。
      if(wire&&i%3===2){
        const c=positions.pop(),b=positions.at(-1),a=positions.at(-2);
        positions.push(b,c,c,a);
      }
    }
    const triangles=node.isMesh&&!wire;
    if(positions.length&&positions.length%(triangles?3:2)===0)geometries.push({mode:triangles?'triangles':'lines',positions,color:mode==='standard'?node.material?.color?.toArray():undefined});
  });
  if(!geometries.length)throw new Error('模型中没有可绘制的网格或线段');
  return {parsed:{geometries}};
}
