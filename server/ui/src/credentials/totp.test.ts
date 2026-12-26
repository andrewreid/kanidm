import { describe, expect, it } from "vitest";
import { encodeBase32, otpauthAddress } from "./totp";

// From RFC 4648.
it.each([
  ["", ""],
  ["f", "MY"],
  ["fo", "MZXQ"],
  ["foo", "MZXW6"],
  ["foob", "MZXW6YQ"],
  ["fooba", "MZXW6YTB"],
  ["foobar", "MZXW6YTBOI"],
])("encodes %j as base32", (text, expected) => {
  expect(encodeBase32([...new TextEncoder().encode(text)])).toBe(expected);
});

it("encodes long secrets", () => {
  expect(encodeBase32(Array.from({ length: 32 }, () => 255))).toBe(`${"7".repeat(51)}Q`);
});

describe("addresses for authenticator apps", () => {
  const totp = {
    secret: [0xaa, 0xbb, 0xcc, 0xdd],
    algo: "sha256" as const,
    step: 30,
    digits: 6,
  };

  // The same as in the tests of `TotpSecret::to_uri`.
  it.each([
    [
      "blackhats",
      "william",
      "otpauth://totp/blackhats:william?secret=VK54ZXI&issuer=blackhats&algorithm=SHA256&digits=6&period=30",
    ],
    [
      "blackhats australia",
      "william:%3A",
      "otpauth://totp/blackhats%20australia:william%3A%253A?secret=VK54ZXI&issuer=blackhats%20australia&algorithm=SHA256&digits=6&period=30",
    ],
  ])("%s, %s", (issuer, accountname, expected) => {
    expect(otpauthAddress({ ...totp, issuer, accountname })).toBe(expected);
  });
});
