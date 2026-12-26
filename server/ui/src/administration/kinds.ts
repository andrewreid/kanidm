import { useTranslation } from "react-i18next";
import type { Entry, EntryType } from "@/api/entry";
import { typeOf } from "@/entry/describe";

/** Returns what an entry is, for a list that also has people. */
export function useKind(): (entry: Entry) => string | null {
  const { t } = useTranslation();
  return (entry) => {
    switch (typeOf(entry)) {
      case "person":
        return null;
      case "group":
        return t("groups.kind");
      case "oauth2_client":
        return t("clients.kind");
      case null:
        return t("entries.serviceAccount");
    }
  };
}

/** The list of each type of entry, and the page of one. */
export const PAGES = {
  person: { list: "/people", entry: "/people/$id" },
  group: { list: "/groups", entry: "/groups/$id" },
  oauth2_client: { list: "/oauth2-clients", entry: "/oauth2-clients/$id" },
} as const satisfies Record<EntryType, { list: string; entry: string }>;

/** The page of an entry. Service accounts have none yet. */
export function pageOf(entry: Entry) {
  const type = typeOf(entry);
  return type && PAGES[type].entry;
}
