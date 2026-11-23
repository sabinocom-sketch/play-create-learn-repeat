import {defineConfig,devices} from '@playwright/test';
import {join} from 'node:path';

const artifactRoot=join(process.env.TEMP ?? process.cwd(),'ondas-platform-playwright');

export default defineConfig({
  testDir:'./tests/platform',
  outputDir:join(artifactRoot,'results'),
  timeout:240_000,
  fullyParallel:false,
  workers:1,
  reporter:[['list'],['html',{outputFolder:join(artifactRoot,'report'),open:'never'}]],
  use:{
    baseURL:process.env.PLATFORM_BASE_URL ?? 'http://localhost:3100',
    headless:true,
    channel:process.env.PLAYWRIGHT_CHANNEL,
    serviceWorkers:'block',
    trace:'retain-on-failure',
    screenshot:'only-on-failure',
    video:'retain-on-failure',
  },
  projects:[{name:'integrated-desktop',use:{...devices['Desktop Chrome']}}],
});
