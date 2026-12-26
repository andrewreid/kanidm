import * as v from "valibot";
import { decodeHex } from "./hex";
import { ApiError, request } from "./request";

/**
 * Requesting an account or recovery, and the links that are sent for that. None of this needs a
 * session. See "Slice 4: self-service and public account pages" in the web client and HTTP API
 * design.
 */

const Bytes = (length: number) =>
  v.pipe(
    v.string(),
    v.regex(/^(?:[0-9a-f]{2})+$/i),
    v.transform(decodeHex),
    v.check((bytes) => bytes.length === length),
  );

/** What to solve before a request is accepted. See `solve`. */
const Challenge = v.pipe(
  v.object({ nonce_hex: Bytes(32), mask_hex: Bytes(4), timestamp_hex: Bytes(8) }),
  v.transform(({ nonce_hex, mask_hex, timestamp_hex }) => ({
    nonce: nonce_hex,
    mask: new DataView(mask_hex.buffer).getUint32(0),
    /** The server's time, which it needs to get back. */
    timestamp: timestamp_hex,
  })),
);
export type Challenge = v.InferOutput<typeof Challenge>;

export interface Solution {
  timestamp_hex: string;
  solution_hex: string;
}

export interface SignupDetails {
  username: string;
  display_name: string;
  email: string;
}

export function getChallenge(signal: AbortSignal): Promise<Challenge> {
  return request("POST", "/v1/account_request/_challenge", Challenge, { signal });
}

/** The answer never says whether an email will be sent. */
export function requestSignup(details: SignupDetails, solution: Solution): Promise<null> {
  const body = { ...details, solution };
  return request("POST", "/v1/account_request/_signup", v.null(), { body });
}

/** The answer never says whether an email will be sent. */
export function requestRecovery(email: string, solution: Solution): Promise<null> {
  const body = { email, solution };
  return request("POST", "/v1/account_request/_recover", v.null(), { body });
}

const SignupInfo = v.object({ username: v.string(), display_name: v.string() });

/** Read who a link creates an account for. This changes nothing. */
export function getSignupInfo(token: string, signal: AbortSignal) {
  return request("POST", "/v1/account_request/_verify_info", SignupInfo, { body: token, signal });
}

const IntentToken = v.object({ token: v.pipe(v.string(), v.nonEmpty()) });

/** Create the account, and return a code to set its credentials with. */
export async function verifySignup(token: string): Promise<string> {
  const options = { body: token, hasSecret: true };
  return (await request("POST", "/v1/account_request/_verify", IntentToken, options)).token;
}

/** Turn off a link to set credentials. */
export function revokeIntent(token: string): Promise<null> {
  return request("POST", "/v1/credential/_revoke_intent", v.null(), { body: token });
}

/** The administrator has turned off signup or recovery. */
export function isTurnedOff(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** The server doesn't know the token, or it was used. */
export function isUnknownToken(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}
