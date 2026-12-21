import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const testData=mkdtempSync(path.join(tmpdir(),'filecraft-browser-'));
const baseURL=process.env.FILECRAFT_TEST_URL||'http://127.0.0.1:3000';
export default defineConfig({ testDir: './tests/browser', workers: 1, use: { baseURL, browserName: 'chromium', channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', launchOptions: { args: ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'] } }, webServer: { command: 'npm start', env: { PORT: new URL(baseURL).port || '80', FILECRAFT_DATA: testData, FILECRAFT_MODEL: '', OPENAI_API_KEY: '' }, url: `${baseURL}/api/health`, reuseExistingServer: !process.env.FILECRAFT_TEST_URL, timeout: 30000 } });
