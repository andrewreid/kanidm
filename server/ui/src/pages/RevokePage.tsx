import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BackToSignIn } from "@/account/BackToSignIn";
import { PublicMessage } from "@/account/PublicMessage";
import { forgetLinkToken, linkToken } from "@/account/linkToken";
import { isUnknownToken, revokeIntent } from "@/api/accountRequest";
import { Button } from "@/components/ui/button";
import { Message } from "@/layout/Message";
import { ErrorNote } from "@/layout/Note";
import { PublicLayout } from "@/layout/PublicLayout";

/** The user got a link to set credentials that they did not ask for. */
export function RevokePage() {
  const { t } = useTranslation();
  const [token] = useState(() => linkToken("/ui/revoke"));
  return (
    <PublicLayout>
      {token === null ? (
        <PublicMessage
          title={t("revoke.noLinkTitle")}
          description={t("links.missing")}
          action={t("actions.backToSignIn")}
        />
      ) : (
        <Revoke token={token} />
      )}
    </PublicLayout>
  );
}

function Revoke({ token }: { token: string }) {
  const { t } = useTranslation();
  const { mutate, error, isPending, isSuccess, reset } = useMutation({
    mutationFn: () => revokeIntent(token),
    onSuccess: forgetLinkToken,
    gcTime: 0,
  });
  if (isSuccess) {
    return (
      <PublicMessage
        key="done"
        title={t("revoke.doneTitle")}
        description={t("revoke.done")}
        action={t("reset.goToSignIn")}
      />
    );
  }
  if (isUnknownToken(error)) {
    return (
      <Message
        key="failed"
        title={t("revoke.failedTitle")}
        description={<p>{t("revoke.failed")}</p>}
      >
        <Button onClick={() => reset()}>{t("actions.retry")}</Button>
      </Message>
    );
  }
  return (
    <Message title={t("revoke.title")} description={<p>{t("revoke.description")}</p>}>
      {error && <ErrorNote error={error} />}
      <Button focusableWhenDisabled disabled={isPending} onClick={() => mutate()}>
        {isPending ? t("revoke.submitting") : t("revoke.submit")}
      </Button>
      <BackToSignIn />
    </Message>
  );
}
