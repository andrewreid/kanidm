import { useEffect, useSyncExternalStore } from "react";
import type { LoginFlow, LoginState } from "./LoginFlow";

/** Follow the state of a login, and go to an external provider when it asks for that. */
export function useLoginState(flow: LoginFlow): LoginState {
  const state = useSyncExternalStore(flow.subscribe, flow.getState);
  const location = state.step.name === "leaving" ? state.step.location : null;
  useEffect(() => {
    if (location) {
      window.location.assign(location);
    }
  }, [location]);
  return state;
}

/** Call `onRestore` if the user comes back to this page from another one, and it was kept as it was. */
export function usePageRestore(onRestore: () => void): void {
  useEffect(() => {
    const handler = ({ persisted }: PageTransitionEvent) => {
      if (persisted) {
        onRestore();
      }
    };
    window.addEventListener("pageshow", handler);
    return () => window.removeEventListener("pageshow", handler);
  }, [onRestore]);
}
