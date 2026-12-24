import { test as base, expect } from "@playwright/test";

export { expect };

/** Every test fails if the page breaks the content security policy or contacts another origin. */
export const test = base.extend<{ problems: string[] }>({
  problems: [
    async ({ page, baseURL }, use) => {
      const problems: string[] = [];
      await page.addInitScript(() => {
        document.addEventListener("securitypolicyviolation", (event) => {
          console.error("CSP violation:", event.violatedDirective, event.blockedURI);
        });
      });
      page.on("console", (message) => {
        if (message.text().startsWith("CSP violation:")) {
          problems.push(message.text());
        }
      });
      page.on("pageerror", (error) => problems.push(`Uncaught error: ${error.message}`));
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.protocol !== "data:" && url.origin !== baseURL) {
          problems.push(`Request to another origin: ${url.origin}`);
        }
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});

/** Return to a page that was in the background. */
export function returnToPage() {
  window.dispatchEvent(new Event("visibilitychange"));
}
