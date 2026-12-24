import { LockOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { formatCountdown } from "./countdown";

/** Whether the session can make changes. This only informs, as the server decides. */
export function EditingStatus({ privilege }: Pick<AuthenticatedSession, "privilege">) {
  const { t } = useTranslation();
  switch (privilege.state) {
    case "active":
      return <EditingUnlocked expiresAt={privilege.expires_at} />;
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

function EditingUnlocked({ expiresAt }: { expiresAt: number }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  const remaining = expiresAt - now;

  return (
    <p className="flex min-h-10 shrink-0 items-center gap-2 rounded-md bg-editing px-3.5 font-semibold text-editing-foreground">
      <LockOpenIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
      <span className="max-md:sr-only">{t("editing.unlocked")}</span>
      {/* If this clock is ahead of the server's, the time is unknown but editing is still unlocked.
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
