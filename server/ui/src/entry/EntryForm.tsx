import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EMAIL } from "@/account/formats";
import { saveEntry, type Entry } from "@/api/entry";
import { Field, SelectField } from "@/components/Field";
import { useSession } from "@/session/SessionGate";
import { ChangeError, useFieldErrors } from "./ChangeError";
import { MailFields, type MailRow } from "./MailFields";
import { SaveForm } from "./SaveForm";
import { changesOf, draftOf } from "./changes";
import { typeOf } from "./describe";
import { isTextField, type EntryField } from "./fields";
import { entryQuery } from "./queries";
import { useChange } from "./useChange";

/** The problem of each attribute. */
type Errors = Record<string, string>;

interface Props {
  /** The entry when the user began to edit. */
  entry: Entry;
  fields: EntryField[];
  /** Shown if the user can't change all of what they changed. */
  refused: string;
  /** Whether the user edits their own details, which the browser can then fill in. */
  isOwn?: boolean;
  onSaved: (entry: Entry) => void;
  onCancel: () => void;
}

/** Change the details of an entry that the user is allowed to change. */
export function EntryForm({ entry, fields, refused, isOwn = false, onSaved, onCancel }: Props) {
  const { t } = useTranslation();
  const { canChange } = entry;
  const form = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(() => draftOf(entry).texts);
  const [mail, setMail] = useState<MailRow[]>(() =>
    entry.mail.map((address, id) => ({ ...address, id })),
  );
  const [errors, setErrors] = useState<Errors>({});

  const textFields = fields.filter(isTextField);
  const mailField = fields.find(({ attribute }) => attribute === "mail");
  const errorsOf = useFieldErrors(fields);
  const client = useQueryClient();
  const session = useSession();
  // Only people can perhaps not see what their own entry is.
  const { queryKey } = entryQuery(typeOf(entry) ?? "person", entry.uuid, session);
  const change = useChange({
    change: async (changes: ReturnType<typeof changesOf>) => {
      const saved = await saveEntry(entry.uuid, changes);
      return { saved, queryKey };
    },
    // Editing can have been unlocked again since. The answer belongs to when this was sent.
    onSuccess: ({ saved, queryKey: sentWith }) => {
      client.setQueryData(sentWith, saved);
      onSaved(saved);
    },
    onError: (reason) => setErrors(errorsOf(reason)),
  });

  const { isLocked, isPending, error, submit, reset } = change;

  const check = (changes: ReturnType<typeof changesOf>): Errors => {
    const found: Errors = {};
    for (const { attribute, checkedWith, check: problemOf } of textFields) {
      const isChanged = attribute in changes || (checkedWith && checkedWith in changes);
      const problem = isChanged && problemOf?.((draft[attribute] ?? "").trim(), draft);
      if (problem) {
        found[attribute] = problem;
      }
    }
    for (const input of form.current?.querySelectorAll("input") ?? []) {
      // The value of an incomplete date is empty.
      const { badInput, rangeOverflow } = input.validity;
      if (badInput || (rangeOverflow && input.name in changes)) {
        found[input.name] = t("entries.enterDate");
      }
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

  const save = () => {
    const changes = changesOf(
      entry,
      { texts: draft, mail },
      textFields.map(({ attribute }) => attribute),
    );
    if (!isLocked && !isPending) {
      const found = check(changes);
      reset();
      setErrors(found);
      if (Object.keys(found).length > 0) {
        return;
      }
      if (Object.keys(changes).length === 0) {
        onCancel();
        return;
      }
    }
    submit(changes);
  };

  return (
    <SaveForm
      form={form}
      change={change}
      note={
        error &&
        Object.keys(errorsOf(error)).length === 0 && <ChangeError error={error} refused={refused} />
      }
      errors={errors}
      onSubmit={save}
      onCancel={onCancel}
    >
      {textFields
        .filter(({ attribute }) => canChange(attribute))
        .map(
          ({ attribute, label: name, inputLabel: label = name, hint, input, options, Input }) => {
            const props = {
              label,
              ...(hint && { hint }),
              error: errors[attribute],
              name: attribute,
              readOnly: isPending,
              value: draft[attribute] ?? "",
            };
            const set = (value: string) => setDraft({ ...draft, [attribute]: value });
            if (options) {
              return (
                <SelectField
                  key={attribute}
                  label={label}
                  {...(hint && { hint })}
                  name={attribute}
                  disabled={isPending}
                  options={options}
                  value={props.value || options[0].value}
                  onChange={(event) => set(event.target.value)}
                />
              );
            }
            return Input ? (
              <Input key={attribute} {...props} onValueChange={set} />
            ) : (
              <Field
                key={attribute}
                autoComplete={(isOwn && AUTOCOMPLETE[attribute]) || "off"}
                {...input}
                {...props}
                onChange={(event) => set(event.target.value)}
              />
            );
          },
        )}
      {mailField && canChange("mail") && (
        <MailFields
          mail={mail}
          hint={mailField.hint ?? ""}
          autoComplete={isOwn ? "email" : "off"}
          // Only a new address can belong to somebody else.
          isTaken={({ value }) =>
            errors["mail"] !== undefined && !entry.mail.some((old) => old.value === value.trim())
          }
          errors={errors}
          isReadOnly={isPending}
          onChange={setMail}
        />
      )}
    </SaveForm>
  );
}

/** What the browser can fill in for the user's own attributes. */
const AUTOCOMPLETE: Record<string, string> = { displayname: "name", name: "username" };
