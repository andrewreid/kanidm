import { useMutation } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { reviewRecovery, type Status } from "@/api/scimOutbound";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/Card";
import type { Save } from "../ProvisioningPage";
import { writerResult } from "./Writer";
import { Failure } from "./shared";

export function Recovery({
  status,
  busy,
  save,
  onStart,
}: {
  status: Status;
  busy: boolean;
  save: (command: Save) => void;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const feedback = useRef<HTMLDivElement>(null);
  const result = useMutation({
    mutationKey: ["scim-outbound", status.destination],
    mutationFn: () => reviewRecovery(status),
    gcTime: 0,
    onMutate: onStart,
  });
  useLayoutEffect(() => {
    if (result.isSuccess || result.isError) feedback.current?.focus();
  }, [result.isSuccess, result.isError]);
  if (
    !status.access.configure ||
    !status.access.enable ||
    status.rules === null ||
    status.local_activation !== "active" ||
    !status.designation ||
    !status.health?.recovery_required ||
    status.health.drained
  )
    return null;

  const reply = result.data;
  const review =
    reply && typeof reply === "object" && "recovery_review" in reply ? reply.recovery_review : null;
  return (
    <Card className="grid gap-4">
      <h2 className="text-lg font-semibold">{t("recovery.title")}</h2>
      <p>{t("recovery.intro")}</p>
      <p>{t("recovery.warning")}</p>
      <Button
        className="w-fit"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) result.mutate();
        }}
      >
        {t("recovery.review")}
      </Button>
      {result.isPending && <output>{t("app.loading")}</output>}
      <div ref={feedback} tabIndex={-1} className="grid gap-3 empty:hidden">
        {result.error && <Failure error={result.error} />}
        {reply && (typeof reply === "string" || "writer_blocked" in reply) && (
          <Alert>{writerResult(t, reply).text}</Alert>
        )}
        {reply && typeof reply === "object" && "recovery_review" in reply && !review && (
          <p>{t("recovery.unnecessary")}</p>
        )}
        {review && !result.isPending && (
          <form
            className="grid justify-items-start gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              if (!busy && data.has("isolated") && data.has("accounted") && data.has("reviewed"))
                save({
                  finish_recovery: {
                    review,
                    previous_writer_isolated: true,
                    inflight_work_accounted_for: true,
                  },
                });
            }}
          >
            <p>{t("recovery.target", review)}</p>
            <Alert>
              <p>{t("recovery.unresolved", { total: review.unresolved })}</p>
              <p>{t("recovery.pending", { total: status.pending_suspensions })}</p>
              <p>{t("recovery.acceptWarning")}</p>
            </Alert>
            <label>
              <input type="checkbox" name="isolated" required /> {t("writer.isolated")}
            </label>
            <label>
              <input type="checkbox" name="accounted" required /> {t("recovery.accounted")}
            </label>
            <label>
              <input type="checkbox" name="reviewed" required />{" "}
              {t("recovery.confirm", { total: review.unresolved })}
            </label>
            <Button
              type="submit"
              aria-disabled={busy}
              onClick={(event) => {
                if (busy) event.preventDefault();
              }}
            >
              {t("recovery.accept")}
            </Button>
          </form>
        )}
      </div>
    </Card>
  );
}
