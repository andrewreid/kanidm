import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Entry, Mail } from "@/api/entry";
import { Badge } from "@/components/Badge";
import { useSay } from "@/components/Toast";
import { InfoNote } from "@/layout/Note";
import { useSession } from "@/session/SessionGate";
import { EntryForm } from "./EntryForm";
import { FormCard } from "./FormCard";
import { isTextField, type EntryField, type TextField } from "./fields";

interface Props {
  entry: Entry;
  /** Whether the entry is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  title: string;
  fields: EntryField[];
  /** Shown if the user can't change anything. */
  fixed: string;
  /** Shown if the user can't change all of what they changed. */
  refused: string;
  /** Why unlocking can't help, if it can't. This replaces `fixed`. */
  notice?: string | undefined;
  /** Whether unlocking can't help. */
  isFixed?: boolean;
  isOwn?: boolean;
  onSaved?: (entry: Entry) => void;
  onEditing?: (isEditing: boolean) => void;
  /** More details, which are not shown with the form. */
  children?: ReactNode;
}

/** The details of an entry, and a form to change them. */
export function DetailsCard({
  entry,
  isCurrent,
  title,
  fields,
  fixed,
  refused,
  notice,
  isFixed = notice !== undefined,
  isOwn = false,
  onSaved,
  onEditing,
  children,
}: Props) {
  const { t } = useTranslation();
  const say = useSay();
  const { state } = useSession().privilege;
  const canEdit = fields.some(({ attribute }) => entry.canChange(attribute));
  // The server says that nothing can be changed until editing is unlocked.
  const isKnown = isFixed || (state === "active" && isCurrent);
  const text = notice ?? (isKnown && !canEdit ? fixed : null);
  return (
    <FormCard
      title={title}
      value={entry}
      isCurrent={isCurrent}
      isKnown={isKnown}
      canEdit={canEdit}
      fixed={fixed}
      onEditing={onEditing}
    >
      {(edited, close) => {
        const shown = edited ?? entry;
        return (
          <>
            {text && !edited && <InfoNote>{text}</InfoNote>}
            <dl className="empty:hidden">
              {fields
                .filter(({ attribute }) => !edited?.canChange(attribute) && shown.canSee(attribute))
                .map((field) => (
                  <Detail key={field.attribute} name={field.label}>
                    {isTextField(field) ? (
                      <Text field={field} entry={shown} />
                    ) : (
                      <Addresses mail={shown.mail} />
                    )}
                  </Detail>
                ))}
              {!edited && children}
            </dl>
            {edited && (
              <EntryForm
                entry={edited}
                fields={fields}
                refused={refused}
                isOwn={isOwn}
                onSaved={(saved) => {
                  onSaved?.(saved);
                  close();
                  say(t("profile.saved"));
                }}
                onCancel={close}
              />
            )}
          </>
        );
      }}
    </FormCard>
  );
}

export function Detail({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-4 gap-y-0.5 py-2.75 md:grid-cols-[11.25rem_1fr]">
      <dt className="wrap-anywhere text-muted-foreground">{name}</dt>
      <dd className="wrap-anywhere whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

function Text({ field, entry }: { field: TextField; entry: Entry }) {
  const { t } = useTranslation();
  const { attribute, options, none = t("profile.none"), format = (text) => text } = field;
  const value = entry.texts[attribute];
  if (options) {
    return (options.find((option) => option.value === value) ?? options[0]).label;
  }
  return value ? format(value, entry) : none;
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
          {value}
          {primary && mail.length > 1 && (
            <>
              {" "}
              <Badge>{t("profile.mainMail")}</Badge>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
