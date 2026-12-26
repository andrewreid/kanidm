import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { contains, isPastEnd, isTooMany } from "@/api/administration";
import type { Entry, EntryType } from "@/api/entry";
import { ServerUnreachableError } from "@/api/request";
import { Card } from "@/components/Card";
import { SearchField } from "@/components/SearchField";
import { useDebounced } from "@/components/useDebounced";
import { Button } from "@/components/ui/button";
import { administrationQuery, isOffered, listQuery } from "@/entry/queries";
import { titleOf } from "@/entry/describe";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { WithOperationId, useErrorText } from "@/layout/errorText";
import { PageTitle } from "@/layout/PageTitle";
import { usePageView } from "@/layout/usePageView";
import { useSession } from "@/session/SessionGate";
import { CreateDialog } from "./CreateDialog";
import { PAGES } from "./kinds";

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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle>{title}</PageTitle>
        {access?.create && (
          <Button onClick={() => create(null)}>
            <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
            {newLabel}
          </Button>
        )}
      </div>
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

function Entries({ type, search, texts, filter, subtitle, columns, options }: EntriesProps) {
  const { t } = useTranslation();
  const { uuid } = useSession();
  const [{ search: searched = "", page = 0 }, setView] = usePageView();
  const [text, setText] = useState(searched);
  const typed = useDebounced(text.trim());
  useEffect(() => {
    if (typed !== searched) {
      setView({ search: typed, page: 0 });
    }
  }, [typed, searched, setView]);

  // The server leaves out every entry of which the user can't read all that the filter uses.
  const first = useQuery(listQuery(type, { filter, range: { start: 0, count: PAGE_SIZE } }));
  const known = withoutOwn(first.data?.entries ?? [], uuid);
  const isBoth = known.length > 0 && known.every(({ canSee }) => canSee(search.attribute));
  const attributes = isBoth ? ["name", search.attribute] : ["name"];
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
  const hasRows = data !== undefined && !error && data.entries.length > 0;
  const total = data?.total ?? 0;
  const last = Math.min(total, (page + 1) * PAGE_SIZE);
  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3.5 max-md:px-4">
        <SearchField
          label={isBoth ? search.both : search.name}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        {options}
      </div>
      {hasRows && (
        <Table
          type={type}
          entries={data.entries}
          own={uuid}
          subtitle={subtitle}
          columns={columns}
          isOld={query.isPlaceholderData}
        />
      )}
      {!hasRows && data && !error && searched && (
        <Notice
          title={t("entries.noMatches")}
          text={t("entries.noMatchesText", { text: searched })}
        >
          <Button variant="outline" onClick={() => setText("")}>
            {t("entries.clearSearch")}
          </Button>
        </Notice>
      )}
      {!hasRows && data && !error && !searched && (
        <Notice title={texts.none} text={t("entries.noneText")} />
      )}
      {(!data || error) && (
        <Problem
          texts={texts}
          isSearch={searched !== ""}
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

function Table({
  type,
  entries,
  own,
  subtitle,
  columns,
  isOld,
}: Pick<Props, "type" | "subtitle" | "columns"> & {
  entries: Entry[];
  own: string;
  isOld: boolean;
}) {
  const { t } = useTranslation();
  const others = withoutOwn(entries, own);
  const shown = columns.filter(({ attribute }) =>
    (others.length > 0 ? others : entries).some(({ canSee }) => canSee(attribute)),
  );
  const cell = "border-b px-5 py-3 text-left font-normal wrap-anywhere max-md:px-4";
  return (
    <table
      aria-busy={isOld}
      className="w-full table-fixed border-separate border-spacing-0 [&_tbody_tr:last-child>*]:border-b-0"
    >
      <thead className="text-sm text-muted-foreground">
        <tr>
          <th scope="col" className={`${cell} font-medium`}>
            {t("entries.name")}
          </th>
          {shown.map(({ attribute, title }, index) => (
            <th
              key={attribute}
              scope="col"
              className={`${cell} font-medium ${index < shown.length - 1 ? "w-2/5 max-md:hidden" : "w-1/4 max-md:w-2/5"}`}
            >
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <tr key={entry.uuid} className="hover:bg-muted/45">
            <th scope="row" className={cell}>
              <Link
                to={PAGES[type].entry}
                params={{ id: entry.uuid }}
                className="font-medium text-link hover:underline"
              >
                {titleOf(entry)}
              </Link>
              <p className="text-muted-foreground empty:hidden">{subtitle(entry)}</p>
            </th>
            {shown.map(({ attribute, cell: content }, index) => (
              <td
                key={attribute}
                className={`${cell} ${index < shown.length - 1 ? "max-md:hidden" : ""}`}
              >
                {entry.canSee(attribute) && (content(entry) ?? t("profile.none"))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Why there is no list, or that it is loading. */
function Problem({
  texts,
  isDenied = false,
  isSearch = false,
  error,
  onRetry,
}: {
  texts: Props["texts"];
  isDenied?: boolean;
  isSearch?: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const errorText = useErrorText();
  if (isDenied) {
    return <Notice title={texts.denied} text={t("entries.deniedText")} />;
  }
  if (!error) {
    return <output className="block px-5 py-6 text-muted-foreground">{t("app.loading")}</output>;
  }
  if (isTooMany(error)) {
    return (
      <Notice
        title={isSearch ? t("entries.tooManyMatches") : texts.tooMany}
        text={isSearch ? t("entries.tooManyMatchesText") : t("entries.tooManyText")}
      />
    );
  }
  const { description, operationId } = errorText(error);
  const reason = error instanceof ServerUnreachableError ? t("entries.unreachable") : description;
  return (
    <Notice
      title={texts.failed}
      text={<WithOperationId operationId={operationId}>{reason}</WithOperationId>}
      isAlert
    >
      <Button variant="outline" onClick={onRetry}>
        {t("actions.retry")}
      </Button>
    </Notice>
  );
}

function Notice({
  title,
  text,
  isAlert = false,
  children,
}: {
  title: string;
  text: ReactNode;
  isAlert?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      className="flex flex-col items-center gap-2 px-5 py-11 text-center"
      role={isAlert ? "alert" : "status"}
    >
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="max-w-[44ch] text-muted-foreground">{text}</div>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
}
