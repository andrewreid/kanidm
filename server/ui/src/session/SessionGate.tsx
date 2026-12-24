import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ServerUnreachableError } from "@/api/request";
import type { AuthenticatedSession } from "@/api/session";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { AppLayout } from "@/layout/AppLayout";
import { PublicLayout } from "@/layout/PublicLayout";
import { ErrorPage } from "@/pages/ErrorPage";
import { SignedOutPage } from "@/pages/SignedOutPage";
import { sessionQuery, signOutMutation } from "./queries";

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
  const { data: session, error, refetch } = useQuery(sessionQuery);
  const signOut = useMutation(signOutMutation(useQueryClient()));

  // An earlier failure to sign out does not concern a new account.
  const account = session?.state === "authenticated" ? session.uuid : null;
  const { reset } = signOut;
  useEffect(() => {
    if (account) {
      reset();
    }
  }, [account, reset]);

  if (!session) {
    return (
      <PublicLayout>
        {error ? <ErrorPage error={error} onRetry={() => void refetch()} /> : <Loading />}
      </PublicLayout>
    );
  }

  if (session.state !== "authenticated") {
    return (
      <PublicLayout>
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
        isSigningOut={signOut.isPending}
        onSignOut={() => signOut.mutate()}
      >
        {error && <ConnectionError />}
        {signOut.error && <SignOutError error={signOut.error} />}
        {children}
      </AppLayout>
    </SessionContext>
  );
}

function Loading() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <output className="sr-only">{t("app.loading")}</output>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-4 w-full max-w-md" />
    </div>
  );
}

/** The session could not be checked, but the server has not said that it ended. */
function ConnectionError() {
  const { t } = useTranslation();
  return (
    <Alert>
      <AlertTitle>{t("unreachable.stale")}</AlertTitle>
    </Alert>
  );
}

function SignOutError({ error }: { error: Error }) {
  const { t } = useTranslation();
  return (
    <Alert variant="destructive">
      <AlertTitle>{t("signOut.failedTitle")}</AlertTitle>
      <AlertDescription>
        {error instanceof ServerUnreachableError
          ? t("signOut.unreachable")
          : t("signOut.notConfirmed")}
      </AlertDescription>
    </Alert>
  );
}
