import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { Status } from "@/api/scimOutbound";
import { Card } from "@/components/Card";
import { Button } from "@/components/ui/button";
import type { Save } from "../ProvisioningPage";
import { canDispatch } from "./Writer";
import { textField, field, uuidInput } from "./shared";

interface Props {
  status: Status;
  save: (command: Save) => void;
  credential: RefObject<HTMLInputElement | null>;
}

export function Settings({ status, save, credential }: Props) {
  const { t } = useTranslation();
  const { access, revision, endpoint, configured } = status;
  if (!access.designate && !(endpoint && (access.endpoint || access.credential))) return null;
  return (
    <Card className="grid gap-4">
      <h2 className="text-lg font-semibold">{t("scim.settings")}</h2>
      {access.credential && endpoint && (
        <>
          <form
            className="grid justify-items-start gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              save("set");
            }}
          >
            <p>{t("scim.bound", { endpoint })}</p>
            <label className="w-full">
              {t("scim.newKey")}
              <input
                className={field}
                ref={credential}
                type="password"
                autoComplete="new-password"
                required
                pattern="\S+"
              />
            </label>
            <Button type="submit">{configured ? t("scim.replace") : t("scim.set")}</Button>
          </form>
          <div className="grid justify-items-start gap-2">
            <p>{t("writer.probe", { endpoint })}</p>
            <Button
              type="button"
              disabled={!canDispatch(status)}
              onClick={() => save({ test_credential: { revision } })}
            >
              {t("scim.test")}
            </Button>
          </div>
          {configured && (
            <form
              className="grid justify-items-start gap-3 border-t pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                save({ clear_credential: { revision } });
              }}
            >
              <label>
                <input type="checkbox" required /> {t("scim.clearWarning", { endpoint })}
              </label>
              <Button type="submit">{t("scim.clear")}</Button>
            </form>
          )}
        </>
      )}
      {access.endpoint && endpoint && (
        <form
          className="grid justify-items-start gap-3 border-t pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            save({
              endpoint: {
                revision,
                endpoint: textField(new FormData(event.currentTarget), "endpoint"),
              },
            });
          }}
        >
          <label className="w-full">
            {t("scim.newEndpoint")}
            <input type="url" name="endpoint" pattern="https://.+" className={field} required />
          </label>
          <label>
            <input type="checkbox" required /> {t("scim.endpointWarning", { endpoint })}
          </label>
          <Button type="submit">{t("scim.changeEndpoint")}</Button>
        </form>
      )}
      {access.designate && (
        <form
          className="grid justify-items-start gap-3 border-t pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            save({
              designate: {
                revision,
                replica: textField(new FormData(event.currentTarget), "replica"),
              },
            });
          }}
        >
          {status.local_replica && (
            <p className="break-all">
              {t("scim.localReplica")} <code>{status.local_replica}</code>
            </p>
          )}
          <label className="w-full">
            {t("scim.newReplica")}
            <input {...uuidInput} name="replica" />
          </label>
          <label>
            <input required type="checkbox" />{" "}
            {t("scim.designationWarning", { destination: status.destination })}
          </label>
          <Button type="submit">{t("scim.designate")}</Button>
        </form>
      )}
    </Card>
  );
}
