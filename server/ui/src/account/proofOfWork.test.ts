import { beforeEach, describe, expect, it, vi } from "vitest";
import { decodeHex } from "@/api/hex";
import { solve, solveChallenge } from "./proofOfWork";

const challenge = (mask: number) => ({
  nonce: new Uint8Array(32),
  mask,
  timestamp: new Uint8Array(8),
});
const { signal } = new AbortController();

describe("solve", () => {
  // The same as in the tests of the server.
  it.each([
    ["test", "000000fb"],
    ["foo", "00000add"],
  ])("finds the solution for %s", async (email, solution_hex) => {
    expect(await solve(challenge(0x003ff), email, Infinity, signal)).toEqual({
      timestamp_hex: "0000000000000000",
      solution_hex,
    });
  });

  it("solves what the server asks for", async () => {
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const timestamp = decodeHex("0000019b2f3c4d5e");
    const mask = 0x8000_0fff;
    const email = "lena.fischer+ünï@example.com";
    const solution = await solve({ nonce, mask, timestamp }, email, Infinity, signal);
    expect(solution?.timestamp_hex).toBe("0000019b2f3c4d5e");
    // WebCrypto is another implementation.
    const algorithm = { name: "HMAC", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("raw", nonce, algorithm, false, ["sign"]);
    const message = [
      ...new TextEncoder().encode(email),
      ...decodeHex(solution?.solution_hex ?? ""),
      ...timestamp,
    ];
    const digest = await crypto.subtle.sign("HMAC", key, Uint8Array.from(message));
    expect(new DataView(digest).getUint32(0) & mask).toBe(0);
  });

  it("lets the page do other things, and can be stopped", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await expect(
      solve(challenge(0xffff_ffff), "test", Infinity, controller.signal),
    ).rejects.toHaveProperty("name", "AbortError");
  });
});

describe("solveChallenge", () => {
  const masks: string[] = [];
  beforeEach(() => {
    masks.length = 0;
    vi.stubGlobal("fetch", async () =>
      Response.json({
        nonce_hex: "00".repeat(32),
        mask_hex: masks.shift(),
        timestamp_hex: "00".repeat(8),
      }),
    );
  });

  it("asks for another challenge if one takes too long", async () => {
    // The first one can't be solved in time.
    masks.push("ffffffff", "000003ff");
    let time = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (time += 5));
    expect(await solveChallenge("test", signal)).toHaveProperty("solution_hex", "000000fb");
    expect(masks).toEqual([]);
    now.mockRestore();
  });

  it("counts the time that it takes to get a challenge", async () => {
    let time = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => (time += 5));
    const { fetch } = globalThis;
    vi.stubGlobal("fetch", async (...request: Parameters<typeof fetch>) => {
      time += masks.length === 2 ? 20_000 : 10;
      return fetch(...request);
    });
    // The first one could be solved, but the server might not accept that any more.
    masks.push("00007fff", "000003ff");
    expect(await solveChallenge("test", signal)).toHaveProperty("solution_hex", "000000fb");
    expect(masks).toEqual([]);
    now.mockRestore();
  });

  it("rejects a challenge that it doesn't understand", async () => {
    masks.push("03ff");
    await expect(solveChallenge("test", signal)).rejects.toHaveProperty(
      "name",
      "InvalidResponseError",
    );
  });
});
