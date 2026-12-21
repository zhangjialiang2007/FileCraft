import { LoadingManager, Vector3, Mesh } from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';

export async function loadModel(file,format){
  const bytes=await file.arrayBuffer(), manager=new LoadingManager();
  // 单文件预览禁止模型引用站点接口、外部网络或本机路径。
  manager.setURLModifier(url=>{
    if(/^(data:|blob:)/i.test(url))return url;
    throw new Error('模型引用了外部资源，请上传自包含文件');
  });
  let root;
  if(format==='obj')root=new OBJLoader(manager).parse(new TextDecoder().decode(bytes));
  else if(format==='fbx')root=new FBXLoader(manager).parse(bytes,'');
  else if(format==='stl')root=new Mesh(new STLLoader(manager).parse(bytes));
  else if(format==='ply')root=new Mesh(new PLYLoader(manager).parse(bytes));
  else root=(await new GLTFLoader(manager).parseAsync(bytes,'')).scene;
  root.updateMatrixWorld(true);
  const geometries=[],v=new Vector3();let count=0;
  // 将模型的静态世界空间顶点交给已有的 WebGL 视图，保留相机和拾取交互。
  root.traverseVisible(node=>{
    if(!node.isMesh&&!node.isLine)return;
    const {index,attributes}=node.geometry,attr=attributes.position;
    if(!attr)return;
    const n=index?.count??attr.count,strip=node.isLine&&!node.isLineSegments;
    count+=strip?2*(n-1):n;
    if(count>500000)throw new Error('模型超过 50 万顶点限制');
    const positions=[];
    for(let i=0;i<n;i++){
      v.fromBufferAttribute(attr,index?index.getX(i):i).applyMatrix4(node.matrixWorld);
      if(!Number.isFinite(v.x+v.y+v.z))throw new Error('模型顶点无效');
      if(strip&&i>1)positions.push(positions.at(-1));
      positions.push(v.toArray());
    }
    if(positions.length&&positions.length%(node.isMesh?3:2)===0)geometries.push({mode:node.isMesh?'triangles':'lines',positions,color:node.material?.color?.getRGB?node.material.color.toArray():undefined});
  });
  if(!geometries.length)throw new Error('模型中没有可绘制的网格或线段');
  return {parsed:{geometries}};
}
