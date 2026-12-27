import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Card } from "@/components/Card";
import { useSay } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { useWhenUnlocked } from "./useWhenUnlocked";

/** A card with details, and a button to change them in a form. */
export function FormCard<Value extends object>({
  title,
  value,
  isCurrent,
  isKnown,
  canEdit,
  fixed,
  onEditing,
  children,
}: {
  title: string;
  /** What the form begins with. */
  value: Value;
  /** Whether the value is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  /** Whether `canEdit` is certain. Otherwise the button is shown to find out. */
  isKnown: boolean;
  canEdit: boolean;
  /** Says that the user can't change anything, if that only shows once editing is unlocked. */
  fixed: string;
  onEditing?: ((isEditing: boolean) => void) | undefined;
  /** `edited` is the value when the user began to edit, or null if they don't. */
  children: (edited: Value | null, close: () => void) => ReactNode;
}) {
  const { t } = useTranslation();
  const say = useSay();
  // While the user edits, their changes stay even if editing locks.
  const [edited, setEdited] = useState<Value | null>(null);
  const edit = useWhenUnlocked(isCurrent, () => (canEdit ? setEdited(value) : say(fixed)));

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
      {children(edited, () => setEdited(null))}
    </Card>
  );
}
