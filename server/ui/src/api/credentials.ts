import * as v from "valibot";
import { decodeBase64Url } from "./base64url";
import { ApiError, request } from "./request";

/**
 * Everything that depends on the contract of a credential session, in which a user prepares changes
 * to their credentials before saving them all. See "Changing credentials" in the web client and HTTP
 * API design.
 */

const Bytes = v.pipe(v.string(), v.transform(decodeBase64Url));
const Requirement = v.picklist(["discouraged", "preferred", "required"]);

/** The options of `navigator.credentials.create`, which have binary values as base64url. */
const CreationOptions = v.pipe(
  v.object({
    publicKey: v.object({
      rp: v.object({ id: v.string(), name: v.string() }),
      user: v.object({ id: Bytes, name: v.string(), displayName: v.string() }),
      challenge: Bytes,
      pubKeyCredParams: v.array(v.object({ type: v.literal("public-key"), alg: v.number() })),
      timeout: v.exactOptional(v.number()),
      excludeCredentials: v.exactOptional(
        v.array(v.object({ type: v.literal("public-key"), id: Bytes })),
      ),
      authenticatorSelection: v.exactOptional(
        v.object({
          authenticatorAttachment: v.exactOptional(v.picklist(["platform", "cross-platform"])),
          residentKey: v.exactOptional(Requirement),
          requireResidentKey: v.exactOptional(v.boolean()),
          userVerification: v.exactOptional(Requirement),
        }),
      ),
      /** The formats that the server can check, which the browser then prefers. */
      attestationFormats: v.exactOptional(v.array(v.string())),
      attestation: v.exactOptional(v.picklist(["none", "indirect", "direct", "enterprise"])),
      hints: v.exactOptional(v.array(v.string())),
      extensions: v.exactOptional(v.record(v.string(), v.unknown())),
    }),
  }),
  v.transform(({ publicKey }) => publicKey),
);
export type CreationOptions = v.InferOutput<typeof CreationOptions>;

const Totp = v.object({
  accountname: v.string(),
  issuer: v.string(),
  secret: v.array(v.number()),
  algo: v.picklist(["sha1", "sha256", "sha512"]),
  step: v.number(),
  digits: v.number(),
});
export type Totp = v.InferOutput<typeof Totp>;

/** What the server waits for while something is being added. */
const Registration = v.union([
  v.pipe(
    v.literal("None"),
    v.transform(() => ({ kind: "none" as const })),
  ),
  v.pipe(
    v.literal("TotpTryAgain"),
    v.transform(() => ({ kind: "totpWrong" as const })),
  ),
  v.pipe(
    v.literal("TotpInvalidSha1"),
    v.transform(() => ({ kind: "totpSha1" as const })),
  ),
  v.pipe(
    v.strictObject({ TotpNameTryAgain: v.string() }),
    v.transform(() => ({ kind: "totpNameTaken" as const })),
  ),
  v.pipe(
    v.strictObject({ TotpCheck: Totp }),
    v.transform(({ TotpCheck }) => ({ kind: "totp" as const, totp: TotpCheck })),
  ),
  v.pipe(
    v.strictObject({ BackupCodes: v.array(v.string()) }),
    v.transform(({ BackupCodes }) => ({ kind: "backupCodes" as const, codes: BackupCodes })),
  ),
  v.pipe(
    v.strictObject({ Passkey: CreationOptions }),
    v.transform(({ Passkey }) => ({ kind: "passkey" as const, options: Passkey })),
  ),
  v.pipe(
    v.strictObject({ AttestedPasskey: CreationOptions }),
    v.transform(({ AttestedPasskey }) => ({ kind: "passkey" as const, options: AttestedPasskey })),
  ),
]);

/** What the rules for the account let the user do with a kind of credential. */
const Policy = v.picklist(["Modifiable", "DeleteOnly", "AccessDeny", "PolicyDeny"]);
export type Policy = v.InferOutput<typeof Policy>;

/** The password, and everything that only works together with it. */
const Primary = v.pipe(
  v.object({
    uuid: v.string(),
    type_: v.union([
      v.picklist(["Password", "GeneratedPassword"]),
      v.strictObject({ Passkey: v.array(v.string()) }),
      v.strictObject({
        PasswordMfa: v.strictTuple([v.array(v.string()), v.array(v.string()), v.number()]),
      }),
    ]),
  }),
  v.transform(({ uuid, type_ }) => {
    const [totp, securityKeys, backupCodes] =
      typeof type_ === "object" && "PasswordMfa" in type_ ? type_.PasswordMfa : [[], [], 0];
    return {
      /** Changes whenever the password or anything else here does. */
      uuid,
      /** The names of authenticators. */
      totp: totp.toSorted(),
      /** The names of keys from before there were passkeys. */
      securityKeys: securityKeys.toSorted(),
      /** How many are left. */
      backupCodes,
    };
  }),
);

const Passkeys = v.array(v.object({ uuid: v.string(), tag: v.string() }));

/** Why nothing can be saved yet, or what went wrong. */
const Warning = v.picklist([
  "MfaRequired",
  "PasskeyRequired",
  "AttestedPasskeyRequired",
  "AttestedResidentKeyRequired",
  "Unsatisfiable",
  "WebauthnAttestationUnsatisfiable",
  "WebauthnUserVerificationRequired",
  "NoValidCredentials",
]);
export type Warning = v.InferOutput<typeof Warning>;

const PortalAddress = v.pipe(
  v.string(),
  v.url(),
  v.check((address) => ["https:", "http:"].includes(new URL(address).protocol)),
);

const Status = v.pipe(
  v.object({
    spn: v.string(),
    displayname: v.string(),
    ext_cred_portal: v.union([v.picklist(["None", "Hidden"]), v.object({ Some: PortalAddress })]),
    mfaregstate: Registration,
    can_commit: v.boolean(),
    warnings: v.array(Warning),
    dirty: v.boolean(),
    primary: v.nullable(Primary),
    primary_state: Policy,
    passkeys: Passkeys,
    passkeys_state: Policy,
    attested_passkeys: Passkeys,
    attested_passkeys_state: Policy,
    attested_passkeys_allowed_devices: v.array(v.string()),
    unixcred: v.nullable(v.object({ uuid: v.string() })),
    unixcred_state: Policy,
    sshkeys: v.record(v.string(), v.string()),
    sshkeys_state: Policy,
  }),
  v.transform((status) => {
    const portal = status.ext_cred_portal;
    return {
      spn: status.spn,
      displayName: status.displayname,
      /** Where the password is managed, if that is not here. The address can be unknown. */
      portal:
        portal === "None" ? null : { address: typeof portal === "object" ? portal.Some : null },
      registration: status.mfaregstate,
      canCommit: status.can_commit,
      isDirty: status.dirty,
      warnings: status.warnings,
      /** Null without a password. */
      primary: status.primary,
      passkeys: status.passkeys,
      attestedPasskeys: status.attested_passkeys,
      /** The names of the devices that passkeys have to be on. */
      allowedDevices: status.attested_passkeys_allowed_devices,
      /** Changes whenever the password does. Null without one. */
      unixPassword: status.unixcred?.uuid ?? null,
      /** The public keys by their name. */
      sshKeys: status.sshkeys,
      policy: {
        primary: status.primary_state,
        passkeys: status.passkeys_state,
        attestedPasskeys: status.attested_passkeys_state,
        unixPassword: status.unixcred_state,
        sshKeys: status.sshkeys_state,
      },
    };
  }),
);
export type Status = v.InferOutput<typeof Status>;

/** Lets anybody who has it change the credentials. */
const Token = v.object({ token: v.pipe(v.string(), v.nonEmpty()) });
const Opened = v.pipe(
  v.tuple([Token, Status]),
  v.transform(([{ token }, status]) => ({ token, status })),
);
export type Opened = v.InferOutput<typeof Opened>;

/** A new passkey, with binary values as base64url. */
export interface NewKey {
  id: string;
  rawId: string;
  type: string;
  response: { attestationObject: string; clientDataJSON: string; transports: string[] };
  extensions: AuthenticationExtensionsClientOutputs;
}

/** A change to prepare, as a `CURequest`. */
export type Change =
  | "primaryremove"
  | "totpgenerate"
  | "totpacceptsha1"
  | "cancelmfareg"
  | "backupcodegenerate"
  | "backupcoderemove"
  | "passkeyinit"
  | "attestedpasskeyinit"
  | "unixpasswordremove"
  | { password: string }
  | { unixpassword: string }
  | { totpverify: [code: number, name: string] }
  | { totpremove: string }
  | { passkeyfinish: [name: string, key: NewKey] }
  | { attestedpasskeyfinish: [name: string, key: NewKey] }
  | { passkeyremove: string }
  | { attestedpasskeyremove: string }
  | { sshpublickey: [name: string, key: string] }
  | { sshpublickeyremove: string };

const person = <Path extends string>(uuid: string, path: Path) =>
  `/v1/person/${encodeURIComponent(uuid)}/${path}` as const;

/** Begin to change the credentials of the user's own account. Editing must be unlocked. */
export function openOwn(uuid: string): Promise<Opened> {
  return request("GET", person(uuid, "_credential/_update"), Opened, { hasSecret: true });
}

/** Begin to set credentials with a code from a link, which needs no session. */
export function openWithCode(code: string): Promise<Opened> {
  const options = { body: code, hasSecret: true };
  return request("POST", "/v1/credential/_exchange_intent", Opened, options);
}

export function getStatus(token: string): Promise<Status> {
  const options = { body: { token }, hasSecret: true };
  return request("POST", "/v1/credential/_status", Status, options);
}

export function prepare(token: string, change: Change): Promise<Status> {
  const options = { body: [change, { token }], hasSecret: true };
  return request("POST", "/v1/credential/_update", Status, options);
}

/** Save everything that was prepared. This ends the credential session. */
export function commit(token: string): Promise<null> {
  const options = { body: { token }, keepalive: true };
  return request("POST", "/v1/credential/_commit", v.null(), options);
}

/** End the credential session, and change nothing. */
export function cancel(token: string): Promise<null> {
  const options = { body: { token }, keepalive: true };
  return request("POST", "/v1/credential/_cancel", v.null(), options);
}

/** How long a link for another device works. */
const LINK_SECONDS = 900;

/** Create a code to set the credentials of the user's own account on another device. */
export async function createCode(uuid: string): Promise<string> {
  return (await createResetCode(uuid, LINK_SECONDS)).code;
}

/** Create a code that lets anyone who has it set the credentials of a person. */
export async function createResetCode(
  uuid: string,
  seconds: number,
): Promise<{ code: string; expiresAt: Date }> {
  const Intent = v.object({ ...Token.entries, expiry_time: v.number() });
  const path = person(uuid, `_credential/_update_intent/${seconds}`);
  const { token, expiry_time } = await request("GET", path, Intent, { hasSecret: true });
  return { code: token, expiresAt: new Date(expiry_time * 1000) };
}

/** The address to use a code at. */
export function resetLink(code: string): string {
  return `${window.location.origin}/ui/reset?${new URLSearchParams({ token: code })}`;
}

/** The password of the user's own account for networks. Null if there is none. */
export function getNetworkPassword(uuid: string): Promise<string | null> {
  return request("GET", person(uuid, "_radius"), v.nullable(v.string()), { hasSecret: true });
}

/** Create a network password, in place of any that there is. */
export function replaceNetworkPassword(uuid: string): Promise<string> {
  return request("POST", person(uuid, "_radius"), v.string(), { hasSecret: true });
}

const hasCode = (error: unknown, codes: string[]) =>
  error instanceof ApiError && error.code !== null && codes.includes(error.code);

/** The credential session has ended, or the server doesn't expect the request now. */
export const isOutOfStep = (error: unknown) =>
  hasCode(error, ["invalidstate", "invalidrequeststate"]);

/** The time for the credential session is over. This does not concern the session of the user. */
export const hasExpired = (error: unknown) => hasCode(error, ["sessionexpired"]);

/** Another session, a command line tool or the use of a backup code changed the credentials. */
export const wasChangedElsewhere = (error: unknown) => hasCode(error, ["cu0011credentialschanged"]);

/** Somebody opened the link again, or turned it off. */
export const wasLinkTaken = (error: unknown) =>
  hasCode(error, ["cu0005intenttokenconflict", "cu0006intenttokeninvalidated"]);

export const isPasskeyRefused = (error: unknown) =>
  hasCode(error, [
    "cu0001webauthnattestationnottrusted",
    "cu0002webauthnregistrationerror",
    "cu0003webauthnusernotverified",
  ]);

export const isDuplicateName = (error: unknown) => hasCode(error, ["duplicatelabel"]);
export const isDuplicateKey = (error: unknown) => hasCode(error, ["duplicatekey"]);

/** The code of a link is unknown, expired or used. */
export const isCodeRefused = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 404);

const PasswordProblem = v.union([
  v.pipe(
    v.string(),
    v.transform((name) => ({ name, length: 0 })),
  ),
  v.pipe(
    v.strictObject({ tooshort: v.number() }),
    v.transform(({ tooshort }) => ({ name: "tooshort", length: tooshort })),
  ),
  v.pipe(
    v.strictObject({ toolong: v.number() }),
    v.transform(({ toolong }) => ({ name: "toolong", length: toolong })),
  ),
]);
/** A `PasswordFeedback`. The length is the least or most that a password can have. */
export type PasswordProblem = v.InferOutput<typeof PasswordProblem>;

/** What is wrong with a password. Null if that is not what the error is about. */
export function passwordProblems(error: unknown): PasswordProblem[] | null {
  if (!(error instanceof ApiError) || error.code !== "passwordquality") {
    return null;
  }
  const result = v.safeParse(v.array(PasswordProblem), error.details);
  return result.success ? result.output : [];
}
