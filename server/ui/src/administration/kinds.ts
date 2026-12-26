import { useTranslation } from "react-i18next";
import type { Entry } from "@/api/entry";
import { isGroup, isPerson } from "@/entry/describe";

/** Returns what an entry is, for a list that also has people. */
export function useKind(): (entry: Entry) => string | null {
  const { t } = useTranslation();
  return (entry) => {
    if (isPerson(entry)) {
      return null;
    }
    return isGroup(entry) ? t("groups.kind") : t("entries.serviceAccount");
  };
}

/** The page of an entry. Service accounts have none yet. */
export function pageOf(entry: Entry): "/people/$id" | "/groups/$id" | null {
  if (isPerson(entry)) {
    return "/people/$id";
  }
  return isGroup(entry) ? "/groups/$id" : null;
}
