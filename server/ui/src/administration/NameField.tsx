import { Autocomplete } from "@base-ui/react/autocomplete";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { contains, listEntries, type List } from "@/api/administration";
import { type Entry, type Reference } from "@/api/entry";
import { FieldTexts, inputStyle } from "@/components/Field";
import { useDebounced } from "@/components/useDebounced";
import { isDynamic, titleOf } from "@/entry/describe";
import type { InputProps } from "@/entry/fields";
import { ENTRIES_KEY } from "@/entry/queries";
import { useKind } from "./kinds";

const SHOWN = 5;
/** More than are shown, as some can be left out. */
const REQUESTED = 25;
const range = { start: 0, count: REQUESTED };

/** The entries that a text could mean. Only entries whose attributes the user can read match. */
const suggestionsQuery = (type: Type, text: string) =>
  queryOptions({
    queryKey: [...ENTRIES_KEY, "suggestions", type, text],
    queryFn: async ({ signal }) => {
      const byName = contains(["name"], text);
      const people = () =>
        listEntries("person", { filter: contains(["displayname"], text), range }, signal);
      const lists: Promise<List>[] = {
        group: () => [listEntries("group", { filter: byName, range }, signal)],
        person: () => [listEntries("person", { filter: byName, range }, signal), people()],
        personOrGroup: () => [
          listEntries("any", { filter: `${byName} and ${PERSON_OR_GROUP}`, range }, signal),
          people(),
        ],
        any: () => [
          listEntries("any", { filter: `${byName} and ${KINDS}`, range }, signal),
          people(),
        ],
      }[type]();
      const found = new Map<string, Entry>();
      for (const list of await Promise.allSettled(lists)) {
        // These only help. The user can enter any name without them.
        for (const entry of list.status === "fulfilled" ? list.value.entries : []) {
          found.set(entry.uuid, entry);
        }
      }
      return [...found.values()];
    },
    enabled: text !== "",
    retry: false,
  });

/** What to suggest. */
type Type = "group" | "person" | "personOrGroup" | "any";

const PERSON_OR_GROUP = '(class eq "person" or class eq "group")';
const KINDS = '(class eq "person" or class eq "group" or class eq "service_account")';

/** A field for the name of an entry, which suggests those that the user can see. */
export function NameField({
  type,
  exclude = [],
  hasDynamic = false,
  label,
  hint,
  error,
  onValueChange,
  ...props
}: InputProps & {
  type: Type;
  /** Entries that it makes no sense to choose. */
  exclude?: Pick<Reference, "uuid">[];
  /** Whether to suggest groups whose members only the server can change. */
  hasDynamic?: boolean;
}) {
  const { t } = useTranslation();
  const kindOf = useKind();
  const hasKinds = type === "any" || type === "personOrGroup";
  const [isOpen, setIsOpen] = useState(false);
  const text = useDebounced(props.value.trim());
  const { data = [] } = useQuery(suggestionsQuery(type, text));
  const excluded = new Set(exclude.map(({ uuid }) => uuid));
  const suggestions = data
    .filter(
      (entry) =>
        !excluded.has(entry.uuid) && (hasDynamic || !isDynamic(entry)) && entry.texts.name !== text,
    )
    .slice(0, SHOWN);
  return (
    <Autocomplete.Root
      items={suggestions}
      mode="none"
      itemToStringValue={(entry: Entry) => entry.texts.name ?? ""}
      onValueChange={onValueChange}
      open={isOpen && suggestions.length > 0}
      onOpenChange={setIsOpen}
      {...props}
    >
      <FieldTexts label={label} {...(hint && { hint })} error={error} describedBy={undefined}>
        {(control) => (
          <Autocomplete.Input
            {...control}
            // The label is hidden from screen readers while there are suggestions.
            aria-label={label}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className={inputStyle}
          />
        )}
      </FieldTexts>
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={4} className="z-50">
          <Autocomplete.Popup className="w-(--anchor-width) rounded-xl border bg-popover p-1 text-popover-foreground shadow-floating">
            <Autocomplete.List aria-label={t("entries.suggestions")}>
              {(entry: Entry) => (
                <Autocomplete.Item
                  key={entry.uuid}
                  value={entry}
                  className="flex min-h-10 cursor-pointer flex-wrap items-center gap-x-2.5 rounded-md px-2.5 font-medium wrap-anywhere data-highlighted:bg-muted max-md:min-h-11"
                >
                  {titleOf(entry)}
                  <span className="font-normal text-muted-foreground">
                    {entry.texts.displayname ? entry.texts.name : hasKinds && kindOf(entry)}
                  </span>
                </Autocomplete.Item>
              )}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}
