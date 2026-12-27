import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "@/api/request";
import type { Details, Status } from "@/api/scimOutbound";
import { useSay } from "@/components/Toast";
import { useChange } from "@/entry/useChange";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { useSession } from "@/session/SessionGate";
import type { Trouble } from "./describe";
import { refreshProvisioning } from "./queries";
import { useErrorDescription } from "./texts";

export interface DestinationState {
  status: Status;
  /** Null if there are only numbers. */
  details: Details | null;
  /** What to call the application. */
  app: string;
  /** What is wrong, if anything is. */
  trouble: Trouble | null;
  /** Whether the status is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  /**
   * Whether the server has said what the user can change. It says that they can't change anything
   * until editing is unlocked, so controls are shown until then.
   */
  isKnown: boolean;
}

type Known = Pick<DestinationState, "isCurrent" | "isKnown">;

export interface Actions<Action> {
  /** The one whose dialog is open. */
  action: Action | null;
  isOffered: (action: Action) => boolean;
  /** Open the dialog, once editing is unlocked. */
  open: (action: Action) => void;
  close: () => void;
}

/** The dialogs of a page, each of which needs its own permission. */
export function useActions<Action>(
  { isCurrent, isKnown }: Known,
  isAllowed: (action: Action) => boolean,
): Actions<Action> {
  const { t } = useTranslation();
  const say = useSay();
  const [action, setAction] = useState<Action | null>(null);
  const open = useWhenUnlocked(isCurrent, (next: Action) =>
    isAllowed(next) ? setAction(next) : say(t("provisioning.denied")),
  );
  return {
    action,
    isOffered: (next) => !isKnown || isAllowed(next),
    open,
    close: () => setAction(null),
  };
}

/** Something that runs without a dialog, once editing is unlocked. */
export function useOperation<Target>(
  { isCurrent, app }: Pick<DestinationState, "isCurrent" | "app">,
  isAllowed: boolean,
  run: (target: Target) => Promise<void>,
  done: (target: Target) => string,
  /** Closes a dialog, which would hide the message from screen readers. */
  onEnd?: () => void,
): { start: (target: Target) => void; isPending: boolean } {
  const { t } = useTranslation();
  const announce = useSay();
  const say = (text: string) => {
    onEnd?.();
    announce(text);
  };
  const describe = useErrorDescription(app);
  const { submit, isPending } = useChange({
    change: run,
    onSuccess: (_result, target: Target) => say(done(target)),
    onError: (error) => say(describe(error)),
  });
  const start = useWhenUnlocked(isCurrent, (target: Target) =>
    isAllowed ? submit(target) : say(t("provisioning.denied")),
  );
  return { start, isPending };
}

export interface Check<Result> {
  /** Undefined until the answer is there. */
  result: Result | undefined;
  error: Error | null;
  /** The result is still right, as far as is known. */
  isReady: boolean;
  /** Somebody has changed the destination since the dialog was opened. */
  hasChanged: boolean;
  /** The user has made the change, so there is nothing more to check. */
  finish: () => void;
}

/** What a change would do, which the user has to see before they make it. */
export function useCheck<Result>(
  { destination, revision: latest }: Status,
  what: string,
  check: (signal: AbortSignal) => Promise<Result>,
): Check<Result> {
  const client = useQueryClient();
  const { privilege } = useSession();
  const [opened] = useState(latest);
  const [finished, setFinished] = useState<string | null>(null);
  const revision = finished ?? latest;
  const { data, error, isFetching } = useQuery({
    // Another change in this client is no reason to do this again.
    queryKey: ["provisioningCheck", destination, revision, what],
    queryFn: async ({ signal }) => {
      try {
        return await check(signal);
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 409) {
          // The status is old. With the new one, this begins again.
          void refreshProvisioning(client);
        }
        throw reason;
      }
    },
    enabled: privilege.state === "active",
    // The list must not change by itself while the user reads it.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return {
    result: data,
    error,
    isReady: data !== undefined && !error && !isFetching,
    hasChanged: revision !== opened,
    finish: () => setFinished(revision),
  };
}
