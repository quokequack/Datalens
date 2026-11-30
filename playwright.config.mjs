import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser",
  outputDir: "./test-results",
  timeout: 30_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:8767",
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
    trace: "retain-on-failure",
  },
  webServer: {
    command: ".env/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8767",
    url: "http://127.0.0.1:8767/health",
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
