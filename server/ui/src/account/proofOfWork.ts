import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { getChallenge, type Challenge, type Solution } from "@/api/accountRequest";
import { encodeHex } from "@/api/hex";

/**
 * How long to get and solve a challenge. The server accepts the solution for 30 seconds after it
 * created the challenge, and does not say if it was too late.
 */
const TIME_LIMIT_MS = 20_000;
/** How long to keep the page from doing anything else. */
const CHUNK_MS = 8;
const HASHES_BETWEEN_CHECKS = 64;

/**
 * Find a number for which the HMAC of the email address, the number and the time begins with zeros
 * wherever the mask has ones. This is null at the deadline, which `performance.now()` reaches.
 *
 * The hashes are not from WebCrypto, which takes much longer as each one is asynchronous.
 */
export async function solve(
  { nonce, mask, timestamp }: Challenge,
  email: string,
  deadline: number,
  signal: AbortSignal,
): Promise<Solution | null> {
  const start = hmac.create(sha256, nonce).update(new TextEncoder().encode(email));
  const work = start.clone();
  // The number and the time, which are hashed after the address.
  const message = new Uint8Array(4 + timestamp.length);
  message.set(timestamp, 4);
  const messageView = new DataView(message.buffer);
  const digest = new Uint8Array(sha256.outputLen);
  const digestView = new DataView(digest.buffer);

  let nextPause = performance.now() + CHUNK_MS;
  for (let number = 0; number <= 0xffffffff; number += 1) {
    messageView.setUint32(0, number);
    // oxlint-disable-next-line no-underscore-dangle -- A public method, despite its name.
    start._cloneInto(work);
    work.update(message).digestInto(digest);
    if ((digestView.getUint32(0) & mask) === 0) {
      return {
        timestamp_hex: encodeHex(timestamp),
        solution_hex: encodeHex(message.subarray(0, 4)),
      };
    }
    if (number % HASHES_BETWEEN_CHECKS === 0 && performance.now() >= nextPause) {
      await nextTask();
      signal.throwIfAborted();
      if (performance.now() >= deadline) {
        return null;
      }
      nextPause = performance.now() + CHUNK_MS;
    }
  }
  return null;
}

/** Let the page do everything that is waiting. A timer would be slow in the background. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.addEventListener("message", () => {
      port1.close();
      resolve();
    });
    port1.start();
    port2.postMessage(null);
  });
}

/** Get a challenge from the server and solve it, with another one whenever that takes too long. */
export async function solveChallenge(email: string, signal: AbortSignal): Promise<Solution> {
  const deadline = performance.now() + TIME_LIMIT_MS;
  const solution = await solve(await getChallenge(signal), email, deadline, signal);
  return solution ?? solveChallenge(email, signal);
}
