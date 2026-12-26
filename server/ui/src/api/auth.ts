import * as v from "valibot";
import { decodeBase64Url } from "./base64url";
import { request } from "./request";

/** Values of `AuthMech` that this client supports, with the strongest first. */
const METHODS = [
  "passkey",
  "passwordsecuritykey",
  "passwordmfa",
  "passwordbackupcode",
  "oauth2trust",
  "password",
] as const;
export type Method = (typeof METHODS)[number];

/** A value that is not valid makes `atob` throw, which `request` reports as an invalid response. */
const Binary = v.pipe(v.string(), v.transform(decodeBase64Url));

const TRANSPORTS = ["ble", "hybrid", "internal", "nfc", "usb"] as const;
const HINTS = ["security-key", "client-device", "hybrid"] as const;

/** What to ask of a passkey or security key. Options that browsers do not support are left out. */
const KeyRequest = v.pipe(
  v.object({
    publicKey: v.object({
      challenge: Binary,
      timeout: v.exactOptional(v.number()),
      rpId: v.string(),
      allowCredentials: v.array(
        v.object({
          type: v.literal("public-key"),
          id: Binary,
          transports: v.exactOptional(
            v.pipe(
              v.array(v.string()),
              v.transform((names) => TRANSPORTS.filter((name) => names.includes(name))),
            ),
          ),
        }),
      ),
      userVerification: v.picklist(["required", "preferred", "discouraged"]),
      /** Which prompt the browser should prefer. */
      hints: v.exactOptional(
        v.pipe(
          v.array(v.string()),
          v.transform((names) => HINTS.filter((name) => names.includes(name))),
        ),
      ),
    }),
  }),
  v.transform(({ publicKey }) => publicKey),
);
export type KeyRequest = v.InferOutput<typeof KeyRequest>;

/** The credential that the server expects next. */
const Challenge = v.union([
  v.pipe(
    v.picklist(["password", "totp", "backupcode"]),
    v.transform((kind) => ({ kind })),
  ),
  v.pipe(
    v.strictObject({ passkey: KeyRequest }),
    v.transform(({ passkey }) => ({ kind: "passkey" as const, request: passkey })),
  ),
  v.pipe(
    v.strictObject({ securitykey: KeyRequest }),
    v.transform(({ securitykey }) => ({ kind: "securitykey" as const, request: securitykey })),
  ),
]);
export type Challenge = v.InferOutput<typeof Challenge>;

/** The only addresses outside of this client that it goes to by itself. */
const ProviderLocation = v.pipe(
  v.string(),
  v.url(),
  v.check((location) => new URL(location).protocol === "https:"),
);

const AuthState = v.union([
  v.pipe(
    v.strictObject({ choose: v.array(v.string()) }),
    v.transform(({ choose }) => ({
      kind: "choose" as const,
      methods: METHODS.filter((method) => choose.includes(method)),
    })),
  ),
  v.pipe(
    v.strictObject({ continue: v.strictTuple([Challenge]) }),
    v.transform(({ continue: [challenge] }) => ({ kind: "continue" as const, challenge })),
  ),
  v.pipe(
    v.strictObject({ external: v.object({ location: ProviderLocation }) }),
    v.transform(({ external }) => ({ kind: "external" as const, location: external.location })),
  ),
  v.pipe(
    v.strictObject({ denied: v.string() }),
    v.transform(({ denied }) => ({ kind: "denied" as const, reason: denied })),
  ),
  v.pipe(
    // The session is only in the cookie.
    v.strictObject({ success: v.literal("") }),
    v.transform(() => ({ kind: "success" as const })),
  ),
]);
export type AuthState = v.InferOutput<typeof AuthState>;

const AuthResponse = v.object({
  /**
   * Identifies this login. The server finds it by its cookie, which all tabs share. Every later step
   * has this too, so that the server refuses it if another tab has begun a login since.
   */
  sessionid: v.string(),
  state: AuthState,
});
export type AuthResponse = v.InferOutput<typeof AuthResponse>;

/** The result of a passkey or security key, with binary values as base64url. */
export interface KeyAssertion {
  id: string;
  rawId: string;
  type: string;
  response: {
    authenticatorData: string;
    clientDataJSON: string;
    signature: string;
    userHandle: string | null;
  };
}

export type Credential =
  | { password: string }
  | { totp: number }
  | { backupcode: string }
  | { passkey: KeyAssertion }
  | { securitykey: KeyAssertion };

function step(
  body: unknown,
  query: Record<string, string>,
  signal?: AbortSignal,
): Promise<AuthResponse> {
  return request("POST", `/v1/auth?${new URLSearchParams(query)}`, AuthResponse, {
    body: { step: body },
    ...(signal && { signal }),
  });
}

/** `returnTo` is only used if an external provider returns the browser to the server. */
export function startLogin(username: string, returnTo: string, signal: AbortSignal) {
  const init2 = { username, issue: "cookie", privileged: false };
  return step({ init2 }, { return_to: returnTo }, signal);
}

export function startUnlock(signal: AbortSignal): Promise<AuthResponse> {
  return request("POST", "/v1/reauth", AuthResponse, { body: "cookie", signal });
}

/** Confirm the user's credentials. This does not unlock editing, and locks it if it was unlocked. */
export function startVerify(signal: AbortSignal): Promise<AuthResponse> {
  return request("POST", "/v1/reauth/_verify", AuthResponse, { body: "cookie", signal });
}

export function chooseMethod(sessionid: string, method: Method, signal: AbortSignal) {
  return step({ begin: method }, { sessionid }, signal);
}

/** This can't be aborted, because the server may already have acted on it. */
export function sendCredential(sessionid: string, credential: Credential) {
  return step({ cred: credential }, { sessionid });
}
