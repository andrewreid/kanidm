import { LockIcon, LockOpenIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Button } from "@/components/ui/button";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { formatCountdown } from "./countdown";

interface Props {
  privilege: AuthenticatedSession["privilege"];
  /** When the server last confirmed the privilege, by this clock. */
  checkedAt: number;
}

/** Whether the session can make changes. This only informs, as the server decides. */
export function EditingStatus({ privilege, checkedAt }: Props) {
  const { t } = useTranslation();
  const unlock = useUnlockEditing();
  const expiresAt = privilege.state === "active" ? privilege.expires_at : null;
  const now = Math.max(useClock(expiresAt !== null), checkedAt);
  const remaining = expiresAt === null ? 0 : expiresAt - now;
  // If the server confirmed it after the end by this clock, this clock is ahead.
  const isUnlocked = expiresAt !== null && (remaining > 0 || checkedAt >= expiresAt);

  return (
    <>
      <LockAnnouncement isUnlocked={isUnlocked} />
      {isUnlocked && (
        <p className="flex min-h-10 shrink-0 items-center gap-2 rounded-md bg-editing px-3.5 font-semibold text-editing-foreground">
          <LockOpenIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
          <span className="max-md:sr-only">{t("editing.unlocked")}</span>
          {/* If this clock is ahead of the server's, the time that is left is unknown.
              Screen readers do not announce the changes of a timer. */}
          {remaining > 0 && (
            <span
              role="timer"
              aria-label={t("editing.timeLeft")}
              className="font-mono text-sm font-medium"
            >
              {formatCountdown(remaining)}
            </span>
          )}
        </p>
      )}
      {privilege.state === "read_only" && (
        <p className="flex min-h-10 shrink-0 items-center rounded-sm bg-secondary px-3.5 text-xs font-medium">
          {t("editing.readOnly")}
        </p>
      )}
      {privilege.state === "reauth_required" && (
        <Button variant="outline" onClick={() => unlock()}>
          <LockIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
          {t("unlock.title")}
        </Button>
      )}
    </>
  );
}

/** The current time, while it is needed. */
function useClock(isRunning: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!isRunning) {
      return undefined;
    }
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isRunning]);
  return now;
}

/** Tell screen readers when editing unlocks or locks, but not the state that a page opens with. */
function LockAnnouncement({ isUnlocked }: { isUnlocked: boolean }) {
  const { t } = useTranslation();
  const wasUnlocked = useRef(isUnlocked);
  const [text, setText] = useState("");
  useEffect(() => {
    if (wasUnlocked.current !== isUnlocked) {
      wasUnlocked.current = isUnlocked;
      setText(isUnlocked ? t("editing.unlocked") : t("editing.locked"));
    }
  }, [isUnlocked, t]);
  // Dialogs hide the rest of the page from screen readers, except for elements with this attribute.
  return (
    <p aria-live="polite" className="sr-only">
      {text}
    </p>
  );
}
