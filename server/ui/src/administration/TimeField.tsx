import { useTranslation } from "react-i18next";
import { Field } from "@/components/Field";
import { LAST_LOCAL_INPUT } from "@/entry/dates";
import type { InputProps } from "@/entry/fields";

/** A field for a time in the future. */
export function TimeField({
  onValueChange,
  ...props
}: Pick<InputProps, "error" | "readOnly" | "value" | "onValueChange">) {
  const { t } = useTranslation();
  return (
    <Field
      label={t("entries.time")}
      hint={t("entries.timeHint")}
      name="time"
      type="datetime-local"
      max={LAST_LOCAL_INPUT}
      {...props}
      onChange={(event) => onValueChange(event.target.value)}
    />
  );
}

/** Returns the problem with the value of such a field. */
export function useTimeCheck(): (time: string) => string | null {
  const { t } = useTranslation();
  return (time) => {
    const at = Date.parse(time);
    if (Number.isNaN(at) || time > LAST_LOCAL_INPUT) {
      return t("entries.chooseTime");
    }
    return at <= Date.now() ? t("entries.chooseFuture") : null;
  };
}
