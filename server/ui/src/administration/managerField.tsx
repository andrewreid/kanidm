import { useTranslation } from "react-i18next";
import type { Entry } from "@/api/entry";
import type { InputProps, TextField } from "@/entry/fields";
import { NameField } from "./NameField";
import { ReferenceLink } from "./ReferenceLink";

/** Who can manage a group or service account without being an administrator. */
export function useManagerField(hint: string): TextField {
  const { t } = useTranslation();
  return {
    attribute: "entry_managed_by",
    label: t("groups.managedBy"),
    hint,
    format: managerLink,
    Input: ManagerInput,
  };
}

const ManagerInput = (props: InputProps) => <NameField type="any" {...props} />;

const managerLink = (name: string, { managedBy }: Entry) =>
  managedBy ? <ReferenceLink reference={managedBy} /> : name;
