import { useCallback, useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  isDuplicateKey,
  isDuplicateName,
  isPasskeyRefused,
  passwordProblems,
  type CreationOptions,
  type Totp,
} from "@/api/credentials";
import { useCopy, CopyText } from "@/components/CopyButton";
import { Field, TextAreaField } from "@/components/Field";
import { PageDialog } from "@/components/PageDialog";
import { QrCode } from "@/components/QrCode";
import { WaitForKey } from "@/components/WaitForKey";
import { focusFirstInvalid } from "@/components/focus";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { ErrorNote, Note } from "@/layout/Note";
import { KeyError } from "@/login/webauthn";
import type { CredentialEditor } from "./CredentialEditor";
import { createKey } from "./passkey";
import { passwordText } from "./passwordText";
import { SSH_KEY_NAME, parseSshKey } from "./sshKey";
import { encodeBase32, otpauthAddress } from "./totp";

interface DialogProps {
  editor: CredentialEditor;
  onClose: () => void;
}

/** The errors of the fields of a form, by their name. */
type Errors = Record<string, string | null>;

/** Keeps the errors of a form, and moves the focus to the first field that has one. */
function useFormErrors() {
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  useEffect(() => focusFirstInvalid(form.current, errors), [errors]);
  /** Returns whether there are no errors. */
  const check = (next: Errors): boolean => {
    setErrors(next);
    return Object.values(next).every((error) => !error);
  };
  return { form, errors, check };
}

function read(form: HTMLFormElement | null, name: string): string {
  const value = form && new FormData(form).get(name);
  return typeof value === "string" ? value : "";
}

function CancelButton({ onClick, disabled = false }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <Button variant="outline" disabled={disabled} onClick={onClick}>
      {t("actions.cancel")}
    </Button>
  );
}

export function PasskeyDialog({
  editor,
  onClose,
  isAttested,
}: DialogProps & { isAttested: boolean }) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [isMissing, setIsMissing] = useState(false);
  const [note, setNote] = useState<ReactNode>(null);
  const [waiting, setWaiting] = useState<AbortController | null>(null);
  // Safari only asks for a passkey right after a click, so this must be there by then.
  const options = useRef<Promise<CreationOptions | null> | null>(null);
  const isOpen = useRef(false);

  useEffect(() => {
    isOpen.current = true;
    options.current = requestOptions(editor, isAttested);
    return () => {
      isOpen.current = false;
      editor.cancelRegistration();
    };
  }, [editor, isAttested]);
  useEffect(() => () => waiting?.abort(), [waiting]);

  const create = async () => {
    const run = new AbortController();
    setWaiting(run);
    setNote(null);
    try {
      const current = await options.current;
      if (!current) {
        return;
      }
      const key = await createKey(current, run.signal);
      const finish: [string, typeof key] = [name.trim(), key];
      const status = await editor.prepare(
        isAttested ? { attestedpasskeyfinish: finish } : { passkeyfinish: finish },
      );
      if (status?.warnings.includes("WebauthnUserVerificationRequired")) {
        setNote(<Note>{t("credentials.passkeys.unverified")}</Note>);
      } else {
        onClose();
        return;
      }
    } catch (error) {
      if (!run.signal.aborted) {
        setNote(<PasskeyError error={error} />);
      }
    }
    if (isOpen.current) {
      // Each one can only be used once.
      options.current = requestOptions(editor, isAttested);
      setWaiting(null);
    }
  };

  if (waiting) {
    return (
      <PageDialog
        step="waiting"
        title={t("credentials.passkeys.addTitle")}
        description={t("login.followBrowser")}
        onClose={() => waiting.abort()}
      >
        <WaitForKey>{t("credentials.passkeys.waiting")}</WaitForKey>
        <DialogActions>
          <CancelButton onClick={() => waiting.abort()} />
        </DialogActions>
      </PageDialog>
    );
  }
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsMissing(!name.trim());
    if (name.trim()) {
      void create();
    } else {
      event.currentTarget.querySelector("input")?.focus();
    }
  };
  return (
    <PageDialog
      step="form"
      title={t("credentials.passkeys.addTitle")}
      description={t("credentials.passkeys.addDescription")}
      onClose={onClose}
    >
      {note}
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t("credentials.name")}
          hint={t("credentials.nameHint")}
          error={isMissing ? t("credentials.enterName") : null}
          name="name"
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <DialogActions>
          <CancelButton onClick={onClose} />
          <Button type="submit">{t("credentials.passkeys.create")}</Button>
        </DialogActions>
      </form>
    </PageDialog>
  );
}

function requestOptions(
  editor: CredentialEditor,
  isAttested: boolean,
): Promise<CreationOptions | null> {
  const result = editor
    .prepare(isAttested ? "attestedpasskeyinit" : "passkeyinit")
    .then((status) =>
      status?.registration.kind === "passkey" ? status.registration.options : null,
    );
  // The error is shown once the user continues.
  result.catch(() => null);
  return result;
}

function PasskeyError({ error }: { error: unknown }) {
  const { t } = useTranslation();
  if (error instanceof KeyError) {
    return (
      <Note>
        {error.failure === "unsupported"
          ? t("credentials.passkeys.unsupported")
          : t("credentials.passkeys.failed")}
      </Note>
    );
  }
  return isPasskeyRefused(error) ? (
    <Note>{t("credentials.passkeys.refused")}</Note>
  ) : (
    <ErrorNote error={error} />
  );
}

/** Choose the password for signing in here, or for UNIX-like systems. */
export function PasswordDialog({
  editor,
  onClose,
  title,
  kind,
  username,
}: DialogProps & { title: string; kind: "password" | "unixpassword"; username: string }) {
  const { t } = useTranslation();
  const { form, errors, check } = useFormErrors();
  const [error, setError] = useState<unknown>(null);
  const [isBusy, setIsBusy] = useState(false);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const password = read(form.current, "password");
    const repeat = read(form.current, "repeat");
    setError(null);
    if (
      isBusy ||
      !check({
        password: password ? null : t("credentials.password.enter"),
        repeat: password && password !== repeat ? t("credentials.password.mismatch") : null,
      })
    ) {
      return;
    }
    setIsBusy(true);
    try {
      await editor.prepare(kind === "password" ? { password } : { unixpassword: password });
      onClose();
    } catch (reason) {
      const problems = passwordProblems(reason);
      if (problems) {
        check({ password: passwordText(problems, t) });
      } else {
        setError(reason);
      }
      setIsBusy(false);
    }
  };

  return (
    <PageDialog title={title} description={t("credentials.password.hint")} onClose={onClose}>
      {error !== null && <ErrorNote error={error} />}
      <form
        ref={form}
        noValidate
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-4"
      >
        <input name="username" autoComplete="username" defaultValue={username} readOnly hidden />
        <Field
          label={t("credentials.password.new")}
          error={errors["password"]}
          name="password"
          type="password"
          autoComplete="new-password"
          readOnly={isBusy}
        />
        <Field
          label={t("credentials.password.repeat")}
          error={errors["repeat"]}
          name="repeat"
          type="password"
          autoComplete="new-password"
          readOnly={isBusy}
        />
        <DialogActions>
          <CancelButton onClick={onClose} />
          <Button type="submit" focusableWhenDisabled disabled={isBusy}>
            {t("credentials.password.continue")}
          </Button>
        </DialogActions>
      </form>
    </PageDialog>
  );
}

export function TotpDialog({ editor, onClose, names }: DialogProps & { names: string[] }) {
  const { t } = useTranslation();
  const [totp, setTotp] = useState<Totp | null>(null);
  const { form, errors, check } = useFormErrors();
  const [error, setError] = useState<unknown>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isSha1, setIsSha1] = useState(false);

  const begin = useCallback(() => {
    editor
      .prepare("totpgenerate")
      .then(
        (status) => status?.registration.kind === "totp" && setTotp(status.registration.totp),
        setError,
      );
  }, [editor]);
  useEffect(begin, [begin]);
  useEffect(() => () => editor.cancelRegistration(), [editor]);

  const send = async (change: Parameters<CredentialEditor["prepare"]>[0]) => {
    setIsBusy(true);
    setError(null);
    try {
      const status = await editor.prepare(change);
      switch (status?.registration.kind) {
        case "totpWrong":
          check({ code: t("credentials.totp.wrongCode") });
          break;
        case "totpNameTaken":
          check({ name: t("credentials.nameTaken") });
          break;
        case "totpSha1":
          setIsSha1(true);
          break;
        default:
          onClose();
      }
    } catch (reason) {
      setError(reason);
    }
    setIsBusy(false);
  };

  if (isSha1) {
    return (
      <PageDialog
        step="sha1"
        title={t("credentials.totp.oldTitle")}
        description={t("credentials.totp.old")}
        onClose={onClose}
      >
        {error !== null && <ErrorNote error={error} />}
        <DialogActions>
          <CancelButton onClick={onClose} />
          <Button
            data-main-action
            focusableWhenDisabled
            disabled={isBusy}
            onClick={() => void send("totpacceptsha1")}
          >
            {t("credentials.totp.useAnyway")}
          </Button>
        </DialogActions>
      </PageDialog>
    );
  }

  if (!totp) {
    return (
      <PageDialog step="opening" title={t("credentials.totp.addTitle")} onClose={onClose}>
        {error === null ? (
          <output className="text-muted-foreground">{t("app.loading")}</output>
        ) : (
          <ErrorNote error={error} />
        )}
        <DialogActions>
          <CancelButton onClick={onClose} />
          {error !== null && (
            <Button
              onClick={() => {
                setError(null);
                begin();
              }}
            >
              {t("actions.retry")}
            </Button>
          )}
        </DialogActions>
      </PageDialog>
    );
  }

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = read(form.current, "name").trim();
    // Authenticator apps show codes with a space.
    const code = read(form.current, "code").replaceAll(/\s/g, "");
    const isCode = /^\d+$/.test(code) && code.length === totp.digits;
    const nameError = name ? t("credentials.nameTaken") : t("credentials.enterName");
    if (
      !isBusy &&
      check({
        name: !name || names.includes(name) ? nameError : null,
        code: isCode ? null : t("credentials.totp.enterCode"),
      })
    ) {
      void send({ totpverify: [Number(code), name] });
    }
  };
  const secret = encodeBase32(totp.secret);
  return (
    <PageDialog
      step="form"
      title={t("credentials.totp.addTitle")}
      description={t("credentials.totp.addDescription")}
      onClose={onClose}
    >
      <QrCode value={otpauthAddress(totp)} label={t("credentials.totp.qrCode")} />
      <CopyText value={secret} label={t("credentials.totp.copyKey")}>
        {secret.replaceAll(/(.{4})(?=.)/g, "$1 ")}
      </CopyText>
      {error !== null && <ErrorNote error={error} />}
      <form ref={form} noValidate onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t("credentials.name")}
          hint={t("credentials.nameHint")}
          error={errors["name"]}
          name="name"
          autoComplete="off"
          readOnly={isBusy}
        />
        <Field
          label={t("credentials.totp.code")}
          error={errors["code"]}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          readOnly={isBusy}
          className="font-mono text-sm"
        />
        <DialogActions>
          <CancelButton onClick={onClose} />
          <Button type="submit" focusableWhenDisabled disabled={isBusy}>
            {t("actions.add")}
          </Button>
        </DialogActions>
      </form>
    </PageDialog>
  );
}

export function BackupCodesDialog({ editor, onClose }: DialogProps) {
  const { t } = useTranslation();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const { isCopied, copy } = useCopy(codes?.join("\n") ?? "");

  const begin = useCallback(() => {
    editor
      .prepare("backupcodegenerate")
      .then(
        (status) =>
          status?.registration.kind === "backupCodes" && setCodes(status.registration.codes),
        setError,
      );
  }, [editor]);
  useEffect(begin, [begin]);
  // The server shows the codes only once, so the user has to wait for them.
  const isWaiting = !codes && error === null;
  const close = () => {
    if (!isWaiting) {
      onClose();
    }
  };

  if (!codes) {
    return (
      <PageDialog step="opening" title={t("credentials.backupCodes.listTitle")} onClose={close}>
        {error === null ? (
          <output className="text-muted-foreground">{t("app.loading")}</output>
        ) : (
          <ErrorNote error={error} />
        )}
        <DialogActions>
          <CancelButton onClick={close} disabled={isWaiting} />
          {error !== null && (
            <Button
              onClick={() => {
                setError(null);
                begin();
              }}
            >
              {t("actions.retry")}
            </Button>
          )}
        </DialogActions>
      </PageDialog>
    );
  }
  return (
    <PageDialog
      step="codes"
      title={t("credentials.backupCodes.listTitle")}
      description={t("credentials.backupCodes.listDescription")}
      onClose={onClose}
    >
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.375rem,1fr))] gap-x-4 gap-y-2 rounded-md bg-secondary p-3.5 font-mono text-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <DialogActions>
        <Button variant="outline" onClick={copy}>
          {isCopied ? t("actions.copied") : t("actions.copy")}
        </Button>
        <output className="sr-only">{isCopied && t("actions.copied")}</output>
        <Button data-main-action onClick={onClose}>
          {t("actions.done")}
        </Button>
      </DialogActions>
    </PageDialog>
  );
}

export function SshKeyDialog({ editor, onClose, names }: DialogProps & { names: string[] }) {
  const { t } = useTranslation();
  const { form, errors, check } = useFormErrors();
  const [error, setError] = useState<unknown>(null);
  const [isBusy, setIsBusy] = useState(false);

  const nameError = (name: string): string | null => {
    if (!name) {
      return t("credentials.enterName");
    }
    if (names.includes(name)) {
      return t("credentials.nameTaken");
    }
    return SSH_KEY_NAME.test(name) ? null : t("credentials.ssh.invalidName");
  };

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = read(form.current, "name").trim();
    const text = read(form.current, "key");
    const key = parseSshKey(text);
    const missing = t("credentials.ssh.enterKey");
    setError(null);
    if (
      isBusy ||
      !check({
        name: nameError(name),
        key: key ? null : text.trim() ? t("credentials.ssh.invalidKey") : missing,
      }) ||
      !key
    ) {
      return;
    }
    setIsBusy(true);
    try {
      await editor.prepare({ sshpublickey: [name, key.text] });
      onClose();
    } catch (reason) {
      if (isDuplicateName(reason)) {
        check({ name: t("credentials.nameTaken") });
      } else if (isDuplicateKey(reason)) {
        check({ key: t("credentials.ssh.duplicateKey") });
      } else {
        setError(reason);
      }
      setIsBusy(false);
    }
  };

  return (
    <PageDialog
      title={t("credentials.ssh.addTitle")}
      description={t("credentials.ssh.addDescription")}
      onClose={onClose}
    >
      {error !== null && <ErrorNote error={error} />}
      <form
        ref={form}
        noValidate
        onSubmit={(event) => void submit(event)}
        className="flex flex-col gap-4"
      >
        <Field
          label={t("credentials.name")}
          error={errors["name"]}
          name="name"
          autoComplete="off"
          readOnly={isBusy}
        />
        <TextAreaField
          label={t("credentials.ssh.key")}
          error={errors["key"]}
          name="key"
          rows={4}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={isBusy}
          className="font-mono text-sm"
        />
        <DialogActions>
          <CancelButton onClick={onClose} />
          <Button type="submit" focusableWhenDisabled disabled={isBusy}>
            {t("credentials.ssh.submit")}
          </Button>
        </DialogActions>
      </form>
    </PageDialog>
  );
}

/** Ask before something that can't be undone. */
export function ConfirmDialog({
  title,
  description,
  action,
  cancel,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  action: string;
  cancel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <PageDialog title={title} description={description} onClose={onClose}>
      <DialogActions>
        <Button data-main-action variant="outline" onClick={onClose}>
          {cancel}
        </Button>
        <Button variant="destructive" onClick={onConfirm}>
          {action}
        </Button>
      </DialogActions>
    </PageDialog>
  );
}
