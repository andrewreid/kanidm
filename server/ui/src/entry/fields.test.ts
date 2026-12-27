import { expect, it } from "vitest";
import { customFields } from "./fields";

it("shows custom fields by their labels, or by their names without one", () => {
  const labels = new Map([
    ["ext_a", "Office"],
    ["ext_b", "Desk"],
    ["ext_c", null],
  ]);
  expect(customFields(["ext_a", "ext_b", "ext_c", "ext_d"], labels)).toEqual([
    { attribute: "ext_b", label: "Desk" },
    { attribute: "ext_c", label: "ext_c" },
    { attribute: "ext_d", label: "ext_d" },
    { attribute: "ext_a", label: "Office" },
  ]);
  expect(customFields(["ext_a", "ext_b"]).map(({ label }) => label)).toEqual(["ext_a", "ext_b"]);
});
