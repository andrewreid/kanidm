import { Link } from "@tanstack/react-router";
import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Entry, Reference } from "@/api/entry";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { SearchField } from "@/components/SearchField";
import { Button } from "@/components/ui/button";
import { titleOf } from "@/entry/describe";
import { pageOf, useKind } from "./kinds";

/** How many are shown at first, and added at a time. */
const STEP = 20;

export interface LinkedEntry {
  reference: Reference;
  /** Null if the user can't see the entry itself. */
  entry: Entry | null;
  canRemove: boolean;
}

/** What to call an entry that the user perhaps can't see. */
export const linkTitle = ({ entry, reference }: Omit<LinkedEntry, "canRemove">): string =>
  entry ? titleOf(entry) : reference.value;

interface Props {
  title: string;
  description: string;
  /** The button to add one, if the user can. */
  addButton: ReactNode;
  links: LinkedEntry[];
  /** Shown below the name of an entry, for one that the user can see. */
  subtitle: (entry: Entry) => string | undefined;
  /** Whether to say which entries are not people. */
  hasKinds?: boolean;
  searchLabel: string;
  noMatches: (text: string) => string;
  /** Shown if there are none. */
  none: string;
  onRemove: (link: LinkedEntry) => void;
}

/** The members of a group, or the groups of a person. */
export function LinksCard({
  title,
  description,
  addButton,
  links,
  subtitle,
  hasKinds = false,
  searchLabel,
  noMatches,
  none,
  onRemove,
}: Props) {
  const { t } = useTranslation();
  const kindOf = useKind();
  const list = useRef<HTMLUListElement>(null);
  // Null until the user searches. From then on the field stays.
  const [text, setText] = useState<string | null>(null);
  const [limit, setLimit] = useState(STEP);
  const searched = (text ?? "").trim().toLowerCase();
  const matches = links
    .filter(({ entry, reference }) =>
      [reference.value, entry?.texts.displayname, entry && subtitle(entry)].some((value) =>
        value?.toLowerCase().includes(searched),
      ),
    )
    .toSorted((a, b) => linkTitle(a).localeCompare(linkTitle(b)));
  const showMore = () => {
    flushSync(() => setLimit(limit + STEP));
    // The button moves down, or is gone.
    const next = list.current?.children[limit];
    if (next instanceof HTMLElement) {
      next.focus();
    }
  };
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="flex-[1_1_17.5rem]">
          <h2 className="text-lg font-semibold">{title}</h2>
          <p className="text-muted-foreground">{description}</p>
        </div>
        {addButton}
      </div>
      {(links.length > STEP || text !== null) && (
        <div className="flex px-5 pb-4">
          <SearchField
            label={searchLabel}
            value={text ?? ""}
            onChange={(event) => {
              setText(event.target.value);
              setLimit(STEP);
            }}
          />
        </div>
      )}
      <ul ref={list}>
        {matches.slice(0, limit).map((link) => {
          const { entry, reference } = link;
          const page = entry && pageOf(entry);
          const kind = hasKinds && entry && kindOf(entry);
          const name = linkTitle(link);
          return (
            <li
              key={reference.uuid}
              tabIndex={-1}
              className="flex min-h-16 items-center gap-3 border-t px-5 py-3 max-md:px-4"
            >
              <div className="min-w-0 flex-1 wrap-anywhere">
                {page ? (
                  <Link
                    to={page}
                    params={{ id: reference.uuid }}
                    className="font-medium text-link hover:underline"
                  >
                    {name}
                  </Link>
                ) : (
                  <p className="font-medium">{name}</p>
                )}
                <p className="text-muted-foreground empty:hidden">{entry && subtitle(entry)}</p>
              </div>
              {kind && <Badge>{kind}</Badge>}
              {link.canRemove && (
                <Button
                  variant="remove"
                  aria-label={t("entries.removeNamed", { name })}
                  onClick={() => onRemove(link)}
                >
                  {t("actions.remove")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {matches.length === 0 && (
        <p className="border-t px-5 py-4 text-muted-foreground max-md:px-4">
          {links.length === 0 ? none : noMatches((text ?? "").trim())}
        </p>
      )}
      {matches.length > limit && (
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3 max-md:px-4">
          <p className="text-muted-foreground">
            {t("entries.shown", { shown: limit, total: matches.length })}
          </p>
          <Button variant="outline" onClick={showMore}>
            {t("entries.showMore")}
          </Button>
        </div>
      )}
    </Card>
  );
}
