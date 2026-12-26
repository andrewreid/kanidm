import { describe, expect, it } from "vitest";
import type { Profile } from "@/api/profile";
import { changesOf, draftOf } from "./changes";

const [main, other] = [
  { value: "alice@example.com", primary: true },
  { value: "alice@example.org", primary: false },
];
const profile: Profile = {
  values: { name: "alice", displayname: "Alice", mail: [main, other], custom: { ext_team: "A" } },
  canChange: (attribute) => attribute !== "ext_fixed",
  customFields: ["ext_fixed", "ext_floor", "ext_team"],
};
const draft = draftOf(profile);

describe("changesOf", () => {
  it("is empty without changes", () => {
    expect(changesOf(profile, draft)).toEqual({});
    // The order of addresses means nothing.
    expect(changesOf(profile, { ...draft, mail: [other, main] })).toEqual({});
  });

  it("only has what changed", () => {
    expect(changesOf(profile, { ...draft, displayname: " Alice B " })).toEqual({
      displayname: "Alice B",
    });
    const custom = { ...draft.custom, ext_team: "", ext_floor: "3" };
    expect(changesOf(profile, { ...draft, custom })).toEqual({ ext_team: null, ext_floor: "3" });
  });

  it("never has what the user can't change", () => {
    const custom = { ...draft.custom, ext_fixed: "x" };
    expect(changesOf(profile, { ...draft, custom })).toEqual({});
  });

  it("has every address if one changed", () => {
    const mail = [
      { ...main, primary: false },
      { ...other, primary: true },
    ];
    expect(changesOf(profile, { ...draft, mail })).toEqual({ mail });
    expect(changesOf(profile, { ...draft, mail: [] })).toEqual({ mail: null });
  });

  it("has a repeated address once", () => {
    const repeated = [
      { ...main, primary: false },
      { value: " alice@example.com ", primary: true },
    ];
    expect(changesOf(profile, { ...draft, mail: repeated })).toEqual({ mail: [main] });
  });
});
