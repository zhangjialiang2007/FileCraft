import { chromium } from 'playwright-core';
import type { Dataset } from './contracts.ts';

let busy = false;
export async function validateRendering(source: string, datasets: Dataset[]) {
  if (busy) throw new Error('浏览器验证正在处理其他任务，请稍后重试');
  busy = true;
  try {
    // 仅重试一次浏览器或 WebGL 初始化故障，实际绘制不通过不能绕过。
    return await check(source,datasets).catch(error=>{
      if(!/Target crashed|当前设备不支持 WebGL/.test(error.message))throw error;
      return check(source,datasets);
    });
  } finally { busy=false; }
}
async function check(source:string,datasets:Dataset[]){
  const browser=await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', headless: true, args: ['--renderer-process-limit=2','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  try {
    const page=await browser.newPage({ viewport: { width: 1000, height: 700 }, serviceWorkers:'block' });
    page.setDefaultTimeout(10000);
    // 所有请求均在本地拦截，不允许候选渲染器接触外部资源。
    await page.route('**/*', route => {
      if (route.request().url() === 'http://filecraft.test/renderer.mjs') return route.fulfill({ contentType: 'application/javascript', body: source });
      if (route.request().url() === 'http://filecraft.test/') return route.fulfill({ contentType: 'text/html', body: '<canvas id="scene" style="width:900px;height:600px"></canvas>' });
      return route.abort();
    });
    await page.goto('http://filecraft.test/');
    return await page.evaluate(async datasets => {
      const { createRenderer } = await import('http://filecraft.test/renderer.mjs' as string);
      const renderer = createRenderer(document.getElementById('scene'), datasets);
      try { return renderer.verify(); } finally { renderer.dispose(); }
    }, datasets);
  } finally {
    await browser.close();
  }
}
