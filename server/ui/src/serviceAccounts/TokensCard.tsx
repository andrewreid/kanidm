import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { revokeToken, type ApiToken } from "@/api/serviceAccounts";
import { ActionDialog } from "@/administration/ActionDialog";
import type { EntryState } from "@/administration/EntryPage";
import { AddButton, Row, RowsCard } from "@/administration/RowsCard";
import { useDialog } from "@/administration/useDialog";
import { Button } from "@/components/ui/button";
import { formatDateTime, formatDay } from "@/entry/dates";
import { titleOf } from "@/entry/describe";
import { entryQuery } from "@/entry/queries";
import { useSession } from "@/session/SessionGate";
import { CreateTokenDialog } from "./CreateTokenDialog";

/** The server accepts a new token for this long, even if it is revoked or not known there yet. */
const GRACE_MS = 5 * 60 * 1000;

/** What software signs in with as a service account. */
export function TokensCard({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const { entry } = state;
  const { uuid, tokens, canSee, canSet, canRemove } = entry;
  const name = titleOf(entry);
  const { dataUpdatedAt } = useQuery(entryQuery("service_account", uuid, useSession()));
  const creating = useDialog<"create">(
    state,
    canSet("api_token_session"),
    t("accounts.tokenDenied"),
  );
  const revoking = useDialog<ApiToken>(
    state,
    canRemove("api_token_session"),
    t("accounts.tokenRevokeDenied"),
  );
  // The tokens are as they were when the server last answered.
  const hasExpired = ({ expires }: ApiToken) =>
    expires !== null && Date.parse(expires) <= dataUpdatedAt;
  const isNew = ({ issuedAt }: ApiToken) => Date.parse(issuedAt) > dataUpdatedAt - GRACE_MS;
  const revokeText = (token: ApiToken) => {
    if (hasExpired(token)) {
      return t("accounts.revokeExpiredText");
    }
    return isNew(token) ? t("accounts.revokeNewText") : t("accounts.revokeText");
  };
  return (
    <>
      {!creating.isOffered && <WhoCan state={state} />}
      <RowsCard
        title={t("accounts.tokens")}
        description={t("accounts.tokensText")}
        button={
          creating.isOffered && (
            <AddButton onClick={() => creating.open("create")}>
              {t("accounts.createToken")}
            </AddButton>
          )
        }
        none={
          tokens.length === 0 &&
          (canSee("api_token_session") ? t("accounts.noTokens") : t("entries.hidden"))
        }
      >
        {tokens
          .toSorted((a, b) => Date.parse(b.issuedAt) - Date.parse(a.issuedAt))
          .map((token) => (
            <Row
              key={token.id}
              title={token.label}
              text={t(token.expires ? "accounts.tokenCreated" : "accounts.tokenCreatedForever", {
                access: token.canWrite ? t("accounts.canWrite") : t("accounts.readOnly"),
                date: formatDateTime(token.issuedAt),
              })}
              badge={
                token.expires
                  ? hasExpired(token)
                    ? { children: t("people.expired"), tone: "destructive" }
                    : { children: t("people.ends", { date: formatDay(token.expires) }) }
                  : undefined
              }
            >
              {revoking.isOffered && (
                <Button
                  variant="remove"
                  aria-label={t("accounts.revokeNamed", { label: token.label })}
                  onClick={() => revoking.open(token)}
                >
                  {t("actions.revoke")}
                </Button>
              )}
            </Row>
          ))}
      </RowsCard>
      {creating.dialog && <CreateTokenDialog uuid={uuid} name={name} onClose={creating.close} />}
      {revoking.dialog && (
        <ActionDialog
          title={t("accounts.revokeTitle", { label: revoking.dialog.label })}
          description={revokeText(revoking.dialog)}
          action={t("actions.revoke")}
          isDestructive
          change={() => revokeToken(uuid, revoking.dialog?.id ?? "")}
          done={t("accounts.revoked")}
          refused={t("accounts.revokeRefused", { name })}
          onClose={revoking.close}
        />
      )}
    </>
  );
}

/** Who can create tokens, for a user who can't. */
function WhoCan({ state: { entry } }: { state: EntryState }) {
  const { t } = useTranslation();
  const manager = entry.texts.entry_managed_by;
  let text = t("accounts.tokenDenied");
  if (manager) {
    text = t("accounts.managerCan", { manager });
  } else if (entry.canSee("entry_managed_by")) {
    text = t("accounts.nobodyManages");
  }
  return (
    <p className="rounded-md bg-secondary px-3.5 py-2.5">
      {entry.canChange("entry_managed_by") ? `${text} ${t("accounts.changeManager")}` : text}
    </p>
  );
}
