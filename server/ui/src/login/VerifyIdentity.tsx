import { KeyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInitialFocus } from "@/components/useInitialFocus";
import { Button } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { Note } from "@/layout/Note";
import { FailureNote, blockedReason, blockedText } from "./FailureNote";
import { LoginFlow, type LoginOptions, type LoginState } from "./LoginFlow";
import { PasswordForm, SignInCard, WaitForKey } from "./SignIn";
import { useLoginState } from "./useLogin";

interface Props {
  title: string;
  /** What this is for. */
  description: string;
  /** The account of the current session. */
  username: string;
  /** Why the user has to do this, until they begin to. */
  note: string | null;
  /** See `LoginOptions`. Only the first functions are used. */
  isSameAccount: () => Promise<boolean>;
  confirm: LoginOptions["confirm"];
  /** Sign in instead. */
  onChangeUser: () => void;
}

/** Signing in again to the account of the session, with the credential that began it. */
export function VerifyIdentity({
  title,
  description,
  username,
  note,
  isSameAccount,
  confirm,
  onChangeUser,
}: Props) {
  const { t } = useTranslation();
  const [flow] = useState(() => new LoginFlow({ purpose: "verify", isSameAccount, confirm }));
  useEffect(() => {
    void flow.open();
    return () => flow.reset();
  }, [flow]);
  const state = useLoginState(flow);
  const blocked = blockedReason(state.failure);

  if (blocked) {
    const text = blockedText(blocked, false, t);
    return (
      <Message title={text.title} description={<p>{text.description}</p>}>
        <Button onClick={onChangeUser}>
          {blocked === "expired" ? t("login.changeAccount") : t("login.restart")}
        </Button>
      </Message>
    );
  }
  return (
    <SignInCard
      title={title}
      description={description}
      username={username}
      isBusy={state.isSending}
      onChangeUser={onChangeUser}
    >
      {note && !state.failure && !state.isSending && <Note>{note}</Note>}
      <FailureNote state={state} purpose="verify" />
      <VerifyStep flow={flow} state={state} username={username} />
    </SignInCard>
  );
}

function VerifyStep({
  flow,
  state,
  username,
}: {
  flow: LoginFlow;
  state: LoginState;
  username: string;
}) {
  const { t } = useTranslation();
  const { step, waitingFor, failure } = state;
  switch (step.name) {
    case "opening":
      return failure ? (
        <FirstButton onClick={() => void flow.open()}>{t("actions.retry")}</FirstButton>
      ) : (
        <output className="text-center text-muted-foreground">{t("app.loading")}</output>
      );
    case "form":
      return (
        <PasswordForm flow={flow} state={state} step={step} purpose="verify" username={username} />
      );
    case "key":
      return waitingFor ? (
        <WaitForKey flow={flow} state={state} name={step.key} />
      ) : (
        <FirstButton hasKey onClick={() => void flow.submitKey()}>
          {step.key === "passkey" ? t("login.usePasskey") : t("login.usePasswordAndSecurityKey")}
        </FirstButton>
      );
    case "username":
    case "method":
    case "leaving":
    case "done":
      return null;
  }
}

/** A button that has the focus when it appears. */
function FirstButton({
  hasKey = false,
  onClick,
  children,
}: {
  hasKey?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <Button ref={useInitialFocus<HTMLButtonElement>()} onClick={onClick}>
      {hasKey && <KeyIcon className="size-4.5" strokeWidth={1.8} aria-hidden />}
      {children}
    </Button>
  );
}
