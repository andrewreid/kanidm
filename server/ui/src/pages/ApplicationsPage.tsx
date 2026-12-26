import { queryOptions, useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getApplications, type Application } from "@/api/applications";
import { Card } from "@/components/Card";
import { inputStyle } from "@/components/Field";
import { firstLetter } from "@/components/firstLetter";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { cn } from "cn";

const applicationsQuery = queryOptions({
  queryKey: ["applications"],
  queryFn: ({ signal }) => getApplications(signal),
});

/** The first page after signing in. */
export function ApplicationsPage() {
  const { t } = useTranslation();
  const { data: applications, error, refetch } = useQuery(applicationsQuery);
  const [search, setSearch] = useState("");
  const text = search.trim();
  const found = applications?.filter(({ displayName }) =>
    displayName.toLowerCase().includes(text.toLowerCase()),
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTitle>{t("applications.title")}</PageTitle>
        {applications && applications.length > 0 && (
          <div className="relative flex-[0_1_18.75rem] max-md:flex-[1_1_100%]">
            <SearchIcon
              className="absolute top-1/2 left-3 size-4.5 -translate-y-1/2"
              strokeWidth={1.8}
              aria-hidden
            />
            <input
              type="search"
              aria-label={t("applications.search")}
              placeholder={t("applications.search")}
              className={cn(inputStyle, "pl-10")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        )}
      </div>
      {!applications &&
        (error ? <LoadError error={error} onRetry={() => void refetch()} /> : <LoadingCard />)}
      {applications?.length === 0 && (
        <Card className="flex flex-col items-center gap-2 py-11 text-center">
          <h2 className="text-lg font-semibold">{t("applications.emptyTitle")}</h2>
          <p className="text-muted-foreground">{t("applications.empty")}</p>
        </Card>
      )}
      {found && found.length > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(14.375rem,100%),1fr))] gap-3.5">
          {found.map((application) => (
            <li key={application.name}>
              <Tile application={application} />
            </li>
          ))}
        </ul>
      )}
      <output className="wrap-anywhere text-muted-foreground empty:hidden">
        {text && found?.length === 0 && t("applications.noMatch", { search: text })}
      </output>
    </>
  );
}

function Tile({ application: { displayName, address, image } }: { application: Application }) {
  const { t } = useTranslation();
  const [hasFailed, setHasFailed] = useState(false);
  return (
    <a
      href={address}
      target="_blank"
      rel="noreferrer"
      className="flex h-full min-h-21 items-center gap-3.5 rounded-xl border bg-card px-4.5 py-2 font-medium hover:bg-muted"
    >
      {image && !hasFailed ? (
        <img
          src={image}
          alt=""
          className="size-11 shrink-0 rounded-lg object-contain"
          onError={() => setHasFailed(true)}
        />
      ) : (
        <span
          className="grid size-11 shrink-0 place-items-center rounded-lg bg-secondary text-xl font-semibold"
          aria-hidden
        >
          {firstLetter(displayName)}
        </span>
      )}
      <span className="min-w-0 flex-1 wrap-anywhere">
        {displayName} <span className="sr-only">{t("applications.newTab")}</span>
      </span>
      <ExternalLinkIcon
        className="size-4 shrink-0 text-muted-foreground"
        strokeWidth={1.8}
        aria-hidden
      />
    </a>
  );
}
