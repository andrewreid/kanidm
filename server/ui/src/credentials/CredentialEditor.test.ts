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
  primary: { uuid: "a", type_: "Password" } as unknown,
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
const WITH_CODES = {
  ...DIRTY,
  primary: { uuid: "b", type_: { PasswordMfa: [["Phone"], [], 8] } },
};

type Answer = () => Promise<Response>;
const answer =
  (body: unknown, status = 200): Answer =>
  async () =>
    Response.json(body, { status, headers: { "X-KANIDM-OPID": "synthetic" } });
const unreachable: Answer = async () => {
  throw new TypeError("Failed to fetch");
};

const LOST = "The server did not answer";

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
    vi.useFakeTimers();
    const unknown = answer("invalidstate", 409);
    const editor = await openEditor(unknown, unknown, unknown);
    const prepared = editor.prepare("primaryremove");
    await vi.runAllTimersAsync();
    expect(await prepared).toBeNull();
    expect(actions()).toEqual(["_update", "_status", "_status"]);
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("ends if the link was opened again", async () => {
    const editor = await openEditor(answer("cu0005intenttokenconflict", 409));
    await editor.save();
    expect(editor.getState()).toEqual({ name: "ended", reason: "linkTaken" });
  });

  it("does not say that nothing was saved if that is unknown", async () => {
    vi.useFakeTimers();
    const unknown = answer("invalidstate", 409);
    const editor = await openEditor(unreachable, unknown, unknown, unknown);
    await editor.save();
    expect(editor.getState()).toMatchObject({ name: "open", isSaving: false });
    const saved = editor.save();
    await vi.runAllTimersAsync();
    await saved;
    expect(editor.getState()).toEqual({ name: "ended", reason: "unconfirmed" });
  });

  it("checks after 15 minutes whether the session has ended", async () => {
    vi.useFakeTimers();
    const editor = await openEditor(answer(STATUS), answer("sessionexpired", 401));
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(requests).toEqual([]);
    // The clock here can be ahead.
    await vi.advanceTimersByTimeAsync(1000);
    expect(editor.getState().name).toBe("open");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("ends when the server says that the time is over", async () => {
    const editor = await openEditor(answer("sessionexpired", 401), unreachable);
    await editor.save();
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("ends if the credentials were changed elsewhere", async () => {
    const editor = await openEditor(answer("cu0011credentialschanged", 409));
    await editor.save();
    expect(editor.getState()).toEqual({ name: "ended", reason: "changedElsewhere" });
  });

  it("does not save while a change is in progress", async () => {
    const change = Promise.withResolvers<Response>();
    const editor = await openEditor(async () => change.promise);
    const applied = editor.apply({ passkeyremove: "1" });
    expect(editor.getState()).toMatchObject({ isPreparing: true });
    await editor.save();
    change.resolve(await answer(DIRTY)());
    await applied;
    expect(actions()).toEqual(["_update"]);
    expect(editor.getState()).toMatchObject({ isPreparing: false, isSaving: false });
  });

  it("shows a change whose answer was lost before it is saved", async () => {
    const removed = { ...DIRTY, passkeys: [] };
    const editor = await openEditor(unreachable, answer(removed));
    await editor.apply({ passkeyremove: "1" });
    expect(editor.getState()).toMatchObject({ changes: [] });
    await editor.save();
    expect(actions()).toEqual(["_update", "_status"]);
    expect(editor.getState()).toMatchObject({
      changes: [{ kind: "passkeysRemoved", count: 1 }],
      hasAnotherChange: true,
      isSaving: false,
      error: null,
    });
    await editor.save();
    expect(editor.getState().name).toBe("saved");
  });

  it("can find out what became of the only change", async () => {
    const removed = { ...DIRTY, passkeys: [] };
    const editor = await openEditor(unreachable, answer(STATUS), unreachable, answer(removed));
    await editor.apply({ passkeyremove: "1" });
    expect(editor.getState()).toMatchObject({ isUnsure: true, hasChanges: true });
    await editor.check();
    expect(editor.getState()).toMatchObject({ isUnsure: false, hasChanges: false, error: null });
    await editor.apply({ passkeyremove: "1" });
    await editor.check();
    expect(editor.getState()).toMatchObject({
      changes: [{ kind: "passkeysRemoved", count: 1 }],
      hasAnotherChange: true,
      isUnsure: false,
    });
    expect(actions()).toEqual(["_update", "_status", "_update", "_status"]);
  });

  it("knows whether a password whose answer was lost was replaced", async () => {
    const replaced = { ...DIRTY, primary: { uuid: "b", type_: "Password" } };
    const editor = await openEditor(unreachable, answer(replaced));
    await expect(editor.prepare({ password: "a" })).rejects.toThrow(LOST);
    await editor.save();
    expect(editor.getState()).toMatchObject({ changes: [{ kind: "passwordChanged", count: 1 }] });

    const other = await openEditor(unreachable, answer(STATUS));
    await expect(other.prepare({ password: "a" })).rejects.toThrow(LOST);
    await other.save();
    expect(actions()).toEqual(["_update", "_status", "_commit"]);
  });

  it("does not save backup codes that the user has not seen", async () => {
    const editor = await openEditor(unreachable, answer(WITH_CODES), answer(WITH_CODES));
    await expect(editor.prepare("backupcodegenerate")).rejects.toThrow(LOST);
    await editor.save();
    expect(editor.getState()).toMatchObject({ hasUnseenCodes: true });
    await editor.save();
    expect(actions()).toEqual(["_update", "_status"]);
    await editor.prepare("backupcodegenerate");
    expect(editor.getState()).toMatchObject({ hasUnseenCodes: false });
    await editor.save();
    expect(editor.getState().name).toBe("saved");
  });

  it("remembers unseen backup codes whatever the server says in between", async () => {
    const busy = answer("invalidstate", 409);
    const editor = await openEditor(unreachable, busy, answer(WITH_CODES), answer(WITH_CODES));
    await expect(editor.prepare("backupcodegenerate")).rejects.toThrow(LOST);
    expect(editor.getState()).toMatchObject({ hasChanges: true });
    await editor.save();
    await editor.save();
    expect(editor.getState()).toMatchObject({ hasUnseenCodes: true });
    expect(actions()).not.toContain("_commit");
  });

  it("shows an authenticator that was added although the user cancelled it", async () => {
    const adding = { ...STATUS, mfaregstate: "TotpTryAgain" };
    const editor = await openEditor(
      answer(adding),
      unreachable,
      answer(WITH_CODES),
      answer(WITH_CODES),
    );
    await editor.prepare("totpgenerate");
    await expect(editor.prepare({ totpverify: [123456, "Phone"] })).rejects.toThrow(LOST);
    editor.cancelRegistration();
    await editor.save();
    expect(editor.getState()).toMatchObject({
      changes: [{ kind: "totpAdded", count: 1 }],
      hasAnotherChange: true,
    });
    expect(actions()).not.toContain("_commit");
  });

  it("waits while the server is busy with the session", async () => {
    vi.useFakeTimers();
    const busy = answer("invalidstate", 409);
    const editor = await openEditor(busy, busy, answer(STATUS), busy, busy, busy);
    const first = editor.apply({ passkeyremove: "1" });
    await vi.advanceTimersByTimeAsync(1000);
    await first;
    expect(editor.getState().name).toBe("open");
    const second = editor.apply({ passkeyremove: "1" });
    await vi.advanceTimersByTimeAsync(1000);
    await second;
    expect(editor.getState()).toEqual({ name: "ended", reason: "timeout" });
  });

  it("does not continue a change for a session that was replaced", async () => {
    const status = Promise.withResolvers<Response>();
    const editor = await openEditor(unreachable, async () => status.promise);
    await editor.apply({ passkeyremove: "1" });
    const late = editor.apply({ passkeyremove: "1" });
    await vi.waitFor(() => expect(actions()).toEqual(["_update", "_status"]));
    answers = [answer(null), answer([TOKEN, STATUS]), unreachable];
    await editor.start();
    await editor.apply("primaryremove");
    status.resolve(await answer(DIRTY)());
    await late;
    expect(actions().filter((action) => action === "_update")).toHaveLength(2);
    expect(editor.getState()).toMatchObject({ error: expect.any(Error) });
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
    expect(actions()).toEqual(["_commit"]);
  });

  it("ends the session by saving", async () => {
    const editor = await openEditor();
    await editor.save();
    editor.stop();
    expect(actions()).toEqual(["_commit"]);
  });
});
