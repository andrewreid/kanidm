import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { createCode, getNetworkPassword, replaceNetworkPassword } from "@/api/credentials";
import { CopyText } from "@/components/CopyButton";
import { PageDialog } from "@/components/PageDialog";
import { QrCode } from "@/components/QrCode";
import { Toast, useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { ErrorNote } from "@/layout/Note";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession } from "@/session/SessionGate";

interface Props {
  /** The user's own account. */
  uuid: string;
  onClose: () => void;
}

/** A link to set credentials on another device. */
export function DeviceDialog({ uuid, onClose }: Props) {
  const { t } = useTranslation();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let isCurrent = true;
    createCode(uuid).then(
      (code) => {
        if (isCurrent) {
          const query = new URLSearchParams({ token: code });
          setLink(`${window.location.origin}/ui/reset?${query}`);
        }
      },
      (reason: unknown) => isCurrent && setError(reason),
    );
    return () => {
      isCurrent = false;
    };
  }, [uuid]);

  return (
    <PageDialog
      title={t("credentials.other.device")}
      description={t("credentials.other.deviceDialog")}
      step={link ? "link" : "opening"}
      onClose={onClose}
    >
      {error !== null && <ErrorNote error={error} />}
      {!link && error === null && (
        <output className="text-muted-foreground">{t("app.loading")}</output>
      )}
      {link && (
        <>
          <QrCode value={link} label={t("credentials.other.deviceQrCode")} />
          <CopyText label={t("credentials.other.copyLink")}>{link}</CopyText>
        </>
      )}
      <DialogActions>
        <Button data-main-action onClick={onClose}>
          {t("actions.done")}
        </Button>
      </DialogActions>
    </PageDialog>
  );
}

/** The password for networks, which changes at once. */
export function NetworkPasswordDialog({ uuid, onClose }: Props) {
  const { t } = useTranslation();
  const { privilege } = useSession();
  const unlock = useUnlockEditing();
  // Undefined until it is known.
  const [password, setPassword] = useState<string | null>();
  const [error, setError] = useState<unknown>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [toast, say] = useToast();
  useEffect(() => {
    let isCurrent = true;
    getNetworkPassword(uuid).then(
      (value) => isCurrent && setPassword(value),
      (reason: unknown) => isCurrent && setError(reason),
    );
    return () => {
      isCurrent = false;
    };
  }, [uuid]);

  const replace = async () => {
    setIsBusy(true);
    setError(null);
    try {
      setPassword(await replaceNetworkPassword(uuid));
      if (password) {
        say(t("credentials.other.replaced"));
      }
    } catch (reason) {
      setError(reason);
    }
    setIsBusy(false);
  };
  const createButton = (label: string, isMain: boolean) => (
    <Button
      variant={isMain ? "default" : "outline"}
      data-main-action={isMain || undefined}
      focusableWhenDisabled
      disabled={isBusy}
      // After unlocking, the user has to decide this again.
      onClick={() => (privilege.state === "active" ? void replace() : unlock())}
    >
      {label}
    </Button>
  );

  return (
    <PageDialog
      title={t("credentials.other.network")}
      description={
        password === null
          ? t("credentials.other.networkNone")
          : t("credentials.other.networkDialog")
      }
      step={password === undefined ? "opening" : password === null ? "none" : "password"}
      onClose={onClose}
    >
      {error !== null && <ErrorNote error={error} />}
      {password === undefined && error === null && (
        <output className="text-muted-foreground">{t("app.loading")}</output>
      )}
      {password && <CopyText label={t("credentials.other.copyNetwork")}>{password}</CopyText>}
      <DialogActions>
        {password === null ? (
          <>
            <Button variant="outline" onClick={onClose}>
              {t("actions.cancel")}
            </Button>
            {createButton(t("credentials.other.create"), true)}
          </>
        ) : (
          <>
            {password && createButton(t("credentials.other.replace"), false)}
            <Button data-main-action onClick={onClose}>
              {t("actions.done")}
            </Button>
          </>
        )}
      </DialogActions>
      <Toast text={toast} />
    </PageDialog>
  );
}
