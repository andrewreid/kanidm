import { afterEach, expect, it, vi } from "vitest";
import { getEntry } from "./entry";
import { InvalidResponseError } from "./request";
import { createToken, revokeToken } from "./serviceAccounts";

const { signal } = new AbortController();
const ID = "11111111-2222-4333-8444-555555555555";

function answerWith(body: unknown) {
  const fetch = vi.fn<
    (path: string, options: { method: string; body?: string }) => Promise<Response>
  >(async () => Response.json(body));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

const session = {
  label: "Backup",
  issuedAt: "2026-01-01T00:00:00Z",
  issuedBy: "00000000-0000-0000-0000-000000000000",
};
const account = (more = {}) => ({
  id: ID,
  extAccessCheck: { delete: false, search: "Grant", modifyPresent: "Deny", modifyRemove: "Deny" },
  ...more,
});

it("has the tokens of a service account", async () => {
  const expires = "2026-04-01T00:00:00Z";
  answerWith(
    account({
      api_token_session: [
        { ...session, id: "a", expires, scope: "read_write" },
        { ...session, id: "b", scope: "read_only" },
      ],
    }),
  );
  const { tokens } = await getEntry("service_account", ID, signal);
  const { label, issuedAt } = session;
  expect(tokens).toEqual([
    { id: "a", label, issuedAt, expires, canWrite: true },
    { id: "b", label, issuedAt, expires: null, canWrite: false },
  ]);

  answerWith(account());
  expect((await getEntry("service_account", ID, signal)).tokens).toEqual([]);
});

it("does not take an unknown scope for one that it knows", async () => {
  answerWith(account({ api_token_session: [{ ...session, id: "a", scope: "synchronise" }] }));
  await expect(getEntry("service_account", ID, signal)).rejects.toThrow(InvalidResponseError);
});

it("creates and revokes a token", async () => {
  const fetch = answerWith("synthetic.token");
  const token = { label: "Backup", canWrite: false, isShort: true };
  expect(await createToken(ID, { ...token, expires: new Date(1_800_000_000_999) })).toBe(
    "synthetic.token",
  );
  await createToken(ID, { ...token, expires: null });
  const bodies = fetch.mock.calls.map(([, { body = "" }]) => JSON.parse(body));
  const body = { label: "Backup", read_write: false, compact: true };
  expect(bodies).toEqual([
    { ...body, expiry: 1_800_000_000 },
    { ...body, expiry: null },
  ]);
  expect(fetch.mock.calls[0]?.[0]).toBe(`/v1/service_account/${ID}/_api_token`);

  const revoke = answerWith(null);
  await revokeToken(ID, "a/b");
  expect(revoke.mock.calls[0]).toMatchObject([
    `/v1/service_account/${ID}/_api_token/a%2Fb`,
    { method: "DELETE" },
  ]);
});

it("does not keep an answer that it can't read, as it can have the token", async () => {
  answerWith({ token: "synthetic.token" });
  const token = { label: "Backup", expires: null, canWrite: false, isShort: false };
  const error = await createToken(ID, token).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ cause: expect.not.stringContaining("synthetic") });
});
