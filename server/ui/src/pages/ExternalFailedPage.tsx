import { Link, getRouteApi } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { buttonVariants } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { PublicLayout } from "@/layout/PublicLayout";
import { WithOperationId } from "@/layout/errorText";
import { SessionCheck } from "@/session/SessionCheck";

const route = getRouteApi("/login/external-failed");

/** The server sends the browser here if an external provider did not confirm the user. */
export function ExternalFailedPage() {
  const { t } = useTranslation();
  const { opid } = route.useSearch();
  return (
    <SessionCheck>
      {({ state }) => (
        <PublicLayout>
          {state === "authenticated" ? (
            <Message
              key="unlock"
              title={t("externalFailed.unlockTitle")}
              description={
                <WithOperationId operationId={opid ?? null}>
                  {t("externalFailed.unlock")}
                </WithOperationId>
              }
            >
              <Link to="/" className={buttonVariants()}>
                {t("notFound.home")}
              </Link>
            </Message>
          ) : (
            <Message
              key="signIn"
              title={t("externalFailed.signInTitle")}
              description={
                <WithOperationId operationId={opid ?? null}>
                  {t("externalFailed.signIn")}
                </WithOperationId>
              }
            >
              <Link to="/login" className={buttonVariants()}>
                {t("actions.retry")}
              </Link>
            </Message>
          )}
        </PublicLayout>
      )}
    </SessionCheck>
  );
}
