import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useManagerField } from "@/administration/managerField";
import type { TextField } from "@/entry/fields";
import { administrationQuery } from "@/entry/queries";

/** Who manages a service account. Without them, nobody could create tokens for it. */
export function useAccountManagerField(): TextField {
  const { t } = useTranslation();
  const { data } = useQuery(administrationQuery);
  const hint = t("accounts.managedByHint");
  return {
    ...useManagerField(data?.group.view === false ? `${hint} ${t("groups.enterExact")}` : hint),
    check: (value) => (value ? null : t("accounts.enterManager")),
  };
}
