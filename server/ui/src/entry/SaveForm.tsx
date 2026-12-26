import { useEffect, type ReactNode, type RefObject, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import { focusFirstInvalid } from "@/components/focus";
import { Button } from "@/components/ui/button";
import { LockedNote } from "./ChangeError";
import type { Change } from "./useChange";

/** A form in the page that changes details. The focus begins in its first field. */
export function SaveForm({
  form,
  change: { isLocked, isPending },
  note,
  errors,
  onSubmit,
  onCancel,
  children,
}: {
  form: RefObject<HTMLFormElement | null>;
  change: Pick<Change<never>, "isLocked" | "isPending">;
  /** Why the change was not made. */
  note: ReactNode;
  /** The problems of the fields. The first field with one gets the focus. */
  errors: object;
  onSubmit: () => void;
  onCancel: () => void;
  /** The fields. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  useEffect(() => form.current?.querySelector<HTMLElement>("input, select")?.focus(), [form]);
  useEffect(() => focusFirstInvalid(form.current, errors), [form, errors]);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form ref={form} noValidate onSubmit={submit} className="flex max-w-form flex-col gap-3.5">
      {isLocked ? <LockedNote>{t("profile.lapsed")}</LockedNote> : note}
      {children}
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
