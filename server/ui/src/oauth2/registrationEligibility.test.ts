import { afterEach, expect, it, vi } from "vitest";
import { resolveEligible } from "./registrationEligibility";

const PERSON = "aaaaaaaa-0000-0000-0000-000000000001";
const GROUP = "aaaaaaaa-0000-0000-0000-000000000002";
const signal = new AbortController().signal;
const access = { delete: false, search: "Grant", modifyPresent: "Deny", modifyRemove: "Deny" };

function show(id: string, classes: string[]) {
  return { id, class: classes, extAccessCheck: access };
}

function listResponses(person: unknown[], group: unknown[]) {
  const fetch = vi.fn<(path: string) => Promise<Response>>(async (path) => {
    const url = new URL(path, "https://kanidm.example");
    const resources = url.pathname === "/scim/v1/Person" ? person : group;
    return Response.json({ totalResults: resources.length, resources });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

it("resolves an exact SPN via typed directory endpoints, including dynamic groups", async () => {
  const fetch = listResponses([], [show(GROUP, ["group", "dyngroup"])]);
  await expect(resolveEligible("team@example.com", signal)).resolves.toBe(GROUP);
  expect(
    fetch.mock.calls.map(([path]) => {
      const url = new URL(path, "https://kanidm.example");
      return [url.pathname, url.searchParams.get("filter")];
    }),
  ).toEqual([
    ["/scim/v1/Person", '(name eq "team@example.com" or spn eq "team@example.com")'],
    ["/scim/v1/Group", '(name eq "team@example.com" or spn eq "team@example.com")'],
  ]);
});

it("resolves a UUID without a visible name", async () => {
  const fetch = listResponses([show(PERSON, [])], []);
  await expect(resolveEligible(PERSON.toUpperCase(), signal)).resolves.toBe(PERSON);
  const path = fetch.mock.calls[0]?.[0];
  expect(new URL(path ?? "", "https://kanidm.example").searchParams.get("filter")).toBe(
    `uuid eq "${PERSON}"`,
  );
});

it("refuses an ambiguous name instead of selecting the first entry", async () => {
  listResponses([show(PERSON, ["person"])], [show(GROUP, ["group"])]);
  await expect(resolveEligible("team", signal)).rejects.toMatchObject({ reason: "ambiguous" });
});

it("refuses a name with no visible eligible entry", async () => {
  listResponses([], []);
  await expect(resolveEligible("unknown", signal)).rejects.toMatchObject({ reason: "missing" });
});

it("refuses a lookup with an incomplete answer even when the other endpoint matched", async () => {
  vi.stubGlobal("fetch", async (path: string) =>
    path.startsWith("/scim/v1/Person?")
      ? Response.json({ totalResults: 1, resources: [show(PERSON, ["person"])] })
      : Response.json({ totalResults: 1, resources: [] }),
  );
  await expect(resolveEligible("team", signal)).rejects.toMatchObject({ reason: "unavailable" });
});

it("preserves authentication failures for the shared session handler", async () => {
  vi.stubGlobal("fetch", async () => Response.json(null, { status: 401 }));
  await expect(resolveEligible("team", signal)).rejects.toMatchObject({ status: 401 });
});
