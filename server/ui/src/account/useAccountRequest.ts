import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { Solution } from "@/api/accountRequest";
import { solveChallenge } from "./proofOfWork";

/** The browser has one challenge at a time, as the server sets a cookie for it. */
const LOCK = "kanidm-account-request";

/**
 * Send a request that needs a solved challenge. This stops if the user leaves before it is sent, and
 * waits while another tab does the same.
 */
export function useAccountRequest<Details extends { email: string }>(
  send: (details: Details, solution: Solution) => Promise<null>,
) {
  const run = useRef<AbortController>(null);
  useEffect(() => () => run.current?.abort(), []);
  return useMutation({
    mutationFn: async (details: Details) => {
      const controller = new AbortController();
      run.current = controller;
      const { signal } = controller;
      return navigator.locks.request(LOCK, { signal }, async () =>
        send(details, await solveChallenge(details.email, signal)),
      );
    },
    gcTime: 0,
  });
}
