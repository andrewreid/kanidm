import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Page } from "@/layout/Page";
import { useSession } from "@/session/SessionGate";

function formatTime(time: number): string {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function HomePage() {
  const { t } = useTranslation();
  const session = useSession();
  const { expires_at } = session;

  return (
    <Page title={t("home.title", { name: session.display_name })}>
      <dl className="grid gap-x-8 gap-y-1 sm:grid-cols-[auto_1fr] sm:gap-y-3">
        <dt className="text-muted-foreground">{t("home.account")}</dt>
        <dd className="mb-2 break-all sm:mb-0">{session.spn}</dd>
        <dt className="text-muted-foreground">{t("home.sessionEnds")}</dt>
        <dd className="mb-2 sm:mb-0">
          {expires_at === null ? t("home.noExpiry") : formatTime(expires_at)}
        </dd>
        <dt className="text-muted-foreground">{t("home.changes")}</dt>
        <dd>
          <Privilege privilege={session.privilege} />
        </dd>
      </dl>
    </Page>
  );
}

function Privilege({ privilege }: Pick<AuthenticatedSession, "privilege">) {
  const { t } = useTranslation();
  switch (privilege.state) {
    case "active":
      return t("home.changesActive", { time: formatTime(privilege.expires_at) });
    case "reauth_required":
      return t("home.changesReauthRequired");
    case "read_only":
      return t("home.changesReadOnly");
  }
}
