import { defineConfig } from '@playwright/test'
const port = process.env.ADMIN_WEB_TEST_PORT || '5173'
const sqlPort = process.env.TEST_SQL_PORT || '5190'
export default defineConfig({
  testDir: './browser-tests',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1440, height: 1000 },
    trace: 'retain-on-failure',
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    },
  },
  webServer: [{
    command: 'node ../cloudfunctions/scripts/compile.cjs && node ../cloudfunctions/tests/support/web-server.cjs',
    url: `http://127.0.0.1:${sqlPort}`,
    env: { TEST_SQL_PORT: sqlPort, SPORTS_ADMIN_PREVIEW: '1' },
    reuseExistingServer: false,
    timeout: 120000,
  }, {
    command: `npm run dev -- --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    env: { VITE_CLOUD_FUNCTION_BASE_URL: `http://127.0.0.1:${sqlPort}` },
    reuseExistingServer: false,
  }],
})
