import { useState } from "react";
import { useTranslation } from "react-i18next";
import { endApplication, type Application } from "@/api/sessions";
import { Row, RowsCard } from "@/administration/RowsCard";
import { Button } from "@/components/ui/button";
import { formatLongDay } from "@/entry/dates";
import { EndDialog } from "./EndDialog";
import { useApplicationName, useDay } from "./texts";

/** The person whose applications these are, unless it is the user. */
interface Person {
  name: string;
}

/** The applications that have access to an account, and a way to end that. */
export function ApplicationsCard({
  applications,
  person,
  onEnd,
}: {
  applications: Application[];
  person?: Person;
  /** Left out if the user can't end them. */
  onEnd: ((application: Application) => void) | undefined;
}) {
  const { t } = useTranslation();
  const day = useDay();
  const nameOf = useApplicationName();
  const usedText = ({ signedInAt, renewedAt }: Application) =>
    signedInAt === null
      ? t("sessions.renewed", { renewed: day(renewedAt) })
      : t("sessions.signedInAndRenewed", { day: day(signedInAt), renewed: day(renewedAt) });
  const endText = ({ signedInAt, expiresAt }: Application) => {
    if (signedInAt === null) {
      return person ? t("sessions.endsWithTheirLogin") : t("sessions.endsWithLogin");
    }
    return expiresAt !== null
      ? t("sessions.endsUnused", { date: formatLongDay(new Date(expiresAt)) })
      : null;
  };
  return (
    <RowsCard
      title={t("applications.title")}
      description={
        person
          ? t("sessions.applicationsOf", { name: person.name })
          : t("sessions.applicationsDescription")
      }
      button={null}
      none={
        applications.length === 0 &&
        (person
          ? t("sessions.noApplicationsOf", { name: person.name })
          : t("sessions.noApplications"))
      }
    >
      {applications.map((application) => (
        <Row
          key={application.id}
          title={nameOf(application)}
          text={
            <>
              {application.unverified && (
                <p>
                  {application.client &&
                    t("connectedApps.connectedTo", { name: application.client })}{" "}
                  {t("sessions.unverified")}
                </p>
              )}
              <p>{usedText(application)}</p>
              <p>{endText(application)}</p>
            </>
          }
        >
          {onEnd && (
            <Button
              variant="remove"
              aria-label={t(
                application.signedInAt === null ? "sessions.endNamed" : "sessions.endNamedSince",
                {
                  name: nameOf(application),
                  day: day(application.signedInAt ?? application.renewedAt),
                },
              )}
              onClick={() => onEnd(application)}
            >
              {t("actions.signOut")}
            </Button>
          )}
        </Row>
      ))}
    </RowsCard>
  );
}

/** Confirms that an application loses its access. */
export function EndApplicationDialog({
  account,
  application,
  person,
  onClose,
}: {
  account: string;
  application: Application;
  person?: Person;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const day = useDay();
  const nameOf = useApplicationName();
  // The list can lose it while this is open.
  const [{ name, signedInAt }] = useState(() => ({
    name: nameOf(application),
    signedInAt: application.signedInAt,
  }));
  const what = () => {
    if (signedInAt === null) {
      return t("sessions.endText");
    }
    return person
      ? t("sessions.endTextOf", { day: day(signedInAt), name: person.name })
      : t("sessions.endTextSince", { day: day(signedInAt) });
  };
  return (
    <EndDialog
      title={t("sessions.endTitle", { name })}
      description={[what(), t("sessions.later")].join(" ")}
      change={() => endApplication(account, application.id)}
      refused={person ? t("sessions.deniedOf", { name: person.name }) : t("sessions.refused")}
      isOwn={!person}
      onClose={onClose}
    />
  );
}
