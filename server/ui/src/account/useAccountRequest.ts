import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import type { Solution } from "@/api/accountRequest";
import { solveChallenge } from "./proofOfWork";

/** Send a request that needs a solved challenge. This stops if the user leaves before it is sent. */
export function useAccountRequest<Details extends { email: string }>(
  send: (details: Details, solution: Solution) => Promise<null>,
) {
  const run = useRef<AbortController>(null);
  useEffect(() => () => run.current?.abort(), []);
  return useMutation({
    mutationFn: async (details: Details) => {
      const controller = new AbortController();
      run.current = controller;
      return send(details, await solveChallenge(details.email, controller.signal));
    },
    gcTime: 0,
  });
}
