import { useState } from "react";
import { useTranslation } from "react-i18next";
import { createResetCode, resetLink } from "@/api/credentials";
import { Card } from "@/components/Card";
import { CopyText } from "@/components/CopyButton";
import { SelectField } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { ChangeError } from "@/entry/ChangeError";
import { formatDateTime } from "@/entry/dates";
import { canResetCredentials } from "@/entry/describe";
import { useChange } from "@/entry/useChange";
import { ChangeDialog } from "./ChangeDialog";
import type { EntryState } from "./EntryPage";
import { useDialog } from "./useDialog";

const HOUR = 3600;

/** Lets the user give a person a link to set their credentials. */
export function ResetCard({ state, title }: { state: EntryState; title: string }) {
  const { t } = useTranslation();
  const { entry: person } = state;
  const denied = t("people.resetDenied");
  const { dialog, isOffered, open, close } = useDialog<"create">(
    state,
    canResetCredentials(person),
    denied,
  );
  return (
    <Card className="flex flex-col items-start gap-3.5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">{t("people.reset")}</h2>
        <p className="max-w-[62ch] text-muted-foreground">
          {t("people.resetText", { name: title })}
        </p>
      </div>
      {isOffered ? (
        <Button onClick={() => open("create")}>{t("people.createLink")}</Button>
      ) : (
        <p className="rounded-md bg-secondary px-3.5 py-2.5">{denied}</p>
      )}
      {dialog && <ResetDialog uuid={person.uuid} title={title} onClose={close} />}
    </Card>
  );
}

function ResetDialog({
  uuid,
  title,
  onClose,
}: {
  uuid: string;
  title: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [seconds, setSeconds] = useState(HOUR);
  const [result, setResult] = useState<{ link: string; expiresAt: Date } | null>(null);
  const change = useChange({
    change: () => createResetCode(uuid, seconds),
    onSuccess: ({ code, expiresAt }) => setResult({ link: resetLink(code), expiresAt }),
  });
  return (
    <ChangeDialog
      title={t("people.createLinkTitle")}
      description={t("people.createLinkText", { name: title })}
      action={t("people.createLinkAction")}
      change={change}
      note={change.error && <ChangeError error={change.error} refused={t("people.resetDenied")} />}
      onSubmit={() => change.submit(undefined)}
      onClose={onClose}
      result={
        result && {
          title: t("people.linkTitle", { name: title }),
          description: t("people.linkText", { date: formatDateTime(result.expiresAt) }),
          content: <CopyText label={t("people.copyLink")}>{result.link}</CopyText>,
        }
      }
    >
      <SelectField
        label={t("people.linkDuration")}
        value={seconds}
        onChange={(event) => setSeconds(Number(event.target.value))}
        options={[1, 8, 24].map((hours) => ({
          value: String(hours * HOUR),
          label: t("people.hours", { count: hours }),
        }))}
      />
    </ChangeDialog>
  );
}
