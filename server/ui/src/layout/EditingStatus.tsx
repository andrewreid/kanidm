import { LockOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { formatCountdown } from "./countdown";

interface Props {
  privilege: AuthenticatedSession["privilege"];
  /** When the server last confirmed the privilege, by this clock. */
  checkedAt: number;
}

/** Whether the session can make changes. This only informs, as the server decides. */
export function EditingStatus({ privilege, checkedAt }: Props) {
  const { t } = useTranslation();
  switch (privilege.state) {
    case "active":
      return <EditingUnlocked expiresAt={privilege.expires_at} checkedAt={checkedAt} />;
    case "read_only":
      return (
        <p className="flex min-h-10 shrink-0 items-center rounded-sm bg-secondary px-3.5 text-xs font-medium">
          {t("editing.readOnly")}
        </p>
      );
    case "reauth_required":
      return null;
  }
}

function EditingUnlocked({ expiresAt, checkedAt }: { expiresAt: number; checkedAt: number }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const remaining = expiresAt - now;
  // If the server confirmed it after the end by this clock, this clock is ahead.
  if (remaining <= 0 && checkedAt < expiresAt) {
    return null;
  }

  return (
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
  );
}
