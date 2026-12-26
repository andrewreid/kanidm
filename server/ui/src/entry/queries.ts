import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import {
  getAdministration,
  listEntries,
  type Administration,
  type ListOptions,
} from "@/api/administration";
import { getEntry, type EntryType } from "@/api/entry";
import type { AuthenticatedSession } from "@/api/session";

/** The key of everything about people, groups, OAuth2 clients and service accounts, which one change can affect in several places. */
export const ENTRIES_KEY = ["entries"];

/** What an answer is for: this account, since editing was last unlocked or locked. */
const viewer = ({ uuid, privilege }: AuthenticatedSession) => ({ uuid, privilege });

/**
 * An entry, for a component that only ever shows this one. What the user can see and change
 * depends on their session.
 */
export const entryQuery = (type: EntryType, uuid: string, session: AuthenticatedSession) =>
  queryOptions({
    queryKey: [...ENTRIES_KEY, type, uuid, viewer(session)],
    queryFn: ({ signal }) => getEntry(type, uuid, signal),
    placeholderData: keepPreviousData,
  });

/** Entries by name. `session` is only necessary to know what the user can change. */
export const listQuery = (
  type: EntryType | "any",
  options: ListOptions,
  session?: AuthenticatedSession,
) =>
  queryOptions({
    queryKey: [...ENTRIES_KEY, "list", type, options, session && viewer(session)],
    queryFn: ({ signal }) => listEntries(type, options, signal),
    placeholderData: keepPreviousData,
  });

/** Whether the user can do something with this type of entry. The first one can be theirs to create. */
export const isOffered = (access: Administration["person"] | undefined): boolean =>
  access !== undefined && (access.view || access.create);

export const administrationQuery = queryOptions({
  queryKey: [...ENTRIES_KEY, "administration"],
  queryFn: ({ signal }) => getAdministration(signal),
  staleTime: 60_000,
});
