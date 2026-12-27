import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { contains, isTooMany } from "@/api/administration";
import type { Reference } from "@/api/entry";
import { Field, SelectField } from "@/components/Field";
import { useDebounced } from "@/components/useDebounced";
import { listQuery } from "@/entry/queries";
import { LoadError } from "@/layout/PageStatus";
import { groupOptions } from "./describe";

/** A choice between all groups. If there are too many, the user searches for one first. */
export function GroupSelect({
  label,
  hint,
  first,
  textOf = (name) => name,
  value,
  current = null,
  error,
  isPending,
  onChange,
}: {
  label: string;
  hint?: string;
  /** The options before the groups. */
  first: { value: string; label: string }[];
  /** What the option for a group says. */
  textOf?: (name: string) => string;
  /** The UUID of a group, or the value of one of the first options. */
  value: string;
  /** The group that was chosen before. */
  current?: Reference | null;
  error: string | null | undefined;
  isPending: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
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
  if (chosen && chosen.uuid === value && chosen.uuid !== current?.uuid) {
    kept.push(chosen);
  }
  const options = groupOptions(listed, kept);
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
        label={label}
        {...(hint && { hint })}
        error={error}
        name="group"
        disabled={isPending}
        options={[
          ...first,
          ...options.map((option) => ({ ...option, label: textOf(option.label) })),
        ]}
        value={value}
        onChange={({ target: { value: next } }) => {
          const name = options.find((option) => option.value === next)?.label;
          setChosen(name === undefined ? null : { uuid: next, value: name });
          onChange(next);
        }}
      />
      {groups.error && !isTooWide && !groups.data && (
        <LoadError error={groups.error} onRetry={() => void groups.refetch()} />
      )}
    </>
  );
}
