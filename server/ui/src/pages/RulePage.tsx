import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { Rule } from "@/api/scimOutbound";
import { parseUuid } from "@/api/uuid";
import { PageHeader } from "@/administration/PageHeader";
import { Badge } from "@/components/Badge";
import { Button } from "@/components/ui/button";
import { InfoNote } from "@/layout/Note";
import { DestinationGate, Missing } from "@/provisioning/DestinationGate";
import { LossDialog } from "@/provisioning/LossDialog";
import { AccountCard, AddressesCard, WhoCard, type RuleProps } from "@/provisioning/RuleCards";
import { titleOf } from "@/provisioning/describe";
import { statusQuery } from "@/provisioning/queries";
import { useActions } from "@/provisioning/useActions";
import { useSession } from "@/session/SessionGate";

const ROUTE = "/session/provisioning/$id/rules/$rule";

/** One rule about who gets an account in an application. */
export function RulePage() {
  const { t } = useTranslation();
  const { id, rule: ruleId } = useParams({ from: ROUTE });
  const uuid = parseUuid(ruleId)?.toLowerCase();
  return (
    <DestinationGate key={`${id} ${ruleId}`} id={id}>
      {(state) => {
        const rule = uuid && state.status.rules?.[uuid];
        return rule ? (
          <RuleDetails state={state} uuid={uuid} rule={rule} />
        ) : (
          <Missing title={t("provisioning.ruleMissing")} />
        );
      }}
    </DestinationGate>
  );
}

function RuleDetails({ state, uuid, rule }: RuleProps) {
  const { t } = useTranslation();
  const { status, app } = state;
  const { policy } = status;
  const title = titleOf({ ...rule, uuid });
  const { action, isOffered, open, close } = useActions<"retire">(state, () => status.access.rules);
  const retired: Rule = { ...rule, retired: true };
  return (
    <>
      <PageHeader
        title={title}
        subtitle={t("provisioning.ruleFor", { app })}
        badge={rule.retired && <Badge>{t("provisioning.retired")}</Badge>}
      >
        {!rule.retired && isOffered("retire") && (
          <Button variant="outline" className="text-destructive" onClick={() => open("retire")}>
            {t("provisioning.retire")}
          </Button>
        )}
      </PageHeader>
      {rule.retired && <InfoNote>{t("provisioning.retiredNote")}</InfoNote>}
      <AccountCard state={state} uuid={uuid} rule={rule} />
      {!rule.retired && (
        <>
          <WhoCard state={state} uuid={uuid} rule={rule} />
          {policy?.email_mode === "managed_aliases" && (
            <AddressesCard state={state} uuid={uuid} rule={rule} policy={policy} />
          )}
        </>
      )}
      {action && (
        <LossDialog
          state={state}
          uuid={uuid}
          rule={retired}
          title={t("provisioning.retireTitle", { name: title })}
          action={t("provisioning.retire")}
          noLoss={t("provisioning.noLoss", { app })}
          more={t("provisioning.retireText")}
          done={t("provisioning.retired")}
          onClose={close}
        />
      )}
    </>
  );
}

/** Goes back to the rules of the destination that a rule belongs to. */
export function RuleParentLink() {
  const { t } = useTranslation();
  const session = useSession();
  const params = useParams({ strict: false });
  const id = parseUuid(params.id)?.toLowerCase();
  const { data } = useQuery({ ...statusQuery(id ?? "", session), enabled: id !== undefined });
  const style = "font-medium text-link hover:underline";
  if (!id || !data) {
    return (
      <Link to="/provisioning" className={style}>
        {t("provisioning.title")}
      </Link>
    );
  }
  return (
    <Link
      to="/provisioning/$id"
      params={{ id }}
      state={{ view: { account: session.uuid, tab: "rules" } }}
      className={style}
    >
      {titleOf({ name: data.name, uuid: id })}
    </Link>
  );
}
