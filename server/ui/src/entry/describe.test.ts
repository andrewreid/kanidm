import { describe, expect, it } from "vitest";
import type { Entry } from "@/api/entry";
import { NO_CLIENT } from "@/api/oauth2Clients";
import { fromLocalInput, toLocalInput } from "./dates";
import { canResetCredentials, titleOf, validityOf } from "./describe";

const NOW = Date.parse("2030-01-02T12:00:00Z");
const [before, after] = ["2030-01-01T00:00:00Z", "2030-02-01T00:00:00Z"];

function person(texts: Entry["texts"], hidden: string[] = []): Entry {
  return {
    uuid: "11111111-2222-4333-8444-555555555555",
    classes: ["person"],
    texts,
    mail: [],
    managedBy: null,
    members: [],
    groups: [],
    customFields: [],
    client: NO_CLIENT,
    tokens: [],
    canSee: (attribute) => !hidden.includes(attribute),
    canChange: () => false,
    canSet: () => false,
    canRemove: () => false,
    canDelete: false,
  };
}

describe("validityOf", () => {
  it.each([
    [{}, { name: "active" }],
    [{ account_valid_from: before }, { name: "active" }],
    [{ account_expire: before }, { name: "expired" }],
    [{ account_valid_from: before, account_expire: before }, { name: "expired" }],
    [
      { account_valid_from: after, account_expire: after },
      { name: "starts", date: after },
    ],
    [{ account_expire: after }, { name: "ends", date: after }],
  ])("of %j is %j", (texts, validity) => {
    expect(validityOf(person(texts), NOW)).toEqual(validity);
  });

  it("is unknown if the user can't see all of it", () => {
    expect(validityOf(person({ account_valid_from: before }, ["account_expire"]), NOW)).toBeNull();
  });
});

describe("canResetCredentials", () => {
  it.each([
    ["passkeys", [], true],
    ["unix_password", [], false],
    ["unix_password", ["posixaccount"], true],
    ["displayname", ["posixaccount"], false],
  ])("with access to %s of a person with the classes %j is %j", (attribute, classes, expected) => {
    const canChange = (other: string) => other === attribute;
    expect(canResetCredentials({ ...person({}), classes, canChange })).toBe(expected);
  });
});

describe("titleOf", () => {
  it("is the best name that the user can see", () => {
    expect(titleOf(person({ displayname: "Alice", name: "alice" }))).toBe("Alice");
    expect(titleOf(person({ name: "alice" }))).toBe("alice");
    expect(titleOf(person({ spn: "alice@example.com" }))).toBe("alice");
    expect(titleOf(person({}))).toBe("11111111-2222-4333-8444-555555555555");
  });
});

describe("the input for a date", () => {
  it("keeps the minute", () => {
    expect(fromLocalInput(toLocalInput("2030-05-01T10:20:30Z"))).toBe("2030-05-01T10:20:00.000Z");
  });

  it("is empty for something else", () => {
    expect(toLocalInput("never")).toBe("");
    expect(fromLocalInput("")).toBe("");
    expect(fromLocalInput("20266-12-26T17:30")).toBe("20266-12-26T17:30");
  });
});
