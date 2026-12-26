import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { accountOf, checkSessionOnReturn, refreshSession, sessionQuery } from "@/session/queries";
import { AuthoriseFlow, type AuthoriseState } from "./AuthoriseFlow";

/** Follow a transaction while the page is shown. */
export function useAuthorise(tx: string): { flow: AuthoriseFlow; state: AuthoriseState } {
  const client = useQueryClient();
  const [flow] = useState(
    () =>
      new AuthoriseFlow({
        tx,
        getSession: () => refreshSession(client),
        // Going back from the application then does not lead here.
        open: (address) => window.location.replace(address),
      }),
  );
  const state = useSyncExternalStore(flow.subscribe, flow.getState);

  useEffect(() => {
    const start = () => void flow.refresh();
    const stop = () => flow.stop();
    // The browser can keep the page as it was, and show it again later.
    const restore = ({ persisted }: PageTransitionEvent) => persisted && start();
    window.addEventListener("pagehide", stop);
    window.addEventListener("pageshow", restore);
    start();
    return () => {
      window.removeEventListener("pagehide", stop);
      window.removeEventListener("pageshow", restore);
      stop();
    };
  }, [flow]);

  return { flow, state };
}

/** Keep the session up to date, and ask for the step again when the account changes. */
export function AccountCheck({ flow, state }: { flow: AuthoriseFlow; state: AuthoriseState }) {
  const client = useQueryClient();
  // The flow has just read it.
  const { data: session } = useQuery({ ...sessionQuery, refetchOnMount: false });
  const account = session && accountOf(session);
  // The account can also change during a request.
  const isIdle = state.waitingFor === null;

  useEffect(() => checkSessionOnReturn(client), [client]);
  useEffect(() => {
    if (account !== undefined && isIdle) {
      flow.checkAccount(account);
    }
  }, [flow, account, isIdle]);
  return null;
}
