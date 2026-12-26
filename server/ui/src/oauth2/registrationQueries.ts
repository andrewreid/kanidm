import { queryOptions } from "@tanstack/react-query";
import { getRegistrationStatus } from "@/api/dynamicRegistration";
import type { AuthenticatedSession } from "@/api/session";

const viewer = ({ uuid, expires_at, privilege }: AuthenticatedSession) =>
  [uuid, expires_at, privilege] as const;

export const registrationResourceKey = (resource: string) =>
  ["dynamicRegistration", resource] as const;

/** Status and every inventory filter/cursor are scoped to the full viewer state. */
export const registrationQueryKey = (session: AuthenticatedSession, resource: string) =>
  [...registrationResourceKey(resource), ...viewer(session)] as const;

export const registrationStatusQuery = (session: AuthenticatedSession, resource: string) =>
  queryOptions({
    queryKey: [...registrationQueryKey(session, resource), "status"],
    queryFn: ({ signal }) => getRegistrationStatus(resource, signal),
  });

export class RegistrationCheckError extends Error {
  override name = "RegistrationCheckError";

  constructor(cause?: unknown) {
    super("Could not confirm current access or policy before submitting", { cause });
  }
}
