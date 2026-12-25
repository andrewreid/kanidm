import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useRouter } from "@tanstack/react-router";
import { KeyIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Method } from "@/api/auth";
import { Card } from "@/components/Card";
import { Field } from "@/components/Field";
import { Button, buttonVariants } from "@/components/ui/button";
import { Loading } from "@/layout/Loading";
import { PageTitle } from "@/layout/PageTitle";
import { PublicLayout } from "@/layout/PublicLayout";
import { useSite } from "@/layout/SiteLogo";
import { CredentialForm } from "@/login/CredentialForm";
import { FailureAlert, fieldErrors } from "@/login/FailureAlert";
import { LoginFlow, type LoginState } from "@/login/LoginFlow";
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
        <CredentialForm
          key={step.code}
          state={state}
          purpose="signIn"
          code={step.code}
          username={username}
          onSubmit={(values) => void flow.submitForm(values)}
        >
          <Button type="submit" focusableWhenDisabled disabled={state.waitingFor !== null}>
            {t("actions.signIn")}
          </Button>
          <OtherMethod flow={flow} state={state} />
        </CredentialForm>
      );
    case "key":
      return <Key flow={flow} state={state} name={step.key} />;
    case "leaving": {
      const { host } = new URL(step.location);
      return (
        <>
          <p className="text-center text-muted-foreground">{t("login.leaving", { host })}</p>
          <a href={step.location} className={buttonVariants()}>
            {t("login.leavingLink", { host })}
          </a>
        </>
      );
    }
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

  useEffect(() => input.current?.select(), []);
  useEffect(() => {
    if (failure) {
      input.current?.select();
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

  return (
    <form noValidate onSubmit={submit} className="flex flex-col gap-4.5">
      <FailureAlert state={state} purpose="signIn" />
      <Field
        ref={input}
        label={t("login.username")}
        error={isMissing ? t("login.enterUsername") : fieldErrors(state, t).username}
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

function Methods({ flow, state, methods }: StepProps & { methods: Method[] }) {
  const { t } = useTranslation();
  const first = useInitialFocus<HTMLButtonElement>();
  const names: Record<Method, string> = {
    passkey: t("login.usePasskey"),
    passwordsecuritykey: t("login.useSecurityKeyAndPassword"),
    passwordmfa: t("login.usePasswordAndCode"),
    passwordbackupcode: t("login.usePasswordAndBackupCode"),
    password: t("login.usePassword"),
    oauth2trust: t("login.useProvider"),
  };
  return (
    <>
      <FailureAlert state={state} purpose="signIn" />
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
            {method === "passkey" && <KeyIcon className="size-4.5" strokeWidth={1.8} aria-hidden />}
            {names[method]}
          </Button>
        ))}
      </div>
    </>
  );
}

function Key({ flow, state, name }: StepProps & { name: "passkey" | "securitykey" }) {
  const { t } = useTranslation();
  const button = useInitialFocus<HTMLButtonElement>();
  const isPasskey = name === "passkey";
  return (
    <>
      <FailureAlert state={state} purpose="signIn" />
      <p id="key-steps" className="text-center text-muted-foreground">
        {isPasskey ? t("login.passkeySteps") : t("login.securityKeySteps")}
      </p>
      <Button
        ref={button}
        aria-describedby="key-steps"
        focusableWhenDisabled
        disabled={state.waitingFor !== null}
        onClick={() => void flow.submitKey()}
      >
        <KeyIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
        {isPasskey ? t("login.usePasskey") : t("login.useSecurityKey")}
      </Button>
      <OtherMethod flow={flow} state={state} />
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
