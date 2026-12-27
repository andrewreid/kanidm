import { describe, expect, it } from "vitest";
import type { Definition, Publication } from "@/api/customFields";
import type { Entry } from "@/api/entry";
import { NO_CLIENT } from "@/api/oauth2Clients";
import { canAdd, canChangeAccess, canRelabel, changesOf, draftOf, groupOptions } from "./describe";

const [team, other] = [
  "11111111-2222-4333-8444-555555555555",
  "66666666-2222-4333-8444-555555555555",
];
const field: Definition = {
  name: "ext_job_title",
  uuid: "77777777-2222-4333-8444-555555555555",
  label: "Job title",
  access: { group: { uuid: team, value: "people_team@example.com" }, own: "shown", others: [] },
};
const bare: Definition = { ...field, label: null, access: null };
const publication: Publication = {
  state: "ready",
  publisher: "idm.example.com",
  firstLabel: false,
  canPublish: true,
  canGrant: true,
};

describe("what the user can do", () => {
  it.each([
    [{}, true, true, true],
    [{ canGrant: false }, false, true, false],
    [{ canPublish: false }, false, false, true],
    [{ state: "elsewhere" }, false, false, true],
    [{ state: "paused" }, false, false, true],
    [{ state: "unset", publisher: null }, false, false, true],
  ] as const)("with %j", (change, add, relabel, access) => {
    const changed = { ...publication, ...change };
    expect(canAdd({ fields: [field], publication: changed })).toBe(add);
    expect(canRelabel(changed)).toBe(relabel);
    expect(canChangeAccess(changed, field)).toBe(access);
  });

  it("is nothing without the permission to see it", () => {
    expect(canAdd({ fields: [], publication: null })).toBe(false);
    expect(canRelabel(null)).toBe(false);
    expect(canChangeAccess(null, field)).toBe(false);
    expect(canChangeAccess(publication, bare)).toBe(false);
  });

  it("is not to add more than 64 fields", () => {
    const fields = Array.from({ length: 64 }, () => field);
    expect(canAdd({ fields: fields.slice(1), publication })).toBe(true);
    expect(canAdd({ fields, publication })).toBe(false);
  });
});

describe("changesOf", () => {
  const draft = draftOf(field);

  it("is empty without changes", () => {
    expect(changesOf(field, { ...draft, label: " Job title " })).toEqual({});
    expect(changesOf(bare, draftOf(bare))).toEqual({});
  });

  it("never has a label that the user didn't touch", () => {
    // `trim` removes this character, but the server accepts it.
    const odd = { ...field, label: "\uFEFFJob title" };
    expect(changesOf(odd, { ...draftOf(odd), own: "hidden" })).toEqual({
      access: { group: team, own: "hidden" },
    });
  });

  it("only has what changed", () => {
    expect(changesOf(field, { ...draft, label: " Role " })).toEqual({ label: "Role" });
    expect(changesOf(field, { ...draft, group: other })).toEqual({
      access: { group: other, own: "shown" },
    });
    expect(changesOf(field, { ...draft, own: "hidden" })).toEqual({
      access: { group: team, own: "hidden" },
    });
  });

  it("has null for nobody", () => {
    expect(changesOf(field, { ...draft, group: "" })).toEqual({
      access: { group: null, own: "shown" },
    });
  });
});

describe("groupOptions", () => {
  const group = (name: string, classes: string[] = []): Entry => ({
    uuid: name,
    classes: ["group", ...classes],
    texts: { name },
    mail: [],
    managedBy: null,
    members: [],
    groups: [],
    customFields: [],
    client: NO_CLIENT,
    tokens: [],
    canSee: () => true,
    canChange: () => false,
    canSet: () => false,
    canRemove: () => false,
    canDelete: false,
  });
  const groups = [group("idm_admins", ["builtin"]), group("staff"), group("design")];
  const labels = (...args: Parameters<typeof groupOptions>) =>
    groupOptions(...args).map(({ label }) => label);

  it("are by name, with those that came with the server last", () => {
    expect(labels(groups, [])).toEqual(["design", "staff", "idm_admins"]);
    expect(groupOptions(groups, [])[0]).toEqual({ value: "design", label: "design" });
  });

  it("have the groups to keep once, even if the user can't see them", () => {
    expect(labels(groups, [{ uuid: "staff", value: "staff@example.com" }])).toHaveLength(3);
    expect(groupOptions([], [{ uuid: team, value: "people_team@example.com" }])).toEqual([
      { value: team, label: "people_team" },
    ]);
  });
});
