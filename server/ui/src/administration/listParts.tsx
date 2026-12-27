import { PlusIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ServerUnreachableError } from "@/api/request";
import { SearchField } from "@/components/SearchField";
import { useDebounced } from "@/components/useDebounced";
import { Button } from "@/components/ui/button";
import { WithOperationId, useErrorText } from "@/layout/errorText";
import { usePageView } from "@/layout/usePageView";

/** The button above a list to add something to it. */
export function NewButton({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <Button onClick={onClick}>
      <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
      {children}
    </Button>
  );
}

export interface Search {
  /** What the user has entered. */
  text: string;
  setText: (text: string) => void;
  /** What to search for, which returns when the user goes back. */
  searched: string;
}

export function useSearch(): Search {
  const [{ search: searched = "" }, setView] = usePageView();
  const [text, setText] = useState(searched);
  const typed = useDebounced(text.trim());
  useEffect(() => {
    if (typed !== searched) {
      setView({ search: typed, page: 0 });
    }
  }, [typed, searched, setView]);
  return { text, setText, searched };
}

export function SearchBar({
  label,
  search: { text, setText },
  children,
}: {
  label: string;
  search: Search;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b px-5 py-3.5 max-md:px-4">
      <SearchField label={label} value={text} onChange={(event) => setText(event.target.value)} />
      {children}
    </div>
  );
}

export interface TableColumn<Row> {
  key: string;
  title: string;
  cell: (row: Row) => ReactNode;
}

/** The first column has the names. On narrow screens, only that and the last one are shown. */
export function ListTable<Row>({
  rows,
  keyOf,
  renderName,
  columns,
  isOld = false,
}: {
  rows: Row[];
  keyOf: (row: Row) => string;
  renderName: (row: Row) => ReactNode;
  columns: TableColumn<Row>[];
  /** Whether this is shown until the answer is there. */
  isOld?: boolean;
}) {
  const { t } = useTranslation();
  const style = "border-b px-5 py-3 text-left font-normal wrap-anywhere max-md:px-4";
  return (
    <table
      aria-busy={isOld}
      className="w-full table-fixed border-separate border-spacing-0 [&_tbody_tr:last-child>*]:border-b-0"
    >
      <thead className="text-sm text-muted-foreground">
        <tr>
          <th scope="col" className={`${style} font-medium`}>
            {t("entries.name")}
          </th>
          {columns.map(({ key, title }, index) => (
            <th
              key={key}
              scope="col"
              className={`${style} font-medium ${index < columns.length - 1 ? "w-2/5 max-md:hidden" : "w-1/4 max-md:w-2/5"}`}
            >
              {title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={keyOf(row)} className="hover:bg-muted/45">
            <th scope="row" className={style}>
              {renderName(row)}
            </th>
            {columns.map(({ key, cell }, index) => (
              <td
                key={key}
                className={`${style} ${index < columns.length - 1 ? "max-md:hidden" : ""}`}
              >
                {cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Shown in place of the rows if the search finds nothing. */
export function NoMatches({ search: { searched, setText } }: { search: Search }) {
  const { t } = useTranslation();
  return (
    <Notice title={t("entries.noMatches")} text={t("entries.noMatchesText", { text: searched })}>
      <Button variant="outline" onClick={() => setText("")}>
        {t("entries.clearSearch")}
      </Button>
    </Notice>
  );
}

/** Why there is no list, or that it is loading. */
export function Problem({
  texts,
  isDenied = false,
  error,
  onRetry,
}: {
  texts: { failed: string; denied: string };
  isDenied?: boolean;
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

export function Notice({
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
