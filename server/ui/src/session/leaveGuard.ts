import { createContext, use, useEffect } from "react";

/** Asks the user before `leave` ends what they are doing. */
export type LeaveGuard = (leave: () => void) => void;

export const LeaveGuardContext = createContext<(guard: LeaveGuard | null) => void>(() => undefined);

/** Ask the user before they sign out, for as long as there is a guard. */
export function useLeaveGuard(guard: LeaveGuard | null): void {
  const setGuard = use(LeaveGuardContext);
  useEffect(() => {
    setGuard(guard);
    return () => setGuard(null);
  });
}
