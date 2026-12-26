import type { TFunction } from "i18next";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { explain, type Explanation, type Status } from "@/api/scimOutbound";
import { Card } from "@/components/Card";
import { Button } from "@/components/ui/button";
import { canDispatch } from "./Writer";
import type { Save } from "../ProvisioningPage";
import { textField, Failure, Sources, uuidInput } from "./shared";

export function Explain({
  status,
  active,
  save,
}: {
  status: Status;
  active: boolean;
  save: (command: Save) => void;
}) {
  const { t } = useTranslation();
  const result = useMutation({
    mutationFn: (person: string) => explain(status.destination, person),
    gcTime: 0,
  });
  return (
    <Card className="grid gap-3">
      <h2 className="text-lg font-semibold">{t("scim.explain")}</h2>
      <p>{t("scim.local")}</p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          result.mutate(textField(new FormData(event.currentTarget), "person"));
        }}
      >
        <label className="min-w-0 flex-auto">
          {t("scim.personId")}
          <input {...uuidInput} name="person" onChange={result.reset} />
        </label>
        <Button type="submit" disabled={result.isPending}>
          {t("scim.explain")}
        </Button>
      </form>
      {result.isPending && <output>{t("app.loading")}</output>}
      {result.error && <Failure error={result.error} />}
      <div aria-live="polite">
        {result.data && (
          <>
            {result.data.explanation === null
              ? t("scim.hidden")
              : result.data.explanation.length === 0
                ? t("scim.empty")
                : result.data.explanation.map((row) => (
                    <Decision
                      key={row.assignment}
                      row={row}
                      retry={active && status.access.retry}
                      enabled={canDispatch(status)}
                      onRetry={() =>
                        save({
                          retry: {
                            revision: status.revision,
                            person: result.variables,
                            rule: row.rule,
                          },
                        })
                      }
                    />
                  ))}
          </>
        )}
      </div>
    </Card>
  );
}

function Decision({
  row,
  retry,
  enabled,
  onRetry,
}: {
  row: Explanation;
  retry: boolean;
  enabled: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const labels = messages(t);
  return (
    <section className="mt-3 grid gap-2 border-t pt-4">
      <h3 className="font-semibold">{t("scim.rule", { id: row.rule })}</h3>
      <p>{t("scim.assignment", { id: row.assignment })}</p>
      <p>{labels.eligibility[row.eligibility]}</p>
      <p>{labels.prediction[row.action]}</p>
      <p>{t("scim.paths")}</p>
      <Sources sources={row.paths} />
      {row.primary_difference !== null && (
        <p>{t("scim.difference", { value: row.primary_difference })}</p>
      )}
      {row.desired_aliases && (
        <p>{t("scim.aliases", { values: row.desired_aliases.join(", ") || t("scim.none") })}</p>
      )}
      {row.issues.map((issue) => (
        <p className="text-destructive" key={issue}>
          {labels.issues[issue]}
        </p>
      ))}
      {row.warnings?.map((issue) => (
        <p key={issue}>{t("scim.warning", { message: labels.issues[issue] })}</p>
      ))}
      <p>
        {row.observed_at === null
          ? t("scim.noObservation")
          : t("scim.observed", { time: new Date(row.observed_at * 1000).toISOString() })}
      </p>
      <p>{row.outstanding ? t("scim.pending") : t("scim.noPending")}</p>
      {retry && (
        <form
          className="grid justify-items-start gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (enabled) onRetry();
          }}
        >
          {enabled && (
            <label>
              <input type="checkbox" required /> {t("writer.retryWarning", { id: row.assignment })}
            </label>
          )}
          <Button type="submit" disabled={!enabled}>
            {t("scim.reconcile")}
          </Button>
        </form>
      )}
    </section>
  );
}

function messages(t: TFunction) {
  return {
    eligibility: {
      Assigned: t("eligibility.Assigned"),
      Unknown: t("eligibility.Unknown"),
      ConfirmedRemoval: t("eligibility.ConfirmedRemoval"),
    },
    prediction: {
      Create: t("prediction.Create"),
      UpdateAliases: t("prediction.UpdateAliases"),
      UpdateDisplayName: t("prediction.UpdateDisplayName"),
      Suspend: t("prediction.Suspend"),
      PendingReinstatement: t("prediction.PendingReinstatement"),
      NoChange: t("prediction.NoChange"),
      Hold: t("prediction.Hold"),
    },
    issues: {
      UnknownPerson: t("issues.UnknownPerson"),
      UnknownScope: t("issues.UnknownScope"),
      UnapprovedPrimary: t("issues.UnapprovedPrimary"),
      MissingName: t("issues.MissingName"),
      MissingDisplayName: t("issues.MissingDisplayName"),
      MissingExtension: t("issues.MissingExtension"),
      UnapprovedDisplayName: t("issues.UnapprovedDisplayName"),
      InvalidPrimary: t("issues.InvalidPrimary"),
      DomainNotAllowed: t("issues.DomainNotAllowed"),
      DomainConflict: t("issues.DomainConflict"),
      LoginConflict: t("issues.LoginConflict"),
      AliasConflict: t("issues.AliasConflict"),
      ReservedLogin: t("issues.ReservedLogin"),
      UnknownClaims: t("issues.UnknownClaims"),
      IncompleteProvider: t("issues.IncompleteProvider"),
      UnverifiedOwnership: t("issues.UnverifiedOwnership"),
      MissingLinkedUser: t("issues.MissingLinkedUser"),
      DisputedLogin: t("issues.DisputedLogin"),
      InvalidMapping: t("issues.InvalidMapping"),
      InvalidAlias: t("issues.InvalidAlias"),
      MissingRequiredAlias: t("issues.MissingRequiredAlias"),
      MissingOptionalAlias: t("issues.MissingOptionalAlias"),
      UnapprovedRouting: t("issues.UnapprovedRouting"),
      UnmanagedAlias: t("issues.UnmanagedAlias"),
      DisplayNameDifference: t("issues.DisplayNameDifference"),
    },
  };
}
