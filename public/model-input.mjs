import {classify} from './classify.mjs';

const maxFiles=2048,maxBytes=512*1024*1024;
function check(count,size){
  if(count>maxFiles||size>maxBytes)throw Error('模型包最多 2048 项，文件总大小及 ZIP 解压后大小限 512 MiB');
}

// 拖放事件结束后不能再读取 DataTransfer，先同步取得所有入口。
export async function dropped(data){
  const roots=Array.from(data.items||[],item=>item.webkitGetAsEntry?.());
  if(!roots.some(item=>item?.isDirectory))return Array.from(data.files,f=>[f.name,f]);
  const files=[];
  async function walk(item){
    if(item.isFile){
      check(files.length+1,0);
      files.push([item.fullPath.slice(1),await new Promise((ok,fail)=>item.file(ok,fail))]);return;
    }
    const reader=item.createReader();
    while(true){
      const batch=await new Promise((ok,fail)=>reader.readEntries(ok,fail));
      if(!batch.length)break;
      for(const child of batch)await walk(child);
    }
  }
  for(const root of roots)if(root)await walk(root);
  return files;
}

async function unzip(file){
  const {ZipReader,BlobReader}=await import('/vendor/zip.mjs');
  const zip=new ZipReader(new BlobReader(file),{useWebWorkers:false,checkSignature:true});
  const files=[];let size=0,count=0;
  try{
    for await(const entry of zip.getEntriesGenerator()){
      check(++count,size);
      if(entry.directory||/(^|\/)(__MACOSX\/|\._)/.test(entry.filename))continue;
      if(entry.encrypted)throw Error('请先解密 ZIP 再选择模型文件夹');
      size+=entry.uncompressedSize;check(count,size);
      // 限制实际解压量，避免只依赖目录声明。
      const chunks=[];let written=0;
      await entry.getData(new WritableStream({write(chunk){
        written+=chunk.byteLength;
        if(written>entry.uncompressedSize)throw Error('ZIP 文件大小超出声明');
        chunks.push(chunk);
      }}));
      if(written!==entry.uncompressedSize)throw Error('ZIP 文件大小不一致');
      files.push([entry.filename,new File(chunks,entry.filename.split('/').pop())]);
    }
    return files;
  }finally{await zip.close();}
}

export async function selection(entries){
  const single=entries.length===1&&!entries[0][0].includes('/');
  const archive=single&&/\.zip$/i.test(entries[0][0]);
  if(single&&!archive)return {models:entries,size:entries[0][1].size};
  check(entries.length,entries.reduce((sum,[,file])=>sum+file.size,0));
  const original=entries;
  if(archive)entries=await unzip(entries[0][1]);
  const files=new Map(),models=[];let size=0;
  for(const [raw,file] of entries){
    const path=raw.replaceAll('\\','/').replace(/^(\.\/)+/,'');
    if(/^(\/|[a-z]:)|(^|\/)\.\.(\/|$)/i.test(path)||files.has(path))throw Error(`路径无效或文件重名：${path}，请保留目录结构`);
    files.set(path,file);size+=file.size;
    if(/\.(gltf|glb|fbx|obj|ply|stl|json)$/i.test(path)&&(await classify(file)).format)models.push([path,file]);
  }
  if(!models.length){
    if(archive)return {models:original,size:original[0][1].size};
    throw Error('未找到支持的模型主文件，普通数据请一次选择一个文件');
  }
  return {models,files,size,flat:!archive&&entries.every(([path])=>!path.includes('/'))};
}

// 文件夹和 ZIP 严格相对主文件寻址。多选丢失目录时只匹配同名文件。
export function localResolver(input,main){
  if(!input.files)return;
  return uri=>{
    const path=decodeURIComponent(uri.split(/[?#]/)[0]).replaceAll('\\','/');
    if(/^(\/|[a-z][\w+.-]*:)/i.test(path))return;
    if(input.flat)return input.files.get(path.split('/').pop());
    const parts=main.split('/').slice(0,-1);
    for(const part of path.split('/')){
      if(!part||part==='.')continue;
      if(part==='..'){if(!parts.length)return;parts.pop();}else parts.push(part);
    }
    return input.files.get(parts.join('/'));
  };
}
