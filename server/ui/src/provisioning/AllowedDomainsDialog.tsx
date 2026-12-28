import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActionDialog } from "@/administration/ActionDialog";
import { ApiError } from "@/api/request";
import {
  applyAllowedDomains,
  previewAllowedDomains,
  type AddressPolicy,
  type AllowedDomainsReview,
  type Rule,
} from "@/api/scimOutbound";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { Detail } from "@/entry/DetailsCard";
import { Note } from "@/layout/Note";
import { useSession } from "@/session/SessionGate";
import { domainsIn, isDomain, titleOf } from "./describe";
import { PeopleList } from "./PeopleList";
import { refreshProvisioning } from "./queries";
import { useIssueText } from "./texts";
import type { DestinationState } from "./useActions";

/** Change the allowed domains after reviewing what the server would do. */
export function AllowedDomainsDialog({
  state: { status, app, isCurrent, isKnown },
  policy,
  onClose,
}: {
  state: DestinationState;
  policy: AddressPolicy;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const session = useSession();
  const [opened] = useState(status);
  const [entered, setEntered] = useState(() => policy.allowed_domains.join(", "));
  const [review, setReview] = useState<AllowedDomainsReview | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const domains = domainsIn(entered).toSorted();
  const previous = new Set(opened.policy?.allowed_domains.map((domain) => domain.toLowerCase()));
  const isManaged = policy.email_mode === "managed_aliases";
  const firstRestriction = !isManaged && previous.size === 0 && domains.length > 0;
  const isSame =
    domains.length === previous.size && domains.every((domain) => previous.has(domain));
  const hasChanged = !saved && opened.revision !== status.revision;
  const isDenied = isKnown && !status.access.allowed_domains;
  const isBlocked = Boolean(review?.blocked_removals.length);
  const canReview = !saved && !hasConflict && !hasChanged && !isDenied;
  const domainProblem = () => {
    if (isManaged && domains.length === 0) {
      return t("provisioning.enterDomains");
    }
    if (!domains.every(isDomain)) {
      return t("provisioning.badDomains");
    }
    return isSame ? t("provisioning.sameDomains") : null;
  };
  const explain = (error: Error) => {
    if (!(error instanceof ApiError) || error.status !== 409) {
      return null;
    }
    if (review) {
      return t("provisioning.domainReviewChanged");
    }
    const conflict = t("provisioning.domainPreviewConflict");
    return firstRestriction ? `${conflict} ${t("provisioning.dynamicDomainConflict")}` : conflict;
  };
  return (
    <ActionDialog
      title={review ? t("provisioning.reviewDomains") : t("provisioning.changeDomains")}
      description={
        review
          ? t("provisioning.reviewDomainsText", { app })
          : t("provisioning.changeDomainsText", { app })
      }
      step={review ? "review" : "edit"}
      action={review ? t("provisioning.applyDomains") : t("provisioning.previewDomains")}
      isReady={
        !canReview || isBlocked ? "never" : isCurrent || session.privilege.state !== "active"
      }
      check={() => (review ? {} : { domains: domainProblem() })}
      change={async () => {
        try {
          if (review) {
            await applyAllowedDomains(opened, review);
            return null;
          }
          return await previewAllowedDomains(opened, session.uuid, domains);
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) {
            setHasConflict(true);
            void refreshProvisioning(client);
          }
          if (review && error instanceof ApiError && error.status === 403) {
            // The server no longer permits what was reviewed. Keep the draft for a new preview.
            setReview(null);
          }
          throw error;
        }
      }}
      refused={t("provisioning.domainsRefused")}
      invalid={t("provisioning.badDomains")}
      explain={explain}
      {...(review && { done: t("profile.saved") })}
      onDone={async (next) => {
        if (next) {
          setReview(next);
        } else {
          setSaved(true);
          await refreshProvisioning(client);
          onClose();
        }
      }}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <>
          {hasChanged && !hasConflict && <Note>{t("provisioning.changedMeanwhile")}</Note>}
          {isDenied && <Note>{t("provisioning.domainsRefused")}</Note>}
          {review ? (
            <>
              {!isDenied && (
                <DomainChanges
                  app={app}
                  isManaged={isManaged}
                  review={review}
                  rules={opened.rules ?? {}}
                />
              )}
              {canReview && (
                <Button
                  variant="outline"
                  className="self-start"
                  data-main-action
                  disabled={isPending}
                  onClick={() => setReview(null)}
                >
                  {t("provisioning.editDomains")}
                </Button>
              )}
            </>
          ) : (
            <Field
              label={t("provisioning.allowedDomains")}
              hint={
                isManaged ? t("provisioning.domainsHint") : t("provisioning.domainsHintOptional")
              }
              error={problems["domains"]}
              name="domains"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              readOnly={isPending || !canReview}
              value={entered}
              onChange={({ target }) => setEntered(target.value)}
            />
          )}
        </>
      )}
    </ActionDialog>
  );
}

function DomainChanges({
  app,
  isManaged,
  review: { previous_domains: previous, change, blocked_removals: blocked, assignments },
  rules,
}: {
  app: string;
  isManaged: boolean;
  review: AllowedDomainsReview;
  rules: Record<string, Rule>;
}) {
  const { t } = useTranslation();
  const issueText = useIssueText(app);
  const next = change.allowed_domains;
  const oldDomains = new Set(previous.map((domain) => domain.toLowerCase()));
  const newDomains = new Set(next);
  const added = next.filter((domain) => !oldDomains.has(domain));
  const removed = previous.filter((domain) => !newDomains.has(domain.toLowerCase()));
  const accounts = assignments.map(
    ({
      before_issues: before,
      after_issues: after,
      before_alias_additions,
      after_alias_additions,
      possible_alias_removals,
      ...account
    }) => {
      const note = [
        ...after.filter((issue) => !before.includes(issue)).map(issueText),
        ...before
          .filter((issue) => !after.includes(issue))
          .map((issue) => t("provisioning.resolvedDomainIssue", { issue: issueText(issue) })),
        before_alias_additions !== after_alias_additions &&
          t("provisioning.domainAliasChange", {
            before: before_alias_additions,
            after: after_alias_additions,
          }),
        possible_alias_removals > 0 &&
          t("provisioning.domainAliasRemovals", { count: possible_alias_removals, app }),
      ]
        .filter(Boolean)
        .join(" ");
      const rule = titleOf({ name: rules[account.rule]?.name, uuid: account.rule });
      return {
        ...account,
        note: [
          t("provisioning.byRule", { rule }),
          note || t("provisioning.domainRoutingChanged"),
        ].join(" "),
      };
    },
  );
  return (
    <>
      <dl>
        <Detail name={t("provisioning.addedDomains")}>
          {added.join(", ") || t("profile.none")}
        </Detail>
        <Detail name={t("provisioning.removedDomains")}>
          {removed.join(", ") || t("profile.none")}
        </Detail>
      </dl>
      {!isManaged && next.length === 0 && <Note>{t("provisioning.willAllowAllDomains")}</Note>}
      {!isManaged && previous.length === 0 && <Note>{t("provisioning.willRestrictDomains")}</Note>}
      {blocked.length > 0 && (
        <Note>{t("provisioning.blockedDomainRemovals", { domains: blocked.join(", ") })}</Note>
      )}
      {accounts.length > 0 ? (
        <PeopleList
          title={t("provisioning.affectedAssignments", { count: accounts.length })}
          accounts={accounts}
        />
      ) : (
        <p className="text-muted-foreground">{t("provisioning.noAffectedAssignments")}</p>
      )}
    </>
  );
}
