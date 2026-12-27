import { useState } from "react";
import { useTranslation } from "react-i18next";
import { saveRule, type AddressPolicy, type Alias, type Rule } from "@/api/scimOutbound";
import { SelectField } from "@/components/Field";
import { GroupSelect } from "@/customFields/GroupSelect";
import { useSession } from "@/session/SessionGate";
import { CommandDialog } from "./CommandDialog";
import { PatternField } from "./UsernameFields";
import { mappingOf, patternOf } from "./describe";
import { useMissingTexts, usePatternCheck } from "./texts";
import type { DestinationState } from "./useActions";

/** A choice that was made somewhere else, and has more than one group or a person in it. */
const KEPT = "kept";

/** Adds an extra address to the accounts of a rule, or changes one. */
export function AddressDialog({
  state: { status, app },
  policy,
  rule,
  uuid,
  before,
  onClose,
}: {
  state: DestinationState;
  policy: AddressPolicy;
  rule: Rule;
  uuid: string;
  /** The address to change, if it is not a new one. */
  before: { id: string; alias: Alias } | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const missing = useMissingTexts();
  const checkPattern = usePatternCheck(policy);
  const [id] = useState(() => before?.id ?? crypto.randomUUID());
  const sources = before?.alias.sources ?? null;
  const [source] = sources ?? [];
  const onlyGroup = sources?.length === 1 && source && "Group" in source ? source.Group : null;
  const [address, setAddress] = useState(before ? patternOf(before.alias.value) : "");
  const [who, setWho] = useState(sources ? (onlyGroup ?? KEPT) : "");
  const [isRequired, setIsRequired] = useState(before?.alias.required ?? false);
  const save = () => {
    const alias: Alias = {
      value: mappingOf(address, before?.alias.value),
      required: isRequired,
      sources: who === "" ? null : who === KEPT ? sources : [{ Group: who }],
    };
    const next = { ...rule, aliases: { ...rule.aliases, [id]: alias } };
    return saveRule(status, session.uuid, uuid, next);
  };
  return (
    <CommandDialog
      app={app}
      title={before ? t("provisioning.changeExtra") : t("provisioning.addExtra")}
      description={before ? t("provisioning.changeExtraText") : ""}
      action={before ? t("actions.save") : t("actions.add")}
      check={() => ({ address: checkPattern(address, "address") })}
      change={save}
      refused={t("provisioning.refusedValue")}
      done={before ? t("profile.saved") : t("entries.added")}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <>
          <PatternField
            label={t("provisioning.address")}
            hint={t("provisioning.patternHintAddress")}
            error={problems["address"]}
            name="address"
            isPending={isPending}
            value={address}
            onChange={setAddress}
          />
          <GroupSelect
            label={t("provisioning.extraWho")}
            first={[
              { value: "", label: t("provisioning.extraEverybody") },
              ...(sources && !onlyGroup
                ? [{ value: KEPT, label: t("provisioning.extraSome", { count: sources.length }) }]
                : []),
            ]}
            textOf={(group) => t("provisioning.extraMembers", { group })}
            value={who}
            current={onlyGroup ? { uuid: onlyGroup, value: onlyGroup } : null}
            error={null}
            isPending={isPending}
            onChange={setWho}
          />
          <SelectField
            label={t("provisioning.extraMissing")}
            name="missing"
            disabled={isPending}
            options={[
              { value: "no", label: missing.optional },
              { value: "yes", label: missing.required },
            ]}
            value={isRequired ? "yes" : "no"}
            onChange={({ target }) => setIsRequired(target.value === "yes")}
          />
        </>
      )}
    </CommandDialog>
  );
}
