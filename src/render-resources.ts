import { mkdir, writeFile, rename, copyFile, unlink, stat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { digest } from './execution.ts';

const defaults=['cdn.jsdelivr.net','unpkg.com'];
const pending=new Map<string,Promise<{id:string;url:string}>>();
const temporary=()=>path.resolve(process.env.FILECRAFT_RESOURCE_TMP||path.join(tmpdir(),'filecraft-render-resources'));
const archive=()=>path.resolve(process.env.FILECRAFT_RESOURCE_ARCHIVE||path.join(process.env.FILECRAFT_DATA||'.filecraft','render-resources'));
function checked(raw:unknown){
  if(typeof raw!=='string'||raw.length>4096)throw Error('资源 URL 无效');
  const url=new URL(raw);
  const hosts=[...defaults,...(process.env.FILECRAFT_RESOURCE_HOSTS||'').split(',').map(x=>x.trim()).filter(Boolean)];
  if(url.protocol!=='https:'||url.port&&url.port!=='443'||url.username||url.password||!hosts.includes(url.hostname))throw Error('外部资源必须使用允许列表中的 HTTPS 主机');
  url.hash='';return url.href;
}
export function resourcePlan(raw:unknown){
  const source=checked(raw);
  const mapping=JSON.parse(process.env.FILECRAFT_RESOURCE_CDN_MAP||'{}') as Record<string,string>;
  // 映射完整 URL，避免将带凭据的查询参数发送到其他 CDN。
  const cdn=mapping[source]||source;
  return {source,cdn:checked(cdn)};
}
function validId(id:string){if(!/^[a-f0-9]{64}$/.test(id))throw Error('资源标识无效');return id;}
export async function resourceFile(id:string){
  validId(id);
  try{await stat(path.join(archive(),id));return path.join(archive(),id);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  const file=path.join(temporary(),id);
  const info=await stat(file);
  if(Date.now()-info.mtimeMs>86400000){await unlink(file);throw Error('临时资源已过期');}
  return file;
}
export async function downloadResource(raw:unknown){
  const {source}=resourcePlan(raw),id=digest(source);
  try{await resourceFile(id);return {id,url:`/api/model/resources/${id}`};}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'&&(error as Error).message!=='临时资源已过期')throw error;}
  const existing=pending.get(id);if(existing)return existing;
  const operation=(async()=>{
    let current=source;
    const signal=AbortSignal.timeout(15000);
    for(let hop=0;hop<=3;hop++){
      checked(current);
      const response=await fetch(current,{redirect:'manual',signal});
      if([301,302,303,307,308].includes(response.status)){
        const location=response.headers.get('location');await response.body?.cancel();
        if(!location||hop===3)throw Error('资源重定向失败');
        current=checked(new URL(location,current).href);continue;
      }
      if(!response.ok){await response.body?.cancel();throw Error(`下载资源失败（${response.status}）`);}
      const limit=32*1024*1024;
      if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel();throw Error('外部资源超过 32 MiB');}
      if(!response.body)throw Error('资源响应为空');
      const chunks:Uint8Array[]=[];let size=0;
      for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('外部资源超过 32 MiB');chunks.push(chunk);}
      if(!size)throw Error('资源响应为空');
      await mkdir(temporary(),{recursive:true});
      const target=path.join(temporary(),id),partial=`${target}.${randomUUID()}.part`;
      try{await writeFile(partial,Buffer.concat(chunks));await rename(partial,target);}finally{await unlink(partial).catch(()=>{});}
      return {id,url:`/api/model/resources/${id}`};
    }
    throw Error('资源下载失败');
  })();
  pending.set(id,operation);try{return await operation;}finally{pending.delete(id);}
}
export async function archiveResources(ids:unknown){
  if(!Array.isArray(ids)||ids.length>32||ids.some(id=>typeof id!=='string'))throw Error('资源清单无效');
  await mkdir(archive(),{recursive:true});
  for(const id of new Set(ids as string[])){
    const source=await resourceFile(id),target=path.join(archive(),validId(id));
    if(source===target)continue;
    // 在归档盘内写中间文件，兼容临时目录和归档目录位于不同磁盘。
    const partial=`${target}.${randomUUID()}.part`;
    try{await copyFile(source,partial);await rename(partial,target);}finally{await unlink(partial).catch(()=>{});}
  }
  return {archived:ids.length};
}
