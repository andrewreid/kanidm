import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { replaceKeys, revokeKey, type Key } from "@/api/oauth2Clients";
import { ActionDialog } from "@/administration/ActionDialog";
import type { EntryState } from "@/administration/EntryPage";
import { Row, RowsCard, code } from "@/administration/RowsCard";
import { useDialog } from "@/administration/useDialog";
import { Field, SelectField } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { LAST_LOCAL_INPUT, formatDateTime } from "@/entry/dates";
import { titleOf } from "@/entry/describe";
import { entryQuery } from "@/entry/queries";
import { useSession } from "@/session/SessionGate";
import { DEFAULT_ALGORITHM, stateOf } from "./keys";

/** What the server signs and encrypts with for an application. */
export function KeysCard({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const { entry } = state;
  const { uuid, client, canSee, canSet } = entry;
  const { dataUpdatedAt } = useQuery(entryQuery("oauth2_client", uuid, useSession()));
  const denied = t("clients.denied");
  const replacing = useDialog<"replace">(state, canSet("key_action_rotate"), denied);
  const revoking = useDialog<Key>(state, canSet("key_action_revoke"), denied);
  return (
    <>
      <RowsCard
        title={t("clients.keys")}
        description={t("clients.keysText")}
        button={
          replacing.isOffered && (
            <Button variant="outline" onClick={() => replacing.open("replace")}>
              {t("clients.replaceKeys")}
            </Button>
          )
        }
        none={
          client.keys.length === 0 &&
          (canSee("key_internal_data") ? t("profile.none") : t("clients.hidden"))
        }
      >
        <KeyRows
          keys={client.keys}
          algorithm={entry.texts.oauth2_id_token_algorithm ?? DEFAULT_ALGORITHM}
          // The keys are as they were when the server last answered.
          now={dataUpdatedAt}
          onRevoke={revoking.isOffered ? revoking.open : null}
        />
      </RowsCard>
      {replacing.dialog && <ReplaceKeysDialog uuid={uuid} onClose={replacing.close} />}
      {revoking.dialog && (
        <ActionDialog
          title={t("clients.revokeTitle")}
          description={t("clients.revokeText", { name: titleOf(entry) })}
          action={t("clients.revoke")}
          isDestructive
          change={() => revokeKey(uuid, revoking.dialog?.keyId ?? "")}
          done={t("clients.revoked")}
          refused={t("clients.refused")}
          onClose={revoking.close}
        />
      )}
    </>
  );
}

function KeyRows({
  keys,
  algorithm,
  now,
  onRevoke,
}: {
  keys: Key[];
  /** What the server signs with. */
  algorithm: string;
  now: number;
  /** Null if the user can't. */
  onRevoke: ((key: Key) => void) | null;
}) {
  const { t } = useTranslation();
  const badges = {
    used: { children: t("clients.keyUsed"), tone: "success" },
    later: { children: t("clients.keyLater") },
    replaced: { children: t("clients.keyReplaced") },
    revoked: { children: t("clients.keyRevoked"), tone: "destructive" },
  } as const;
  const purposeOf = (usage: string) => {
    const [kind, name = ""] = usage.toUpperCase().split("_");
    switch (kind) {
      case "JWS":
        return t("clients.keySigns", { algorithm: name });
      case "JWE":
        return t("clients.keyEncrypts");
      default:
        return usage;
    }
  };
  const start = ({ validFrom }: Key) => Date.parse(validFrom);
  return keys
    .toSorted((a, b) => start(b) - start(a) || a.usage.localeCompare(b.usage))
    .map((key) => {
      const purpose = purposeOf(key.usage);
      return (
        <Row
          key={key.keyId}
          title={<span className={code}>{key.keyId}</span>}
          // The first keys have no real start.
          text={
            start(key) > 0
              ? t("clients.keyFrom", { purpose, date: formatDateTime(key.validFrom) })
              : purpose
          }
          badge={badges[stateOf(key, keys, algorithm, now)]}
        >
          {onRevoke && key.status !== "revoked" && (
            <Button
              variant="remove"
              aria-label={t("clients.revokeNamed", { key: key.keyId })}
              onClick={() => onRevoke(key)}
            >
              {t("clients.revoke")}
            </Button>
          )}
        </Row>
      );
    });
}

function ReplaceKeysDialog({ uuid, onClose }: { uuid: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [isLater, setIsLater] = useState(false);
  const [time, setTime] = useState("");
  const check = () => {
    const at = Date.parse(time);
    if (Number.isNaN(at) || time > LAST_LOCAL_INPUT) {
      return t("clients.chooseTime");
    }
    return at <= Date.now() ? t("clients.chooseFuture") : null;
  };
  return (
    <ActionDialog
      title={t("clients.replaceKeysTitle")}
      description={t("clients.replaceKeysText")}
      action={t("clients.replace")}
      change={() => replaceKeys(uuid, isLater ? new Date(time) : null)}
      done={t("profile.saved")}
      refused={t("clients.refused")}
      check={() => ({ time: isLater ? check() : null })}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <>
          <SelectField
            label={t("clients.when")}
            name="when"
            disabled={isPending}
            options={[
              { value: "now", label: t("clients.now") },
              { value: "later", label: t("clients.later") },
            ]}
            value={isLater ? "later" : "now"}
            onChange={(event) => setIsLater(event.target.value === "later")}
          />
          {isLater && (
            <Field
              label={t("clients.time")}
              hint={t("clients.timeHint")}
              error={problems["time"]}
              name="time"
              type="datetime-local"
              max={LAST_LOCAL_INPUT}
              readOnly={isPending}
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          )}
        </>
      )}
    </ActionDialog>
  );
}
