import { keepPreviousData, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getProfile, type Mail, type Profile } from "@/api/profile";
import { ApiError } from "@/api/request";
import type { AuthenticatedSession } from "@/api/session";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { Toast, useToast } from "@/components/Toast";
import { firstLetter } from "@/components/firstLetter";
import { Button } from "@/components/ui/button";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { Rosette } from "@/layout/Rosette";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { ProfileForm } from "@/profile/ProfileForm";
import { useSession } from "@/session/SessionGate";
import { refreshSession } from "@/session/queries";

/** What the user can change depends on whether editing is unlocked. */
const profileQuery = (uuid: string, privilege: string) =>
  queryOptions({
    queryKey: ["profile", uuid, privilege],
    queryFn: ({ signal }) => getProfile(uuid, signal),
    placeholderData: keepPreviousData,
  });

export function ProfilePage() {
  const { t } = useTranslation();
  const session = useSession();
  const query = useQuery(profileQuery(session.uuid, session.privilege.state));
  // Accounts that came with the server are not people, and have no profile.
  const isPerson = !(query.error instanceof ApiError && query.error.status === 404);
  return (
    <>
      <PageTitle>{t("profile.title")}</PageTitle>
      <Identity session={session} />
      {query.data && (
        <Details profile={query.data} isCurrent={!query.isPlaceholderData} session={session} />
      )}
      {!isPerson && <Details profile={accountOnly(session)} isCurrent session={session} isFixed />}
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
function accountOnly({ spn, display_name }: AuthenticatedSession): Profile {
  return {
    values: { name: spn.split("@")[0] ?? spn, displayname: display_name, mail: [], custom: {} },
    canChange: () => false,
    customFields: [],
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
  profile: Profile;
  /** Whether the profile is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  session: AuthenticatedSession;
  /** Whether unlocking can't help. */
  isFixed?: boolean;
}

function Details({ profile, isCurrent, session, isFixed = false }: DetailsProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const unlock = useUnlockEditing();
  const [toast, say] = useToast();
  // While the user edits, their changes stay even if editing locks.
  const [edited, setEdited] = useState<Profile | null>(null);
  const [wantsToEdit, setWantsToEdit] = useState(false);
  const { state } = session.privilege;
  const { canChange, customFields } = profile;
  const canEdit = ["name", "displayname", "mail", ...customFields].some(canChange);
  // The server says that nothing can be changed until editing is unlocked.
  const isKnown = isFixed || (state === "active" && isCurrent);
  if (wantsToEdit && isKnown) {
    setWantsToEdit(false);
    setEdited(canEdit ? profile : null);
  }

  const edit = () => {
    if (state === "read_only") {
      say(t("editing.readOnlyHint"));
    } else if (state === "active") {
      setWantsToEdit(true);
    } else {
      unlock(() => setWantsToEdit(true));
    }
  };

  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !edited) {
      editButton.current?.focus();
    }
    wasEditing.current = edited !== null;
  }, [edited]);

  const finish = (saved: Profile) => {
    client.setQueryData(profileQuery(session.uuid, state).queryKey, saved);
    setEdited(null);
    say(t("profile.saved"));
    // It has the names too. The profile was saved, even if this fails.
    refreshSession(client).catch(() => null);
  };

  return (
    <Card className="flex flex-col gap-2">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t("profile.section")}</h2>
        {!edited && (!isKnown || canEdit) && (
          <Button ref={editButton} variant="outline" onClick={edit}>
            {t("profile.edit")}
          </Button>
        )}
      </div>
      {isKnown && !canEdit && !edited && (
        <p className="rounded-md bg-secondary px-3.5 py-2.5">{t("profile.fixed")}</p>
      )}
      {edited ? (
        <>
          <Values profile={edited} isShown={(attribute) => !edited.canChange(attribute)} />
          <ProfileForm profile={edited} onSaved={finish} onCancel={() => setEdited(null)} />
        </>
      ) : (
        <Values profile={profile} isShown={() => true} />
      )}
      <Toast text={toast} />
    </Card>
  );
}

function Values({
  profile: { values, customFields },
  isShown,
}: {
  profile: Profile;
  isShown: (attribute: string) => boolean;
}) {
  const { t } = useTranslation();
  return (
    <dl className="empty:hidden">
      {isShown("displayname") && (
        <Detail name={t("profile.displayName")}>{values.displayname}</Detail>
      )}
      {isShown("name") && <Detail name={t("profile.username")}>{values.name}</Detail>}
      {customFields.filter(isShown).map((field) => (
        <Detail key={field} name={field}>
          {values.custom[field] ?? t("profile.none")}
        </Detail>
      ))}
      {isShown("mail") && (
        <Detail name={t("profile.mail")}>
          <Addresses mail={values.mail} />
        </Detail>
      )}
    </dl>
  );
}

function Detail({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2.75 md:grid-cols-[11.25rem_1fr]">
      <dt className="wrap-anywhere text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

function Addresses({ mail }: { mail: Mail[] }) {
  const { t } = useTranslation();
  if (mail.length === 0) {
    return t("profile.none");
  }
  return (
    <ul className="flex flex-col gap-1">
      {mail.map(({ value, primary }) => (
        <li key={value}>
          {value} {primary && mail.length > 1 && <Badge>{t("profile.mainMail")}</Badge>}
        </li>
      ))}
    </ul>
  );
}
