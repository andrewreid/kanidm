import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Entry, Mail } from "@/api/entry";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { useSay } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { useSession } from "@/session/SessionGate";
import { EntryForm } from "./EntryForm";
import { isTextField, type EntryField, type TextField } from "./fields";
import { useWhenUnlocked } from "./useWhenUnlocked";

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
  // While the user edits, their changes stay even if editing locks.
  const [edited, setEdited] = useState<Entry | null>(null);
  const canEdit = fields.some(({ attribute }) => entry.canChange(attribute));
  // The server says that nothing can be changed until editing is unlocked.
  const isKnown = isFixed || (state === "active" && isCurrent);
  const edit = useWhenUnlocked(isCurrent, () => (canEdit ? setEdited(entry) : say(fixed)));

  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const isEditing = edited !== null;
  useEffect(() => {
    if (wasEditing.current && !isEditing) {
      editButton.current?.focus();
    }
    wasEditing.current = isEditing;
    onEditing?.(isEditing);
  }, [isEditing, onEditing]);

  const isShown = (attribute: string) => !edited?.canChange(attribute);
  const shown = edited ?? entry;
  const text = notice ?? (isKnown && !canEdit ? fixed : null);
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        {!edited && (!isKnown || canEdit) && (
          <Button ref={editButton} variant="outline" onClick={() => edit(null)}>
            {t("profile.edit")}
          </Button>
        )}
      </div>
      {text && !edited && <p className="rounded-md bg-secondary px-3.5 py-2.5">{text}</p>}
      <dl className="empty:hidden">
        {fields
          .filter(({ attribute }) => isShown(attribute) && shown.canSee(attribute))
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
            setEdited(null);
            say(t("profile.saved"));
          }}
          onCancel={() => setEdited(null)}
        />
      )}
    </Card>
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
