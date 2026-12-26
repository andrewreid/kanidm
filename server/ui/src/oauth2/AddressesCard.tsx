import { useState } from "react";
import { useTranslation } from "react-i18next";
import { addAddress, removeAddress } from "@/api/oauth2Clients";
import { ActionDialog } from "@/administration/ActionDialog";
import type { EntryState } from "@/administration/EntryPage";
import { AddButton, Row, RowsCard, code } from "@/administration/RowsCard";
import { useDialog } from "@/administration/useDialog";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { addressProblem, isInsecure, withoutFragment } from "./values";

type AddressDialog = { action: "add" } | { action: "remove"; address: string };

/** Where people can be sent after they sign in to an application. */
export function AddressesCard({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const { uuid, texts, client, canSee, canChange } = state.entry;
  const { oauth2_rs_origin_landing: homePage } = texts;
  const { dialog, isOffered, open, close } = useDialog<AddressDialog>(
    state,
    canChange("oauth2_rs_origin"),
    t("clients.denied"),
  );
  const all = homePage ? [homePage, ...client.addresses] : client.addresses;
  const rowOf = (address: string) => ({
    title: <span className={code}>{withoutFragment(address)}</span>,
    text: isInsecure(address, all) && t("clients.refusedAddress"),
  });
  return (
    <>
      <RowsCard
        title={t("clients.addresses")}
        description={t("clients.addressesText")}
        button={
          isOffered && (
            <AddButton onClick={() => open({ action: "add" })}>{t("clients.addAddress")}</AddButton>
          )
        }
        none={all.length === 0 && t("profile.none")}
      >
        {homePage && <Row {...rowOf(homePage)} badge={{ children: t("clients.homePage") }} />}
        {client.addresses.map((address) => (
          <Row key={address} {...rowOf(address)}>
            {isOffered && (
              <Button
                variant="remove"
                aria-label={t("entries.removeNamed", { name: address })}
                onClick={() => open({ action: "remove", address })}
              >
                {t("actions.remove")}
              </Button>
            )}
          </Row>
        ))}
        {!canSee("oauth2_rs_origin") && (
          <Row
            title={<span className="font-normal text-muted-foreground">{t("entries.hidden")}</span>}
          />
        )}
      </RowsCard>
      {dialog?.action === "add" && <AddAddressDialog uuid={uuid} existing={all} onClose={close} />}
      {dialog?.action === "remove" && (
        <ActionDialog
          title={t("clients.removeAddressTitle")}
          description={t("clients.removeAddressText", { address: dialog.address })}
          action={t("actions.remove")}
          isDestructive
          change={() => removeAddress(uuid, dialog.address)}
          done={t("entries.removed")}
          refused={t("clients.refused")}
          onClose={close}
        />
      )}
    </>
  );
}

function AddAddressDialog({
  uuid,
  existing,
  onClose,
}: {
  uuid: string;
  existing: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const address = text.trim();
  const check = () => {
    switch (addressProblem(address, existing)) {
      case "invalid":
        return t("clients.enterAddress");
      case "fragment":
        return t("clients.addressFragment");
      case "exists":
        return t("clients.addressUsed");
      case "insecure":
        return t("clients.insecureAddress");
      case null:
        return null;
    }
  };
  return (
    <ActionDialog
      title={t("clients.addAddressTitle")}
      description={t("clients.addAddressText")}
      action={t("actions.add")}
      change={() => addAddress(uuid, address)}
      done={t("entries.added")}
      refused={t("clients.refused")}
      check={() => ({ address: check() })}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <Field
          label={t("clients.address")}
          hint={t("clients.addressHint")}
          error={problems["address"]}
          name="address"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={isPending}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      )}
    </ActionDialog>
  );
}
