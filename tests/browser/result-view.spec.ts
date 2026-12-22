import { test, expect } from '@playwright/test';

test('结果视图保留原值、空值、单位、坐标和部分成功警告', async ({ page }) => {
  await page.goto('/');
  await page.locator('#results').evaluate(element => { (element as HTMLElement).hidden = false; });
  await page.evaluate(async () => {
    const moduleUrl: string = '/result-view.mjs';
    const { renderResult } = await import(moduleUrl);
    renderResult(document.querySelector('#data-view')!, {
      name: 'measurements.json', format: 'json', status: 'partial',
      parsed: {
        version: 1,
        data: [{ depth: 0, value: null, note: '<img src=x onerror=alert(1)>' }],
        geometries: [], coordinates: { crs: 'EPSG:4326', unit: 'm' },
        warnings: ['第 2 条记录缺少测量值']
      }
    });
  });
  await expect(page.locator('.result-table tbody')).toContainText('0');
  await expect(page.locator('.result-table tbody')).toContainText('null');
  await expect(page.locator('.result-table tbody')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('.result-table img')).toHaveCount(0);
  await expect(page.locator('.result-summary')).toContainText('EPSG:4326');
  await expect(page.locator('.result-summary')).toContainText('m');
  await expect(page.locator('.result-warnings')).toContainText('第 2 条记录缺少测量值');
});

test('同构记录分页，嵌套结果可展开查看', async ({ page }) => {
  await page.goto('/');
  await page.locator('#results').evaluate(element => { (element as HTMLElement).hidden = false; });
  await page.evaluate(async () => {
    const moduleUrl: string = '/result-view.mjs';
    const { renderResult } = await import(moduleUrl);
    renderResult(document.querySelector('#data-view')!, { parsed: { version: 1, data: Array.from({ length: 31 }, (_, id) => ({ id, value: id * 2 })), geometries: [], coordinates: { crs: 'local', unit: 'm' }, warnings: [] } });
  });
  await expect(page.locator('.result-table tbody tr')).toHaveCount(30);
  await page.locator('.result-pages button').nth(1).evaluate(button => (button as HTMLButtonElement).click());
  await expect(page.locator('.result-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.result-table tbody')).toContainText('30');
  await page.evaluate(async () => {
    const moduleUrl: string = '/result-view.mjs';
    const { renderResult } = await import(moduleUrl);
    renderResult(document.querySelector('#data-view')!, { parsed: { version: 1, data: { well: { depth: 12, position: [1, 2, 3] } }, geometries: [], coordinates: { crs: 'local', unit: 'm' }, warnings: [] } });
  });
  await expect(page.locator('.result-tree')).toContainText('well');
  await expect(page.locator('.result-tree')).toContainText('12');
  await expect(page.locator('.result-tree')).toContainText('3');
});

test('文本结果以文本节点安全显示', async ({ page }) => {
  await page.goto('/');
  await page.locator('#results').evaluate(element => { (element as HTMLElement).hidden = false; });
  await page.evaluate(async () => {
    const moduleUrl: string = '/result-view.mjs';
    const { renderResult } = await import(moduleUrl);
    renderResult(document.querySelector('#data-view')!, { parsed: { version: 1, data: '<script>unsafe()</script>', geometries: [], coordinates: { crs: '', unit: '' }, warnings: [] } });
  });
  await expect(page.locator('.result-text')).toHaveText('<script>unsafe()</script>');
  await expect(page.locator('.result-text script')).toHaveCount(0);
});
