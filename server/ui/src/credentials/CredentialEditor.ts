import {
  cancel,
  commit,
  getStatus,
  isOutOfStep,
  prepare,
  wasLinkTaken,
  type Change,
  type Opened,
  type Status,
} from "@/api/credentials";
import { ServerUnreachableError } from "@/api/request";
import { NOTHING_REPLACED, addReplaced, summarise, type Replaced, type Summary } from "./changes";

/** The server ends a credential session after this time. */
const LIFETIME_MS = 15 * 60_000;
/** Check just after the end and not just before it. */
const MARGIN_MS = 1000;
const CHECK_AGAIN_MS = 30_000;

/** Why a credential session ended without the user. */
export type EndReason =
  | "timeout"
  /** Somebody opened the link again, or turned it off. */
  | "linkTaken"
  /** The answer to saving was lost, so the changes may have been saved. */
  | "unconfirmed";

export type EditorState =
  /** The editor has not started, or was stopped. */
  | { name: "idle" }
  | { name: "opening" }
  | { name: "failed"; error: unknown }
  | {
      name: "open";
      status: Status;
      changes: Summary;
      /** Everything waits while the changes are saved. */
      isSaving: boolean;
      /** Why the last change or saving did not work. */
      error: unknown;
    }
  | { name: "ended"; reason: EndReason }
  | { name: "saved" };

interface CurrentSession {
  /** Lets anybody who has it change the credentials. It is only kept here. */
  token: string;
  before: Status;
  replaced: Replaced;
  /** The answer to saving was lost. */
  isUnconfirmed: boolean;
}

/** The changes that belong to something that is already being added. */
function continuesRegistration(change: Change): boolean {
  return typeof change === "string"
    ? change === "totpacceptsha1"
    : "totpverify" in change || "passkeyfinish" in change || "attestedpasskeyfinish" in change;
}

/**
 * Prepares changes to credentials on the server, and saves them together. The server decides what is
 * possible, and nothing changes until the user saves.
 */
export class CredentialEditor {
  readonly #open: () => Promise<Opened>;
  readonly #listeners = new Set<() => void>();
  #state: EditorState = { name: "idle" };
  #session: CurrentSession | null = null;
  /** The server refuses requests for a credential session that is already answering one. */
  #queue: Promise<unknown> = Promise.resolve();
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** This changes whenever the editor starts or stops. */
  #run = 0;

  /** `open` begins a credential session. */
  constructor(open: () => Promise<Opened>) {
    this.#open = open;
  }

  readonly getState = (): EditorState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Begin with the credentials as they are, and forget any changes. */
  async start(): Promise<void> {
    this.stop();
    const run = this.#run;
    this.#set({ name: "opening" });
    try {
      const { token, status } = await this.#open();
      if (this.#run !== run) {
        // The user has left since.
        await cancel(token).catch(() => null);
        return;
      }
      this.#session = { token, before: status, replaced: NOTHING_REPLACED, isUnconfirmed: false };
      this.#show(status);
      this.#checkLater(LIFETIME_MS + MARGIN_MS);
    } catch (error) {
      if (this.#run === run) {
        this.#set({ name: "failed", error });
      }
    }
  }

  /** End the credential session without saving. Call this when the user leaves. */
  stop(): void {
    const session = this.#session;
    // What the user decided to save is not undone.
    const isSaving = this.#state.name === "open" && this.#state.isSaving;
    this.#run += 1;
    this.#session = null;
    this.#queue = Promise.resolve();
    clearTimeout(this.#timer);
    this.#set({ name: "idle" });
    if (session && !isSaving) {
      // Without this, the server ends it later.
      void cancel(session.token).catch(() => null);
    }
  }

  /**
   * Prepare a change, after any that are in progress. Returns null if the credential session has
   * ended, which the state then shows. Throws if the server refused the change.
   */
  async prepare(change: Change): Promise<Status | null> {
    return this.#enqueue(async (session, isCurrent) => {
      if (this.#isRegistering() && !continuesRegistration(change)) {
        // The server refuses it until then.
        await prepare(session.token, "cancelmfareg");
      }
      const next = await prepare(session.token, change);
      if (!isCurrent()) {
        return null;
      }
      session.replaced = addReplaced(session.replaced, change);
      this.#show(next);
      return next;
    });
  }

  /** Forget the passkey or authenticator that is being added, if there is one. */
  cancelRegistration(): void {
    void this.#enqueue(async (session, isCurrent) => {
      if (this.#isRegistering()) {
        const status = await prepare(session.token, "cancelmfareg");
        if (isCurrent()) {
          this.#show(status);
        }
      }
      // If this fails, the next change does it.
    }).catch(() => null);
  }

  /** The same as `prepare`, but the state shows the error. */
  async apply(change: Change): Promise<void> {
    try {
      await this.prepare(change);
    } catch (error) {
      this.#update({ error });
    }
  }

  async save(): Promise<void> {
    this.#update({ isSaving: true, error: null });
    try {
      await this.#enqueue(async (session, isCurrent) => {
        await commit(session.token);
        if (isCurrent()) {
          clearTimeout(this.#timer);
          this.#session = null;
          this.#set({ name: "saved" });
        }
        return null;
      });
    } catch (error) {
      if (this.#session && error instanceof ServerUnreachableError) {
        this.#session.isUnconfirmed = true;
      }
      this.#update({ isSaving: false, error });
    }
  }

  #isRegistering(): boolean {
    const kind = this.#state.name === "open" ? this.#state.status.registration.kind : "none";
    return kind !== "none" && kind !== "backupCodes";
  }

  #enqueue<Result>(
    task: (session: CurrentSession, isCurrent: () => boolean) => Promise<Result>,
  ): Promise<Result | null> {
    const session = this.#session;
    const isCurrent = () => session !== null && this.#session === session;
    const result = this.#queue.then(async () => {
      if (!session || !isCurrent()) {
        return null;
      }
      try {
        return await task(session, isCurrent);
      } catch (error) {
        if (!isCurrent() || (await this.#checkEnd(session, error))) {
          return null;
        }
        throw error;
      }
    });
    this.#queue = result.catch(() => null);
    return result;
  }

  /** Whether the credential session has ended, as far as an error can show that. */
  async #checkEnd(session: CurrentSession, error: unknown): Promise<boolean> {
    if (wasLinkTaken(error)) {
      this.#end("linkTaken");
      return true;
    }
    if (!isOutOfStep(error)) {
      return false;
    }
    try {
      const status = await getStatus(session.token);
      if (this.#session === session) {
        this.#show(status);
      }
      return false;
    } catch (statusError) {
      if (!isOutOfStep(statusError)) {
        return false;
      }
      if (this.#session === session) {
        this.#end(session.isUnconfirmed ? "unconfirmed" : "timeout");
      }
      return true;
    }
  }

  #end(reason: EndReason): void {
    clearTimeout(this.#timer);
    this.#session = null;
    this.#set({ name: "ended", reason });
  }

  /** Ask the server whether the credential session has ended, as the clock here can be wrong. */
  #checkLater(delay: number): void {
    this.#timer = setTimeout(() => {
      void this.#enqueue(async (session, isCurrent) => {
        await getStatus(session.token);
        if (isCurrent()) {
          this.#checkLater(CHECK_AGAIN_MS);
        }
      }).catch(() => this.#checkLater(CHECK_AGAIN_MS));
    }, delay);
  }

  #show(status: Status): void {
    if (this.#session) {
      const { before, replaced } = this.#session;
      const changes = summarise(before, status, replaced);
      const isSaving = this.#state.name === "open" && this.#state.isSaving;
      this.#set({ name: "open", status, changes, isSaving, error: null });
    }
  }

  #update(change: { isSaving?: boolean; error?: unknown }): void {
    if (this.#state.name === "open") {
      this.#set({ ...this.#state, ...change });
    }
  }

  #set(state: EditorState): void {
    this.#state = state;
    this.#listeners.forEach((listener) => listener());
  }
}
