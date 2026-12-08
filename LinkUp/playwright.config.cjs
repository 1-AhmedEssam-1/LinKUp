const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: './tests', testMatch: '**/frontend.e2e.cjs', fullyParallel: false, workers: 1,
  timeout: 45000, expect: { timeout: 10000 }, reporter: 'list',
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true,
    screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  outputDir: 'test-results/frontend',
});
