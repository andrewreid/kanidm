import type { Page, Route } from "@playwright/test";
import { test as base } from "../test.ts";

export { expect, returnToPage } from "../test.ts";

export const OPERATION_ID = "2b7f3d0e-6c1b-4b52-9d0b-0c5a3f1f9a11";

export const ALICE = {
  state: "authenticated",
  uuid: "11111111-2222-4333-8444-555555555555",
  spn: "alice@example.com",
  display_name: "Alice",
  ui_hints: ["credentialupdate"],
  expires_at: "2100-01-01T12:00:00Z",
  privilege: { state: "reauth_required" },
};

export const SITE = {
  display_name: "Example",
  has_image: false,
  signup_enabled: false,
  recovery_enabled: false,
};

const IMAGE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#0a7" /></svg>';

type Handler = (route: Route) => Promise<void>;

export function json(body: unknown, status = 200): Handler {
  return (route) =>
    route.fulfill({ status, json: body, headers: { "X-KANIDM-OPID": OPERATION_ID } });
}

export const unreachable: Handler = (route) => route.abort("connectionrefused");

/** The parts of the HTTP API that the client uses. Assign to a member to change its behaviour. */
export class MockApi {
  session = json(ALICE);
  site = json(SITE);
  logout: Handler = async (route) => {
    this.session = json({ state: "anonymous" });
    await json(null)(route);
  };

  async start(page: Page) {
    await page.route("/v1/**", async (route, request) => {
      switch (`${request.method()} ${new URL(request.url()).pathname}`) {
        case "GET /v1/session":
          return this.session(route);
        case "GET /v1/site":
          return this.site(route);
        case "GET /v1/site/image":
          return route.fulfill({ contentType: "image/svg+xml", body: IMAGE });
        case "POST /v1/logout":
          return this.logout(route);
        default:
          throw new Error(`Unexpected request to ${request.url()}`);
      }
    });
  }
}

export const test = base.extend<{ api: MockApi }>({
  api: [
    async ({ page }, use) => {
      const api = new MockApi();
      await api.start(page);
      await use(api);
    },
    { auto: true },
  ],
});
