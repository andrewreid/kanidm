import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { getRegistrationStatus, type RegistrationStatus } from "@/api/dynamicRegistration";
import { getEntry } from "@/api/entry";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";
import type { Session } from "@/api/session";
import { refreshSession } from "@/session/queries";
import { useSession } from "@/session/SessionGate";

/** The change was not sent, because the access that it needs could not be confirmed. */
export class RegistrationCheckError extends Error {
  override name = "RegistrationCheckError";

  constructor(cause?: unknown) {
    super("Could not confirm the current access before the change", { cause });
  }
}

/** The change was not sent, because the user decided about something else. */
export const changedMeanwhile = (): ApiError => new ApiError(409, null);

/** Whether the server can have made the change that failed with this error. */
export const isUnconfirmed = (error: Error): boolean =>
  error instanceof ServerUnreachableError ||
  error instanceof InvalidResponseError ||
  (error instanceof ApiError && error.status >= 500);

/** Whether the server says that what the change is about is not there, or is different now. */
export const isChanged = (error: Error): boolean =>
  error instanceof ApiError && (error.status === 404 || error.status === 409);

/** Whether the server says that the user must not see this, or that it is not there. */
export const isHidden = (error: Error | null): error is ApiError =>
  error instanceof ApiError && (error.status === 403 || error.status === 404);

/**
 * Returns a function to call just before a change. It makes sure that the session and access are
 * still those that the user decided with, and returns the current settings. The server checks all of
 * this again.
 */
export function useConfirmAccess(resource: string): () => Promise<RegistrationStatus> {
  const client = useQueryClient();
  const session = useSession();
  const isShown = useRef(false);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  function check(current: Session | undefined) {
    if (
      !isShown.current ||
      current?.state !== "authenticated" ||
      current.uuid !== session.uuid ||
      current.expires_at !== session.expires_at ||
      current.privilege.state !== "active" ||
      session.privilege.state !== "active" ||
      current.privilege.expires_at !== session.privilege.expires_at
    ) {
      throw new RegistrationCheckError();
    }
  }

  return async () => {
    try {
      check(await refreshSession(client));
      const [entry, status] = await Promise.all([
        getEntry("oauth2_client", resource),
        getRegistrationStatus(resource),
      ]);
      // Somebody else can have signed in with another tab while these were loading.
      check(await refreshSession(client));
      if (entry.uuid !== resource || !entry.canChange("oauth2_rs_scope_map")) {
        throw new ApiError(403, null);
      }
      return status;
    } catch (error) {
      // Nothing was sent, so an error that could also mean the opposite has to look different.
      const isCertain = error instanceof ApiError && !isUnconfirmed(error);
      throw isCertain || error instanceof RegistrationCheckError
        ? error
        : new RegistrationCheckError(error);
    }
  };
}
