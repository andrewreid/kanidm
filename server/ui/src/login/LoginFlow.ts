import {
  chooseMethod,
  sendCredential,
  startLogin,
  startUnlock,
  type AuthResponse,
  type AuthState,
  type Challenge,
  type Credential,
  type Method,
} from "@/api/auth";
import { ApiError, InvalidResponseError } from "@/api/request";
import { KeyError, requestKey, type KeyFailure } from "./webauthn";

/** Why the server denied a login. The server sends fixed text, from `authsession/mod.rs`. */
const DENIED = new Map<string, DeniedReason>([
  ["incorrect password", "password"],
  ["incorrect totp", "totp"],
  ["invalid backup code", "backupcode"],
  ["invalid webauthn authentication", "key"],
  ["Account is temporarily locked", "locked"],
  ["Credential is temporarily locked", "locked"],
  ["account expired", "expired"],
  ["invalid credential state", "noCredentials"],
  ["password is in badlist", "unsafePassword"],
  ["the credential no longer meets account policy requirements", "policy"],
  // When unlocking, the credential that was used to sign in can't be used again.
  ["invalid credential message", "credential"],
]);
export type DeniedReason =
  | "password"
  | "totp"
  | "backupcode"
  | "key"
  | "locked"
  | "expired"
  | "noCredentials"
  | "unsafePassword"
  | "policy"
  | "credential"
  | "other";

/** The server no longer has this login, or another tab has begun one since. */
const INTERRUPTED = ["invalidsessionstate", "invalidauthstate", "au0001invalidstate"];

export type Failure =
  | { kind: "denied"; reason: DeniedReason }
  | { kind: "unknownUsername" }
  /** The account has only methods that this client does not support. */
  | { kind: "noMethod" }
  | { kind: "interrupted" }
  /** The server accepted the credentials, but the session shows no effect. */
  | { kind: "noEffect" }
  | { kind: "key"; failure: KeyFailure }
  | { kind: "error"; error: unknown };

export type Step =
  /** Only when signing in. */
  | { name: "username" }
  /** Only when unlocking, until the server says which credential to ask for. */
  | { name: "opening" }
  /** Only when signing in. */
  | { name: "method"; methods: Method[] }
  /** The code and password are sent together, although the server asks for one at a time. */
  | { name: "form"; code: "totp" | "backupcode" | null }
  | { name: "key"; key: "passkey" | "securitykey" }
  /** Only when signing in. The user is going to an external provider. */
  | { name: "leaving"; location: string }
  | { name: "done" };

export interface LoginState {
  step: Step;
  /** What the flow is waiting for. During a request, nothing else can begin. */
  waitingFor: "server" | "key" | null;
  /** Why the last attempt failed. The user can try again from the current step. */
  failure: Failure | null;
  /** Whether the account has another method to change to. */
  hasOtherMethods: boolean;
}

export type LoginOptions = (
  | {
      purpose: "signIn";
      /** The page to show after an external provider returns the browser. */
      returnTo: string;
    }
  | { purpose: "unlock" }
) & {
  /** Get the session from the server again, and return whether the login had its effect. */
  confirm: () => Promise<boolean>;
};

class DeniedError extends Error {
  override name = "DeniedError";
  readonly reason: DeniedReason;

  constructor(text: string) {
    super("The server denied the login");
    this.reason = DENIED.get(text) ?? "other";
  }
}

class FlowError extends Error {
  override name = "FlowError";
  readonly failure: Failure;

  constructor(failure: Failure) {
    super("The login can't continue");
    this.failure = failure;
  }
}

const unexpected = () => new InvalidResponseError(null, "This is not a valid next step");

/** The first credential that the server asks for with each method. */
const FIRST_CHALLENGE = {
  passkey: "passkey",
  passwordsecuritykey: "securitykey",
  passwordmfa: "totp",
  passwordbackupcode: "backupcode",
  password: "password",
} as const;

/** What the server is waiting for, if it has a login in progress. */
type Position = { id: string } & (
  { kind: "method" } | { kind: "credential"; challenge: Challenge }
);

/**
 * Signing in, or unlocking editing. Every failure ends the login on the server, except for one of a
 * passkey or security key in the browser. The next attempt then begins another login. Nothing is
 * sent again without the user asking for it.
 *
 * Passwords and codes are only arguments here, and never part of the state.
 */
export class LoginFlow {
  readonly #options: LoginOptions;
  readonly #initial: LoginState;
  readonly #listeners = new Set<() => void>();
  #state: LoginState;
  #run: AbortController | null = null;

  #username = "";
  #methods: Method[] = [];
  #method: Method | null = null;
  #position: Position | null = null;
  /** Where the chosen method begins, and so where to try again. */
  #firstStep: Step | null = null;

  constructor(options: LoginOptions) {
    this.#options = options;
    this.#initial = {
      step: { name: options.purpose === "signIn" ? "username" : "opening" },
      waitingFor: null,
      failure: null,
      hasOtherMethods: false,
    };
    this.#state = this.#initial;
  }

  readonly getState = (): LoginState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Begin to sign in. */
  submitUsername(username: string): Promise<void> {
    return this.#perform(async (signal) => {
      this.#username = username;
      this.#method = null;
      this.#firstStep = null;
      await this.#findMethods(signal);
      const [method, ...others] = this.#methods;
      if (method && others.length === 0) {
        this.#method = method;
        await this.#begin(signal);
        await this.#submitKeyIfAsked(signal);
      } else {
        this.#showMethods();
      }
    });
  }

  /** Begin to unlock editing. */
  open(): Promise<void> {
    return this.#perform((signal) => this.#begin(signal));
  }

  chooseMethod(method: Method): Promise<void> {
    return this.#perform(async (signal) => {
      this.#method = method;
      await this.#begin(signal);
      await this.#submitKeyIfAsked(signal);
    });
  }

  /** Send the credentials of the current form. */
  submitForm({ code, password }: { code: string; password: string }): Promise<void> {
    const { step } = this.#state;
    if (step.name !== "form") {
      return Promise.resolve();
    }
    return this.#perform(async (signal) => {
      if (this.#position?.kind !== "credential") {
        await this.#begin(signal);
        const { step: next } = this.#state;
        if (next.name !== "form" || next.code !== step.code) {
          // The user's credentials have changed since.
          return;
        }
      }
      await this.#authenticate(signal, async () => {
        if (step.code) {
          const credential = step.code === "totp" ? { totp: Number(code) } : { backupcode: code };
          await this.#answerBeforePassword(credential, signal);
        }
        await this.#answerLast({ password }, signal);
      });
    });
  }

  /** Ask for the passkey or security key of the current step. */
  submitKey(): Promise<void> {
    return this.#perform(async (signal) => {
      if (this.#position?.kind !== "credential") {
        await this.#begin(signal);
      }
      await this.#submitKeyIfAsked(signal);
    });
  }

  /** Choose another method. This stops waiting for a passkey or security key. */
  changeMethod(): void {
    if (this.#state.waitingFor !== "server") {
      this.#stop();
      this.#showMethods();
      this.#set({ waitingFor: null, failure: null });
    }
  }

  /** Go back to the username. This stops waiting for a passkey or security key. */
  changeUsername(): void {
    if (this.#state.waitingFor !== "server") {
      this.reset();
    }
  }

  /** Forget the login, and stop waiting. */
  reset(): void {
    this.#stop();
    this.#methods = [];
    this.#set(this.#initial);
  }

  #stop(): void {
    this.#run?.abort();
    this.#run = null;
    this.#method = null;
    this.#position = null;
    this.#firstStep = null;
  }

  #set(change: Partial<LoginState>): void {
    this.#state = { ...this.#state, ...change };
    this.#listeners.forEach((listener) => listener());
  }

  #showMethods(): void {
    this.#method = null;
    this.#firstStep = null;
    this.#set({ step: { name: "method", methods: this.#methods }, hasOtherMethods: false });
  }

  /** Run one action at a time. An action that was stopped has no further effect here. */
  async #perform(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.#run) {
      return;
    }
    const run = new AbortController();
    this.#run = run;
    this.#set({ waitingFor: "server", failure: null });
    try {
      await action(run.signal);
      if (this.#run === run) {
        this.#run = null;
        this.#set({ waitingFor: null });
      }
    } catch (error) {
      if (this.#run === run) {
        this.#run = null;
        this.#fail(error);
      }
    }
  }

  #fail(error: unknown): void {
    if (error instanceof KeyError) {
      // The server is still waiting for it.
      this.#set({ waitingFor: null, failure: { kind: "key", failure: error.failure } });
      return;
    }
    this.#position = null;
    this.#set({
      waitingFor: null,
      failure: failureFrom(error),
      ...(this.#firstStep && { step: this.#firstStep }),
    });
    if (error instanceof ApiError && error.status === 401) {
      // The session has ended.
      void this.#hasEffect();
    }
  }

  /** The session shows whether a login had its effect, even if its answer was lost. */
  async #hasEffect(): Promise<boolean> {
    try {
      return await this.#options.confirm();
    } catch {
      return false;
    }
  }

  async #findMethods(signal: AbortSignal): Promise<void> {
    this.#position = null;
    if (this.#options.purpose !== "signIn") {
      throw unexpected();
    }
    const { returnTo } = this.#options;
    const { sessionid, state } = await startLogin(this.#username, returnTo, signal).catch(
      (error: unknown) => {
        // A 404 from anything but Kanidm has no operation ID.
        const isUnknown =
          error instanceof ApiError && error.status === 404 && error.operationId !== null;
        throw isUnknown ? new FlowError({ kind: "unknownUsername" }) : error;
      },
    );
    signal.throwIfAborted();
    if (state.kind === "denied") {
      throw new DeniedError(state.reason);
    }
    if (state.kind !== "choose") {
      throw unexpected();
    }
    if (state.methods.length === 0) {
      throw new FlowError({ kind: "noMethod" });
    }
    this.#methods = state.methods;
    this.#position = { id: sessionid, kind: "method" };
  }

  /** Reach the first credential of the chosen method, or of unlocking. */
  async #begin(signal: AbortSignal): Promise<void> {
    const method = this.#method;
    let response: AuthResponse;
    if (this.#options.purpose === "unlock") {
      response = await startUnlock(signal);
      signal.throwIfAborted();
    } else {
      if (!method) {
        throw unexpected();
      }
      if (this.#position?.kind !== "method") {
        await this.#findMethods(signal);
        if (!this.#methods.includes(method)) {
          this.#showMethods();
          return;
        }
      }
      response = await this.#continue(chooseMethod(method, signal), signal);
    }

    const { sessionid, state } = response;
    if (state.kind === "external" && method === "oauth2trust") {
      this.#set({ step: { name: "leaving", location: state.location } });
      return;
    }
    const challenge = expectChallenge(state);
    if (method && (method === "oauth2trust" || FIRST_CHALLENGE[method] !== challenge.kind)) {
      throw unexpected();
    }
    this.#position = { id: sessionid, kind: "credential", challenge };
    this.#firstStep = stepFor(challenge);
    this.#set({ step: this.#firstStep, hasOtherMethods: this.#methods.length > 1 });
  }

  async #submitKeyIfAsked(signal: AbortSignal): Promise<void> {
    if (this.#position?.kind !== "credential") {
      return;
    }
    const { challenge } = this.#position;
    if (challenge.kind !== "passkey" && challenge.kind !== "securitykey") {
      return;
    }
    this.#set({ waitingFor: "key" });
    const assertion = await requestKey(challenge.request, signal);
    this.#set({ waitingFor: "server" });
    await this.#authenticate(signal, async () => {
      if (challenge.kind === "passkey") {
        await this.#answerLast({ passkey: assertion }, signal);
      } else {
        await this.#answerBeforePassword({ securitykey: assertion }, signal);
        this.#set({ step: { name: "form", code: null } });
      }
    });
  }

  /** Send credentials. After an error other than a denial, only the session shows the outcome. */
  async #authenticate(signal: AbortSignal, send: () => Promise<void>): Promise<void> {
    try {
      await send();
    } catch (error) {
      if (error instanceof DeniedError) {
        throw error;
      }
      const isDone = await this.#hasEffect();
      signal.throwIfAborted();
      if (!isDone) {
        throw error;
      }
      this.#set({ step: { name: "done" } });
    }
  }

  async #answerBeforePassword(credential: Credential, signal: AbortSignal): Promise<void> {
    const { sessionid, state } = await this.#continue(sendCredential(credential), signal);
    const challenge = expectChallenge(state);
    if (challenge.kind !== "password") {
      throw unexpected();
    }
    this.#position = { id: sessionid, kind: "credential", challenge };
  }

  async #answerLast(credential: Credential, signal: AbortSignal): Promise<void> {
    const { state } = await this.#continue(sendCredential(credential), signal);
    if (state.kind === "denied") {
      throw new DeniedError(state.reason);
    }
    if (state.kind !== "success") {
      throw unexpected();
    }
    const hasEffect = await this.#options.confirm();
    signal.throwIfAborted();
    if (!hasEffect) {
      throw new FlowError({ kind: "noEffect" });
    }
    this.#set({ step: { name: "done" } });
  }

  /** Wait for the answer to a later step, which must be from the same login. */
  async #continue(answer: Promise<AuthResponse>, signal: AbortSignal): Promise<AuthResponse> {
    const id = this.#position?.id;
    try {
      const response = await answer;
      signal.throwIfAborted();
      // Tabs share the cookie, so a login that began in another one replaces this one.
      if (response.sessionid !== id) {
        throw new FlowError({ kind: "interrupted" });
      }
      return response;
    } catch (error) {
      if (error instanceof ApiError && error.code && INTERRUPTED.includes(error.code)) {
        throw new FlowError({ kind: "interrupted" });
      }
      throw error;
    }
  }
}

function expectChallenge(state: AuthState): Challenge {
  if (state.kind === "denied") {
    throw new DeniedError(state.reason);
  }
  if (state.kind !== "continue") {
    throw unexpected();
  }
  return state.challenge;
}

function stepFor(challenge: Challenge): Step {
  switch (challenge.kind) {
    case "password":
      return { name: "form", code: null };
    case "totp":
    case "backupcode":
      return { name: "form", code: challenge.kind };
    case "passkey":
    case "securitykey":
      return { name: "key", key: challenge.kind };
  }
}

function failureFrom(error: unknown): Failure {
  if (error instanceof DeniedError) {
    return { kind: "denied", reason: error.reason };
  }
  return error instanceof FlowError ? error.failure : { kind: "error", error };
}
