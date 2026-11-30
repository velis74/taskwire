import process from 'node:process';

import { defineConfig, devices } from '@playwright/test';

/**
 * The browser suite of the demo, in Chromium and Firefox: `npm run test:e2e`. It starts the demo server and the
 * demo's Vite dev server on their own ports, `E2E_SERVER_PORT` (default 8214) and `E2E_PORT` (default 5214), never on
 * the ports `demo.py` uses.
 */
const clientPort = Number(process.env.E2E_PORT ?? 5214);
const serverPort = Number(process.env.E2E_SERVER_PORT ?? 8214);
const demoPorts = { TASKWIRE_DEMO_PORT: String(serverPort), TASKWIRE_DEMO_CLIENT_PORT: String(clientPort) };

export default defineConfig({
  testDir: 'demo/e2e',
  testMatch: '*.spec.ts',
  workers: 1,
  timeout: 60_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: `http://127.0.0.1:${clientPort}`, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
  ],
  webServer: [
    {
      command: `uv run uvicorn demo.server.main:app --host 127.0.0.1 --port ${serverPort} --log-level warning`,
      url: `http://127.0.0.1:${serverPort}/demo/book`,
      env: demoPorts,
      timeout: 60_000,
    },
    {
      command: 'npm run dev -w demo/client -- --host 127.0.0.1',
      url: `http://127.0.0.1:${clientPort}/`,
      env: demoPorts,
      timeout: 60_000,
    },
  ],
});
