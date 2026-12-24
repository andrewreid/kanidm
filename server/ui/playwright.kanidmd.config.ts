import { defineConfig, devices } from "@playwright/test";
import { CLIENT_ORIGIN } from "./dev/settings.ts";

/** Tests of the built client with a disposable kanidmd. */
export default defineConfig({
  testDir: "e2e/kanidmd",
  fullyParallel: true,
  forbidOnly: !!process.env["CI"],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: CLIENT_ORIGIN,
    // The certificate is self-signed.
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
  },
  // Each starts after the one before it is ready.
  webServer: [
    {
      command: "pnpm run dev:server",
      wait: { stdout: /^Ready/m },
      // This includes building kanidmd.
      timeout: 30 * 60_000,
      gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    },
    {
      command: "pnpm run build && pnpm run preview",
      url: `${CLIENT_ORIGIN}/ui/`,
      ignoreHTTPSErrors: true,
    },
  ],
});
