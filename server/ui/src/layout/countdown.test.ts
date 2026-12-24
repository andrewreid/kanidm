import { expect, test } from "vitest";
import { formatCountdown } from "./countdown";

test.each([
  [1, "0:01"],
  [59_000, "0:59"],
  [59_001, "1:00"],
  [600_000, "10:00"],
  [3_599_000, "59:59"],
  [3_600_000, "1:00:00"],
  [3_661_000, "1:01:01"],
])("%d ms is %s", (milliseconds, expected) => {
  expect(formatCountdown(milliseconds)).toBe(expected);
});
