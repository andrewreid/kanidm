import type { Route } from "@playwright/test";
import { randomUUID } from "node:crypto";
import * as v from "valibot";

type Handler = (route: Route) => Promise<void>;
type Answer = (body: unknown, status?: number) => Handler;

/** Synthetic values that the mock API knows. */
export const INTENT_CODE = "7Wx2-kLq9-Ab3f-Zp4d";
export const NETWORK_PASSWORD = "synthetic-network-password";
export const TOTP_CODE = "123456";
/** A code from an app that uses SHA-1. */
export const SHA1_CODE = "111111";
export const WEAK_PASSWORD = "synthetic2024";
export const BACKUP_CODES = ["aaaa-bbbb-cccc", "dddd-eeee-ffff", "gggg-hhhh-iiii"];
export const SSH_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f";

const mfa = (totp: string[], backupCodes = 0) => ({
  uuid: randomUUID(),
  type_: { PasswordMfa: [totp, [] as string[], backupCodes] as const },
});
interface Primary {
  uuid: string;
  type_: "Password" | { PasswordMfa: readonly [string[], string[], number] };
}

/** Credentials as kanidmd describes them, with a passkey, a password and an authenticator. */
const usual = () => ({
  spn: "alice@example.com",
  displayname: "Alice",
  ext_cred_portal: "None" as unknown,
  mfaregstate: "None" as unknown,
  warnings: [] as string[],
  dirty: false,
  primary: mfa(["Phone"]) as Primary | null,
  primary_state: "Modifiable",
  passkeys: [{ uuid: "33333333-0000-4000-8000-000000000001", tag: "MacBook" }],
  passkeys_state: "Modifiable",
  attested_passkeys: [] as { uuid: string; tag: string }[],
  attested_passkeys_state: "DeleteOnly",
  attested_passkeys_allowed_devices: [] as string[],
  unixcred: null as object | null,
  unixcred_state: "Modifiable",
  sshkeys: {} as Record<string, string>,
  sshkeys_state: "Modifiable",
});
type Status = ReturnType<typeof usual>;

const CHANGE = v.tuple([
  v.union([v.string(), v.record(v.string(), v.unknown())]),
  v.strictObject({ token: v.string() }),
]);
const NAMED = v.tuple([v.string(), v.unknown()]);
const FINISH = v.tuple([
  v.string(),
  v.object({
    type: v.literal("public-key"),
    response: v.object({
      attestationObject: v.string(),
      clientDataJSON: v.string(),
      transports: v.array(v.string()),
    }),
    extensions: v.object({}),
  }),
]);

/** Credential sessions as kanidmd answers them. */
export class MockCredentials {
  /** What is saved. Change this to begin with something else. */
  saved = usual();
  /** Whether a password needs an authenticator. */
  needsMfa = false;
  /** The name of the error for the next change. */
  readonly refusals: unknown[] = [];
  /** These answer the next requests, before the behaviour below. */
  readonly answers: Handler[] = [];
  /** The name and body of every request, in order. */
  readonly requests: { action: string; body: unknown }[] = [];
  /** The network password of the account. */
  network: string | null = null;

  /** The credential session, which ends after saving or if the user leaves. */
  #current: { token: string; status: Status } | null = null;
  #sessions = 0;
  #hasExpired = false;
  readonly #json: Answer;

  constructor(json: Answer) {
    this.#json = json;
  }

  /** The changes that were prepared, in order. */
  get changes(): unknown[] {
    return this.requests
      .filter(({ action }) => action === "_update")
      .map(({ body }) => v.parse(CHANGE, body)[0]);
  }

  /** The credential session ends, as it does after 15 minutes. */
  expire(): void {
    this.#current = null;
    this.#hasExpired = true;
  }

  /** Do what the request asks for, but lose the answer. */
  readonly lose: Handler = async (route) => {
    const { action, body } = this.#read(route);
    this.#answer(action, body);
    await route.abort("connectionreset");
  };

  handle: Handler = async (route) => {
    const { action, body } = this.#read(route);
    this.requests.push({ action: action.replace(/^\w+ /, ""), body });
    const answer = this.answers.shift();
    await (answer ?? this.#answer(action, body))(route);
  };

  #read(route: Route) {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const isOwn = pathname.startsWith("/v1/person/");
    const name = pathname.split("/").at(-1) ?? "";
    const action = isOwn ? `own ${pathname.split("/").slice(4).join("/")}` : name;
    const body: unknown = request.postDataJSON();
    return { action: `${request.method()} ${action}`, body };
  }

  #answer(action: string, body: unknown): Handler {
    switch (action) {
      case "GET own _credential/_update":
        return this.#open();
      case "POST _exchange_intent":
        return body === INTENT_CODE ? this.#open() : this.#json({ wait: "0" }, 404);
      case "GET own _credential/_update_intent/900":
        return this.#json({ token: INTENT_CODE, expiry_time: 4_102_444_800 });
      case "GET own _radius":
        return this.#json(this.network);
      case "POST own _radius":
        this.network = this.network ? `${NETWORK_PASSWORD}-2` : NETWORK_PASSWORD;
        return this.#json(this.network);
      case "POST _update": {
        const [change, { token }] = v.parse(CHANGE, body);
        return this.#withSession(token, () => this.#update(change));
      }
      default: {
        const { token } = v.parse(v.strictObject({ token: v.string() }), body);
        return this.#withSession(token, (status) => {
          if (action === "POST _status") {
            return this.#status();
          }
          if (action === "POST _commit") {
            this.saved = { ...status, dirty: false };
          }
          this.#current = null;
          return this.#json(null);
        });
      }
    }
  }

  #withSession(token: string, answer: (status: Status) => Handler): Handler {
    return this.#current?.token === token
      ? answer(this.#current.status)
      : this.#hasExpired
        ? this.#json("sessionexpired", 401)
        : this.#json("invalidstate", 409);
  }

  #open(): Handler {
    this.#hasExpired = false;
    this.#sessions += 1;
    const token = `synthetic-session-${this.#sessions}`;
    this.#current = { token, status: structuredClone(this.saved) };
    return this.#json([{ token }, this.#describe(this.#current.status)]);
  }

  #describe(status: Status) {
    const warnings = [...status.warnings];
    const hasPasskey = status.passkeys.length + status.attested_passkeys.length > 0;
    if (!status.primary && !hasPasskey) {
      warnings.push("NoValidCredentials");
    }
    if (this.needsMfa && isPlainPassword(status.primary)) {
      warnings.push("MfaRequired");
    }
    const can_commit = warnings.every((warning) => warning.startsWith("Webauthn"));
    return { ...status, warnings, can_commit };
  }

  #status(once: Partial<Status> = {}): Handler {
    return this.#json(this.#current && this.#describe({ ...this.#current.status, ...once }));
  }

  #update(change: v.InferOutput<typeof CHANGE>[0]): Handler {
    const status = this.#current?.status;
    if (this.refusals.length > 0) {
      const refusal = this.refusals.shift();
      return this.#json(refusal, 400);
    }
    if (!status) {
      return this.#json("invalidstate", 409);
    }
    const [[name, value] = ["", null]] =
      typeof change === "string" ? [[change, null] as const] : Object.entries(change);
    const isAdding = status.mfaregstate !== "None";
    if (isAdding !== /finish|verify|acceptsha1/.test(name) && name !== "cancelmfareg") {
      return this.#json("invalidstate", 409);
    }
    return this.#apply(status, name, value);
  }

  #apply(status: Status, name: string, value: unknown): Handler {
    const { type_ } = status.primary ?? {};
    const [totp, , backupCodes] = typeof type_ === "object" ? type_.PasswordMfa : [[], [], 0];
    const wasDirty = status.dirty;
    status.dirty = true;
    switch (name) {
      case "password":
        if (value === WEAK_PASSWORD) {
          status.dirty = wasDirty;
          const problems = ["addanotherwordortwo", "avoidyearsthatareassociatedwithyou"];
          return this.#json({ passwordquality: problems }, 400);
        }
        status.primary =
          totp.length > 0 ? mfa(totp, backupCodes) : { uuid: randomUUID(), type_: "Password" };
        break;
      case "primaryremove":
        status.primary = null;
        break;
      case "totpgenerate":
        status.dirty = wasDirty;
        status.mfaregstate = {
          TotpCheck: {
            accountname: status.spn,
            issuer: "Example",
            secret: Array.from({ length: 32 }, (_, index) => index),
            algo: "sha256",
            step: 30,
            digits: 6,
          },
        };
        break;
      case "totpverify": {
        const [code, label] = v.parse(v.tuple([v.number(), v.string()]), value);
        status.dirty = wasDirty;
        if (String(code) === SHA1_CODE) {
          this.#label = label;
          status.mfaregstate = "TotpInvalidSha1";
        } else if (String(code) === TOTP_CODE) {
          return this.#addTotp(status, label);
        } else {
          return this.#status({ mfaregstate: "TotpTryAgain" });
        }
        break;
      }
      case "totpacceptsha1":
        return this.#addTotp(status, this.#label);
      case "totpremove": {
        const rest = totp.filter((label) => label !== value);
        status.primary =
          rest.length > 0 ? mfa(rest, backupCodes) : { uuid: randomUUID(), type_: "Password" };
        break;
      }
      case "cancelmfareg":
        status.dirty = wasDirty;
        status.mfaregstate = "None";
        break;
      case "backupcodegenerate":
        status.primary = mfa(totp, BACKUP_CODES.length);
        return this.#status({ mfaregstate: { BackupCodes: BACKUP_CODES } });
      case "backupcoderemove":
        status.primary = mfa(totp);
        break;
      case "passkeyinit":
      case "attestedpasskeyinit":
        status.dirty = wasDirty;
        status.mfaregstate = {
          [name === "passkeyinit" ? "Passkey" : "AttestedPasskey"]: creationOptions(),
        };
        break;
      case "passkeyfinish":
      case "attestedpasskeyfinish": {
        const [tag] = v.parse(FINISH, value);
        const passkey = { uuid: `33333333-0000-4000-8000-${Date.now()}`, tag };
        status.mfaregstate = "None";
        (name === "passkeyfinish" ? status.passkeys : status.attested_passkeys).push(passkey);
        break;
      }
      case "passkeyremove":
        status.passkeys = status.passkeys.filter(({ uuid }) => uuid !== value);
        break;
      case "attestedpasskeyremove":
        status.attested_passkeys = status.attested_passkeys.filter(({ uuid }) => uuid !== value);
        break;
      case "sshpublickey": {
        const [label, key] = v.parse(NAMED, value);
        status.sshkeys[label] = String(key);
        break;
      }
      case "sshpublickeyremove":
        status.sshkeys = Object.fromEntries(
          Object.entries(status.sshkeys).filter(([label]) => label !== value),
        );
        break;
      case "unixpassword":
        status.unixcred = { uuid: randomUUID(), type_: "Password" };
        break;
      case "unixpasswordremove":
        status.unixcred = null;
        break;
      default:
        throw new Error(`Unexpected change ${name}`);
    }
    return this.#status();
  }

  #label = "";

  #addTotp(status: Status, label: string): Handler {
    const { type_ } = status.primary ?? {};
    const [totp, , backupCodes] = typeof type_ === "object" ? type_.PasswordMfa : [[], [], 0];
    status.dirty = true;
    status.mfaregstate = "None";
    status.primary = mfa([...totp, label], backupCodes);
    return this.#status();
  }
}

const isPlainPassword = (primary: Primary | null) =>
  primary !== null && Object.values(primary).includes("Password");

function creationOptions() {
  return {
    publicKey: {
      rp: { id: "localhost", name: "Example" },
      user: { id: "ERERESIiQzOERFVVVVVVVQ", name: "alice@example.com", displayName: "Alice" },
      challenge: "c3ludGhldGljLWNoYWxsZW5nZQ",
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      timeout: 60_000,
      attestation: "direct",
      attestationFormats: ["packed", "tpm"],
      authenticatorSelection: {
        residentKey: "discouraged",
        requireResidentKey: false,
        userVerification: "required",
      },
    },
  };
}
