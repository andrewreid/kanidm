import { describe, expect, it } from "vitest";
import { FIELD_NAME, labelProblem, nameFor } from "./names";

describe("nameFor", () => {
  it.each([
    ["Job title", "ext_job_title"],
    ["  T-shirt / size  ", "ext_t_shirt_size"],
    ["Téléphone Åre", "ext_telephone_are"],
    ["ﬁle №1", "ext_file_no1"],
    ["2nd address (old)", "ext_nd_address_old"],
    ["_ 1 _", ""],
    ["電話", ""],
    ["", ""],
  ])("of %j is %j", (label, name) => {
    expect(nameFor(label)).toBe(name);
  });

  it("is short enough, and does not end in the middle of a gap", () => {
    expect(nameFor("a".repeat(70))).toBe(`ext_${"a".repeat(60)}`);
    expect(nameFor(`${"a".repeat(59)} b`)).toBe(`ext_${"a".repeat(59)}`);
  });

  it("is a name that the server accepts", () => {
    for (const label of ["x", "Job title", "a".repeat(64), "9 lives"]) {
      expect(nameFor(label)).toMatch(FIELD_NAME);
    }
  });
});

it.each(["job_title", "ext_", "ext_1", "ext__a", "ext_Job", "ext_a-b", `ext_${"a".repeat(61)}`])(
  "does not take %j for a name",
  (name) => {
    expect(name).not.toMatch(FIELD_NAME);
  },
);

it("finds the problem with a label", () => {
  expect(labelProblem("")).toBe("empty");
  expect(labelProblem("🏠".repeat(64))).toBeNull();
  expect(labelProblem("🏠".repeat(65))).toBe("tooLong");
});
