import { beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidResponseError, ServerUnreachableError } from "@/api/request";
import { LoginFlow, type LoginOptions, type LoginState } from "./LoginFlow";
import { KeyError, requestKey } from "./webauthn";

vi.mock("./webauthn", { spy: true });

const LOGIN_ID = "11111111-0000-4000-8000-000000000001";
const OTHER_ID = "11111111-0000-4000-8000-000000000002";
const PASSWORD = "correct horse battery staple";
const FORM = { code: "012345", password: PASSWORD };
const CHALLENGE = {
  publicKey: {
    challenge: "AAEC",
    rpId: "example.com",
    timeout: 60_000,
    allowCredentials: [{ type: "public-key", id: "_-7dzA" }],
    userVerification: "required",
    extensions: { uvm: true },
  },
};
const ASSERTION = {
  id: "_-7dzA",
  rawId: "_-7dzA",
  type: "public-key",
  response: { authenticatorData: "AQ", clientDataJSON: "Ag", signature: "Aw", userHandle: null },
};

type Answer = () => Response | Promise<Response>;

let answers: Answer[];
let requests: { path: string; body: { step?: unknown } | string }[];
let confirm: ReturnType<typeof vi.fn<LoginOptions["confirm"]>>;

const respond = (body: unknown, status = 200): Answer =>
  function answer() {
    return Response.json(body, { status, headers: { "X-KANIDM-OPID": "1" } });
  };
const state = (value: unknown, sessionid = LOGIN_ID) => respond({ sessionid, state: value });
const choose = (...methods: string[]) => state({ choose: methods });
const next = (credential: unknown) => state({ continue: [credential] });
const denied = (reason: string) => state({ denied: reason });
const success = state({ success: "" });
const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

/** The bodies of the requests since the last call, without the parts that are always the same. */
function sent() {
  return requests.splice(0).map(({ body }) => (typeof body === "string" ? "reauth" : body.step));
}

const init = { init2: { username: "alice", issue: "cookie", privileged: false } };
const totp = { cred: { totp: 12345 } };
const password = { cred: { password: PASSWORD } };

function create(purpose: LoginOptions["purpose"]) {
  return new LoginFlow({ purpose, returnTo: "/ui/credentials", confirm });
}

/** A flow that has reached the credentials of the only method. */
async function signInWith(method: string, credential: unknown) {
  answers.push(choose(method), next(credential));
  const flow = create("signIn");
  await flow.submitUsername("alice");
  sent();
  return flow;
}

beforeEach(() => {
  answers = [];
  requests = [];
  confirm = vi.fn<LoginOptions["confirm"]>(async () => true);
  vi.stubGlobal("fetch", async (path: string, options: { body: string; signal: AbortSignal }) => {
    requests.push({ path, body: JSON.parse(options.body) });
    const answer = answers.shift();
    if (!answer) {
      throw new Error("Unexpected request");
    }
    const response = await answer();
    options.signal.throwIfAborted();
    return response;
  });
  vi.mocked(requestKey).mockReset().mockResolvedValue(ASSERTION);
});

describe("signing in", () => {
  it("offers the methods that the client supports, with the strongest first", async () => {
    answers = [choose("password", "future", "anonymous", "passwordmfa", "passkey")];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState()).toEqual({
      step: { name: "method", methods: ["passkey", "passwordmfa", "password"] },
      waitingFor: null,
      failure: null,
      hasOtherMethods: false,
    });
    expect(requests).toEqual([
      { path: "/v1/auth?return_to=%2Fui%2Fcredentials", body: { step: init } },
    ]);
  });

  it("uses a password", async () => {
    const flow = await signInWith("password", "password");
    expect(flow.getState().step).toEqual({ name: "form", code: null });
    answers = [success];
    await flow.submitForm({ code: "", password: PASSWORD });
    expect(sent()).toEqual([password]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it.each([
    ["passwordmfa", "totp", totp],
    ["passwordbackupcode", "backupcode", { cred: { backupcode: "012345" } }],
  ])("uses %s, with the code first", async (method, code, credential) => {
    const flow = await signInWith(method, code);
    expect(flow.getState().step).toEqual({ name: "form", code });
    answers = [next("password"), success];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([credential, password]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("uses a passkey", async () => {
    answers = [choose("passkey"), next({ passkey: CHALLENGE }), success];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(vi.mocked(requestKey).mock.calls[0]?.[0]).toEqual({
      challenge: Uint8Array.of(0, 1, 2),
      rpId: "example.com",
      timeout: 60_000,
      allowCredentials: [{ type: "public-key", id: Uint8Array.of(0xff, 0xee, 0xdd, 0xcc) }],
      userVerification: "required",
    });
    expect(sent()).toEqual([init, { begin: "passkey" }, { cred: { passkey: ASSERTION } }]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("uses a security key, and then a password", async () => {
    answers = [
      choose("passwordsecuritykey"),
      next({ securitykey: CHALLENGE }),
      next("password"),
      success,
    ];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState().step).toEqual({ name: "form", code: null });
    await flow.submitForm({ code: "", password: PASSWORD });
    expect(sent().slice(2)).toEqual([{ cred: { securitykey: ASSERTION } }, password]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("goes to an external provider", async () => {
    const location = "https://provider.example/authorise?state=1";
    answers = [choose("oauth2trust"), state({ external: { location } })];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState().step).toEqual({ name: "leaving", location });
  });

  it.each([
    "http://provider.example/",
    "javascript:alert(1)",
    "data:text/html,x",
    "//provider.example/",
    "/ui",
    "",
  ])("does not go to the location %j", async (location) => {
    answers = [choose("oauth2trust"), state({ external: { location } })];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState()).toMatchObject({
      step: { name: "username" },
      failure: { kind: "error" },
    });
  });

  it("can change to another method, which begins another login", async () => {
    answers = [choose("passwordmfa", "passwordbackupcode"), next("totp")];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    await flow.chooseMethod("passwordmfa");
    expect(flow.getState()).toMatchObject({ step: { name: "form" }, hasOtherMethods: true });
    expect(sent()).toEqual([init, { begin: "passwordmfa" }]);

    flow.changeMethod();
    expect(flow.getState().step).toMatchObject({ name: "method" });
    answers = [choose("passwordmfa", "passwordbackupcode"), next("backupcode")];
    await flow.chooseMethod("passwordbackupcode");
    expect(sent()).toEqual([init, { begin: "passwordbackupcode" }]);
    expect(flow.getState().step).toEqual({ name: "form", code: "backupcode" });
  });
});

describe("a denied login", () => {
  it.each([
    ["incorrect password", "password"],
    ["incorrect totp", "totp"],
    ["invalid backup code", "backupcode"],
    ["Account is temporarily locked", "locked"],
    ["password is in badlist", "unsafePassword"],
    ["the credential no longer meets account policy requirements", "policy"],
    ["something new", "other"],
    ["constructor", "other"],
  ])("%j is reported as %s", async (text, reason) => {
    const flow = await signInWith("passwordmfa", "totp");
    answers = [denied(text)];
    await flow.submitForm(FORM);
    // The password was not sent.
    expect(sent()).toEqual([totp]);
    expect(flow.getState()).toEqual({
      step: { name: "form", code: "totp" },
      waitingFor: null,
      failure: { kind: "denied", reason },
      hasOtherMethods: false,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("begins again only when the user tries again", async () => {
    const flow = await signInWith("passwordmfa", "totp");
    answers = [next("password"), denied("incorrect password")];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([totp, password]);
    expect(requests).toEqual([]);

    answers = [choose("passwordmfa"), next("totp"), next("password"), success];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([init, { begin: "passwordmfa" }, totp, password]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("can fail while beginning again, and then succeed", async () => {
    const flow = await signInWith("password", "password");
    answers = [denied("incorrect password")];
    await flow.submitForm(FORM);
    answers = [choose("password"), denied("Account is temporarily locked")];
    await flow.submitForm(FORM);
    expect(flow.getState()).toMatchObject({
      step: { name: "form" },
      failure: { kind: "denied", reason: "locked" },
    });
    answers = [choose("password"), next("password"), success];
    await flow.submitForm(FORM);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("shows the methods if the user's credentials have changed since", async () => {
    const flow = await signInWith("password", "password");
    answers = [denied("incorrect password")];
    await flow.submitForm(FORM);
    sent();
    answers = [choose("passkey", "passwordmfa")];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([init]);
    expect(flow.getState()).toMatchObject({ step: { name: "method" }, waitingFor: null });
  });

  it("returns to the security key if the password after it is wrong", async () => {
    answers = [choose("passwordsecuritykey"), next({ securitykey: CHALLENGE }), next("password")];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    answers = [denied("incorrect password")];
    await flow.submitForm(FORM);
    expect(flow.getState()).toMatchObject({
      step: { name: "key", key: "securitykey" },
      failure: { kind: "denied", reason: "password" },
    });
    answers = [
      choose("passwordsecuritykey"),
      next({ securitykey: CHALLENGE }),
      next("password"),
      success,
    ];
    await flow.submitKey();
    await flow.submitForm(FORM);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it.each([
    [denied("account expired"), { kind: "denied", reason: "expired" }],
    [denied("invalid credential state"), { kind: "denied", reason: "noCredentials" }],
    [respond("nomatchingentries", 404), { kind: "unknownUsername" }],
    [choose("anonymous", "future"), { kind: "noMethod" }],
  ])("stays at the username", async (answer, failure) => {
    answers = [answer];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState()).toMatchObject({ step: { name: "username" }, failure });
  });

  it("does not blame the username for a 404 that is not from Kanidm", async () => {
    answers = [() => new Response("Not found", { status: 404 })];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState().failure).toMatchObject({ kind: "error", error: { status: 404 } });
  });
});

describe("an unexpected answer", () => {
  const cases: [string, Answer][] = [
    ["a token", state({ success: "token" })],
    ["success before the password", success],
    ["another credential", next("backupcode")],
    ["two credentials", state({ continue: ["password", "totp"] })],
    ["no credential", state({ continue: [] })],
    ["an unknown credential", next("future")],
    ["an anonymous login", next("anonymous")],
    ["methods", choose("password")],
    ["an external provider", state({ external: { location: "https://provider.example/" } })],
    ["an unknown state", state({ future: "" })],
    ["two states", state({ success: "", denied: "" })],
    ["nothing", respond(null)],
  ];

  it.each(cases)("is an error if it is %s", async (_, answer) => {
    confirm.mockResolvedValue(false);
    const flow = await signInWith("passwordmfa", "totp");
    answers = [answer];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([totp]);
    const { step, failure } = flow.getState();
    expect(step).toEqual({ name: "form", code: "totp" });
    expect(failure).toEqual({ kind: "error", error: expect.any(InvalidResponseError) });
  });

  it.each([
    ["another method's credential", next("backupcode")],
    ["success", success],
    ["an external provider", state({ external: { location: "https://provider.example/" } })],
    ["a key that is not valid", next({ passkey: { publicKey: { challenge: "!" } } })],
  ])("is an error if choosing a method is answered with %s", async (_, answer) => {
    answers = [choose("passwordmfa"), answer];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    expect(flow.getState()).toEqual({
      step: { name: "username" },
      waitingFor: null,
      failure: { kind: "error", error: expect.any(InvalidResponseError) },
      hasOtherMethods: false,
    });
  });
});

describe("an interrupted login", () => {
  it.each([
    ["is unknown to the server", respond("invalidsessionstate", 500)],
    ["has ended", respond({ invalidauthstate: "session already finalised!" }, 500)],
    ["was replaced in another tab", state({ continue: ["password"] }, OTHER_ID)],
    ["was replaced in another tab and denied", state({ denied: "incorrect totp" }, OTHER_ID)],
  ])("is reported if it %s", async (_, answer) => {
    confirm.mockResolvedValue(false);
    const flow = await signInWith("passwordmfa", "totp");
    answers = [answer];
    await flow.submitForm(FORM);
    // The password is never sent to another login.
    expect(sent()).toEqual([totp]);
    expect(flow.getState()).toMatchObject({
      step: { name: "form", code: "totp" },
      failure: { kind: "interrupted" },
    });
  });
});

describe("the outcome", () => {
  it("is not a success if the session shows no effect", async () => {
    confirm.mockResolvedValue(false);
    const flow = await signInWith("password", "password");
    answers = [success];
    await flow.submitForm(FORM);
    expect(flow.getState()).toMatchObject({
      step: { name: "form" },
      failure: { kind: "noEffect" },
    });
  });

  it("is not a success if the session can't be checked", async () => {
    const error = new ServerUnreachableError("");
    confirm.mockRejectedValue(error);
    const flow = await signInWith("password", "password");
    answers = [success];
    await flow.submitForm(FORM);
    expect(flow.getState()).toMatchObject({
      step: { name: "form" },
      failure: { kind: "error", error },
    });
  });

  it.each([true, false])("comes from the session if the answer was lost: %s", async (isDone) => {
    confirm.mockResolvedValue(isDone);
    const flow = await signInWith("password", "password");
    answers = [lost];
    await flow.submitForm(FORM);
    expect(sent()).toEqual([password]);
    expect(flow.getState()).toMatchObject(
      isDone
        ? { step: { name: "done" }, failure: null }
        : { step: { name: "form" }, failure: { kind: "error" } },
    );
  });
});

it("runs one action at a time", async () => {
  const flow = await signInWith("password", "password");
  const answer = Promise.withResolvers<Response>();
  answers = [() => answer.promise];
  const first = flow.submitForm(FORM);
  expect(flow.getState().waitingFor).toBe("server");
  await flow.submitForm(FORM);
  flow.changeUsername();
  flow.changeMethod();
  answer.resolve(await success());
  await first;
  expect(sent()).toEqual([password]);
  expect(flow.getState().step).toEqual({ name: "done" });
});

it("never holds a password or code", async () => {
  const states: LoginState[] = [];
  const flow = await signInWith("passwordmfa", "totp");
  flow.subscribe(() => states.push(flow.getState()));
  answers = [next("password"), denied("incorrect password")];
  await flow.submitForm({ code: "987654", password: PASSWORD });
  answers = [lost];
  confirm.mockResolvedValue(false);
  await flow.submitForm({ code: "987654", password: PASSWORD });
  expect(states.length).toBeGreaterThan(2);
  const seen = states.flatMap(({ failure }) => {
    const error = failure?.kind === "error" ? failure.error : null;
    const text = error instanceof Error ? [error.stack, String(error.cause)] : [];
    return [JSON.stringify(failure), ...text];
  });
  expect(seen.join()).not.toMatch(/987654|correct horse/);
});

describe("leaving", () => {
  it("ignores a late answer to the username", async () => {
    const answer = Promise.withResolvers<Response>();
    answers = [() => answer.promise];
    const flow = create("signIn");
    const late = flow.submitUsername("alice");
    flow.reset();
    answers.push(choose("password", "passkey"));
    await flow.submitUsername("bob");
    answer.resolve(await denied("account expired")());
    await late;
    expect(flow.getState()).toMatchObject({ step: { name: "method" }, failure: null });
  });

  it("checks the session if a credential was already sent", async () => {
    const flow = await signInWith("password", "password");
    const answer = Promise.withResolvers<Response>();
    answers = [() => answer.promise];
    const late = flow.submitForm(FORM);
    flow.reset();
    expect(confirm).not.toHaveBeenCalled();
    answer.resolve(await success());
    await late;
    expect(confirm).toHaveBeenCalledOnce();
    expect(flow.getState()).toMatchObject({ step: { name: "username" }, waitingFor: null });
  });

  it("does not send a password after leaving", async () => {
    const flow = await signInWith("passwordmfa", "totp");
    const answer = Promise.withResolvers<Response>();
    answers = [() => answer.promise];
    const late = flow.submitForm(FORM);
    flow.reset();
    answer.resolve(await next("password")());
    await late;
    expect(sent()).toEqual([totp]);
  });

  it("stops waiting for a passkey", async () => {
    let aborted: AbortSignal | undefined;
    vi.mocked(requestKey).mockImplementation((_, signal) => {
      aborted = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    });
    answers = [choose("passkey", "password"), next({ passkey: CHALLENGE })];
    const flow = create("signIn");
    await flow.submitUsername("alice");
    const waiting = flow.chooseMethod("passkey");
    await vi.waitFor(() => expect(flow.getState().waitingFor).toBe("key"));
    flow.changeMethod();
    await waiting;
    expect(aborted?.aborted).toBe(true);
    expect(flow.getState()).toMatchObject({
      step: { name: "method" },
      waitingFor: null,
      failure: null,
    });
  });
});

it("keeps the login if the browser returns no passkey", async () => {
  vi.mocked(requestKey).mockRejectedValueOnce(new KeyError("cancelled"));
  answers = [choose("passkey"), next({ passkey: CHALLENGE })];
  const flow = create("signIn");
  await flow.submitUsername("alice");
  expect(flow.getState()).toMatchObject({
    step: { name: "key", key: "passkey" },
    waitingFor: null,
    failure: { kind: "key", failure: "cancelled" },
  });
  sent();
  answers = [success];
  await flow.submitKey();
  expect(sent()).toEqual([{ cred: { passkey: ASSERTION } }]);
  expect(flow.getState().step).toEqual({ name: "done" });
});

describe("unlocking", () => {
  it("asks for the kind of credential that the server chose", async () => {
    answers = [next("totp")];
    const flow = create("unlock");
    await flow.open();
    expect(requests).toEqual([
      { path: "/v1/reauth?return_to=%2Fui%2Fcredentials", body: "cookie" },
    ]);
    expect(flow.getState()).toMatchObject({
      step: { name: "form", code: "totp" },
      hasOtherMethods: false,
    });
    answers = [next("password"), success];
    await flow.submitForm(FORM);
    expect(sent()).toEqual(["reauth", totp, password]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("waits for the user before asking for a passkey", async () => {
    answers = [next({ passkey: CHALLENGE })];
    const flow = create("unlock");
    await flow.open();
    expect(requestKey).not.toHaveBeenCalled();
    answers = [denied("invalid webauthn authentication")];
    await flow.submitKey();
    expect(flow.getState()).toMatchObject({
      step: { name: "key" },
      failure: { kind: "denied", reason: "key" },
    });
    sent();
    answers = [next({ passkey: CHALLENGE }), success];
    await flow.submitKey();
    expect(sent()).toEqual(["reauth", { cred: { passkey: ASSERTION } }]);
    expect(flow.getState().step).toEqual({ name: "done" });
  });

  it("can go to an external provider", async () => {
    const location = "https://provider.example/";
    answers = [state({ external: { location } })];
    const flow = create("unlock");
    await flow.open();
    expect(flow.getState().step).toEqual({ name: "leaving", location });
  });

  it.each([
    [denied("invalid credential message"), { kind: "denied", reason: "credential" }],
    [denied("Credential is temporarily locked"), { kind: "denied", reason: "locked" }],
    [respond("sessionmaynotreauth", 500), { kind: "error" }],
    [choose("password"), { kind: "error" }],
    [success, { kind: "error" }],
  ])("can fail to begin, and be tried again", async (answer, failure) => {
    answers = [answer];
    const flow = create("unlock");
    await flow.open();
    expect(flow.getState()).toMatchObject({ step: { name: "opening" }, failure });
    expect(confirm).not.toHaveBeenCalled();
    answers = [next("password")];
    await flow.open();
    expect(flow.getState()).toMatchObject({ step: { name: "form" }, failure: null });
  });

  it("checks the session if it has ended", async () => {
    answers = [respond("sessionexpired", 401)];
    await create("unlock").open();
    expect(confirm).toHaveBeenCalledOnce();
  });
});
