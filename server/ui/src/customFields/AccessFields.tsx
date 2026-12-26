import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { contains, isTooMany } from "@/api/administration";
import type { Own } from "@/api/customFields";
import type { Reference } from "@/api/entry";
import { Field, SelectField } from "@/components/Field";
import { useDebounced } from "@/components/useDebounced";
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
  const all = useQuery(listQuery("group", {}));
  // The server doesn't list more groups at once than its limit for this user.
  const isSearching = isTooMany(all.error);
  const [search, setSearch] = useState("");
  const searched = useDebounced(search.trim());
  const found = useQuery({
    ...listQuery("group", { filter: contains(["name"], searched) }),
    enabled: isSearching && searched !== "",
  });
  const groups = isSearching ? found : all;
  const isTooWide = isTooMany(found.error);
  const matches = searched && !found.error ? found.data?.entries : undefined;
  const listed = (isSearching ? matches : all.data?.entries) ?? [];

  // The choice stays when the list has other groups.
  const [chosen, setChosen] = useState<Reference | null>(null);
  const kept = current ? [current] : [];
  if (chosen && chosen.uuid === access.group && chosen.uuid !== current?.uuid) {
    kept.push(chosen);
  }
  return (
    <>
      {isSearching && (
        <div className="flex flex-col gap-1.5">
          <Field
            label={t("groups.searchOfEntry")}
            hint={`${t("groups.tooMany")}. ${t("entries.tooManyText")}`}
            type="search"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={isPending}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // This is not the end of the form.
                event.preventDefault();
              }
            }}
          />
          <output className="text-sm text-muted-foreground">
            {isTooWide && `${t("entries.tooManyMatches")}. ${t("entries.tooManyMatchesText")}`}
            {matches &&
              !found.isPlaceholderData &&
              (matches.length > 0
                ? t("fields.groupsFound", { count: matches.length })
                : t("groups.noMatches", { text: searched }))}
          </output>
        </div>
      )}
      <SelectField
        label={t("fields.group")}
        hint={t("fields.groupHint")}
        error={error}
        name="group"
        disabled={isPending}
        options={[{ value: "", label: noGroup }, ...groupOptions(listed, kept)]}
        value={access.group}
        onChange={({ target: { value: uuid, selectedOptions } }) => {
          setChosen({ uuid, value: selectedOptions[0]?.text ?? "" });
          onChange({ group: uuid });
        }}
      />
      {groups.error && !isTooWide && !groups.data && (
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
