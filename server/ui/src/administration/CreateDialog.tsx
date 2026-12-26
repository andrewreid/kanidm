import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { createEntry, type ClientKind } from "@/api/administration";
import type { Changes, EntryType } from "@/api/entry";
import { ServerUnreachableError } from "@/api/request";
import { EMAIL } from "@/account/formats";
import { Field, SelectField } from "@/components/Field";
import { focusFirstInvalid } from "@/components/focus";
import { useSay } from "@/components/Toast";
import { ChangeError, useFieldErrors } from "@/entry/ChangeError";
import { isTextField, type EntryField, type TextField } from "@/entry/fields";
import { useChange } from "@/entry/useChange";
import { Note } from "@/layout/Note";
import { useSession } from "@/session/SessionGate";
import { ChangeDialog } from "./ChangeDialog";
import { PAGES } from "./kinds";

/** The kinds of an entry to choose from. */
export interface Kinds {
  label: string;
  hint: string;
  options: [Kind, ...Kind[]];
}
interface Kind {
  value: ClientKind;
  label: string;
}

/** Create an entry, and go to its page. */
export function CreateDialog({
  type,
  title,
  description,
  fields,
  refused,
  kinds,
  tab,
  onClose,
}: {
  type: EntryType;
  title: string;
  description: string;
  fields: EntryField[];
  /** Shown if the user can't create one. */
  refused: string;
  kinds?: Kinds;
  /** The tab of the page to begin with. */
  tab?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const navigate = useNavigate();
  const { uuid: account } = useSession();
  const form = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => focusFirstInvalid(form.current, errors), [errors]);
  const [kind, setKind] = useState(kinds?.options[0].value);
  const errorsOf = useFieldErrors(fields);
  const change = useChange({
    change: (attributes: Changes) => createEntry(type, attributes, kind),
    onSuccess: async (id) => {
      say(t("entries.created"));
      await navigate({
        to: PAGES[type].entry,
        params: { id },
        ...(tab && { state: { view: { tab, account } } }),
      });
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
        {fields.map((field) => {
          const { attribute, label, hint } = field;
          const { input, Input }: Partial<TextField> = isTextField(field) ? field : {};
          const props = {
            label,
            ...(hint && { hint }),
            error: errors[attribute],
            name: attribute,
            readOnly: change.isPending,
            value: values[attribute] ?? "",
          };
          const set = (value: string) => setValues({ ...values, [attribute]: value });
          return Input ? (
            <Input key={attribute} {...props} onValueChange={set} />
          ) : (
            <Field
              key={attribute}
              autoComplete="off"
              {...input}
              {...props}
              onChange={(event) => set(event.target.value)}
            />
          );
        })}
        {kinds && (
          <SelectField
            {...kinds}
            name="kind"
            disabled={change.isPending}
            value={kind}
            onChange={({ target }) =>
              setKind(kinds.options.find(({ value }) => value === target.value)?.value)
            }
          />
        )}
      </div>
    </ChangeDialog>
  );
}
