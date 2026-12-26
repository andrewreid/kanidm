import { useState } from "react";
import { useTranslation } from "react-i18next";
import { shortName, type Entry, type Reference } from "@/api/entry";
import { removeScopes, setScopes, type GroupScopes, type ScopeMapName } from "@/api/oauth2Clients";
import { ActionDialog } from "@/administration/ActionDialog";
import { ReferenceLink } from "@/administration/ReferenceLink";
import { AddButton, Row, RowsCard, code } from "@/administration/RowsCard";
import { isUnknown } from "@/administration/membership";
import type { DialogState } from "@/administration/useDialog";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { titleOf } from "@/entry/describe";
import { GroupField, useGroupCheck } from "./GroupField";
import { isScope, listOf, valuesIn } from "./values";

export type ScopesDialog = { action: "add" } | { action: "change" | "remove"; scopes: GroupScopes };

interface Props {
  client: Entry;
  map: ScopeMapName;
  dialogs: DialogState<ScopesDialog>;
}

/** The groups that have scopes: those that let people sign in, or extra ones. */
export function ScopesCard({ client, map, dialogs: { dialog, isOffered, open, close } }: Props) {
  const { t } = useTranslation();
  const name = titleOf(client);
  const isSignIn = map === "_scopemap";
  const entries = isSignIn ? client.client.scopes : client.client.extraScopes;
  const none = isSignIn ? t("clients.noScopes") : t("clients.noExtraScopes");
  const canSee = client.canSee(isSignIn ? "oauth2_rs_scope_map" : "oauth2_rs_sup_scope_map");
  const refused = t("clients.refused");
  return (
    <>
      <RowsCard
        title={isSignIn ? t("clients.whoCanSignIn") : t("clients.extraScopes")}
        description={isSignIn ? t("clients.whoCanSignInText") : t("clients.extraScopesText")}
        button={
          isOffered && (
            <AddButton onClick={() => open({ action: "add" })}>
              {isSignIn ? t("clients.allowGroup") : t("clients.addGroup")}
            </AddButton>
          )
        }
        none={entries.length === 0 && (canSee ? none : t("clients.hidden"))}
      >
        {entries.map((scopes) => {
          const { group } = scopes;
          const label = { name: shortName(group.value) };
          return (
            <Row
              key={group.uuid}
              title={<ReferenceLink reference={group} />}
              text={<span className={code}>{listOf(scopes.scopes)}</span>}
            >
              {isOffered && (
                <>
                  <Button
                    variant="ghost"
                    aria-label={t("clients.changeNamed", label)}
                    onClick={() => open({ action: "change", scopes })}
                  >
                    {t("actions.change")}
                  </Button>
                  <Button
                    variant="remove"
                    aria-label={t("entries.removeNamed", label)}
                    onClick={() => open({ action: "remove", scopes })}
                  >
                    {t("actions.remove")}
                  </Button>
                </>
              )}
            </Row>
          );
        })}
      </RowsCard>
      {dialog && dialog.action !== "remove" && (
        <SetScopesDialog
          client={client}
          map={map}
          used={entries.map(({ group }) => group)}
          current={dialog.action === "change" ? dialog.scopes : null}
          onClose={close}
        />
      )}
      {dialog?.action === "remove" && (
        <ActionDialog
          title={t("clients.removeTitle", { name: shortName(dialog.scopes.group.value) })}
          description={
            isSignIn ? t("clients.disallowText", { name }) : t("clients.removeExtraText", { name })
          }
          action={t("actions.remove")}
          isDestructive
          change={() => removeScopes(client.uuid, map, dialog.scopes.group.uuid)}
          done={t("entries.removed")}
          refused={refused}
          onClose={close}
        />
      )}
    </>
  );
}

function SetScopesDialog({
  client,
  map,
  used,
  current,
  onClose,
}: Pick<Props, "client" | "map"> & {
  used: Reference[];
  /** Null to add a group. */
  current: GroupScopes | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const isSignIn = map === "_scopemap";
  const standard = useStandardScopes();
  const [group, setGroup] = useState("");
  const checkGroup = useGroupCheck(used);
  // Someone who only signs in to an application usually needs these.
  const before = current?.scopes ?? (isSignIn ? ["openid", "profile", "email"] : []);
  const isStandard = (scope: string) => isSignIn && standard.some(({ value }) => value === scope);
  const [checked, setChecked] = useState(() => before.filter(isStandard));
  const [text, setText] = useState(() => listOf(before.filter((scope) => !isStandard(scope))));
  const others = valuesIn(text);
  const scopes = [...new Set([...checked, ...others])];

  const checkScopes = () => {
    if (!others.every(isScope)) {
      return t("clients.invalidScope");
    }
    if (scopes.length > 0) {
      return null;
    }
    return isSignIn ? t("clients.chooseScope") : t("clients.enterScope");
  };
  const name = titleOf(client);
  const texts = isSignIn
    ? {
        title: t("clients.allowTitle"),
        text: t("clients.allowText", { name }),
        action: t("clients.allow"),
        changeText: t("clients.changeScopesText"),
      }
    : {
        title: t("clients.addExtraTitle"),
        text: t("clients.addExtraText"),
        action: t("actions.add"),
        changeText: t("clients.changeExtraText"),
      };
  return (
    <ActionDialog
      title={
        current ? t("clients.changeNamed", { name: shortName(current.group.value) }) : texts.title
      }
      description={current ? texts.changeText : texts.text}
      action={current ? t("actions.save") : texts.action}
      change={() => setScopes(client.uuid, map, current?.group.uuid ?? group.trim(), scopes)}
      done={current ? t("profile.saved") : t("entries.added")}
      refused={t("clients.refused")}
      check={() => ({ group: current ? null : checkGroup(group.trim()), scopes: checkScopes() })}
      problemsOf={(error) => ({
        group: !current && isUnknown(error) ? t("groups.unknown") : null,
      })}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <>
          {!current && (
            <GroupField
              used={used}
              error={problems["group"]}
              readOnly={isPending}
              value={group}
              onValueChange={setGroup}
            />
          )}
          {isSignIn && (
            <fieldset disabled={isPending} className="flex flex-col">
              <legend className="pb-1 font-medium">{t("clients.standardScopes")}</legend>
              {standard.map(({ value, label }) => (
                <label key={value} className="flex min-h-9 items-center gap-2.5 max-md:min-h-11">
                  <input
                    type="checkbox"
                    className="size-4.5 accent-primary"
                    checked={checked.includes(value)}
                    onChange={({ target }) =>
                      setChecked(
                        target.checked
                          ? [...checked, value]
                          : checked.filter((scope) => scope !== value),
                      )
                    }
                  />
                  {label}{" "}
                  <span className="ml-auto font-mono text-sm text-muted-foreground">{value}</span>
                </label>
              ))}
              <p className="text-sm text-muted-foreground">{t("clients.standardScopesHint")}</p>
            </fieldset>
          )}
          <Field
            label={isSignIn ? t("clients.otherScopes") : t("clients.scopes")}
            hint={isSignIn ? t("clients.otherScopesHint") : t("clients.scopesHint")}
            error={problems["scopes"]}
            name="scopes"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            readOnly={isPending}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </>
      )}
    </ActionDialog>
  );
}

/** The scopes that the server itself has a meaning for. */
function useStandardScopes() {
  const { t } = useTranslation();
  return [
    { value: "openid", label: t("clients.scopeOpenid") },
    { value: "profile", label: t("clients.scopeProfile") },
    { value: "email", label: t("clients.scopeEmail") },
    { value: "groups", label: t("clients.scopeGroups") },
    { value: "ssh_publickeys", label: t("clients.scopeSshKeys") },
  ];
}
