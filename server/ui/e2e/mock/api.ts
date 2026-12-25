import type { Page, Route } from "@playwright/test";
import * as v from "valibot";
import { expect, test as base } from "../test.ts";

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

/** Synthetic credentials that the mock API accepts. */
export const PASSWORD = "correct horse battery staple";
export const CODE = "012345";
export const BACKUP_CODE = "xs2vd-k9m4t";

const LOGIN_ID = "11111111-0000-4000-8000-000000000001";
export const state = (value: unknown, sessionid = LOGIN_ID) => json({ sessionid, state: value });
export const denied = (reason: string) => state({ denied: reason });

const STEP = v.object({
  step: v.union([
    v.strictObject({
      init2: v.strictObject({
        username: v.string(),
        issue: v.literal("cookie"),
        privileged: v.literal(false),
      }),
    }),
    v.strictObject({ begin: v.string() }),
    v.strictObject({ cred: v.record(v.string(), v.unknown()) }),
  ]),
});
const KEY = v.object({ rawId: v.string(), type: v.literal("public-key") });

/** The credentials that each method asks for, in order. */
const CREDENTIALS: Record<string, string[]> = {
  password: ["password"],
  passwordmfa: ["totp", "password"],
  passwordbackupcode: ["backupcode", "password"],
  passwordsecuritykey: ["securitykey", "password"],
  passkey: ["passkey"],
};

const WRONG: Record<string, string> = {
  password: "incorrect password",
  totp: "incorrect totp",
  backupcode: "invalid backup code",
  passkey: "invalid webauthn authentication",
  securitykey: "invalid webauthn authentication",
};

export function unlockedSession() {
  const expires_at = new Date(Date.now() + 600_000).toISOString();
  return { ...ALICE, privilege: { state: "active", expires_at } };
}

/** Logins as kanidmd answers them, for an account called "alice". */
class MockLogin {
  /** The methods of the account. */
  methods = ["passkey", "passwordmfa"];
  /** The method that unlocking asks for. */
  unlockMethod = "passwordmfa";
  /** The key of the account, as base64url. */
  keyId = "AAAA";
  /** The body of every request, in order. */
  readonly requests: unknown[] = [];
  /** The query of every request, in order. */
  readonly queries: string[] = [];
  /** These answer the next requests, before the behaviour below. */
  readonly answers: Handler[] = [];

  #remaining: string[] = [];
  readonly #onSuccess: (isUnlock: boolean) => void;
  #isUnlock = false;

  constructor(onSuccess: (isUnlock: boolean) => void) {
    this.#onSuccess = onSuccess;
  }

  handle: Handler = async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body: unknown = request.postDataJSON();
    this.requests.push(body);
    this.queries.push(url.search);
    const answer = this.answers.shift();
    if (answer) {
      return answer(route);
    }
    if (url.pathname === "/v1/reauth") {
      return this.#reauth()(route);
    }
    return this.#auth(body, url.searchParams.get("sessionid"))(route);
  };

  #reauth(): Handler {
    this.#isUnlock = true;
    this.#remaining = [...(CREDENTIALS[this.unlockMethod] ?? [])];
    return this.#next();
  }

  #auth(body: unknown, id: string | null): Handler {
    const { step } = v.parse(STEP, body);
    if (id !== ("init2" in step ? null : LOGIN_ID)) {
      return json("invalidsessionstate", 500);
    }
    if ("init2" in step) {
      this.#isUnlock = false;
      return step.init2.username === "alice"
        ? state({ choose: this.methods })
        : json("nomatchingentries", 404);
    }
    if ("begin" in step) {
      this.#remaining = [...(CREDENTIALS[step.begin] ?? [])];
      return this.#next();
    }

    const expected = this.#remaining.shift();
    const [[name, value] = []] = Object.entries(step.cred);
    if (!expected || name !== expected) {
      return json("invalidsessionstate", 500);
    }
    const right: Record<string, unknown> = {
      password: PASSWORD,
      totp: Number(CODE),
      backupcode: BACKUP_CODE,
    };
    const isRight = name in right ? value === right[name] : this.#isKey(value);
    if (!isRight) {
      this.#remaining = [];
      return denied(WRONG[name] ?? "");
    }
    return this.#next();
  }

  #isKey(value: unknown): boolean {
    return v.is(KEY, value) && value.rawId === this.keyId;
  }

  #next(): Handler {
    const [name] = this.#remaining;
    if (!name) {
      this.#onSuccess(this.#isUnlock);
      return state({ success: "" });
    }
    if (name !== "passkey" && name !== "securitykey") {
      return state({ continue: [name] });
    }
    const publicKey = {
      challenge: "c3ludGhldGljLWNoYWxsZW5nZQ",
      timeout: 60_000,
      rpId: "localhost",
      allowCredentials: [{ type: "public-key", id: this.keyId }],
      userVerification: "required",
    };
    return state({ continue: [{ [name]: { publicKey } }] });
  }
}

/** The parts of the HTTP API that the client uses. Assign to a member to change its behaviour. */
export class MockApi {
  session = json(ALICE);
  site = json(SITE);
  readonly login = new MockLogin((isUnlock) => {
    this.session = json(isUnlock ? unlockedSession() : ALICE);
  });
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
        case "POST /v1/auth":
        case "POST /v1/reauth":
          // The client must leave this to the cookie.
          expect(await request.headerValue("X-KANIDM-AUTH-SESSION-ID")).toBeNull();
          return this.login.handle(route);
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
