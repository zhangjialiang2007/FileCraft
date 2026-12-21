// 后缀只能提示冲突，不能代替模型结构证据。无法确认的内容留给通用解析流程。
export async function classify(file){
  const bytes=await file.arrayBuffer(),view=new DataView(bytes),size=bytes.byteLength;
  const decode=(start=0,end=size)=>new TextDecoder().decode(new Uint8Array(bytes,start,end-start));
  const head=decode(0,Math.min(size,65536));
  const result=(format,evidence)=>({format,evidence});
  const unknown=result(null,'未匹配受支持的模型签名和结构，按通用文件继续识别');
  // 仅保留生成代码需要的结构信息，图片、URI、节点名留在浏览器。
  function scene(format,data){
    if(data?.asset?.version!=='2.0'||!['nodes','meshes','scenes'].some(k=>Array.isArray(data[k])&&data[k].length))return unknown;
    const meshes=Array.isArray(data.meshes)?data.meshes.length:0,images=Array.isArray(data.images)?data.images.length:0;
    const features={meshes,images,uv:!!meshes&&data.meshes.some(m=>Array.isArray(m?.primitives)&&m.primitives.some(p=>p?.attributes?.TEXCOORD_0!=null)),
      meshopt:Array.isArray(data.extensionsUsed)&&data.extensionsUsed.includes('EXT_meshopt_compression')};
    return {format,features,evidence:`${format==='glb'?'GLB 头、长度、JSON 块匹配':'glTF JSON'}，资源版本 2.0，${meshes} 个网格，${images} 张图片`};
  }
  if(head.startsWith('glTF')){
    if(size<24||view.getUint32(4,true)!==2||view.getUint32(8,true)!==size||view.getUint32(16,true)!==0x4e4f534a)return unknown;
    const length=view.getUint32(12,true);
    if(length%4||length>size-20)return unknown;
    try{return scene('glb',JSON.parse(decode(20,20+length)));}catch{}
    return unknown;
  }
  if(head.startsWith('Kaydara FBX Binary  \0\x1a\0')&&size>40&&view.getUint32(23,true)>=6000&&view.getUint32(23,true)<9000)return result('fbx','FBX 二进制签名及版本号匹配');
  if(size>=134&&84+50*view.getUint32(80,true)===size)return result('stl','二进制 STL 面数与文件长度一致');
  if(/^ply\r?\nformat (ascii|binary_(little|big)_endian) 1\.0\s/.test(head)&&/^element vertex [1-9]\d*\s/m.test(head)&&/^element face [1-9]\d*\s/m.test(head)&&/^end_header\s/m.test(head))return result('ply','PLY 格式声明、顶点、面及头部结束标记齐全');
  if(head.includes('\0'))return unknown;
  const text=size>65536?decode():head;
  if(/^\s*[\[{]/.test(text)){
    try{
      const data=JSON.parse(text);
      if(data?.asset?.version==='2.0')return scene('gltf',data);
      return result(null,'普通 JSON，未发现 glTF 场景结构');
    }catch{return unknown;}
  }
  if(/^FBXHeaderExtension:\s*\{/m.test(text)&&/FBXVersion:\s*\d{4}/.test(text)&&/^Objects:\s*\{/m.test(text))return result('fbx','FBX 文本头、版本和对象段匹配');
  if(/^\s*solid\b/i.test(text)&&/facet\s+normal\s/i.test(text)&&/outer\s+loop\s+vertex\s/i.test(text)&&/endfacet\s+endsolid\b/i.test(text))return result('stl','ASCII STL 实体和三角面结构匹配');
  if(/^[ \t]*v[ \t]/m.test(text)){
    let vertices=0,maxIndex=0,primitive=false;
    for(const line of text.split('\n')){
      const [op,...args]=line.split('#',1)[0].trim().split(/\s+/);
      if(op==='v'&&args.length>=3&&args.slice(0,3).every(x=>Number.isFinite(Number(x))))vertices++;
      if((op==='f'||op==='l')&&args.length>=(op==='f'?3:2)){
        for(const ref of args){
          if(!/^-?\d+(?:\/-?\d*)?(?:\/-?\d+)?$/.test(ref))return unknown;
          const index=Number(ref.split('/')[0]);if(!index||index < -vertices)return unknown;
          maxIndex=Math.max(maxIndex,index);
        }
        primitive=true;
      }
    }
    if(primitive&&vertices>=2&&maxIndex<=vertices)return result('obj',`OBJ 含 ${vertices} 个顶点及有效面或线索引`);
  }
  return unknown;
}
