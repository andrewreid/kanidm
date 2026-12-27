import { useTranslation } from "react-i18next";
import type { Own } from "@/api/customFields";
import { labelProblem } from "./names";

/** What people can do with a field on their own profile. */
export function useOwnTexts(): Record<Own, string> {
  const { t } = useTranslation();
  return {
    hidden: t("fields.ownHidden"),
    shown: t("fields.ownShown"),
    changeable: t("fields.ownChangeable"),
  };
}

/** Returns the problem with a label, if there is one. */
export function useLabelCheck(): (label: string) => string | null {
  const { t } = useTranslation();
  const texts = { empty: t("fields.enterLabel"), tooLong: t("fields.labelTooLong") };
  return (label) => {
    const problem = labelProblem(label);
    return problem && texts[problem];
  };
}
