import { useState } from "react";
import { useTranslation } from "react-i18next";
import { createToken } from "@/api/serviceAccounts";
import { ActionDialog } from "@/administration/ActionDialog";
import { TimeField, useTimeCheck } from "@/administration/TimeField";
import { CopyText } from "@/components/CopyButton";
import { Field, SelectField } from "@/components/Field";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Creates a token for software, and shows it once. */
export function CreateTokenDialog({
  uuid,
  name,
  onClose,
}: {
  uuid: string;
  name: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const checkTime = useTimeCheck();
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState("read");
  /** A number of days, or one of the other options. */
  const [expiry, setExpiry] = useState("90");
  const [time, setTime] = useState("");
  const [length, setLength] = useState("standard");
  // It is only kept while it is shown.
  const [token, setToken] = useState<string | null>(null);

  const expires = () => {
    switch (expiry) {
      case "never":
        return null;
      case "time":
        return new Date(time);
      default:
        return new Date(Date.now() + Number(expiry) * DAY_MS);
    }
  };
  const isShort = length === "short";
  const newToken = t("accounts.newTokenText");
  return (
    <ActionDialog
      title={t("accounts.createTokenTitle")}
      description={t("accounts.createTokenText", { name })}
      action={t("entries.create")}
      change={() =>
        createToken(uuid, {
          label: label.trim(),
          expires: expires(),
          canWrite: access === "write",
          isShort,
        })
      }
      refused={t("accounts.tokenRefused", { name })}
      unconfirmed={t("accounts.tokenUnconfirmed")}
      check={() => ({
        label: label.trim() ? null : t("accounts.enterLabel"),
        time: expiry === "time" ? checkTime(time) : null,
      })}
      onDone={setToken}
      onClose={onClose}
      result={
        token === null
          ? null
          : {
              title: t("accounts.newToken"),
              description: isShort ? `${newToken} ${t("accounts.newTokenShort")}` : newToken,
              content: <CopyText label={t("accounts.copyToken")}>{token}</CopyText>,
            }
      }
    >
      {({ problems, isPending }) => (
        <>
          <Field
            label={t("accounts.label")}
            hint={t("accounts.labelHint")}
            error={problems["label"]}
            name="label"
            autoComplete="off"
            readOnly={isPending}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
          <SelectField
            label={t("accounts.access")}
            hint={t("accounts.accessHint")}
            name="access"
            disabled={isPending}
            options={[
              { value: "read", label: t("accounts.readOnly") },
              { value: "write", label: t("accounts.canWrite") },
            ]}
            value={access}
            onChange={(event) => setAccess(event.target.value)}
          />
          <SelectField
            label={t("accounts.expires")}
            name="expires"
            disabled={isPending}
            options={[
              { value: "30", label: t("accounts.in30Days") },
              { value: "90", label: t("accounts.in90Days") },
              { value: "365", label: t("accounts.in1Year") },
              { value: "time", label: t("entries.atTime") },
              { value: "never", label: t("accounts.never") },
            ]}
            value={expiry}
            onChange={(event) => setExpiry(event.target.value)}
          />
          {expiry === "time" && (
            <TimeField
              error={problems["time"]}
              readOnly={isPending}
              value={time}
              onValueChange={setTime}
            />
          )}
          <SelectField
            label={t("accounts.length")}
            hint={t("accounts.lengthHint")}
            name="length"
            disabled={isPending}
            options={[
              { value: "standard", label: t("accounts.standard") },
              { value: "short", label: t("accounts.short") },
            ]}
            value={length}
            onChange={(event) => setLength(event.target.value)}
          />
        </>
      )}
    </ActionDialog>
  );
}
