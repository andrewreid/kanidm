import { afterEach, describe, expect, it, vi } from "vitest";
import { conflictsOf, getProfile, saveProfile } from "./profile";
import { InvalidResponseError } from "./request";

const { signal } = new AbortController();
const PERSON = {
  id: "11111111-2222-4333-8444-555555555555",
  name: "alice",
  displayname: "Alice",
  mail: [
    { value: "alice@example.org", primary: false },
    { value: "alice@example.com", primary: true },
  ],
  ext_team: "A",
};

function answerWith(body: unknown, status = 200) {
  const fetch = vi.fn<(path: string, options: { body?: string }) => Promise<Response>>(async () =>
    Response.json(body, { status }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const withAccess = (modifyPresent: unknown, modifyRemove: unknown, search: unknown = "Grant") => ({
  ...PERSON,
  extAccessCheck: { ident: PERSON.id, delete: false, search, modifyPresent, modifyRemove },
});

afterEach(() => vi.unstubAllGlobals());

describe("getProfile", () => {
  it("has the primary address first, and the custom fields", async () => {
    answerWith(
      withAccess(
        { Allow: ["name", "ext_floor", "mail", "ext_hidden"] },
        { Allow: ["name", "ext_floor", "ext_hidden"] },
        { Allow: ["name", "ext_floor", "ext_desk", "ext_team"] },
      ),
    );
    const { values, canChange, customFields } = await getProfile(PERSON.id, signal);
    expect(values.mail.map(({ value }) => value)).toEqual([
      "alice@example.com",
      "alice@example.org",
    ]);
    expect(values.custom).toEqual({ ext_team: "A" });
    expect(customFields).toEqual(["ext_desk", "ext_floor", "ext_team"]);
    // Changing a value needs both, and to see what it replaces.
    expect(["name", "mail", "ext_floor", "ext_team", "ext_hidden"].filter(canChange)).toEqual([
      "name",
      "ext_floor",
    ]);
  });

  it.each([
    ["Grant", true],
    ["Deny", false],
  ])("can have access to everything or nothing (%s)", async (access, isAllowed) => {
    answerWith(withAccess(access, access));
    const { canChange } = await getProfile(PERSON.id, signal);
    expect(canChange("name")).toBe(isAllowed);
  });

  it("refuses an answer without the access", async () => {
    answerWith(PERSON);
    await expect(getProfile(PERSON.id, signal)).rejects.toThrow(InvalidResponseError);
  });
});

describe("saveProfile", () => {
  it("only sends the changes", async () => {
    const fetch = answerWith(withAccess("Grant", "Grant"));
    await saveProfile(PERSON.id, { displayname: "Alice B", ext_team: null });
    const [path, { body = "" }] = fetch.mock.calls[0] ?? ["", {}];
    expect(path).toBe("/scim/v1/Entry");
    expect(JSON.parse(body)).toEqual({
      id: PERSON.id,
      extAccessCheck: true,
      displayname: "Alice B",
      ext_team: null,
    });
  });

  it("names the values that somebody else has", async () => {
    answerWith({ error: "Attribute uniqueness error", conflicting_attributes: ["name"] }, 409);
    const error: unknown = await saveProfile(PERSON.id, { name: "bob" }).catch((e: unknown) => e);
    expect(conflictsOf(error)).toEqual(["name"]);
    expect(conflictsOf(new Error("Something else"))).toEqual([]);
  });
});
