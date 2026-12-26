import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createEntry } from "@/api/administration";
import type { Changes, EntryType } from "@/api/entry";
import { ServerUnreachableError } from "@/api/request";
import { EMAIL } from "@/account/formats";
import { Field } from "@/components/Field";
import { focusFirstInvalid } from "@/components/focus";
import { useSay } from "@/components/Toast";
import { ChangeError, useFieldErrors } from "@/entry/ChangeError";
import { isTextField, type EntryField } from "@/entry/fields";
import { useChange } from "@/entry/useChange";
import { Note } from "@/layout/Note";
import { ChangeDialog } from "./ChangeDialog";

/** Create a person or group, and go to its page. */
export function CreateDialog({
  type,
  title,
  description,
  fields,
  refused,
  onClose,
}: {
  type: EntryType;
  title: string;
  description: string;
  fields: EntryField[];
  /** Shown if the user can't create one. */
  refused: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const navigate = useNavigate();
  const form = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => focusFirstInvalid(form.current, errors), [errors]);
  const errorsOf = useFieldErrors(fields);
  const change = useChange({
    change: (attributes: Changes) => createEntry(type, attributes),
    onSuccess: async (id) => {
      say(t("entries.created"));
      await navigate({ to: type === "person" ? "/people/$id" : "/groups/$id", params: { id } });
    },
    onError: (error) => setErrors(errorsOf(error)),
  });

  const submit = () => {
    const attributes: Changes = {};
    const found: Record<string, string> = {};
    for (const field of fields) {
      const value = (values[field.attribute] ?? "").trim();
      if (isTextField(field)) {
        const problem = field.check?.(value, {});
        if (problem) {
          found[field.attribute] = problem;
        }
        if (value) {
          attributes[field.attribute] = value;
        }
      } else if (value) {
        attributes.mail = [{ value, primary: true }];
        if (!EMAIL.test(value)) {
          found["mail"] = t("profile.enterMail");
        }
      }
    }
    change.reset();
    setErrors(found);
    if (Object.keys(found).length === 0) {
      change.submit(attributes);
    }
  };

  const { error } = change;
  const name = values["displayname"] ?? values["name"] ?? "";
  return (
    <ChangeDialog
      title={title}
      description={description}
      action={t("entries.create")}
      change={change}
      note={
        error &&
        Object.keys(errorsOf(error)).length === 0 &&
        (error instanceof ServerUnreachableError ? (
          <Note>{t("entries.maybeCreated", { name })}</Note>
        ) : (
          <ChangeError error={error} refused={refused} />
        ))
      }
      onSubmit={submit}
      onClose={onClose}
    >
      <div ref={form} className="contents">
        {fields.map(({ attribute, label, hint, ...field }) => (
          <Field
            key={attribute}
            label={label}
            {...(hint && { hint })}
            error={errors[attribute]}
            name={attribute}
            autoComplete="off"
            {...("input" in field && field.input)}
            readOnly={change.isPending}
            value={values[attribute] ?? ""}
            onChange={(event) => setValues({ ...values, [attribute]: event.target.value })}
          />
        ))}
      </div>
    </ChangeDialog>
  );
}
