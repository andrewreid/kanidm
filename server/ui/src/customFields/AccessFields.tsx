import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { Own } from "@/api/customFields";
import type { Reference } from "@/api/entry";
import { SelectField } from "@/components/Field";
import { listQuery } from "@/entry/queries";
import { LoadError } from "@/layout/PageStatus";
import { groupOptions, type AccessDraft } from "./describe";
import { useOwnTexts } from "./texts";

const OWN: Own[] = ["hidden", "shown", "changeable"];

/** Who has access to a custom field. */
export function AccessFields({
  access,
  noGroup,
  current = null,
  error,
  isPending,
  onChange,
}: {
  access: AccessDraft;
  /** The first option, for when there is no group. */
  noGroup: string;
  /** The group that has access now. */
  current?: Reference | null;
  /** The problem with the group. */
  error: string | null | undefined;
  isPending: boolean;
  onChange: (change: Partial<AccessDraft>) => void;
}) {
  const { t } = useTranslation();
  const ownTexts = useOwnTexts();
  const groups = useQuery(listQuery("group", {}));
  return (
    <>
      <SelectField
        label={t("fields.group")}
        hint={t("fields.groupHint")}
        error={error}
        name="group"
        disabled={isPending}
        options={[
          { value: "", label: noGroup },
          ...groupOptions(groups.data?.entries ?? [], current),
        ]}
        value={access.group}
        onChange={(event) => onChange({ group: event.target.value })}
      />
      {groups.error && !groups.data && (
        <LoadError error={groups.error} onRetry={() => void groups.refetch()} />
      )}
      <SelectField
        label={t("fields.own")}
        name="own"
        disabled={isPending}
        options={OWN.map((value) => ({ value, label: ownTexts[value] }))}
        value={access.own}
        onChange={({ target }) =>
          onChange({ own: OWN.find((value) => value === target.value) ?? "hidden" })
        }
      />
    </>
  );
}
