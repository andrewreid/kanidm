import { beforeEach, describe, expect, it, vi } from "vitest";
import type { KeyRequest } from "@/api/auth";
import { decodeBase64Url, encodeBase64Url } from "@/api/base64url";
import { KeyError, failureOf, requestKey, toJson } from "./webauthn";

const bytes = (...values: number[]) => Uint8Array.from(values).buffer;

describe("base64url", () => {
  it.each([
    ["", []],
    ["-_8", [0xfb, 0xff]],
    ["AA", [0]],
    ["AAEC", [0, 1, 2]],
    ["_-7dzA", [0xff, 0xee, 0xdd, 0xcc]],
  ])("converts %j in both directions", (text, values) => {
    expect([...decodeBase64Url(text)]).toEqual(values);
    expect(encodeBase64Url(bytes(...values))).toBe(text);
  });

  it("rejects other text", () => {
    expect(() => decodeBase64Url("!")).toThrow("Invalid character");
  });
});

it.each([
  [bytes(9, 9), "CQk"],
  [null, null],
])("converts the result of a key with the user handle %j", (userHandle, expected) => {
  const key = { id: "-_8", rawId: bytes(0xfb, 0xff), type: "public-key" };
  const response = {
    authenticatorData: bytes(1),
    clientDataJSON: bytes(2),
    signature: bytes(0xff, 0xff, 0xff),
    userHandle,
  };
  expect(toJson(key, response)).toEqual({
    id: "-_8",
    rawId: "-_8",
    type: "public-key",
    response: {
      authenticatorData: "AQ",
      clientDataJSON: "Ag",
      signature: "____",
      userHandle: expected,
    },
  });
});

it.each([
  ["NotAllowedError", 1000, "cancelled"],
  ["NotAllowedError", 60_000, "timedOut"],
  ["NotSupportedError", 0, "unsupported"],
  ["SecurityError", 0, "keyFailed"],
])("%s after %i ms means %s", (name, elapsed, expected) => {
  expect(failureOf(new DOMException("", name), elapsed, 60_000)).toBe(expected);
});

describe("requestKey", () => {
  const REQUEST: KeyRequest = {
    challenge: new Uint8Array(1),
    rpId: "example.com",
    allowCredentials: [],
    userVerification: "preferred",
  };
  const get = vi.fn<() => Promise<null>>();
  const { signal } = new AbortController();

  beforeEach(() => {
    get.mockReset();
    vi.stubGlobal("window", { PublicKeyCredential: vi.fn<() => void>() });
    vi.stubGlobal("PublicKeyCredential", vi.fn<() => void>());
    vi.stubGlobal("navigator", { credentials: { get } });
  });

  it("reports a browser without support", async () => {
    vi.stubGlobal("window", {});
    await expect(requestKey(REQUEST, signal)).rejects.toMatchObject({
      failure: "unsupported",
    });
    expect(get).not.toHaveBeenCalled();
  });

  it("reports that there was no result", async () => {
    get.mockResolvedValue(null);
    const result = requestKey(REQUEST, signal);
    await expect(result).rejects.toBeInstanceOf(KeyError);
  });

  it("does not report a failure after it was aborted", async () => {
    const controller = new AbortController();
    get.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("", "NotAllowedError");
    });
    await expect(requestKey(REQUEST, controller.signal)).rejects.toHaveProperty(
      "name",
      "AbortError",
    );
  });
});
