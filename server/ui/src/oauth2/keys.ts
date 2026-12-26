import type { Key } from "@/api/oauth2Clients";

export type KeyState = "used" | "later" | "replaced" | "revoked";

/** The clocks of the server and the browser can differ by this much. */
const TOLERANCE_MS = 60_000;

/** What the server signs tokens with, unless a setting says otherwise. */
export const DEFAULT_ALGORITHM = "ES256";

/**
 * What a key does now. The server signs and encrypts with the latest valid key of each algorithm, and
 * gives the ones before it the same status. It only signs and encrypts with one algorithm each, but
 * keeps the keys of others that it used before.
 */
export function stateOf(key: Key, keys: Key[], algorithm: string, now: number): KeyState {
  const start = ({ validFrom }: Key) => Date.parse(validFrom);
  const hasStarted = (other: Key) => start(other) <= now + TOLERANCE_MS;
  if (key.status === "revoked") {
    return "revoked";
  }
  const isUnused = !["jwe_a256gcm", `jws_${algorithm.toLowerCase()}`].includes(key.usage);
  if (key.status === "retained" || isUnused) {
    return "replaced";
  }
  if (!hasStarted(key)) {
    return "later";
  }
  const isReplaced = keys.some(
    (other) =>
      other.status === "valid" &&
      other.usage === key.usage &&
      hasStarted(other) &&
      start(other) > start(key),
  );
  return isReplaced ? "replaced" : "used";
}
