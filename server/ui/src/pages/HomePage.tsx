import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Card } from "@/components/Card";
import { PageTitle } from "@/layout/PageTitle";
import { useSession } from "@/session/SessionGate";

function formatTime(time: number): string {
  return new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function HomePage() {
  const { t } = useTranslation();
  const session = useSession();
  const { expires_at } = session;

  return (
    <>
      <PageTitle>{t("home.title", { name: session.display_name })}</PageTitle>
      <Card>
        <dl>
          <Detail name={t("home.account")}>{session.spn}</Detail>
          <Detail name={t("home.sessionEnds")}>
            {expires_at === null ? t("home.noExpiry") : formatTime(expires_at)}
          </Detail>
          <Detail name={t("home.changes")}>
            <Privilege privilege={session.privilege} />
          </Detail>
        </dl>
      </Card>
    </>
  );
}

function Detail({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2.75 md:grid-cols-[11.25rem_1fr]">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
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
