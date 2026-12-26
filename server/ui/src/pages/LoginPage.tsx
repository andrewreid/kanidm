import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Loading } from "@/layout/Loading";
import { PublicLayout } from "@/layout/PublicLayout";
import { useSite } from "@/layout/SiteLogo";
import { SignIn } from "@/login/SignIn";
import { safeReturnTo } from "@/login/returnTo";
import { SessionCheck } from "@/session/SessionCheck";
import { refreshSession, siteQuery } from "@/session/queries";

const route = getRouteApi("/login");

export function LoginPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const returnTo = safeReturnTo(route.useSearch().return_to);
  const { isPending } = useQuery(siteQuery);
  const site = useSite().name || t("app.name");
  return (
    <SessionCheck>
      {(session) => {
        if (session.state === "authenticated") {
          return <ReturnTo address={returnTo} />;
        }
        // The heading has the name of the site.
        return isPending ? (
          <Loading />
        ) : (
          <PublicLayout>
            <SignIn
              title={t("login.title", { site })}
              returnTo={returnTo}
              confirm={async () => (await refreshSession(client)).state === "authenticated"}
            />
          </PublicLayout>
        );
      }}
    </SessionCheck>
  );
}

/** Replace the login page, so that going back does not lead to it. */
function ReturnTo({ address }: { address: string }) {
  const { history } = useRouter();
  useEffect(() => history.replace(address), [history, address]);
  return null;
}
