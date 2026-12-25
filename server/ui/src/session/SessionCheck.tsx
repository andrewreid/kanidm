import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import type { Session } from "@/api/session";
import { Loading } from "@/layout/Loading";
import { PublicLayout } from "@/layout/PublicLayout";
import { ErrorPage } from "@/pages/ErrorPage";
import { checkSessionOnReturn, sessionQuery } from "./queries";

/** Show a page once the state of the session is known, and keep that state up to date. */
export function SessionCheck({ children }: { children: (session: Session) => ReactNode }) {
  const client = useQueryClient();
  const { data: session, error, refetch } = useQuery(sessionQuery);

  useEffect(() => checkSessionOnReturn(client), [client]);

  if (session) {
    return children(session);
  }
  return error ? (
    <PublicLayout>
      <ErrorPage error={error} onRetry={() => void refetch()} />
    </PublicLayout>
  ) : (
    <Loading />
  );
}
