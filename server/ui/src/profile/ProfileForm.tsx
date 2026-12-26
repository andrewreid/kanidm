import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { EMAIL, USERNAME } from "@/account/formats";
import { conflictsOf, saveProfile, type Mail, type Profile } from "@/api/profile";
import { ApiError } from "@/api/request";
import { Field, inputStyle } from "@/components/Field";
import { focusFirstInvalid } from "@/components/focus";
import { Button } from "@/components/ui/button";
import { ErrorNote, Note } from "@/layout/Note";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession } from "@/session/SessionGate";
import { refreshSession } from "@/session/queries";
import { cn } from "cn";
import { changesOf, draftOf, type Draft } from "./changes";

/** The problem of each attribute. */
type Errors = Record<string, string>;

/** An address, with an identity that stays while the user changes it. */
type MailRow = Mail & { id: number };

interface Props {
  /** The profile when the user began to edit. */
  profile: Profile;
  onSaved: (profile: Profile) => void;
  onCancel: () => void;
}

/** Change the details that the user is allowed to change. */
export function ProfileForm({ profile, onSaved, onCancel }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { uuid, privilege } = useSession();
  const unlock = useUnlockEditing();
  const isLocked = privilege.state !== "active";
  const { values, canChange, customFields } = profile;

  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState<Omit<Draft, "mail">>(() => draftOf(profile));
  const [mail, setMail] = useState<MailRow[]>(() =>
    values.mail.map((address, id) => ({ ...address, id })),
  );
  const [errors, setErrors] = useState<Errors>({});
  useEffect(() => form.current?.querySelector("input")?.focus(), []);
  useEffect(() => focusFirstInvalid(form.current, errors), [errors]);

  const { mutate, isPending, error, reset } = useMutation({
    mutationFn: async (changes: ReturnType<typeof changesOf>) => {
      try {
        return await saveProfile(uuid, changes);
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 403) {
          // Editing can have locked since the last check.
          await refreshSession(client).catch(() => null);
        }
        throw reason;
      }
    },
    onSuccess: onSaved,
    onError: (reason) => {
      const conflicts = conflictsOf(reason);
      if (conflicts.length > 0) {
        setErrors(Object.fromEntries(conflicts.map((name) => [name, conflictText(name)])));
      }
    },
    gcTime: 0,
  });

  const conflictText = (attribute: string): string => {
    switch (attribute) {
      case "name":
        return t("profile.taken");
      case "mail":
        return t("profile.conflict");
      default:
        return t("profile.valueTaken");
    }
  };

  const check = (changes: ReturnType<typeof changesOf>): Errors => {
    const found: Errors = {};
    if (changes.displayname === "") {
      found["displayname"] = t("profile.enterDisplayName");
    }
    if (changes.name !== undefined && !USERNAME.test(changes.name)) {
      found["name"] = t("profile.enterUsername");
    }
    if (changes.mail) {
      for (const { id, value } of mail) {
        if (!EMAIL.test(value.trim())) {
          found[`mail-${id}`] = t("profile.enterMail");
        }
      }
    }
    return found;
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isPending) {
      return;
    }
    if (isLocked) {
      // The user saves again after this.
      unlock();
      return;
    }
    const changes = changesOf(profile, { ...draft, mail });
    const found = check(changes);
    reset();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    if (Object.keys(changes).length === 0) {
      onCancel();
    } else {
      mutate(changes);
    }
  };

  return (
    <form ref={form} noValidate onSubmit={submit} className="flex max-w-form flex-col gap-3.5">
      {isLocked ? (
        <output className="rounded-md border border-editing-border bg-editing-soft px-3.5 py-2.5">
          {t("profile.lapsed")}
        </output>
      ) : (
        error && conflictsOf(error).length === 0 && <SaveError error={error} />
      )}
      {canChange("displayname") && (
        <Field
          label={t("profile.displayName")}
          error={errors["displayname"]}
          name="displayname"
          autoComplete="name"
          readOnly={isPending}
          value={draft.displayname}
          onChange={(event) => setDraft({ ...draft, displayname: event.target.value })}
        />
      )}
      {canChange("name") && (
        <Field
          label={t("profile.username")}
          hint={t("profile.usernameHint")}
          error={errors["name"]}
          name="name"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={isPending}
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      )}
      {customFields.filter(canChange).map((field) => (
        <Field
          key={field}
          label={field}
          error={errors[field]}
          name={field}
          autoComplete="off"
          readOnly={isPending}
          value={draft.custom[field] ?? ""}
          onChange={(event) =>
            setDraft({ ...draft, custom: { ...draft.custom, [field]: event.target.value } })
          }
        />
      ))}
      {canChange("mail") && (
        <MailFields
          mail={mail}
          // Only a new address can belong to somebody else.
          isTaken={({ value }) =>
            errors["mail"] !== undefined && !values.mail.some((old) => old.value === value.trim())
          }
          errors={errors}
          isReadOnly={isPending}
          onChange={setMail}
        />
      )}
      <div className="flex gap-2.5">
        <Button type="submit" focusableWhenDisabled disabled={isPending}>
          {isPending ? t("actions.saving") : t("actions.save")}
        </Button>
        <Button variant="outline" disabled={isPending} onClick={onCancel}>
          {t("actions.cancel")}
        </Button>
      </div>
    </form>
  );
}

function SaveError({ error }: { error: Error }) {
  const { t } = useTranslation();
  const status = error instanceof ApiError ? error.status : null;
  if (status === 403) {
    return <Note>{t("profile.refused")}</Note>;
  }
  return status === 400 ? <Note>{t("profile.invalid")}</Note> : <ErrorNote error={error} />;
}

function MailFields({
  mail,
  isTaken,
  errors,
  isReadOnly,
  onChange,
}: {
  mail: MailRow[];
  isTaken: (mail: Mail) => boolean;
  errors: Errors;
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
        const errorId = `profile-mail-${id}`;
        const isInvalid = problem !== undefined || isTaken(row);
        return (
          <div key={id} className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="email"
                autoComplete="email"
                aria-label={t("profile.mailNumber", { number: index + 1 })}
                aria-invalid={isInvalid || undefined}
                aria-describedby={problem ? errorId : isInvalid ? "profile-mail-taken" : undefined}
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
        <p id="profile-mail-taken" role="alert" className="text-destructive">
          {errors["mail"]}
        </p>
      )}
      <Button variant="link" size="inline" data-add className="self-start" onClick={add}>
        {t("profile.addMail")}
      </Button>
      <p className="text-sm text-muted-foreground">{t("profile.mailHint")}</p>
    </fieldset>
  );
}
