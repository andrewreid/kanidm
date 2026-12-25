import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ServerUnreachableError } from "@/api/request";
import type { AuthenticatedSession } from "@/api/session";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card } from "@/components/Card";
import { AppLayout } from "@/layout/AppLayout";
import { PublicLayout } from "@/layout/PublicLayout";
import { ErrorPage } from "@/pages/ErrorPage";
import { SignedOutPage } from "@/pages/SignedOutPage";
import { checkSessionOnReturn, sessionQuery, signOutMutation } from "./queries";

const SessionContext = createContext<AuthenticatedSession | null>(null);

/** The current session, for components inside of `SessionGate`. */
export function useSession(): AuthenticatedSession {
  const session = use(SessionContext);
  if (!session) {
    throw new Error("There is no session");
  }
  return session;
}

/**
 * Show the pages inside only while there is a session. Otherwise show the reason in their place,
 * keeping the address so that the page returns with the session.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const { data: session, dataUpdatedAt, error, refetch } = useQuery(sessionQuery);
  const signOut = useMutation(signOutMutation(client));

  useEffect(() => checkSessionOnReturn(client), [client]);

  // An earlier failure to sign out does not concern a new account.
  const account = session?.state === "authenticated" ? session.uuid : null;
  const { reset } = signOut;
  useEffect(() => {
    if (account) {
      reset();
    }
  }, [account, reset]);

  if (!session) {
    return error ? (
      <PublicLayout>
        <ErrorPage error={error} onRetry={() => void refetch()} />
      </PublicLayout>
    ) : (
      <Loading />
    );
  }

  if (session.state !== "authenticated") {
    return (
      <PublicLayout>
        {error && <CheckError error={error} />}
        {/* If there was no answer, the session has been checked since. */}
        {signOut.error && !(signOut.error instanceof ServerUnreachableError) && (
          <SignOutError error={signOut.error} />
        )}
        <SignedOutPage key={session.state} reason={session.state} />
      </PublicLayout>
    );
  }

  return (
    // The key discards everything that components hold for the previous account.
    <SessionContext key={session.uuid} value={session}>
      <AppLayout
        session={session}
        checkedAt={dataUpdatedAt}
        isSigningOut={signOut.isPending}
        onSignOut={() => signOut.mutate()}
      >
        {error && <CheckError error={error} />}
        {signOut.error && <SignOutError error={signOut.error} />}
        {children}
      </AppLayout>
    </SessionContext>
  );
}

/** This stays hidden at first, to avoid a flash of another page when the server answers quickly. */
function Loading() {
  const { t } = useTranslation();
  return (
    <div className="animate-in fill-mode-backwards delay-300 duration-200 fade-in">
      <PublicLayout>
        <Card className="w-full p-7 text-center text-muted-foreground">
          <output>{t("app.loading")}</output>
        </Card>
      </PublicLayout>
    </div>
  );
}

/** The session could not be checked, but the server has not said that it ended. */
function CheckError({ error }: { error: Error }) {
  const { t } = useTranslation();
  return (
    <Alert>
      <AlertTitle>
        {error instanceof ServerUnreachableError ? t("unreachable.title") : t("errors.title")}
      </AlertTitle>
      <AlertDescription>{t("errors.stale")}</AlertDescription>
    </Alert>
  );
}

function SignOutError({ error }: { error: Error }) {
  const { t } = useTranslation();
  return (
    <Alert>
      <AlertTitle>{t("signOut.failedTitle")}</AlertTitle>
      <AlertDescription>
        {error instanceof ServerUnreachableError
          ? t("signOut.unreachable")
          : t("signOut.notConfirmed")}
      </AlertDescription>
    </Alert>
  );
}
