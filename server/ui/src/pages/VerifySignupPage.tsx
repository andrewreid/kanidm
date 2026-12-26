import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PublicMessage } from "@/account/PublicMessage";
import { useLinkToken } from "@/account/useLinkToken";
import { getSignupInfo, isTurnedOff, isUnknownToken, verifySignup } from "@/api/accountRequest";
import { ApiError } from "@/api/request";
import { Button } from "@/components/ui/button";
import { SetCredentials } from "@/credentials/SetCredentials";
import { Loading } from "@/layout/Loading";
import { Message } from "@/layout/Message";
import { ErrorNote } from "@/layout/Note";
import { PublicLayout } from "@/layout/PublicLayout";
import { ErrorPage } from "./ErrorPage";
import { SignupOff } from "./SignupPage";

/** The user opened the link to confirm their address. Only they can decide to create the account. */
export function VerifySignupPage() {
  const { t } = useTranslation();
  const token = useLinkToken("/ui/signup/verify");
  if (token === null) {
    return (
      <PublicLayout>
        <PublicMessage
          title={t("signup.badLinkTitle")}
          description={t("links.missing")}
          action={t("actions.backToSignIn")}
        />
      </PublicLayout>
    );
  }
  return <ConfirmSignup token={token} />;
}

function ConfirmSignup({ token }: { token: string }) {
  const { t } = useTranslation();
  // The answer to creating the account was lost.
  const [mayExist, setMayExist] = useState(false);
  const {
    data: info,
    error,
    refetch,
  } = useQuery({
    // The token must not be a part of this.
    queryKey: ["signup"],
    queryFn: ({ signal }) => getSignupInfo(token, signal),
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const create = useMutation({
    mutationFn: () => verifySignup(token),
    onError: (reason) => {
      if (!(reason instanceof ApiError)) {
        setMayExist(true);
      }
    },
    gcTime: 0,
  });

  if (create.data) {
    return <SetCredentials initialCode={create.data} startsAtOnce />;
  }
  const refusal = create.error ?? error;
  if (isTurnedOff(refusal)) {
    return (
      <PublicLayout>
        <SignupOff />
      </PublicLayout>
    );
  }
  if (isUnknownToken(refusal)) {
    return (
      <PublicLayout>
        {mayExist ? (
          <PublicMessage
            title={t("signup.maybeCreatedTitle")}
            description={t("signup.maybeCreated")}
            action={t("recover.title")}
            to="/recover"
          />
        ) : (
          <PublicMessage
            title={t("signup.badLinkTitle")}
            description={t("signup.badLink")}
            action={t("login.requestAccount")}
            to="/signup"
          />
        )}
      </PublicLayout>
    );
  }
  if (!info) {
    return error ? (
      <PublicLayout>
        <ErrorPage error={error} onRetry={() => void refetch()} />
      </PublicLayout>
    ) : (
      <Loading />
    );
  }
  return (
    <PublicLayout>
      <Message title={t("signup.confirmTitle")} description={<p>{t("signup.confirm")}</p>}>
        {create.error && <ErrorNote error={create.error} />}
        <dl className="rounded-md bg-secondary px-4 py-1">
          <div className="flex flex-col gap-0.5 py-2.5">
            <dt className="text-muted-foreground">{t("signup.username")}</dt>
            <dd className="font-medium wrap-anywhere">{info.username}</dd>
          </div>
          <div className="flex flex-col gap-0.5 py-2.5">
            <dt className="text-muted-foreground">{t("signup.displayName")}</dt>
            <dd className="font-medium wrap-anywhere">{info.display_name}</dd>
          </div>
        </dl>
        <Button focusableWhenDisabled disabled={create.isPending} onClick={() => create.mutate()}>
          {create.isPending ? t("signup.creating") : t("signup.create")}
        </Button>
      </Message>
    </PublicLayout>
  );
}
