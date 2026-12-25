import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useRouter } from "@tanstack/react-router";
import { KeyIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Method } from "@/api/auth";
import { Card } from "@/components/Card";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Loading, StatusCard } from "@/layout/Loading";
import { Message } from "@/layout/Message";
import { PageTitle } from "@/layout/PageTitle";
import { PublicLayout } from "@/layout/PublicLayout";
import { useSite } from "@/layout/SiteLogo";
import { CredentialForm } from "@/login/CredentialForm";
import {
  FailureNote,
  NOTE_ID,
  blockedReason,
  blockedText,
  type BlockedReason,
} from "@/login/FailureNote";
import { LoginFlow, type KeyName, type LoginState } from "@/login/LoginFlow";
import { safeReturnTo } from "@/login/returnTo";
import { useInitialFocus, useLoginState, usePageRestore } from "@/login/useLogin";
import { SessionCheck } from "@/session/SessionCheck";
import { refreshSession, siteQuery } from "@/session/queries";

const route = getRouteApi("/login");

export function LoginPage() {
  const returnTo = safeReturnTo(route.useSearch().return_to);
  const { isPending } = useQuery(siteQuery);
  return (
    <SessionCheck>
      {(session) => {
        if (session.state === "authenticated") {
          return <ReturnTo address={returnTo} />;
        }
        // The heading has the name of the site.
        return isPending ? <Loading /> : <SignIn returnTo={returnTo} />;
      }}
    </SessionCheck>
  );
}

/** Replace the login page, so that going back does not lead to it. */
function ReturnTo({ address }: { address: string }) {
  const { history } = useRouter();
  useEffect(() => history.replace(address), [history, address]);
  return null;
}

function SignIn({ returnTo }: { returnTo: string }) {
  const { t } = useTranslation();
  const site = useSite().name || t("app.name");
  const client = useQueryClient();
  const [username, setUsername] = useState("");
  const [flow] = useState(
    () =>
      new LoginFlow({
        purpose: "signIn",
        returnTo,
        confirm: async () => (await refreshSession(client)).state === "authenticated",
      }),
  );
  const reset = useCallback(() => flow.reset(), [flow]);
  useEffect(() => reset, [reset]);
  usePageRestore(reset);
  const state = useLoginState(flow);
  const { step } = state;
  const blocked = blockedReason(state.failure);

  if (step.name === "leaving") {
    return (
      <PublicLayout>
        <StatusCard>{t("login.leaving")}</StatusCard>
      </PublicLayout>
    );
  }
  if (blocked) {
    return (
      <PublicLayout>
        <Blocked flow={flow} state={state} reason={blocked} />
      </PublicLayout>
    );
  }
  return (
    <PublicLayout>
      <Card className="flex w-full flex-col gap-4.5 p-7">
        <div className="flex flex-col gap-1 text-center">
          <PageTitle>{t("login.title", { site })}</PageTitle>
          {step.name !== "username" && (
            <p className="wrap-anywhere text-muted-foreground">
              {t("login.asUser", { user: username })}{" "}
              <Button
                variant="link"
                size="inline"
                focusableWhenDisabled
                disabled={state.waitingFor === "server"}
                onClick={() => flow.changeUsername()}
              >
                {t("login.changeUser")}
              </Button>
            </p>
          )}
        </div>
        <FailureNote state={state} purpose="signIn" />
        <SignInStep
          flow={flow}
          state={state}
          username={username}
          onUsername={(value) => {
            setUsername(value);
            void flow.submitUsername(value);
          }}
        />
      </Card>
    </PublicLayout>
  );
}

interface StepProps {
  flow: LoginFlow;
  state: LoginState;
}

/** Shown in place of the login if trying again does not help. */
function Blocked({ flow, state, reason }: StepProps & { reason: BlockedReason }) {
  const { t } = useTranslation();
  const { title, description } = blockedText(reason, state.hasOtherMethods, t);
  const canChangeMethod = reason === "policy" && state.hasOtherMethods;
  return (
    <Message title={title} description={<p>{description}</p>}>
      <Button onClick={() => (canChangeMethod ? flow.changeMethod() : flow.changeUsername())}>
        {canChangeMethod
          ? t("login.changeMethod")
          : reason === "expired"
            ? t("login.changeAccount")
            : t("login.restart")}
      </Button>
    </Message>
  );
}

function SignInStep({
  flow,
  state,
  username,
  onUsername,
}: StepProps & { username: string; onUsername: (username: string) => void }) {
  const { t } = useTranslation();
  const { step } = state;
  switch (step.name) {
    case "username":
      return <UsernameForm state={state} username={username} onSubmit={onUsername} />;
    case "method":
      return <Methods flow={flow} state={state} methods={step.methods} />;
    case "form":
      return (
        <>
          {step.isAfterKey && (
            <p id="after-key" className="text-center text-muted-foreground">
              {t("login.securityKeyAccepted")}
            </p>
          )}
          <CredentialForm
            key={step.code}
            state={state}
            purpose="signIn"
            code={step.code}
            {...(step.isAfterKey && { describedBy: "after-key" })}
            username={username}
            onSubmit={(values) => void flow.submitForm(values)}
          >
            <Button type="submit" focusableWhenDisabled disabled={state.waitingFor !== null}>
              {state.waitingFor ? t("login.signingIn") : t("actions.signIn")}
            </Button>
            <OtherMethod flow={flow} state={state} />
          </CredentialForm>
        </>
      );
    case "key":
      return <WaitForKey flow={flow} state={state} name={step.key} />;
    case "leaving":
    case "opening":
    case "done":
      return null;
  }
}

function UsernameForm({
  state,
  username,
  onSubmit,
}: {
  state: LoginState;
  username: string;
  onSubmit: (username: string) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [isMissing, setIsMissing] = useState(false);
  const { failure, waitingFor } = state;

  useEffect(() => selectAll(input.current), []);
  useEffect(() => {
    if (failure) {
      selectAll(input.current);
    }
  }, [failure]);

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = input.current?.value.trim() ?? "";
    setIsMissing(!value);
    if (value) {
      onSubmit(value);
    } else {
      input.current?.focus();
    }
  };

  let error: string | null = null;
  if (isMissing) {
    error = t("login.enterUsername");
  } else if (failure?.kind === "unknownUsername") {
    error = t("login.unknownUsername");
  }
  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4.5">
      <Field
        ref={input}
        label={t("login.username")}
        error={error}
        aria-describedby={failure ? NOTE_ID : undefined}
        name="username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        defaultValue={username}
        readOnly={waitingFor !== null}
      />
      <Button type="submit" focusableWhenDisabled disabled={waitingFor !== null}>
        {t("login.continue")}
      </Button>
    </form>
  );
}

function selectAll(input: HTMLInputElement | null): void {
  input?.focus();
  input?.select();
}

function Methods({ flow, state, methods }: StepProps & { methods: Method[] }) {
  const { t } = useTranslation();
  const first = useInitialFocus<HTMLButtonElement>();
  const names: Record<Method, string> = {
    passkey: t("login.usePasskey"),
    passwordsecuritykey: t("login.usePasswordAndSecurityKey"),
    passwordmfa: t("login.usePasswordAndCode"),
    passwordbackupcode: t("login.usePasswordAndBackupCode"),
    password: t("login.usePassword"),
    oauth2trust: t("login.useProvider"),
  };
  return (
    <div className="flex flex-col gap-2.5">
      {methods.map((method, index) => (
        <Button
          key={method}
          ref={index === 0 ? first : null}
          variant={index === 0 ? "default" : "outline"}
          focusableWhenDisabled
          disabled={state.waitingFor !== null}
          onClick={() => void flow.chooseMethod(method)}
        >
          {(method === "passkey" || method === "passwordsecuritykey") && (
            <KeyIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
          )}
          {names[method]}
        </Button>
      ))}
    </div>
  );
}

function WaitForKey({ flow, state, name }: StepProps & { name: KeyName }) {
  const { t } = useTranslation();
  return (
    <>
      <output
        ref={useInitialFocus<HTMLOutputElement>()}
        tabIndex={-1}
        className="flex flex-col items-center gap-2.5 py-2 text-center outline-none"
      >
        <span className="grid size-14 place-items-center rounded-full bg-secondary">
          <KeyIcon className="size-6" strokeWidth={1.8} aria-hidden />
        </span>
        <span className="font-semibold">
          {name === "passkey" ? t("login.waitForPasskey") : t("login.waitForSecurityKey")}
        </span>
        <span className="text-muted-foreground">{t("login.followBrowser")}</span>
      </output>
      <Button
        variant="outline"
        focusableWhenDisabled
        disabled={state.waitingFor !== "key"}
        onClick={() => flow.cancelKey()}
      >
        {t("actions.cancel")}
      </Button>
    </>
  );
}

function OtherMethod({ flow, state }: StepProps) {
  const { t } = useTranslation();
  return (
    state.hasOtherMethods && (
      <Button
        variant="link"
        size="inline"
        className="self-center"
        focusableWhenDisabled
        disabled={state.waitingFor === "server"}
        onClick={() => flow.changeMethod()}
      >
        {t("login.changeMethod")}
      </Button>
    )
  );
}
