import { ExternalLinkIcon, KeyIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Change, Policy, Status, Warning } from "@/api/credentials";
import { Badge } from "@/components/Badge";
import { Card } from "@/components/Card";
import { Button, buttonVariants } from "@/components/ui/button";
import { Note } from "@/layout/Note";
import { fingerprint, parseSshKey } from "./sshKey";

/** What the user can add or change in a dialog. */
export type DialogName =
  | "passkey"
  | "attestedPasskey"
  | "password"
  | "removePassword"
  | "totp"
  | "backupCodes"
  | "sshKey"
  | "unixPassword";

interface Props {
  status: Status;
  onOpen: (dialog: DialogName) => void;
  /** Prepares a change that needs no dialog. */
  onChange: (change: Change) => Promise<void>;
}

/** Whether a kind of credential concerns the user: they can add some, or remove what is left. */
const isShown = (policy: Policy, hasAny: boolean) =>
  policy === "Modifiable" || (policy === "DeleteOnly" && hasAny);

/** The credentials of an account, as the server reports them. */
export function CredentialSections({ status, onOpen, onChange }: Props) {
  const { t } = useTranslation();
  const { policy, portal, warnings, primary } = status;
  const sshKeys = Object.entries(status.sshKeys).toSorted(([a], [b]) => a.localeCompare(b));
  const add = t("credentials.passkeys.add");
  return (
    <>
      {warnings.includes("Unsatisfiable") && <Note>{t("credentials.warnings.conflict")}</Note>}
      {warnings.includes("WebauthnAttestationUnsatisfiable") && (
        <Note>{t("credentials.warnings.noDevices")}</Note>
      )}
      {portal && (
        <Card className="flex flex-col items-start gap-2.5">
          <div>
            <h2 className="text-lg font-semibold">{t("credentials.portal.title")}</h2>
            <p className="text-muted-foreground">{t("credentials.portal.description")}</p>
          </div>
          {portal.address && (
            <a
              href={portal.address}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: "outline" })}
            >
              {t("credentials.portal.open")}
              <ExternalLinkIcon className="size-4" strokeWidth={1.8} aria-hidden />
              <span className="sr-only">{t("applications.newTab")}</span>
            </a>
          )}
        </Card>
      )}
      {isShown(policy.attestedPasskeys, status.attestedPasskeys.length > 0) && (
        <Section
          title={t("credentials.passkeys.approvedTitle")}
          description={
            policy.attestedPasskeys === "Modifiable"
              ? t("credentials.passkeys.approved", { devices: status.allowedDevices.join(", ") })
              : t("credentials.passkeys.noLongerAllowed")
          }
          action={
            policy.attestedPasskeys === "Modifiable" && (
              <AddButton isMain onClick={() => onOpen("attestedPasskey")}>
                {add}
              </AddButton>
            )
          }
        >
          <Passkeys
            passkeys={status.attestedPasskeys}
            onRemove={(uuid) => onChange({ attestedpasskeyremove: uuid })}
          />
        </Section>
      )}
      {isShown(policy.passkeys, status.passkeys.length > 0) && (
        <Section
          title={t("credentials.passkeys.title")}
          description={
            policy.passkeys === "Modifiable"
              ? t("credentials.passkeys.description")
              : t("credentials.passkeys.noLongerAllowed")
          }
          action={
            policy.passkeys === "Modifiable" && (
              <AddButton isMain onClick={() => onOpen("passkey")}>
                {add}
              </AddButton>
            )
          }
        >
          <Passkeys
            passkeys={status.passkeys}
            onRemove={(uuid) => onChange({ passkeyremove: uuid })}
          />
        </Section>
      )}
      {isShown(policy.primary, primary !== null) && (
        <PasswordSection
          primary={primary}
          canChange={policy.primary === "Modifiable"}
          onOpen={onOpen}
          onChange={onChange}
        />
      )}
      {isShown(policy.sshKeys, sshKeys.length > 0) && (
        <Section
          title={t("credentials.ssh.title")}
          description={t("credentials.ssh.description")}
          action={
            policy.sshKeys === "Modifiable" && (
              <AddButton onClick={() => onOpen("sshKey")}>{t("credentials.ssh.add")}</AddButton>
            )
          }
        >
          {sshKeys.map(([name, text]) => (
            <SshKeyRow
              key={name}
              name={name}
              text={text}
              onRemove={() => onChange({ sshpublickeyremove: name })}
            />
          ))}
          {sshKeys.length === 0 && <EmptyRow>{t("credentials.ssh.empty")}</EmptyRow>}
        </Section>
      )}
      {isShown(policy.unixPassword, status.unixPassword !== null) && (
        <Section
          title={t("credentials.unix.title")}
          description={t("credentials.unix.description")}
          action={
            <>
              {status.unixPassword && (
                <RemoveButton
                  label={t("credentials.unix.remove")}
                  onRemove={() => onChange("unixpasswordremove")}
                />
              )}
              {policy.unixPassword === "Modifiable" && (
                <Button
                  variant="outline"
                  aria-label={
                    status.unixPassword
                      ? t("credentials.unix.changeLabel")
                      : t("credentials.unix.setLabel")
                  }
                  onClick={() => onOpen("unixPassword")}
                >
                  {status.unixPassword ? t("actions.change") : t("credentials.unix.set")}
                </Button>
              )}
            </>
          }
        />
      )}
    </>
  );
}

/** What is missing before anything can be saved. */
export function Requirement({ warnings }: { warnings: Warning[] }) {
  const { t } = useTranslation();
  const texts = new Map<Warning, string>([
    ["MfaRequired", t("credentials.warnings.needMfa")],
    ["PasskeyRequired", t("credentials.warnings.needPasskey")],
    ["AttestedPasskeyRequired", t("credentials.warnings.needPasskey")],
    ["AttestedResidentKeyRequired", t("credentials.warnings.needPasskey")],
    ["NoValidCredentials", t("credentials.warnings.needAny")],
  ]);
  const shown = new Set(warnings.flatMap((warning) => texts.get(warning) ?? []));
  return [...shown].map((text) => (
    <output
      key={text}
      className="rounded-md border border-editing-border bg-editing-soft px-3.5 py-2.5"
    >
      {text}
    </output>
  ));
}

function PasswordSection({
  primary,
  canChange,
  onOpen,
  onChange,
}: Omit<Props, "status"> & { primary: Status["primary"]; canChange: boolean }) {
  const { t } = useTranslation();
  const { totp = [], securityKeys = [], backupCodes = 0 } = primary ?? {};
  return (
    <Section
      title={t("credentials.password.title")}
      description={
        canChange
          ? t("credentials.password.description")
          : t("credentials.password.noLongerAllowed")
      }
    >
      <Row>
        <span className="flex-1">
          {t("credentials.password.label")}{" "}
          <span className="text-muted-foreground">
            {primary ? t("credentials.password.set") : t("credentials.password.notSet")}
          </span>
        </span>
        {primary && (
          <Button
            variant="remove"
            aria-label={t("credentials.password.remove")}
            onClick={() => onOpen("removePassword")}
          >
            {t("actions.remove")}
          </Button>
        )}
        {canChange && (
          <Button
            variant="outline"
            {...(primary && { "aria-label": t("credentials.password.change") })}
            onClick={() => onOpen("password")}
          >
            {primary ? t("actions.change") : t("credentials.password.add")}
          </Button>
        )}
      </Row>
      {securityKeys.map((name) => (
        <Row key={name}>
          <span className="flex-1 wrap-anywhere">
            {t("credentials.securityKey.label", { name })}
          </span>
        </Row>
      ))}
      {totp.map((name) => (
        <Row key={name}>
          <span className="min-w-0 flex-1 wrap-anywhere">
            {t("credentials.totp.label", { name })}
          </span>
          {canChange && (
            <RemoveButton
              label={t("credentials.totp.remove", { name })}
              onRemove={() => onChange({ totpremove: name })}
            />
          )}
        </Row>
      ))}
      {primary && canChange && (
        <Row>
          <span className="min-w-0 flex-1 text-muted-foreground">
            {t("credentials.totp.description")}
          </span>
          <Button variant="outline" onClick={() => onOpen("totp")}>
            {t("credentials.totp.add")}
          </Button>
        </Row>
      )}
      {(backupCodes > 0 || totp.length > 0) && canChange && (
        <Row>
          <div className="flex-[1_1_13.75rem]">
            <p>{t("credentials.backupCodes.title")}</p>
            <p className="text-muted-foreground">
              {backupCodes > 0
                ? t("credentials.backupCodes.left", { count: backupCodes })
                : t("credentials.backupCodes.description")}
            </p>
          </div>
          {backupCodes > 0 && (
            <RemoveButton
              label={t("credentials.backupCodes.remove")}
              onRemove={() => onChange("backupcoderemove")}
            />
          )}
          <Button
            variant="outline"
            aria-label={
              backupCodes > 0
                ? t("credentials.backupCodes.replaceLabel")
                : t("credentials.backupCodes.createLabel")
            }
            onClick={() => onOpen("backupCodes")}
          >
            {backupCodes > 0
              ? t("credentials.backupCodes.replace")
              : t("credentials.backupCodes.create")}
          </Button>
        </Row>
      )}
    </Section>
  );
}

function Passkeys({
  passkeys,
  onRemove,
}: {
  passkeys: Status["passkeys"];
  onRemove: (uuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (passkeys.length === 0) {
    return <EmptyRow>{t("credentials.passkeys.empty")}</EmptyRow>;
  }
  return passkeys.map(({ uuid, tag }) => (
    <Row key={uuid}>
      <KeyIcon className="size-4.5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
      <span className="min-w-0 flex-1 wrap-anywhere">{tag}</span>
      <RemoveButton
        label={t("credentials.passkeys.remove", { name: tag })}
        onRemove={() => onRemove(uuid)}
      />
    </Row>
  ));
}

function SshKeyRow({
  name,
  text,
  onRemove,
}: {
  name: string;
  text: string;
  onRemove: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [hash, setHash] = useState("");
  const type = parseSshKey(text)?.type;
  useEffect(() => {
    const key = parseSshKey(text);
    if (key) {
      void fingerprint(key.data).then(setHash);
    }
  }, [text]);
  return (
    <Row>
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p>
          {name} {type && <Badge>{type}</Badge>}
        </p>
        <p className="font-mono text-sm text-muted-foreground">{hash}</p>
      </div>
      <RemoveButton label={t("credentials.ssh.remove", { name })} onRemove={onRemove} />
    </Row>
  );
}

/** A kind of credential. Its heading gets the focus once something in it was removed. */
export function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const hasRows = Boolean(children);
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 p-5">
        <div className="flex-[1_1_17.5rem]">
          <h2 tabIndex={-1} className="text-lg font-semibold outline-none">
            {title}
          </h2>
          <p className="text-muted-foreground">{description}</p>
        </div>
        {action && <div className="flex gap-3">{action}</div>}
      </div>
      {hasRows && <div className="divide-y border-t">{children}</div>}
    </section>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3 px-5 py-3 max-md:px-4">{children}</div>;
}

function EmptyRow({ children }: { children: string }) {
  return <p className="px-5 py-3.5 text-muted-foreground max-md:px-4">{children}</p>;
}

function AddButton({
  isMain = false,
  onClick,
  children,
}: {
  isMain?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <Button variant={isMain ? "default" : "outline"} onClick={onClick}>
      <PlusIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
      {children}
    </Button>
  );
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => Promise<void> }) {
  const { t } = useTranslation();
  const button = useRef<HTMLButtonElement>(null);
  const [isBusy, setIsBusy] = useState(false);
  const remove = async () => {
    const heading = button.current?.closest("section")?.querySelector<HTMLElement>("h2");
    setIsBusy(true);
    await onRemove();
    setIsBusy(false);
    if (document.activeElement === document.body) {
      // The button is gone, and maybe everything else of its kind.
      (heading?.isConnected ? heading : document.querySelector<HTMLElement>("h1"))?.focus();
    }
  };
  return (
    <Button
      ref={button}
      variant="remove"
      aria-label={label}
      focusableWhenDisabled
      disabled={isBusy}
      onClick={() => void remove()}
    >
      {t("actions.remove")}
    </Button>
  );
}
