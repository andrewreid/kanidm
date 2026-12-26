import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { shortName, type Reference } from "@/api/entry";
import { NameField } from "@/administration/NameField";
import { administrationQuery } from "@/entry/queries";
import type { InputProps } from "@/entry/fields";

/** The group to give access to. The user can enter one that they can't see. */
export function GroupField({
  used,
  ...props
}: Pick<InputProps, "error" | "readOnly" | "value" | "onValueChange"> & { used: Reference[] }) {
  const { t } = useTranslation();
  const { data } = useQuery(administrationQuery);
  return (
    <NameField
      type="group"
      label={t("groups.kind")}
      {...(data?.group.view === false && { hint: t("groups.enterExact") })}
      name="group"
      exclude={used}
      hasDynamic
      {...props}
    />
  );
}

/** Returns the problem with the name of a group, before the server has seen it. */
export function useGroupCheck(used: Reference[]): (name: string) => string | null {
  const { t } = useTranslation();
  return (name) => {
    if (!name) {
      return t("credentials.enterName");
    }
    // Setting it again would replace what the group has.
    const text = name.toLowerCase();
    return used.some(({ uuid, value }) => [uuid, value, shortName(value)].includes(text))
      ? t("clients.groupUsed")
      : null;
  };
}
