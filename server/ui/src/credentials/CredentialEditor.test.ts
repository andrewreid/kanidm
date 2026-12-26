import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openWithCode } from "@/api/credentials";
import { CredentialEditor } from "./CredentialEditor";

const TOKEN = { token: "synthetic-session" };
const STATUS = {
  spn: "alice@example.com",
  displayname: "Alice",
  ext_cred_portal: "None",
  mfaregstate: "None" as unknown,
  can_commit: true,
  warnings: [],
  dirty: false,
  primary: { type_: "Password" } as unknown,
  primary_state: "Modifiable",
  passkeys: [{ uuid: "1", tag: "Laptop" }],
  passkeys_state: "Modifiable",
  attested_passkeys: [],
  attested_passkeys_state: "DeleteOnly",
  attested_passkeys_allowed_devices: [],
  unixcred: null,
  unixcred_state: "AccessDeny",
  sshkeys: {},
  sshkeys_state: "AccessDeny",
};
const DIRTY = { ...STATUS, dirty: true };

type Answer = () => Promise<Response>;
const answer =
  (body: unknown, status = 200): Answer =>
  async () =>
    Response.json(body, { status, headers: { "X-KANIDM-OPID": "synthetic" } });
const unreachable: Answer = async () => {
  throw new TypeError("Failed to fetch");
};

/** Answers in order. Every request that has none succeeds without a value. */
let answers: Answer[] = [];
let requests: { action: string; change: unknown }[] = [];
const actions = () => requests.map(({ action }) => action);

function createEditor() {
  answers = [answer([TOKEN, STATUS]), ...answers];
  return new CredentialEditor(() => openWithCode("synthetic-code"));
}
async function openEditor(...next: Answer[]) {
  answers = next;
  const editor = createEditor();
  await editor.start();
  requests = [];
  return editor;
}

beforeEach(() => {
  requests = [];
  answers = [];
  vi.stubGlobal("fetch", async (path: string, { body }: { body: string }) => {
    const sent: unknown = JSON.parse(body);
    const action = path.split("/").at(-1) ?? "";
    requests.push({ action, change: action === "_update" && Array.isArray(sent) ? sent[0] : null });
    return (answers.shift() ?? answer(null))();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("CredentialEditor", () => {
  it("prepares changes in order, one at a time", async () => {
    const first = Promise.withResolvers<Response>();
    const editor = await openEditor(async () => first.promise, answer(DIRTY));
    const changes = [editor.apply({ password: "a" }), editor.apply({ passkeyremove: "1" })];
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    first.resolve(await answer(DIRTY)());
    await Promise.all(changes);
    expect(requests.map(({ change }) => change)).toEqual([
      { password: "a" },
      { passkeyremove: "1" },
    ]);
    expect(editor.getState()).toMatchObject({
      name: "open",
      changes: [{ kind: "passwordChanged", count: 1 }],
    });
  });

  it("forgets what is being added before another change", async () => {
    const adding = { ...STATUS, mfaregstate: "TotpTryAgain" };
    const editor = await openEditor(answer(adding), answer(STATUS), answer(DIRTY));
    await editor.prepare("totpgenerate");
    await editor.prepare("primaryremove");
    expect(requests.map(({ change }) => change)).toEqual([
      "totpgenerate",
      "cancelmfareg",
      "primaryremove",
    ]);
  });

  it("throws what the server refused, and stays open", async () => {
    const editor = await openEditor(answer({ passwordquality: ["badlisted"] }, 400));
    await expect(editor.prepare({ password: "a" })).rejects.toMatchObject({
      code: "passwordquality",
    });
    expect(editor.getState().name).toBe("open");
  });

  it("ends once the server doesn't know the session any more", async () => {
    const editor = await openEditor(answer("invalidstate", 500), answer("invalidstate", 500));
    expect(await editor.prepare("primaryremove")).toBeNull();
    expect(actions()).toEqual(["_update", "_status"]);
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("ends if the link was opened again", async () => {
    const editor = await openEditor(answer("cu0005intenttokenconflict", 409));
    await editor.save();
    expect(editor.getState()).toEqual({ name: "ended", reason: "linkTaken" });
  });

  it("does not say that nothing was saved if that is unknown", async () => {
    const editor = await openEditor(
      unreachable,
      answer("invalidstate", 500),
      answer("invalidstate", 500),
    );
    await editor.save();
    expect(editor.getState()).toMatchObject({ name: "open", isSaving: false });
    await editor.save();
    expect(editor.getState()).toEqual({ name: "ended", reason: "unconfirmed" });
  });

  it("checks after 15 minutes whether the session has ended", async () => {
    vi.useFakeTimers();
    const editor = await openEditor(
      answer(STATUS),
      answer("invalidstate", 500),
      answer("invalidstate", 500),
    );
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests).toEqual([]);
    // The clock here can be ahead.
    await vi.advanceTimersByTimeAsync(1000);
    expect(editor.getState().name).toBe("open");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("cancels the session when the user leaves", async () => {
    const editor = await openEditor();
    editor.stop();
    expect(actions()).toEqual(["_cancel"]);
    expect(editor.getState().name).toBe("idle");
  });

  it("cancels a session that opens after the user has left", async () => {
    const editor = createEditor();
    const started = editor.start();
    editor.stop();
    await started;
    expect(actions()).toEqual(["_exchange_intent", "_cancel"]);
    expect(editor.getState().name).toBe("idle");
  });

  it("does not cancel what the user has decided to save", async () => {
    const editor = await openEditor();
    const saved = editor.save();
    editor.stop();
    await saved;
    expect(actions()).not.toContain("_cancel");
  });

  it("ends the session by saving", async () => {
    const editor = await openEditor();
    await editor.save();
    editor.stop();
    expect(actions()).toEqual(["_commit"]);
  });
});
