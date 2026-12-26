import { PlusIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionDialog, type Problems } from "@/administration/ActionDialog";
import type { EntryState } from "@/administration/EntryPage";
import { NameField } from "@/administration/NameField";
import { ReferenceLink } from "@/administration/ReferenceLink";
import { code, Row, RowsCard } from "@/administration/RowsCard";
import type { DynamicProfile, PolicyCommand, RegistrationStatus } from "@/api/dynamicRegistration";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession } from "@/session/SessionGate";
import { isScope, listOf, valuesIn } from "./values";
import { EligibilityError, resolveEligible } from "./registrationEligibility";

interface Props {
  state: EntryState;
  status: RegistrationStatus;
  canEditStatus: boolean;
  save: (command: PolicyCommand) => Promise<unknown>;
}

type Dialog =
  | { type: "enable" }
  | { type: "scopes"; generation: string; scopes: string[] }
  | { type: "add"; generation: string; eligible: string[] }
  | { type: "remove"; generation: string; uuid: string }
  | { type: "disable"; generation: string };

export function RegistrationPolicy({ state, status, canEditStatus, save }: Props) {
  const { t } = useTranslation();
  const session = useSession();
  const unlock = useUnlockEditing();
  const [dialog, open] = useState<Dialog | null>(null);
  // All four policy commands require search, modification-present and modification-remove rights
  // on the parent scope map. The write actor also checks the session and the target generation.
  const canEdit =
    state.isKnown &&
    session.privilege.state === "active" &&
    state.entry.canChange("oauth2_rs_scope_map");
  // Keep a dialog's opener focusable while status is refreshed after the write.
  const statusButtonProps = { disabled: !canEditStatus, focusableWhenDisabled: true };
  const unlockButton = session.privilege.state === "reauth_required" && (
    <Button variant="outline" {...statusButtonProps} onClick={() => unlock()}>
      {t("unlock.title")}
    </Button>
  );
  const policy = status.policy;
  const conflicts = status.conflicting_generations;
  const disable = (generation: string) =>
    canEdit && (
      <Button
        variant="remove"
        {...statusButtonProps}
        aria-label={t("dcrPolicy.disableNamed", { generation })}
        onClick={() => open({ type: "disable", generation })}
      >
        {t("dcrPolicy.disable")}
      </Button>
    );
  const profiles = useProfileOptions();
  const configuredProfiles = profiles
    .filter(({ value }) => policy?.allowed_profiles?.includes(value))
    .map(({ label }) => label);

  return (
    <>
      {conflicts.length > 0 ? (
        <RowsCard
          title={t("dcrPolicy.conflictTitle")}
          description={t("dcrPolicy.conflictDescription")}
          button={unlockButton}
          none={false}
        >
          {conflicts.map((generation) => (
            <Row key={generation} title={<span className={code}>{generation}</span>}>
              {disable(generation)}
            </Row>
          ))}
        </RowsCard>
      ) : (
        <RowsCard
          title={t("dcrPolicy.title")}
          description={t("dcrPolicy.description")}
          button={
            unlockButton ||
            (canEdit && !policy && (
              <Button
                variant="outline"
                {...statusButtonProps}
                onClick={() => open({ type: "enable" })}
              >
                <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
                {t("dcrPolicy.enable")}
              </Button>
            ))
          }
          none={!policy && t("dcrPolicy.disabled")}
        >
          {policy && (
            <>
              <Row
                title={t("dcrPolicy.generation")}
                text={<span className={code}>{policy.generation}</span>}
              >
                {disable(policy.generation)}
              </Row>
              <Row
                title={t("dcrPolicy.allowedScopes")}
                text={<span className={code}>{listOf(policy.scopes)}</span>}
              >
                {canEdit && (
                  <Button
                    variant="ghost"
                    {...statusButtonProps}
                    onClick={() =>
                      open({ type: "scopes", generation: policy.generation, scopes: policy.scopes })
                    }
                  >
                    {t("dcrPolicy.changeScopes")}
                  </Button>
                )}
              </Row>
              <Row
                title={t("dcrPolicy.allowedProfiles")}
                text={
                  policy.allowed_profiles ? (
                    <>
                      <p>{listOf(configuredProfiles)}</p>
                      <p>{t("dcrPolicy.immutableProfiles")}</p>
                    </>
                  ) : (
                    t("dcrPolicy.historicalProfiles")
                  )
                }
              />
            </>
          )}
        </RowsCard>
      )}
      {policy && conflicts.length === 0 && (
        <RowsCard
          title={t("dcrPolicy.eligibility")}
          description={t("dcrPolicy.eligibilityDescription")}
          button={
            canEdit && (
              <Button
                variant="outline"
                {...statusButtonProps}
                onClick={() =>
                  open({ type: "add", generation: policy.generation, eligible: policy.eligible })
                }
              >
                <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
                {t("dcrPolicy.addEligible")}
              </Button>
            )
          }
          none={
            policy.eligible.length === 0 && !policy.eligible_hidden && t("dcrPolicy.nobodyEligible")
          }
        >
          {policy.eligible.map((uuid) => (
            <Row
              key={uuid}
              title={<ReferenceLink reference={{ uuid, value: uuid }} session={session} />}
            >
              {canEdit && (
                <Button
                  variant="remove"
                  {...statusButtonProps}
                  aria-label={t("entries.removeNamed", { name: uuid })}
                  onClick={() => open({ type: "remove", generation: policy.generation, uuid })}
                >
                  {t("actions.remove")}
                </Button>
              )}
            </Row>
          ))}
          {policy.eligible_hidden && <Row title={t("dcrPolicy.hiddenEligibility")} />}
        </RowsCard>
      )}
      {dialog && <PolicyDialog dialog={dialog} save={save} onClose={() => open(null)} />}
    </>
  );
}

interface DialogProps {
  dialog: Dialog;
  save: Props["save"];
  onClose: () => void;
}

function PolicyDialog({ dialog, save, onClose }: DialogProps) {
  const { t } = useTranslation();
  if (dialog.type === "enable" || dialog.type === "scopes") {
    return <ScopesDialog dialog={dialog} save={save} onClose={onClose} />;
  }
  if (dialog.type === "add") {
    return <AddEligibilityDialog dialog={dialog} save={save} onClose={onClose} />;
  }
  const isDisable = dialog.type === "disable";
  return (
    <ActionDialog
      title={isDisable ? t("dcrPolicy.disable") : t("dcrPolicy.removeEligibility")}
      description={
        isDisable
          ? t("dcrPolicy.disableDescription", { generation: dialog.generation })
          : t("dcrPolicy.removeEligibilityDescription", { uuid: dialog.uuid })
      }
      action={isDisable ? t("dcrPolicy.disable") : t("actions.remove")}
      isDestructive
      change={() =>
        save(
          isDisable
            ? { disable: { generation: dialog.generation } }
            : {
                update_eligible: { generation: dialog.generation, add: [], remove: [dialog.uuid] },
              },
        )
      }
      done={isDisable ? t("dcrPolicy.generationDisabled") : t("dcrPolicy.eligibilityRemoved")}
      refused={t("dcrPolicy.refused")}
      invalid={t("dcrPolicy.invalid")}
      onClose={onClose}
    />
  );
}

function ScopesDialog({
  dialog,
  save,
  onClose,
}: Omit<DialogProps, "dialog"> & { dialog: Extract<Dialog, { type: "enable" | "scopes" }> }) {
  const { t } = useTranslation();
  const enabling = dialog.type === "enable";
  const profileErrorId = useId();
  const profiles = useProfileOptions();
  const [allowedProfiles, setAllowedProfiles] = useState<DynamicProfile[]>([]);
  const [scopeText, setScopeText] = useState(enabling ? "" : listOf(dialog.scopes));
  const [principal, setPrincipal] = useState("");
  const [included, setIncluded] = useState<string[]>([]);
  const scopes = valuesIn(scopeText);
  const problemsOf = useEligibilityProblems();
  const change = async () => {
    if (!enabling) {
      return save({ set_scopes: { generation: dialog.generation, scopes } });
    }
    const names = [...new Set([...included, principal.trim()].filter(Boolean))];
    const signal = AbortSignal.timeout(15_000);
    const eligible = await Promise.all(names.map((name) => resolveEligible(name, signal)));
    return save({
      enable: { scopes, allowed_profiles: allowedProfiles, eligible: [...new Set(eligible)] },
    });
  };
  const checkScopes = () => {
    if (!scopes.length) {
      return t("clients.enterScope");
    }
    return scopes.every(isScope) ? null : t("clients.invalidScope");
  };

  return (
    <ActionDialog
      title={enabling ? t("dcrPolicy.enable") : t("dcrPolicy.changeScopes")}
      description={
        enabling ? t("dcrPolicy.enableDescription") : t("dcrPolicy.changeScopesDescription")
      }
      action={enabling ? t("dcrPolicy.enable") : t("actions.save")}
      change={change}
      done={enabling ? t("dcrPolicy.enabled") : t("dcrPolicy.scopesSaved")}
      refused={t("dcrPolicy.refused")}
      invalid={t("dcrPolicy.invalid")}
      onClose={onClose}
      check={() => ({
        scopes: checkScopes(),
        profiles: enabling && !allowedProfiles.length ? t("dcrPolicy.chooseProfile") : null,
      })}
      problemsOf={problemsOf}
    >
      {({ problems, isPending }) => (
        <>
          <Field
            label={t("dcrPolicy.allowedScopes")}
            hint={t("dcrPolicy.scopesHint")}
            error={problems["scopes"]}
            name="scopes"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={isPending}
            value={scopeText}
            onChange={(event) => setScopeText(event.target.value)}
          />
          {enabling && (
            <>
              <fieldset disabled={isPending} className="flex flex-col gap-2">
                <legend className="pb-1 font-medium">{t("dcrPolicy.allowedProfiles")}</legend>
                {profiles.map(({ value, label, hint }, index) => (
                  <label key={value} className="flex min-h-11 items-start gap-2.5">
                    <input
                      type="checkbox"
                      className="mt-1 size-4.5 accent-primary"
                      aria-label={label}
                      aria-invalid={(index === 0 && Boolean(problems["profiles"])) || undefined}
                      aria-describedby={`${profileErrorId}-${value}${problems["profiles"] ? ` ${profileErrorId}` : ""}`}
                      checked={allowedProfiles.includes(value)}
                      onChange={({ target }) =>
                        setAllowedProfiles(
                          target.checked
                            ? [...allowedProfiles, value]
                            : allowedProfiles.filter((profile) => profile !== value),
                        )
                      }
                    />
                    <span className="flex-1">
                      <span className="block font-medium">{label}</span>
                      <span
                        id={`${profileErrorId}-${value}`}
                        className="text-sm text-muted-foreground"
                      >
                        {hint}
                      </span>
                    </span>
                  </label>
                ))}
                {problems["profiles"] && (
                  <p id={profileErrorId} role="alert" className="text-destructive">
                    {problems["profiles"]}
                  </p>
                )}
              </fieldset>
              <PrincipalField
                value={principal}
                onValueChange={setPrincipal}
                readOnly={isPending}
                error={problems["principal"]}
              />
              <Button
                type="button"
                className="self-start"
                variant="outline"
                disabled={isPending || !principal.trim()}
                onClick={() => {
                  setIncluded([...new Set([...included, principal.trim()])]);
                  setPrincipal("");
                }}
              >
                {t("dcrPolicy.stagePrincipal")}
              </Button>
              {included.length > 0 && (
                <ul className="rounded-md border" aria-label={t("dcrPolicy.eligibility")}>
                  {included.map((name) => (
                    <li key={name} className="flex items-center justify-between gap-2 px-3 py-1">
                      <span className="wrap-anywhere">{name}</span>
                      <Button
                        type="button"
                        variant="remove"
                        disabled={isPending}
                        aria-label={t("entries.removeNamed", { name })}
                        onClick={() => setIncluded(included.filter((other) => other !== name))}
                      >
                        {t("actions.remove")}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </ActionDialog>
  );
}

function AddEligibilityDialog({
  dialog,
  save,
  onClose,
}: Omit<DialogProps, "dialog"> & { dialog: Extract<Dialog, { type: "add" }> }) {
  const { t } = useTranslation();
  const [principal, setPrincipal] = useState("");
  const name = principal.trim();
  const problemsOf = useEligibilityProblems();
  return (
    <ActionDialog
      title={t("dcrPolicy.addEligible")}
      description={t("dcrPolicy.addEligibleDescription")}
      action={t("actions.add")}
      change={async () => {
        const uuid = await resolveEligible(name, AbortSignal.timeout(15_000));
        if (dialog.eligible.includes(uuid)) {
          throw new EligibilityError("used", name);
        }
        return save({
          update_eligible: { generation: dialog.generation, add: [uuid], remove: [] },
        });
      }}
      done={t("dcrPolicy.eligibilityAdded")}
      refused={t("dcrPolicy.refused")}
      invalid={t("dcrPolicy.invalid")}
      onClose={onClose}
      check={() => ({ principal: name ? null : t("dcrPolicy.enterPrincipal") })}
      problemsOf={problemsOf}
    >
      {({ problems, isPending }) => (
        <PrincipalField
          value={principal}
          onValueChange={setPrincipal}
          readOnly={isPending}
          error={problems["principal"]}
          eligible={dialog.eligible}
        />
      )}
    </ActionDialog>
  );
}

function PrincipalField({
  value,
  onValueChange,
  readOnly,
  error,
  eligible = [],
}: {
  value: string;
  onValueChange: (value: string) => void;
  readOnly: boolean;
  error: string | null | undefined;
  eligible?: string[];
}) {
  const { t } = useTranslation();
  const session = useSession();
  return (
    <NameField
      type="person-or-group"
      name="principal"
      label={t("dcrPolicy.personOrGroup")}
      hint={t("dcrPolicy.principalHint")}
      hasDynamic
      session={session}
      exclude={eligible.map((uuid) => ({ uuid }))}
      value={value}
      onValueChange={onValueChange}
      readOnly={readOnly}
      error={error}
    />
  );
}

function useProfileOptions(): { value: DynamicProfile; label: string; hint: string }[] {
  const { t } = useTranslation();
  return [
    {
      value: "interactive",
      label: t("dcrPolicy.interactive"),
      hint: t("dcrPolicy.interactiveHint"),
    },
    {
      value: "background_dpop",
      label: t("dcrPolicy.background"),
      hint: t("dcrPolicy.backgroundHint"),
    },
  ];
}

function useEligibilityProblems(): (error: Error) => Problems {
  const { t } = useTranslation();
  return (error) => {
    if (!(error instanceof EligibilityError)) {
      return {};
    }
    const name = error.principal;
    switch (error.reason) {
      case "missing":
        return { principal: t("dcrPolicy.principalMissing", { name }) };
      case "ambiguous":
        return { principal: t("dcrPolicy.principalAmbiguous", { name }) };
      case "unavailable":
        return { principal: t("dcrPolicy.principalUnavailable", { name }) };
      case "used":
        return { principal: t("dcrPolicy.principalUsed", { name }) };
    }
  };
}
