import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { contains, isPastEnd, isTooMany } from "@/api/administration";
import type { Entry, EntryType } from "@/api/entry";
import { Card } from "@/components/Card";
import { Button } from "@/components/ui/button";
import { administrationQuery, isOffered, listQuery } from "@/entry/queries";
import { titleOf } from "@/entry/describe";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { usePageView } from "@/layout/usePageView";
import { useSession } from "@/session/SessionGate";
import { CreateDialog } from "./CreateDialog";
import { PageHeader } from "./PageHeader";
import { PAGES } from "./kinds";
import {
  ListTable,
  NewButton,
  NoMatches,
  Notice,
  Problem,
  SearchBar,
  useSearch,
} from "./listParts";

const PAGE_SIZE = 25;

export interface Column {
  /** Without access to this, the user does not see the column. */
  attribute: string;
  title: string;
  /** "None" is shown in place of nothing. */
  cell: (entry: Entry) => ReactNode;
}

interface Props {
  type: EntryType;
  title: string;
  /** The button to create an entry. */
  newLabel: string;
  /** What the search covers: the name, and this too if the user can read it. */
  search: { name: string; attribute: string; both: string };
  texts: { none: string; failed: string; denied: string; tooMany: string };
  /** Only these entries are listed. */
  filter?: string | undefined;
  /** Shown below the name of an entry. */
  subtitle: (entry: Entry) => string | undefined;
  columns: Column[];
  /** More to choose which entries to list. */
  options?: ReactNode;
  creation: Pick<
    ComponentProps<typeof CreateDialog>,
    "description" | "fields" | "refused" | "kinds" | "tab"
  > & {
    /** The title of the dialog, if it is not the label of the button. */
    title?: string;
  };
}

/** A list of entries of one type, with a search and a way to create one. */
export function ListPage({ type, title, newLabel, options, creation, ...list }: Props) {
  const administration = useQuery(administrationQuery);
  const access = administration.data?.[type];
  const [isCreating, setIsCreating] = useState(false);
  const create = useWhenUnlocked(true, () => setIsCreating(true));
  return (
    <>
      <PageHeader title={title}>
        {access?.create && <NewButton onClick={() => create(null)}>{newLabel}</NewButton>}
      </PageHeader>
      {isOffered(access) ? (
        <Entries type={type} options={options} {...list} />
      ) : (
        <Card className="p-0">
          <Problem
            texts={list.texts}
            isDenied={access !== undefined}
            error={administration.error}
            onRetry={() => void administration.refetch()}
          />
        </Card>
      )}
      {isCreating && (
        <CreateDialog
          type={type}
          title={newLabel}
          {...creation}
          onClose={() => setIsCreating(false)}
        />
      )}
    </>
  );
}

type EntriesProps = Pick<
  Props,
  "type" | "search" | "texts" | "filter" | "subtitle" | "columns" | "options"
>;

function Entries({
  type,
  search: covered,
  texts,
  filter,
  subtitle,
  columns,
  options,
}: EntriesProps) {
  const { t } = useTranslation();
  const { uuid } = useSession();
  const [{ page = 0 }, setView] = usePageView();
  const search = useSearch();
  const { searched } = search;

  // The server leaves out every entry of which the user can't read all that the filter uses.
  const first = useQuery(listQuery(type, { filter, range: { start: 0, count: PAGE_SIZE } }));
  const known = withoutOwn(first.data?.entries ?? [], uuid);
  const isBoth = known.length > 0 && known.every(({ canSee }) => canSee(covered.attribute));
  const attributes = isBoth ? ["name", covered.attribute] : ["name"];
  const query = useQuery({
    ...listQuery(type, {
      filter: [filter, searched && contains(attributes, searched)].filter(Boolean).join(" and "),
      range: { start: page * PAGE_SIZE, count: PAGE_SIZE },
    }),
    enabled: !first.isPending,
  });
  const { data, error } = query;
  const hasEnded = isPastEnd(error) || (page > 0 && data?.entries.length === 0);
  useEffect(() => {
    if (hasEnded) {
      // Entries can have been deleted since.
      setView({ page: 0 });
    }
  }, [hasEnded, setView]);

  const goTo = (next: number) => {
    setView({ page: next });
    window.scrollTo(0, 0);
  };
  const others = withoutOwn(data?.entries ?? [], uuid);
  const shown = columns
    .filter(({ attribute }) =>
      (others.length > 0 ? others : (data?.entries ?? [])).some(({ canSee }) => canSee(attribute)),
    )
    .map(({ attribute, title, cell }) => ({
      key: attribute,
      title,
      cell: (entry: Entry) => entry.canSee(attribute) && (cell(entry) ?? t("profile.none")),
    }));
  const hasRows = data !== undefined && !error && data.entries.length > 0;
  const total = data?.total ?? 0;
  const last = Math.min(total, (page + 1) * PAGE_SIZE);
  return (
    <Card className="overflow-hidden p-0">
      <SearchBar label={isBoth ? covered.both : covered.name} search={search}>
        {options}
      </SearchBar>
      {hasRows && (
        <ListTable
          rows={data.entries}
          keyOf={(entry) => entry.uuid}
          renderName={(entry) => (
            <>
              <Link
                to={PAGES[type].entry}
                params={{ id: entry.uuid }}
                className="font-medium text-link hover:underline"
              >
                {titleOf(entry)}
              </Link>
              <p className="text-muted-foreground empty:hidden">{subtitle(entry)}</p>
            </>
          )}
          columns={shown}
          isOld={query.isPlaceholderData}
        />
      )}
      {!hasRows && data && !error && searched && <NoMatches search={search} />}
      {!hasRows && data && !error && !searched && (
        <Notice title={texts.none} text={t("entries.noneText")} />
      )}
      {isTooMany(error) && (
        <Notice
          title={searched ? t("entries.tooManyMatches") : texts.tooMany}
          text={searched ? t("entries.tooManyMatchesText") : t("entries.tooManyText")}
        />
      )}
      {(!data || error) && !isTooMany(error) && (
        <Problem
          texts={texts}
          error={hasEnded ? null : error}
          onRetry={() => void query.refetch()}
        />
      )}
      <div
        className={
          total > PAGE_SIZE && hasRows
            ? "flex flex-wrap items-center justify-between gap-2.5 border-t px-5 py-3 max-md:px-4"
            : "sr-only"
        }
      >
        <output className="text-muted-foreground">
          {hasRows && t("entries.range", { first: page * PAGE_SIZE + 1, last, total })}
        </output>
        {total > PAGE_SIZE && hasRows && (
          <div className="flex gap-2.5">
            <Button
              variant="outline"
              focusableWhenDisabled
              disabled={page === 0}
              onClick={() => goTo(page - 1)}
            >
              {t("entries.previous")}
            </Button>
            <Button
              variant="outline"
              focusableWhenDisabled
              disabled={last >= total}
              onClick={() => goTo(page + 1)}
            >
              {t("entries.next")}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}

/** Users can see more of their own entry than of others. */
function withoutOwn(entries: Entry[], own: string): Entry[] {
  return entries.filter(({ uuid }) => uuid !== own);
}
