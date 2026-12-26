import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addCustomField,
  changeCustomField,
  isGone,
  isNameTaken,
  listCustomFields,
  type NewField,
} from "./customFields";
import { InvalidResponseError } from "./request";

const { signal } = new AbortController();
const GROUP = "11111111-2222-4333-8444-555555555555";

function answerWith(body: unknown, status = 200) {
  const fetch = vi.fn<
    (path: string, options: { method: string; body?: string }) => Promise<Response>
  >(async () => Response.json(body, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
const errorOf = (promise: Promise<unknown>) => promise.catch((error: unknown) => error);

afterEach(() => vi.unstubAllGlobals());

const field = {
  name: "ext_job_title",
  uuid: "66666666-2222-4333-8444-555555555555",
  label: "Job title",
  access: {
    group: { uuid: GROUP, value: "people_team@example.com" },
    own: "shown",
    others: ["example_person_job_title"],
  },
};
const publication = {
  state: "ready",
  publisher: "idm.example.com",
  firstLabel: false,
  canPublish: true,
  canGrant: true,
};

describe("listCustomFields", () => {
  it("returns the fields and what the user can do", async () => {
    const answer = { fields: [field], publication };
    const fetch = answerWith(answer);
    expect(await listCustomFields(signal)).toEqual(answer);
    expect(fetch.mock.calls[0]).toMatchObject(["/scim/v1/PersonField", { method: "GET" }]);
  });

  it("has less for somebody who can only read the fields", async () => {
    const answer = { fields: [{ ...field, label: null, access: null }], publication: null };
    answerWith(answer);
    expect(await listCustomFields(signal)).toEqual(answer);
  });

  it.each([
    { fields: [{ ...field, name: "displayname" }], publication },
    { fields: [{ ...field, access: { ...field.access, own: "public" } }], publication },
    { fields: [field], publication: { ...publication, state: "unknown" } },
    { fields: [field] },
  ])("does not take something else for it", async (answer) => {
    answerWith(answer);
    await expect(listCustomFields(signal)).rejects.toThrow(InvalidResponseError);
  });
});

const newField: NewField = {
  name: "ext_job_title",
  label: "Job title",
  access: { group: GROUP, own: "hidden" },
};

it("adds and changes a field", async () => {
  const fetch = answerWith(null);
  await addCustomField(newField);
  await changeCustomField("ext_job_title", { label: "Role" });
  await changeCustomField("ext_a/b", { access: { group: null, own: "shown" } });
  const sent = fetch.mock.calls.map(([path, { method, body = "" }]) => [
    method,
    path,
    JSON.parse(body),
  ]);
  expect(sent).toEqual([
    ["POST", "/scim/v1/PersonField", newField],
    ["PATCH", "/scim/v1/PersonField/ext_job_title", { label: "Role" }],
    ["PATCH", "/scim/v1/PersonField/ext_a%2Fb", { access: { group: null, own: "shown" } }],
  ]);
});

it.each([
  [{ attributeuniqueness: ["domain_schema_manifest"] }, 409, true, false],
  [{ attributeuniqueness: ["name"] }, 409, false, false],
  ["nomatchingentries", 404, false, true],
  ["accessdenied", 403, false, false],
])("recognises the error %j", async (body, status, taken, gone) => {
  answerWith(body, status);
  const error = await errorOf(addCustomField(newField));
  expect([isNameTaken(error), isGone(error)]).toEqual([taken, gone]);
});
