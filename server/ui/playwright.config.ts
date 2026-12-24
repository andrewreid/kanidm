import { defineConfig, devices } from "@playwright/test";
import { MOCK_PORT } from "./dev/settings.ts";

/** Tests of the built client with a mock API. */
export default defineConfig({
  testDir: "e2e/mock",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: `http://localhost:${MOCK_PORT}`,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm run build && pnpm run preview --mode mock",
    url: `http://localhost:${MOCK_PORT}/ui/`,
  },
});
