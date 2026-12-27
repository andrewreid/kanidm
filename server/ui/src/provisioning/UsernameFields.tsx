import { useTranslation } from "react-i18next";
import { shortName } from "@/api/entry";
import type { AddressPolicy } from "@/api/scimOutbound";
import type { Problems } from "@/administration/ActionDialog";
import { Field, SelectField } from "@/components/Field";
import { useSession } from "@/session/SessionGate";
import type { UsernameDraft, UsernameFormat } from "./describe";

const FORMATS: UsernameFormat[] = ["name", "domain", "pattern"];

/** What the application calls the people of a rule. */
export function UsernameFields({
  app,
  policy: { username_format: format, allowed_domains: domains },
  draft,
  hint,
  problems,
  isPending,
  onChange,
}: {
  app: string;
  policy: AddressPolicy;
  draft: UsernameDraft;
  hint?: string;
  problems: Problems;
  isPending: boolean;
  onChange: (draft: UsernameDraft) => void;
}) {
  const { t } = useTranslation();
  const name = shortName(useSession().spn);
  const texts = {
    name: t("provisioning.formatName", { name }),
    domain: t("provisioning.formatDomain", {
      address: `${name}@${draft.domain.trim() || "example.com"}`,
    }),
    pattern: t("provisioning.formatPattern"),
  };
  return (
    <>
      <SelectField
        label={t("provisioning.usernameIn", { app })}
        {...(hint && { hint })}
        name="format"
        disabled={isPending}
        options={FORMATS.filter((value) => format !== "email" || value !== "name").map((value) => ({
          value,
          label: texts[value],
        }))}
        value={draft.format}
        onChange={({ target }) =>
          onChange({
            ...draft,
            format: FORMATS.find((value) => value === target.value) ?? draft.format,
          })
        }
      />
      {draft.format === "domain" &&
        (domains.length > 0 ? (
          <SelectField
            label={t("provisioning.domain")}
            error={problems["domain"]}
            name="domain"
            disabled={isPending}
            options={domains.map((value) => ({ value, label: value }))}
            value={draft.domain}
            onChange={({ target }) => onChange({ ...draft, domain: target.value })}
          />
        ) : (
          <Field
            label={t("provisioning.domain")}
            error={problems["domain"]}
            name="domain"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={isPending}
            value={draft.domain}
            onChange={({ target }) => onChange({ ...draft, domain: target.value })}
          />
        ))}
      {draft.format === "pattern" && (
        <PatternField
          label={t("provisioning.pattern")}
          hint={t("provisioning.patternHint")}
          error={problems["pattern"]}
          name="pattern"
          isPending={isPending}
          value={draft.pattern}
          onChange={(pattern) => onChange({ ...draft, pattern })}
        />
      )}
    </>
  );
}

/** A pattern, which can have values of a person in it. */
export function PatternField({
  label,
  hint,
  error,
  name,
  isPending,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  error: string | null | undefined;
  name: string;
  isPending: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error}
      name={name}
      className="font-mono text-sm"
      autoComplete="off"
      autoCapitalize="none"
      spellCheck={false}
      readOnly={isPending}
      value={value}
      onChange={({ target }) => onChange(target.value)}
    />
  );
}
