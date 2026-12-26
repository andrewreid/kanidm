import { useTranslation } from "react-i18next";
import type { TextField } from "@/entry/fields";
import { isWebAddress } from "./values";

export function useHomePageField(hint: string): TextField {
  const { t } = useTranslation();
  return {
    attribute: "oauth2_rs_origin_landing",
    label: t("clients.homePage"),
    hint,
    input: { inputMode: "url", autoCapitalize: "none", spellCheck: false },
    check: (value) => (isWebAddress(value) ? null : t("clients.enterAddress")),
  };
}
