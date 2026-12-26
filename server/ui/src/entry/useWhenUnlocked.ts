import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSay } from "@/components/Toast";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession } from "@/session/SessionGate";

/**
 * Begin something that needs editing to be unlocked, such as opening a form. The server says that
 * nothing is permitted until then, so `begin` runs once `isCurrent` says that this is up to date.
 */
export function useWhenUnlocked<Action>(
  isCurrent: boolean,
  begin: (action: Action) => void,
): (action: Action) => void {
  const { t } = useTranslation();
  const say = useSay();
  const { state } = useSession().privilege;
  const unlock = useUnlockEditing();
  const [wanted, setWanted] = useState<{ action: Action; opener: Element | null } | null>(null);
  // What the user asked for begins once, even if the entry is loaded again later.
  const begun = useRef<typeof wanted>(null);
  const onReady = useEffectEvent(({ action, opener }: NonNullable<typeof wanted>) => {
    if (opener instanceof HTMLElement) {
      // The dialog for unlocking had the focus. What begins now returns it here in the end.
      opener.focus();
    }
    begin(action);
  });
  const isReady = state === "active" && isCurrent;
  if (wanted && state !== "active") {
    // Otherwise it would begin again the next time.
    setWanted(null);
  }
  useEffect(() => {
    if (wanted && isReady && wanted !== begun.current) {
      begun.current = wanted;
      onReady(wanted);
    }
  }, [wanted, isReady]);

  return (action) => {
    const opener = document.activeElement;
    const want = () => setWanted({ action, opener });
    if (state === "read_only") {
      say(t("editing.readOnlyHint"));
    } else if (state === "active") {
      want();
    } else {
      unlock(want);
    }
  };
}
