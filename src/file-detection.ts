import { fileTypeFromBuffer } from 'file-type';
import type { Detection, InputFile } from './contracts.ts';

export function asInputFile(name:string,mimeType:string,bytes:Buffer){return {name,mimeType,size:bytes.length,bytes:bytes.toString('base64')};}
// 探测只解码前 64 KiB，原始字节是唯一持久化来源。
function sample(f:InputFile){return (f.bytes!==undefined?Buffer.from(f.bytes.slice(0,87384),'base64'):Buffer.from(f.text??'')).subarray(0,65536);}
function encoding(b:Buffer){return b[0]===255&&b[1]===254?'utf-16le':b[0]===254&&b[1]===255?'utf-16be':'utf-8';}
export function textFrom(f:InputFile){
  if(f.bytes===undefined)return f.text??'';
  const b=Buffer.from(f.bytes,'base64');return new TextDecoder(encoding(b),{fatal:true}).decode(b);
}
export function matchesTable(text:string,sep:string){
  if(!/^[\t,;|~^:@#%$!&*+=?/]$/.test(sep))return false;
  const lines=text.split(/\r?\n/,9).filter(Boolean), fields=lines[0]?.split(sep)??[];
  return lines.length>=2&&fields.length>=2&&fields.length<=256&&fields.every(h=>h.trim())&&fields.some(h=>/\p{L}/u.test(h)&&!Number.isFinite(Number(h)))&&lines.slice(1,8).every(l=>l.split(sep).length===fields.length);
}
const signatures: [string,string][]=[['676c5446','glb'],['504b0304','zip'],['504b0506','zip'],['89504e470d0a1a0a','png'],['7f454c46','elf'],['255044462d','pdf'],['ffd8ff','jpg']];
export function inspectFile(file:InputFile):Detection{
  const head=sample(file),ext=file.name.match(/\.([^.\\/]+)$/)?.[1].toLowerCase(),mime=file.mimeType?.toLowerCase();
  const prefix=head.subarray(0,8).toString('hex'),size=file.size??Buffer.byteLength(file.text??'');
  let format=signatures.find(([magic])=>prefix.startsWith(magic))?.[1]??'unknown';
  let text='',issue:string|undefined,delimiter:string|undefined,encrypted=false;
  if(format==='unknown'||/\.las$/i.test(file.name)){
    try{text=new TextDecoder(encoding(head),{fatal:true}).decode(head,{stream:size>head.length});}catch{/* 非 Unicode 内容继续签名分析 */}
  }
  const lasCandidate=/\.las$/i.test(file.name)||head.toString('utf8').replace(/^\uFEFF/,'').trimStart().startsWith('~Version');
  const binary=lasCandidate?false:!text||/[\x00-\x08\x0b\x0e-\x1f]/.test(text);
  const evidence=[`扩展名：${ext||'无'}，MIME：${mime||'未提供'}`,binary?'二进制或编码未知':`文本编码：${encoding(head)}`];
  if(!head.length)issue='空文件，没有可分析的内容';
  if(format!=='unknown')evidence.unshift(`${format.toUpperCase()} 文件头签名`);
  if(format==='png'&&(head.length<33||head.toString('latin1',12,16)!=='IHDR'))issue='PNG 头部损坏或截断';
  if(format==='zip'){
    // 仅遍历有界条目头，不解压容器内容。
    for(let i=0,pos=0;i<32&&pos+4<=head.length&&head.readUInt32LE(pos)===0x04034b50;i++){
      if(head[pos+6]&1)encrypted=true;
      if(pos+30>head.length){if(size===head.length)issue='ZIP 条目头损坏或截断';break;}
      const start=pos+30,end=start+head.readUInt16LE(pos+26),name=head.toString('utf8',start,Math.min(end,start+128));
      if(i<6)evidence.push(`ZIP 条目：${name}`);
      if(name==='word/document.xml')format='docx';else if(name==='xl/workbook.xml')format='xlsx';else if(name==='ppt/presentation.xml')format='pptx';
      if(head[pos+6]&8)break;
      pos=end+head.readUInt16LE(pos+28)+head.readUInt32LE(pos+18);
      if(pos>size)issue='ZIP 数据截断';
    }
    if(encrypted)issue='ZIP 包含加密条目，请提供已解密副本';
  }
  if(!binary){
    const value=text.trimStart(), lines=value.trim().split(/\r?\n/,12).filter(l=>l.trim()&&!l.startsWith('#'));
    if(/^~\s*VERSION\b/im.test(value)&&/^~\s*CURVE\b/im.test(value)&&/^~\s*ASCII\b/im.test(value)){format='las';evidence.push('识别到 LAS VERSION、CURVE 与 ASCII 段');}
    else if(/^[{\[]/.test(value)){
      format='json';
      if(size<=head.length){try{if(JSON.parse(value)?.asset?.version==='2.0')format='gltf';}catch{format='unknown';evidence.push('类似 JSON，结构不完整或损坏');}}
      else if(/"asset"\s*:\s*\{[^}]*"version"\s*:\s*"2\.0"/.test(value))format='gltf';
    }else if(/^ISO-10303-21;/.test(value))format=value.includes('FILE_SCHEMA')&&value.includes('IFC')?'ifc':'step';
    else if(/^ply\r?\n/.test(value))format='ply';
    else {
      // 不将无表头数值记录（包括科学计数法）当作 CSV 字段名。
      const numericFirst=lines[0]?.trim().split(/[,;|，；\s]+/).every(v=>v!==''&&Number.isFinite(Number(v)));
      if(!numericFirst){
        delimiter=[',','\t',';','|'].find(s=>matchesTable(text,s));
        if(!delimiter&&(ext==='csv'||mime==='text/csv')&&lines[0]?.includes(','))delimiter=',';
      }
      if(delimiter){format='csv';evidence.push(`分隔符 ${JSON.stringify(delimiter)}`);}
    }
    if(format!=='unknown')evidence.push(`结构匹配 ${format}，待完整解析校验`);
  }
  if(ext&&format!=='unknown'&&ext!==format&&!(ext==='tsv'&&delimiter==='\t'))evidence.push('扩展名与内容特征冲突，以内容为主');
  if(mime&&!['application/octet-stream','text/plain'].includes(mime)&&format!=='unknown'&&!mime.includes(format))evidence.push('MIME 与识别类型可能不一致');
  const preview=binary?`十六进制预览: ${head.subarray(0,64).toString('hex').match(/../g)?.join(' ')||'(空文件)'}`:(/\.las$/i.test(file.name)?textFrom(file):text).slice(0,4096);
  const category=['ifc','step','las'].includes(format)?'industry-specific':['gltf','glb','ply','png','jpg'].includes(format)?'common-render':'unknown';
  return {format,category,confidence:format==='unknown'?.2:binary?.96:.8,evidence,preview,encrypted,binary,issue,delimiter};
}
export async function refine(file:InputFile,d:Detection){
  if(d.format!=='unknown'||d.issue)return;
  try{
    const match=await fileTypeFromBuffer(sample(file));
    if(!match)return;
    d.format=match.ext;d.confidence=.9;d.binary=true;d.evidence[1]=`二进制签名匹配 ${match.mime}`;
    if(file.name.includes('.')&&!file.name.toLowerCase().endsWith('.'+match.ext))d.evidence.push('扩展名与签名冲突');
  }catch{d.evidence.push('文件头不完整或结构无法验证');}
}
