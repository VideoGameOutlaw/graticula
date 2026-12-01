import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  outputDir: 'output',
  timeout: 60_000,
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4179', launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
  webServer: { command: 'node tools/serve.mjs', cwd: '..', url: 'http://127.0.0.1:4179/', reuseExistingServer: false },
});
