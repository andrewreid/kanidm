import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { shortName, type Entry } from "@/api/entry";
import { NO_CLIENT } from "@/api/oauth2Clients";
import { ApiError } from "@/api/request";
import type { AuthenticatedSession } from "@/api/session";
import { firstLetter } from "@/components/firstLetter";
import { DetailsCard } from "@/entry/DetailsCard";
import { customFields, useDisplayNameField, useMailField, useNameField } from "@/entry/fields";
import { entryQuery } from "@/entry/queries";
import { useCustomFieldLabels } from "@/entry/useCustomFieldLabels";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { Rosette } from "@/layout/Rosette";

import { useSession } from "@/session/SessionGate";
import { refreshSession } from "@/session/queries";

export function ProfilePage() {
  const { t } = useTranslation();
  const session = useSession();
  // These load together with the profile, so that the names of fields don't show first.
  useCustomFieldLabels();
  const query = useQuery(entryQuery("person", session.uuid, session));
  // Accounts that came with the server are not people, and have no profile.
  const isPerson = !(query.error instanceof ApiError && query.error.status === 404);
  return (
    <>
      <PageTitle>{t("profile.title")}</PageTitle>
      <Identity session={session} />
      {query.data && <Details profile={query.data} isCurrent={!query.isPlaceholderData} />}
      {!isPerson && <Details profile={accountOnly(session)} isCurrent isFixed />}
      {isPerson &&
        !query.data &&
        (query.error ? (
          <LoadError error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <LoadingCard />
        ))}
    </>
  );
}

/** What the session says about the user. */
function accountOnly({ uuid, spn, display_name }: AuthenticatedSession): Entry {
  return {
    uuid,
    classes: [],
    texts: { name: shortName(spn), displayname: display_name },
    mail: [],
    managedBy: null,
    members: [],
    groups: [],
    customFields: [],
    client: NO_CLIENT,
    tokens: [],
    canSee: () => true,
    canChange: () => false,
    canSet: () => false,
    canRemove: () => false,
    canDelete: false,
  };
}

function Identity({ session: { uuid, spn, display_name } }: { session: AuthenticatedSession }) {
  const words = display_name.split(/\s+/).filter(Boolean);
  return (
    <section className="relative overflow-hidden rounded-[0.875rem] bg-hero px-6 py-5.5 text-hero-foreground">
      <Rosette className="-top-30 -right-22.5 w-105" />
      <div className="relative flex flex-wrap items-center gap-5">
        <span
          className="grid h-25 w-21 place-items-center rounded-md bg-logo text-3xl font-semibold text-hero"
          aria-hidden
        >
          {words.slice(0, 2).map(firstLetter).join("")}
        </span>
        <div className="flex min-w-0 flex-[1_1_15rem] flex-col gap-1 wrap-anywhere">
          <p className="text-2xl leading-tight font-semibold">{display_name}</p>
          <p>{spn}</p>
          <p className="mt-2 font-mono text-sm text-hero-muted">{uuid}</p>
        </div>
      </div>
    </section>
  );
}

interface DetailsProps {
  profile: Entry;
  /** Whether the profile is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  /** Whether unlocking can't help. */
  isFixed?: boolean;
}

function Details({ profile, isCurrent, isFixed = false }: DetailsProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const fields = [
    useDisplayNameField(),
    useNameField({ label: t("profile.username"), hint: t("profile.usernameHint") }),
    ...customFields(profile.customFields, useCustomFieldLabels()),
    useMailField(t("profile.mailHint")),
  ];
  return (
    <DetailsCard
      entry={profile}
      isCurrent={isCurrent}
      title={t("profile.section")}
      fields={fields}
      fixed={t("profile.fixed")}
      refused={t("profile.refused")}
      isFixed={isFixed}
      isOwn
      onSaved={() => {
        // It has the names too. The profile was saved, even if this fails.
        refreshSession(client).catch(() => null);
      }}
    />
  );
}
