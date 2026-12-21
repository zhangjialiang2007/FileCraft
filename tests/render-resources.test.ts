import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { resourcePlan, downloadResource, resourceFile, archiveResources } from '../src/render-resources.ts';

 test('外部资源 CDN 映射、受限下载、临时验证及归档复用',async()=>{
  const root=await mkdtemp(path.resolve('.resource-test-'));
  const keys=['FILECRAFT_RESOURCE_TMP','FILECRAFT_RESOURCE_ARCHIVE','FILECRAFT_RESOURCE_CDN_MAP'];
  const before=keys.map(key=>process.env[key]);const original=globalThis.fetch;
  process.env.FILECRAFT_RESOURCE_TMP=path.join(root,'tmp');process.env.FILECRAFT_RESOURCE_ARCHIVE=path.join(root,'archive');
  process.env.FILECRAFT_RESOURCE_CDN_MAP=JSON.stringify({'https://unpkg.com/example@1/model.bin':'https://cdn.jsdelivr.net/npm/example@1/model.bin'});
  try{
    assert.match(resourcePlan('https://unpkg.com/example@1/model.bin').cdn,/cdn.jsdelivr.net/);
    assert.throws(()=>resourcePlan('http://127.0.0.1/secret'),/HTTPS/);
    assert.throws(()=>resourcePlan('https://evil.invalid/file'),/HTTPS/);
    let calls=0;
    globalThis.fetch=async()=>{calls++;return new Response(new Uint8Array([1,2,3]));};
    const [a,b]=await Promise.all([downloadResource('https://unpkg.com/example@1/model.bin'),downloadResource('https://unpkg.com/example@1/model.bin')]);
    assert.equal(a.id,b.id);assert.equal(calls,1);
    assert.equal(path.dirname(await resourceFile(a.id)),process.env.FILECRAFT_RESOURCE_TMP);
    await assert.rejects(stat(path.join(root,'archive',a.id)));
    await archiveResources([a.id]);
    assert.deepEqual(await readFile(await resourceFile(a.id)),Buffer.from([1,2,3]));
    assert.equal(path.dirname(await resourceFile(a.id)),process.env.FILECRAFT_RESOURCE_ARCHIVE);
    await downloadResource('https://unpkg.com/example@1/model.bin');assert.equal(calls,1);
    globalThis.fetch=async()=>new Response(null,{status:302,headers:{location:'https://evil.invalid/file'}});
    await assert.rejects(downloadResource('https://unpkg.com/redirect.bin'),/HTTPS/);
    globalThis.fetch=async()=>new Response('x',{headers:{'content-length':String(33*1024*1024)}});
    await assert.rejects(downloadResource('https://unpkg.com/large.bin'),/32 MiB/);
    await assert.rejects(resourceFile('../secret'),/标识/);
  }finally{
    globalThis.fetch=original;keys.forEach((key,i)=>{if(before[i]===undefined)delete process.env[key];else process.env[key]=before[i];});
    await rm(root,{recursive:true,force:true});
  }
});
