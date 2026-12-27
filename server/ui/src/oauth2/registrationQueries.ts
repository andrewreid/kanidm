import {
  infiniteQueryOptions,
  queryOptions,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  getRegistrationGrants,
  getRegistrationStatus,
  type GrantFilters,
  type RegistrationCursor,
} from "@/api/dynamicRegistration";
import type { AuthenticatedSession } from "@/api/session";
import { refresh } from "@/entry/queries";
import { isHidden } from "./registrationAccess";
import {
  GRANT_PAGE_SIZE,
  RegistrationReviewChanged,
  reviewRegistrationGrants,
} from "./registrationReview";

const viewer = ({ uuid, expires_at, privilege }: AuthenticatedSession) =>
  [uuid, expires_at, privilege] as const;

const resourceKey = (resource: string) => ["dynamicRegistration", resource] as const;

/**
 * What an answer is for. A component that keeps an earlier answer while it loads another must only
 * ever show one account.
 */
export const registrationQueryKey = (session: AuthenticatedSession, resource: string) =>
  [...resourceKey(resource), ...viewer(session)] as const;

/** Show an answer until the next one is here, unless the server refused to give it again since. */
const keepAllowed = <Data>(
  previous: Data | undefined,
  query: Pick<Query, "state"> | undefined,
): Data | undefined => (isHidden(query?.state.error ?? null) ? undefined : previous);

export const registrationStatusQuery = (session: AuthenticatedSession, resource: string) =>
  queryOptions({
    queryKey: [...registrationQueryKey(session, resource), "status"],
    queryFn: ({ signal }) => getRegistrationStatus(resource, signal),
    placeholderData: keepAllowed,
  });

export type AppFilters = Omit<GrantFilters, "after" | "limit">;

/** Who approved which apps. The server lists these by app, and not by time. */
export const grantsQuery = (
  session: AuthenticatedSession,
  resource: string,
  filters: AppFilters,
) => {
  const what = JSON.stringify(filters);
  return infiniteQueryOptions({
    queryKey: [...registrationQueryKey(session, resource), "grants", what],
    queryFn: ({ pageParam, signal }) =>
      getRegistrationGrants(
        resource,
        { ...filters, after: pageParam, limit: GRANT_PAGE_SIZE },
        signal,
      ),
    initialPageParam: null as RegistrationCursor | null,
    getNextPageParam: ({ next }) => next,
    // Not an answer about something else.
    placeholderData: (previous, query) =>
      query?.queryKey.at(-1) === what ? keepAllowed(previous, query) : undefined,
  });
};

/** Everybody who approved one app, for a page about it. */
export const appQuery = (session: AuthenticatedSession, resource: string, app: string) =>
  queryOptions({
    queryKey: [...registrationQueryKey(session, resource), "app", app],
    queryFn: ({ signal }) => reviewRegistrationGrants(getRegistrationGrants, resource, app, signal),
    placeholderData: keepAllowed,
    retry: (failures, error) => error instanceof RegistrationReviewChanged && failures < 2,
  });

/** Load all of this that is shown again. */
export const refreshRegistration = (client: QueryClient, resource: string): Promise<void> =>
  refresh(client, resourceKey(resource));

/** Show none of this until it is loaded again, because nobody knows whether it is still true. */
export const forgetRegistration = (client: QueryClient, resource: string): Promise<void> =>
  client.resetQueries({ queryKey: resourceKey(resource) });
