import {
  cancel,
  commit,
  getStatus,
  hasExpired,
  isOutOfStep,
  prepare,
  wasChangedElsewhere,
  wasLinkTaken,
  type Change,
  type Opened,
  type Status,
} from "@/api/credentials";
import { ApiError } from "@/api/request";
import { NOTHING_REPLACED, addReplaced, summarise, type Replaced, type Summary } from "./changes";

/** The server ends a credential session after this time. */
const LIFETIME_MS = 15 * 60_000;
/** Check just after the end and not just before it. */
const MARGIN_MS = 1000;
const CHECK_AGAIN_MS = 30_000;
/** The server may still be busy with a request whose answer was lost. */
const BUSY_MS = 1000;

/** Why a credential session ended without the user. */
export type EndReason =
  | "timeout"
  /** Somebody opened the link again, or turned it off. */
  | "linkTaken"
  /** Something else changed the credentials, which saving would undo. */
  | "changedElsewhere"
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
      /** The user would lose something by leaving, even if `changes` does not show it yet. */
      hasChanges: boolean;
      /** The answer to the last change was lost. `check` finds out what became of it. */
      isUnsure: boolean;
      /** A change is in progress, so `changes` is about to be out of date. */
      isPreparing: boolean;
      /** Everything waits while the changes are saved. */
      isSaving: boolean;
      /** Nothing was saved, as `changes` has more than the user could see when they decided. */
      hasAnotherChange: boolean;
      /** The user has not seen the new backup codes, and saving would end the old ones. */
      hasUnseenCodes: boolean;
      /** Why the last change or saving did not work. */
      error: unknown;
    }
  | { name: "ended"; reason: EndReason }
  | { name: "saved" };

interface CurrentSession {
  /** Lets anybody who has it change the credentials. It is only kept here. */
  token: string;
  before: Status;
  /** What the server last said. */
  status: Status;
  replaced: Replaced;
  /** How many changes are in progress. */
  preparing: number;
  /** The answer to this change was lost, so the server may have prepared it since `before`. */
  lost: { change: Change; before: Status } | null;
  hasUnseenCodes: boolean;
  /** The user has decided to save. This continues if they leave. */
  isSaving: boolean;
  /** The answer to saving was lost. */
  isUnconfirmed: boolean;
}

/** Only an answer from the server shows that it did not do something. */
const isOutcomeUnknown = (error: unknown) => !(error instanceof ApiError);

/** The changes that belong to something that is already being added. */
function continuesRegistration(change: Change): boolean {
  return typeof change === "string"
    ? change === "totpacceptsha1"
    : "totpverify" in change || "passkeyfinish" in change || "attestedpasskeyfinish" in change;
}

/** The changes that only begin to add something. */
const beginsRegistration = (change: Change) =>
  change === "totpgenerate" || change === "passkeyinit" || change === "attestedpasskeyinit";

/** Whether something is being added that has to end before another change. */
const isRegistering = ({ registration: { kind } }: Status) =>
  kind !== "none" && kind !== "backupCodes";

/** Whether the credentials are the same, apart from what is being added. */
const isSame = (a: Status, b: Status) =>
  JSON.stringify({ ...a, registration: null }) === JSON.stringify({ ...b, registration: null });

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
      this.#session = {
        token,
        before: status,
        status,
        replaced: NOTHING_REPLACED,
        preparing: 0,
        lost: null,
        hasUnseenCodes: false,
        isSaving: false,
        isUnconfirmed: false,
      };
      this.#show(this.#session);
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
    this.#run += 1;
    this.#session = null;
    this.#queue = Promise.resolve();
    clearTimeout(this.#timer);
    this.#set({ name: "idle" });
    // What the user has decided to save is not undone.
    if (session && !session.isSaving) {
      // Without this, the server ends it later.
      void cancel(session.token).catch(() => null);
    }
  }

  /**
   * Prepare a change, after any that are in progress. Returns null if the credential session has
   * ended, which the state then shows. Throws if the server refused the change.
   */
  async prepare(change: Change): Promise<Status | null> {
    const session = this.#session;
    if (!session || session.isSaving) {
      return null;
    }
    session.preparing += 1;
    this.#show(session);
    try {
      return await this.#enqueue(async () => this.#prepareNext(session, change));
    } finally {
      session.preparing -= 1;
      this.#show(session);
    }
  }

  async #prepareNext(session: CurrentSession, change: Change): Promise<Status | null> {
    await this.#findLost(session);
    if (isRegistering(session.status) && !continuesRegistration(change)) {
      // The server refuses it until then.
      session.status = await prepare(session.token, "cancelmfareg");
    }
    if (this.#session !== session) {
      // The user has left since.
      return null;
    }
    try {
      session.status = await prepare(session.token, change);
    } catch (error) {
      if (isOutcomeUnknown(error) && !beginsRegistration(change)) {
        session.lost = { change, before: session.status };
      }
      throw error;
    }
    session.replaced = addReplaced(session.replaced, change);
    if (change === "backupcodegenerate" || !session.status.primary?.backupCodes) {
      session.hasUnseenCodes = false;
    }
    this.#clearError(session);
    return session.status;
  }

  /** Find out what became of the change whose answer was lost, and whether it was prepared. */
  async #findLost(session: CurrentSession): Promise<boolean> {
    const { lost } = session;
    if (lost === null) {
      return false;
    }
    session.status = await getStatus(session.token);
    session.lost = null;
    const wasPrepared = !isSame(lost.before, session.status);
    if (wasPrepared) {
      session.replaced = addReplaced(session.replaced, lost.change);
      session.hasUnseenCodes ||= lost.change === "backupcodegenerate";
    }
    this.#clearError(session);
    return wasPrepared;
  }

  /** Find out whether the server prepared the change whose answer was lost, and show it if so. */
  async check(): Promise<void> {
    const session = this.#session;
    if (!session || session.isSaving) {
      return;
    }
    session.preparing += 1;
    this.#show(session);
    try {
      const hasAnotherChange = await this.#enqueue(async () => this.#findLost(session));
      this.#update(session, { hasAnotherChange: hasAnotherChange === true });
    } catch (error) {
      this.#update(session, { error });
    } finally {
      session.preparing -= 1;
      this.#show(session);
    }
  }

  /** Forget the passkey or authenticator that is being added, if there is one. */
  cancelRegistration(): void {
    void this.#enqueue(async (session) => {
      if (isRegistering(session.status)) {
        session.status = await prepare(session.token, "cancelmfareg");
        this.#show(session);
      }
      // If this fails, the next change does it.
    }).catch(() => null);
  }

  /** The same as `prepare`, but the state shows the error. */
  async apply(change: Change): Promise<void> {
    const session = this.#session;
    try {
      await this.prepare(change);
    } catch (error) {
      this.#update(session, { error });
    }
  }

  /** Save the changes that the state shows. If it turns out that there are more, show them first. */
  async save(): Promise<void> {
    const session = this.#session;
    if (!session || session.preparing > 0 || session.isSaving || session.hasUnseenCodes) {
      return;
    }
    session.isSaving = true;
    this.#show(session);
    this.#update(session, { error: null, hasAnotherChange: false });
    try {
      const hasAnotherChange = await this.#enqueue(async (_, isCurrent) => {
        if (await this.#findLost(session)) {
          return true;
        }
        await commit(session.token).catch((error: unknown) => {
          session.isUnconfirmed ||= isOutcomeUnknown(error);
          throw error;
        });
        if (isCurrent()) {
          clearTimeout(this.#timer);
          this.#session = null;
          this.#set({ name: "saved" });
        }
        return false;
      });
      session.isSaving = false;
      this.#show(session);
      this.#update(session, { hasAnotherChange: hasAnotherChange === true });
    } catch (error) {
      session.isSaving = false;
      this.#show(session);
      this.#update(session, { error });
    }
  }

  #enqueue<Result>(
    task: (session: CurrentSession, isCurrent: () => boolean) => Promise<Result>,
  ): Promise<Result | null> {
    const session = this.#session;
    const isCurrent = () => session !== null && this.#session === session;
    const result = this.#queue.then(async () => {
      if (!session || !(isCurrent() || session.isSaving)) {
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
    if (wasLinkTaken(error) || wasChangedElsewhere(error)) {
      this.#end(wasLinkTaken(error) ? "linkTaken" : "changedElsewhere");
      return true;
    }
    if (!hasExpired(error)) {
      if (!isOutOfStep(error)) {
        return false;
      }
      try {
        session.status = await getStatus(session.token).catch(async (statusError: unknown) => {
          if (!isOutOfStep(statusError)) {
            throw statusError;
          }
          // The server has the same answer while it is busy with this session.
          await new Promise((resolve) => setTimeout(resolve, BUSY_MS));
          return getStatus(session.token);
        });
        this.#show(session);
        return false;
      } catch (statusError) {
        if (!isOutOfStep(statusError) && !hasExpired(statusError)) {
          return false;
        }
      }
    }
    if (this.#session === session) {
      this.#end(session.isUnconfirmed ? "unconfirmed" : "timeout");
    }
    return true;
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

  /** Show a session, unless it is not the current one any more. */
  #show(session: CurrentSession): void {
    if (this.#session !== session) {
      return;
    }
    const { before, status, replaced, isSaving, hasUnseenCodes } = session;
    const shown = this.#state.name === "open" ? this.#state : null;
    this.#set({
      name: "open",
      error: shown?.error ?? null,
      hasAnotherChange: shown?.hasAnotherChange ?? false,
      status,
      changes: summarise(before, status, replaced),
      hasChanges: status.isDirty || session.preparing > 0 || session.lost !== null,
      isUnsure: session.lost !== null,
      isPreparing: session.preparing > 0,
      isSaving,
      hasUnseenCodes,
    });
  }

  /** The server has answered again. */
  #clearError(session: CurrentSession): void {
    this.#show(session);
    this.#update(session, { error: null, hasAnotherChange: false });
  }

  /** Change what a session shows, unless it is not the current one any more. */
  #update(
    session: CurrentSession | null,
    change: { hasAnotherChange?: boolean; error?: unknown },
  ): void {
    if (this.#session === session && this.#state.name === "open") {
      this.#set({ ...this.#state, ...change });
    }
  }

  #set(state: EditorState): void {
    this.#state = state;
    this.#listeners.forEach((listener) => listener());
  }
}
