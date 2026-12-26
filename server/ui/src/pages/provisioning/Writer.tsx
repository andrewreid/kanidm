import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { Status, WriterReply } from "@/api/scimOutbound";
import { Card } from "@/components/Card";
import { Button } from "@/components/ui/button";
import type { Save } from "../ProvisioningPage";

function readyWriter(status: Status) {
  return status.configured && status.local_activation === "active" && !status.health?.drained
    ? status.designation
    : null;
}

export function canDispatch(status: Status) {
  return status.enabled && !status.paused && !!readyWriter(status);
}

function enableReview(status: Status) {
  const { access, enabled, paused, endpoint, rules } = status;
  const writer = readyWriter(status);
  if (!access.configure || !access.enable || enabled || paused || !endpoint || !rules || !writer)
    return null;

  // Even with only retired rules, the writer can still have pending suspensions.
  const saved = Object.values(rules);
  const retired = saved.filter((rule) => rule.retired).length;
  return { endpoint, generation: writer.generation, active: saved.length - retired, retired };
}

export function writerResult(t: TFunction, reply: WriterReply) {
  if (typeof reply === "string" && reply !== "writer_unavailable") {
    return {
      blocked: false,
      text: {
        activated: t("writer.activated"),
        deactivated: t("writer.deactivated"),
        drained: t("writer.drained"),
        credential_verified: t("writer.verified"),
        reconciled: t("writer.reconciled"),
        recovery_finished: t("recovery.finished"),
      }[reply],
    };
  }
  const reason = reply === "writer_unavailable" ? "unavailable" : reply.writer_blocked;
  return {
    blocked: true,
    text: {
      disabled: t("writer.disabled"),
      paused: t("writer.paused"),
      inactive: t("writer.inactive"),
      not_designated: t("writer.notDesignated"),
      unavailable: t("writer.unavailable"),
      credential_rejected: t("writer.rejected"),
      held: t("writer.held"),
      changed: t("writer.changed"),
      busy: t("writer.busy"),
    }[reason],
  };
}

export function Writer({ status, save }: { status: Status; save: (action: Save) => void }) {
  const { t } = useTranslation();
  const { designation, local_activation, revision, access, enabled, paused, health } = status;
  const local =
    designation &&
    access.designate &&
    (local_activation === "active" || (local_activation === "inactive" && !health?.drained));
  const review = enableReview(status);
  if (!local && !review && !(access.configure && enabled)) return null;
  return (
    <Card className="grid gap-4">
      <h2 className="text-lg font-semibold">{t("writer.controls")}</h2>
      {local &&
        designation &&
        (local_activation === "active" ? (
          <form
            className="grid justify-items-start gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              save({ deactivate: { revision, generation: designation.generation } });
            }}
          >
            <label>
              <input type="checkbox" required /> {t("writer.deactivateWarning", designation)}
            </label>
            <Button type="submit">{t("writer.deactivate")}</Button>
          </form>
        ) : (
          <form
            className="grid justify-items-start gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (new FormData(event.currentTarget).has("isolated"))
                save({
                  activate: {
                    revision,
                    generation: designation.generation,
                    previous_writer_isolated: true,
                  },
                });
            }}
          >
            <p>{t("writer.target", designation)}</p>
            <p>{t("writer.handover")}</p>
            <label>
              <input type="checkbox" name="isolated" required /> {t("writer.isolated")}
            </label>
            <Button type="submit">{t("writer.activate")}</Button>
          </form>
        ))}
      {local &&
        designation &&
        local_activation === "active" &&
        health &&
        !health.drained &&
        !health.recovery_required && (
          <form
            className="grid justify-items-start gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              save({ drain: { revision, generation: designation.generation } });
            }}
          >
            <label>
              <input type="checkbox" required /> {t("writer.drainWarning", designation)}
            </label>
            <Button type="submit">{t("writer.drain")}</Button>
          </form>
        )}
      {review && (
        <form
          key={status.pending_suspensions}
          className="grid justify-items-start gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (new FormData(event.currentTarget).has("reviewed"))
              save({ enable: { revision, generation: review.generation } });
          }}
        >
          <p>{t("writer.enableTarget", review)}</p>
          <p>{t("writer.savedRules", review)}</p>
          <p>{t("writer.enableWarning")}</p>
          <label>
            <input type="checkbox" name="reviewed" required />{" "}
            {t("writer.enableConfirm", { revision, pending: status.pending_suspensions })}
          </label>
          <Button type="submit">{t("writer.enable")}</Button>
        </form>
      )}
      {access.configure && enabled && (
        <form
          className="grid justify-items-start gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            save(paused ? { resume: { revision } } : { pause: { revision } });
          }}
        >
          <label>
            <input required type="checkbox" />{" "}
            {paused
              ? t("writer.resumeWarning", { id: status.destination })
              : t("writer.pauseWarning", { id: status.destination })}
          </label>
          <Button type="submit">{paused ? t("writer.resume") : t("writer.pause")}</Button>
        </form>
      )}
    </Card>
  );
}
