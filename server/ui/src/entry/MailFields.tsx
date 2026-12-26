import { useRef } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { Mail } from "@/api/entry";
import { inputStyle } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

/** An address, with an identity that stays while the user changes it. */
export type MailRow = Mail & { id: number };

/** The email addresses of a person or group, of which one is the main address. */
export function MailFields({
  mail,
  hint,
  autoComplete,
  isTaken,
  errors,
  isReadOnly,
  onChange,
}: {
  mail: MailRow[];
  hint: string;
  autoComplete: string;
  isTaken: (mail: Mail) => boolean;
  /** The problem of a new address by `mail-` and its identity, or of all of them by `mail`. */
  errors: Record<string, string>;
  isReadOnly: boolean;
  onChange: (mail: MailRow[]) => void;
}) {
  const { t } = useTranslation();
  const fields = useRef<HTMLFieldSetElement>(null);

  const add = () => {
    const id = Math.max(-1, ...mail.map((row) => row.id)) + 1;
    flushSync(() => onChange([...mail, { id, value: "", primary: mail.length === 0 }]));
    const inputs = fields.current?.querySelectorAll<HTMLElement>("input[type=email]") ?? [];
    [...inputs].at(-1)?.focus();
  };
  const remove = (removed: MailRow) => {
    const rest = mail.filter(({ id }) => id !== removed.id);
    onChange(
      rest.map((row, index) => (removed.primary && index === 0 ? { ...row, primary: true } : row)),
    );
    // The button is gone.
    fields.current?.querySelector<HTMLElement>("[data-add]")?.focus();
  };

  return (
    <fieldset ref={fields} disabled={isReadOnly} className="flex flex-col gap-2">
      <legend className="pb-1.5 font-medium">{t("profile.mail")}</legend>
      {mail.map((row, index) => {
        const { id, value, primary } = row;
        const problem = errors[`mail-${id}`];
        const errorId = `entry-mail-${id}`;
        const isInvalid = problem !== undefined || isTaken(row);
        return (
          <div key={id} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="email"
                autoComplete={autoComplete}
                aria-label={t("profile.mailNumber", { number: index + 1 })}
                aria-invalid={isInvalid || undefined}
                aria-describedby={problem ? errorId : isInvalid ? "entry-mail-taken" : undefined}
                className={cn(inputStyle, "w-auto flex-[1_1_13.75rem]")}
                value={value}
                onChange={(event) =>
                  onChange(
                    mail.map((other) =>
                      other.id === id ? { ...other, value: event.target.value } : other,
                    ),
                  )
                }
              />
              <label className="inline-flex min-h-10 items-center gap-1.5 max-md:min-h-11">
                <input
                  type="radio"
                  name="main-mail"
                  aria-label={t("profile.mainMailNumber", { number: index + 1 })}
                  checked={primary}
                  onChange={() =>
                    onChange(mail.map((other) => ({ ...other, primary: other.id === id })))
                  }
                />
                {t("profile.mainMail")}
              </label>
              <Button
                variant="remove"
                aria-label={
                  value ? t("profile.removeMail", { address: value }) : t("profile.removeEmptyMail")
                }
                onClick={() => remove(row)}
              >
                {t("actions.remove")}
              </Button>
            </div>
            {problem && (
              <p id={errorId} role="alert" className="text-destructive">
                {problem}
              </p>
            )}
          </div>
        );
      })}
      {errors["mail"] && (
        <p id="entry-mail-taken" role="alert" className="text-destructive">
          {errors["mail"]}
        </p>
      )}
      <Button variant="link" size="inline" data-add className="self-start" onClick={add}>
        {t("profile.addMail")}
      </Button>
      <p className="text-sm text-muted-foreground">{hint}</p>
    </fieldset>
  );
}
