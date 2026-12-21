import { LoadingManager, Vector3 } from 'three';

export async function loadModel(file,mode,parse){
  const bytes=await file.arrayBuffer(), manager=new LoadingManager();
  // 单文件预览禁止模型引用站点接口、外部网络或本机路径。
  manager.setURLModifier(url=>{
    if(/^(data:|blob:)/i.test(url))return url;
    throw new Error('模型引用了外部资源，请上传自包含文件');
  });
  const root=await parse(manager,bytes);
  if(!root)throw new Error('未找到模型默认场景');
  root.updateMatrixWorld(true);
  const geometries=[],v=new Vector3();let count=0;
  // 将模型的静态世界空间顶点交给已有的 WebGL 视图，保留相机和拾取交互。
  root.traverseVisible(node=>{
    if(!node.isMesh&&!node.isLine)return;
    const {index,attributes}=node.geometry,attr=attributes.position;
    if(!attr)return;
    const n=index?.count??attr.count,strip=node.isLine&&!node.isLineSegments;
    const wire=node.isMesh&&mode==='wire';
    count+=wire?2*n:strip?2*(n-1):n;
    if(count>500000)throw new Error('模型超过 50 万顶点限制');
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
