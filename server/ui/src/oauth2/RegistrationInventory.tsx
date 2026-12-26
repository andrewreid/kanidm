import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type SubmitEvent } from "react";
import { useTranslation } from "react-i18next";
import type { EntryState } from "@/administration/EntryPage";
import { ReferenceLink } from "@/administration/ReferenceLink";
import { keepFocus, RowsCard, rowStyle } from "@/administration/RowsCard";
import {
  getRegistrationGrants,
  revokeRegistration,
  type Grant,
  type GrantFilters,
  type RegistrationCursor,
  type RegistrationSummary,
} from "@/api/dynamicRegistration";
import { ApiError } from "@/api/request";
import { parseUuid } from "@/api/uuid";
import { Badge } from "@/components/Badge";
import { Field } from "@/components/Field";
import { PageDialog } from "@/components/PageDialog";
import { Button } from "@/components/ui/button";
import { DialogActions } from "@/components/ui/dialog";
import { Detail } from "@/entry/DetailsCard";
import { formatDateTime } from "@/entry/dates";
import { ErrorNote, InfoNote, Note } from "@/layout/Note";
import { WithOperationId } from "@/layout/errorText";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession } from "@/session/SessionGate";
import { refreshSession } from "@/session/queries";
import { RegistrationCheckError, registrationQueryKey } from "./registrationQueries";
import {
  GRANT_PAGE_SIZE,
  RegistrationReviewChanged,
  reviewRegistrationGrants,
} from "./registrationReview";

interface Props {
  state: EntryState;
  refresh: () => Promise<void>;
  beforeMutation: () => Promise<void>;
  onOutcome: (outcome: RevocationResult | null) => void;
  onReviewSubmit: () => void;
  revokeDisabled: boolean;
}

type InventoryFilters = Omit<GrantFilters, "after" | "limit">;
type Revocation = Awaited<ReturnType<typeof revokeRegistration>>;

const DEFAULT_FILTERS: InventoryFilters = {
  registration: null,
  person: null,
  include_inactive: false,
};
const STATES = {
  active: "dcrInventory.stateActive",
  blocked: "dcrInventory.stateBlocked",
  expired: "dcrInventory.stateExpired",
  pending: "dcrInventory.statePending",
  revoked: "dcrInventory.stateRevoked",
} as const;

export function RegistrationInventory({
  state,
  refresh,
  beforeMutation,
  onOutcome,
  onReviewSubmit,
  revokeDisabled,
}: Props) {
  const { t } = useTranslation();
  const session = useSession();
  const unlock = useUnlockEditing();
  const resource = state.entry.uuid;
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [cursors, setCursors] = useState<(RegistrationCursor | null)[]>([null]);
  const [registration, setRegistration] = useState<string | null>(null);
  const request: GrantFilters = {
    ...filters,
    after: cursors.at(-1) ?? null,
    limit: GRANT_PAGE_SIZE,
  };
  const query = useQuery({
    queryKey: [...registrationQueryKey(session, resource), "grants", request],
    queryFn: ({ signal }) => getRegistrationGrants(resource, request, signal),
    retry: false,
  });

  const page = query.isSuccess ? query.data : null;
  const summaryByRegistration = new Map(
    page?.registrations.map((summary) => [summary.registration, summary]),
  );
  const groups = new Map<string, Grant[]>();
  for (const grant of page?.grants ?? []) {
    const group = groups.get(grant.registration);
    if (group) {
      group.push(grant);
    } else {
      groups.set(grant.registration, [grant]);
    }
  }

  function closeReview() {
    if (registration !== null) {
      onOutcome(null);
      setRegistration(null);
    }
  }

  function changeFilters(next: InventoryFilters) {
    closeReview();
    setCursors([null]);
    setFilters(next);
  }

  function refreshObservations() {
    closeReview();
    setCursors([null]);
    void refresh().catch(() => null);
  }

  return (
    <>
      <RowsCard
        title={t("dcrInventory.title")}
        description={t("dcrInventory.description")}
        button={
          <div className="flex flex-wrap gap-2">
            {session.privilege.state === "reauth_required" && (
              <Button variant="outline" onClick={() => unlock()}>
                {t("unlock.title")}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={query.isFetching}
              focusableWhenDisabled
              onClick={refreshObservations}
            >
              {t("dcrInventory.refresh")}
            </Button>
          </div>
        }
        none={false}
      >
        <li className="flex flex-col gap-4 border-t px-5 py-4 max-md:px-4">
          <InventoryFilterForm onApply={changeFilters} />
          {query.isPending && <output className="text-muted-foreground">{t("app.loading")}</output>}
          {query.isError &&
            (query.error instanceof ApiError && query.error.status === 404 ? (
              <Note>{t("dcrInventory.unavailable")}</Note>
            ) : (
              <ErrorNote error={query.error} />
            ))}
          {page && (
            <>
              <Observation replica={page.replica} observedAt={page.observed_at} />
              {page.partial && <InfoNote>{t("dcrInventory.partial")}</InfoNote>}
              {groups.size === 0 && (
                <p className="text-muted-foreground">
                  {cursors.length > 1
                    ? t("dcrInventory.emptyLaterPage")
                    : filters.include_inactive
                      ? t("dcrInventory.empty")
                      : t("dcrInventory.emptyDefault")}
                </p>
              )}
            </>
          )}
        </li>
        {[...groups].map(([id, grants]) => {
          const summary = summaryByRegistration.get(id);
          return (
            <RegistrationRow
              key={id}
              registration={id}
              grants={grants}
              summary={summary}
              {...(summary?.can_revoke &&
                session.privilege.state === "active" &&
                state.isCurrent &&
                state.entry.canChange("oauth2_rs_scope_map") && {
                  review: () => setRegistration(id),
                  reviewDisabled: query.isFetching || revokeDisabled,
                })}
            />
          );
        })}
        {(page?.next || cursors.length > 1) && (
          <li className={rowStyle}>
            <nav
              className="flex w-full flex-wrap items-center justify-between gap-2"
              aria-label={t("dcrInventory.title")}
            >
              <Button
                variant="outline"
                disabled={cursors.length === 1 || query.isFetching}
                focusableWhenDisabled
                onClick={() => setCursors((current) => current.slice(0, -1))}
              >
                {t("dcrInventory.previous")}
              </Button>
              <output className="text-muted-foreground">
                {t("dcrInventory.page", { page: cursors.length })}
              </output>
              <Button
                variant="outline"
                disabled={!page?.next || query.isFetching}
                focusableWhenDisabled
                onClick={() => page?.next && setCursors([...cursors, page.next])}
              >
                {t("dcrInventory.next")}
              </Button>
            </nav>
          </li>
        )}
      </RowsCard>
      {registration && session.privilege.state === "active" && (
        <RevocationDialog
          key={registration}
          resource={resource}
          registration={registration}
          beforeMutation={beforeMutation}
          refresh={refresh}
          onOutcome={onOutcome}
          onReviewSubmit={onReviewSubmit}
          onClose={closeReview}
        />
      )}
    </>
  );
}

function uuidFilter(value: FormDataEntryValue | null) {
  const text = typeof value === "string" ? value.trim() : "";
  const uuid = parseUuid(text)?.toLowerCase() ?? null;
  return { uuid, invalid: text !== "" && uuid === null };
}

function InventoryFilterForm({ onApply }: { onApply: (filters: InventoryFilters) => void }) {
  const { t } = useTranslation();
  const [invalid, setInvalid] = useState({ registration: false, person: false });
  function apply(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const registration = uuidFilter(form.get("registration"));
    const person = uuidFilter(form.get("person"));
    setInvalid({ registration: registration.invalid, person: person.invalid });
    if (registration.invalid || person.invalid) {
      event.currentTarget
        .querySelector<HTMLElement>(
          registration.invalid ? '[name="registration"]' : '[name="person"]',
        )
        ?.focus();
      return;
    }
    onApply({
      registration: registration.uuid,
      person: person.uuid,
      include_inactive: form.has("includeInactive"),
    });
  }
  return (
    <form onSubmit={apply} className="flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-2">
        <Field
          label={t("dcrInventory.registration")}
          name="registration"
          autoCapitalize="none"
          spellCheck={false}
          error={(invalid.registration && t("dcrInventory.invalidFilter")) || undefined}
        />
        <Field
          label={t("dcrInventory.personId")}
          name="person"
          autoCapitalize="none"
          spellCheck={false}
          error={(invalid.person && t("dcrInventory.invalidFilter")) || undefined}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2">
          <input name="includeInactive" type="checkbox" className="size-4.5 accent-primary" />
          {t("dcrInventory.includeInactive")}
        </label>
        <Button type="submit" variant="outline">
          {t("dcrInventory.applyFilters")}
        </Button>
      </div>
    </form>
  );
}

function RegistrationRow({
  registration,
  grants,
  summary,
  review,
  reviewDisabled,
}: {
  registration: string;
  grants: Grant[];
  summary: RegistrationSummary | undefined;
  review?: () => void;
  reviewDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const heading = useId();
  return (
    <li ref={keepFocus}>
      <div className={rowStyle}>
        <div className="min-w-0 flex-[1_1_16rem] wrap-anywhere">
          <h3 id={heading} className="font-mono text-sm">
            {registration}
          </h3>
          <p className="text-muted-foreground">
            {summary
              ? t("dcrInventory.summaryCounts", summary)
              : t("dcrInventory.pageCounts", {
                  grants: grants.length,
                  people: new Set(grants.map(({ person }) => person)).size,
                })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            aria-expanded={expanded}
            aria-controls={details}
            aria-describedby={heading}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? t("dcrInventory.hideGrants") : t("dcrInventory.showGrants")}
          </Button>
          {review && (
            <Button
              variant="outline"
              aria-describedby={heading}
              disabled={reviewDisabled === true}
              focusableWhenDisabled
              onClick={review}
            >
              {t("dcrInventory.review")}
            </Button>
          )}
        </div>
      </div>
      <ul id={details} hidden={!expanded} className="divide-y border-t bg-secondary/20">
        {expanded && grants.map((grant) => <GrantDetails key={grant.grant} grant={grant} />)}
      </ul>
    </li>
  );
}

function GrantDetails({ grant }: { grant: Grant }) {
  const { t } = useTranslation();
  const session = useSession();
  return (
    <li className="px-5 py-3 max-md:px-4">
      <Badge>{t(STATES[grant.state])}</Badge>
      <dl className="mt-1">
        <Detail name={t("dcrInventory.grant")}>
          <Uuid value={grant.grant} />
        </Detail>
        <Detail name={t("dcrInventory.person")}>
          <div className="flex flex-wrap gap-x-2">
            {grant.person_name && (
              <ReferenceLink
                session={session}
                reference={{ uuid: grant.person, value: grant.person_name }}
              />
            )}
            <Uuid value={grant.person} />
          </div>
        </Detail>
        {grant.unverified_label && (
          <Detail name={t("dcrInventory.unverifiedLabel")}>
            <bdi>{grant.unverified_label}</bdi>
          </Detail>
        )}
        <Detail name={t("dcrInventory.scopes")}>
          <span className="font-mono text-sm">{grant.scopes.join(", ") || t("profile.none")}</span>
        </Detail>
        <Detail name={t("dcrInventory.authorised")}>
          <Timestamp value={grant.authorised_at} />
        </Detail>
        <Detail name={t("dcrInventory.issued")}>
          <Timestamp value={grant.issued_at} />
        </Detail>
        {grant.expires_at != null && (
          <Detail name={t("dcrInventory.expires")}>
            <Timestamp value={grant.expires_at} />
          </Detail>
        )}
        {grant.revoked_at != null && (
          <Detail name={t("dcrInventory.revoked")}>
            <Timestamp value={grant.revoked_at} />
          </Detail>
        )}
      </dl>
    </li>
  );
}

function Uuid({ value }: { value: string }) {
  return <span className="font-mono text-sm wrap-anywhere">{value}</span>;
}

function Timestamp({ value }: { value: number }) {
  const date = new Date(value * 1000);
  return <time dateTime={date.toISOString()}>{formatDateTime(date)}</time>;
}

function Observation({ replica, observedAt }: { replica: string; observedAt: number }) {
  const { t } = useTranslation();
  return (
    <dl>
      <Detail name={t("dcrInventory.replica")}>
        <Uuid value={replica} />
      </Detail>
      <Detail name={t("dcrInventory.observed")}>
        <Timestamp value={observedAt} />
      </Detail>
    </dl>
  );
}

/** The result can outlive the viewer state that owned the grant review. */
export type RevocationResult =
  | { kind: "confirmed"; receipt: Revocation }
  | { kind: "unsubmitted"; status: number | null }
  | { kind: "failed"; status: number | null; operationId: string | null };

function RevocationDialog({
  resource,
  registration,
  refresh,
  beforeMutation,
  onOutcome,
  onReviewSubmit,
  onClose,
}: Omit<Props, "state" | "revokeDisabled"> & {
  resource: string;
  registration: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const client = useQueryClient();
  const attempt = useId();
  const list = useId();
  const shown = useRef(false);
  const submitted = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const review = useQuery({
    queryKey: [...registrationQueryKey(session, resource), "review", registration, attempt],
    queryFn: ({ signal }) =>
      reviewRegistrationGrants(getRegistrationGrants, resource, registration, signal),
    staleTime: "static",
    gcTime: 0,
    retry: false,
  });

  const {
    mutate,
    data: outcome,
    isPending,
  } = useMutation({
    retry: false,
    mutationFn: async (reviewed: readonly string[]): Promise<RevocationResult> => {
      try {
        await beforeMutation();
      } catch (error) {
        const cause = error instanceof RegistrationCheckError ? error.cause : error;
        return { kind: "unsubmitted", status: cause instanceof ApiError ? cause.status : null };
      }
      if (!shown.current) {
        return { kind: "unsubmitted", status: null };
      }
      try {
        const receipt = await revokeRegistration(resource, registration, [...reviewed]);
        if (receipt.grants !== 0 && receipt.grants !== reviewed.length) {
          return { kind: "failed", status: null, operationId: null };
        }
        return { kind: "confirmed", receipt };
      } catch (error) {
        return error instanceof ApiError
          ? { kind: "failed", status: error.status, operationId: error.operationId }
          : { kind: "failed", status: null, operationId: null };
      }
    },
    onSettled: (result) => {
      if (result) {
        onOutcome(result);
      }
      void (async () => {
        if (result?.kind === "failed" && (result.status === 401 || result.status === 403)) {
          await refreshSession(client).catch(() => null);
        }
        await refresh().catch(() => null);
      })();
    },
    gcTime: 0,
  });
  useBlocker({ shouldBlockFn: () => isPending, enableBeforeUnload: () => isPending });

  const snapshot = review.data;
  const canConfirm = snapshot?.canRevoke && snapshot.open.length > 0;
  function confirm() {
    if (submitted.current || !snapshot?.canRevoke || snapshot.reviewed.length === 0) {
      return;
    }
    submitted.current = true;
    onReviewSubmit();
    mutate(snapshot.reviewed);
  }

  const receipt = outcome?.kind === "confirmed" ? outcome.receipt : null;
  let note = null;
  if (outcome) {
    note = <RevocationOutcome outcome={outcome} />;
  } else if (review.error) {
    note =
      review.error instanceof RegistrationReviewChanged ? (
        <Note>{t("dcrInventory.reviewChanged")}</Note>
      ) : (
        <RevocationReadError error={review.error} />
      );
  } else if (!snapshot) {
    note = <output>{t("dcrInventory.reviewLoading")}</output>;
  } else if (snapshot.open.length === 0) {
    note = <InfoNote>{t("dcrInventory.noOpenGrants")}</InfoNote>;
  } else if (!snapshot.canRevoke) {
    note = <Note>{t("dcrInventory.reviewDenied")}</Note>;
  }
  const invalid = outcome?.kind === "failed" && outcome.status === 400;

  return (
    <PageDialog
      step={outcome ? "settled" : review.isError ? "failed" : "review"}
      title={receipt ? t("dcrInventory.resultTitle") : t("dcrInventory.reviewTitle")}
      description={outcome ? null : t("dcrInventory.reviewDescription")}
      onClose={() => !isPending && onClose()}
    >
      <dl>
        <Detail name={t("dcrInventory.resource")}>
          <Uuid value={resource} />
        </Detail>
        <Detail name={t("dcrInventory.registration")}>
          <Uuid value={registration} />
        </Detail>
      </dl>
      {note}
      {snapshot && (!outcome || invalid) && (
        <>
          <Observation replica={snapshot.replica} observedAt={snapshot.observedAt} />
          {snapshot.partial && <InfoNote>{t("dcrInventory.partial")}</InfoNote>}
          {snapshot.open.length > 0 && (
            <>
              <p id={list} className="font-medium">
                {t("dcrInventory.reviewCounts", {
                  grants: snapshot.open.length,
                  people: snapshot.people,
                })}
              </p>
              <section
                aria-labelledby={list}
                // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Let keyboard users scroll the reviewed grants.
                tabIndex={0}
                className="max-h-72 overflow-auto rounded-md border"
              >
                <ul className="divide-y">
                  {snapshot.open.map((grant) => (
                    <li key={grant.grant} className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <Uuid value={grant.grant} />
                        <Badge>{t(STATES[grant.state])}</Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-2 wrap-anywhere text-muted-foreground">
                        {grant.person_name}
                        <Uuid value={grant.person} />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}
        </>
      )}
      <DialogActions>
        <Button
          variant={outcome ? "default" : "outline"}
          data-main-action={outcome?.kind !== "confirmed" || undefined}
          disabled={isPending}
          onClick={onClose}
        >
          {outcome || review.isError || (snapshot && !canConfirm)
            ? t("actions.done")
            : t("actions.cancel")}
        </Button>
        {!outcome && canConfirm && (
          <Button
            variant="destructive"
            disabled={isPending}
            focusableWhenDisabled
            onClick={confirm}
          >
            {t("dcrInventory.revoke")}
          </Button>
        )}
      </DialogActions>
    </PageDialog>
  );
}

function RevocationReadError({ error }: { error: Error }) {
  const { t } = useTranslation();
  if (error instanceof ApiError && error.status === 404) {
    return <Note>{t("dcrInventory.unavailable")}</Note>;
  }
  return <ErrorNote error={error} />;
}

export function RevocationOutcome({ outcome }: { outcome: RevocationResult }) {
  const { t } = useTranslation();
  if (outcome.kind === "confirmed") {
    const { receipt } = outcome;
    return (
      <>
        <output className="font-medium">
          {receipt.grants === 0
            ? t("dcrInventory.noOpenGrants")
            : t("dcrInventory.confirmedCount", { count: receipt.grants })}
        </output>
        <dl>
          <Detail name={t("dcrInventory.observed")}>
            <Timestamp value={receipt.observed_at} />
          </Detail>
          <Detail name={t("dcrInventory.operationId")}>
            {receipt.operationId ? (
              <Uuid value={receipt.operationId} />
            ) : (
              t("dcrInventory.withoutOperationId")
            )}
          </Detail>
        </dl>
      </>
    );
  }
  if (outcome.kind === "unsubmitted") {
    return (
      <Note>
        {outcome.status === 404 ? t("dcrInventory.unavailable") : t("dcrInventory.beforeMutation")}
      </Note>
    );
  }
  const { status, operationId } = outcome;
  if (status === null || status >= 500) {
    return <Note>{t("dcrInventory.unknownOutcome")}</Note>;
  }
  const message =
    status === 400
      ? t("dcrInventory.invalidReview")
      : status === 401
        ? t("dcrInventory.sessionExpired")
        : status === 403
          ? t("dcrInventory.reviewDenied")
          : status === 404
            ? t("dcrInventory.unavailable")
            : status === 409
              ? t("dcrInventory.setChanged")
              : null;
  return message ? (
    <Note>
      <WithOperationId operationId={operationId}>{message}</WithOperationId>
    </Note>
  ) : (
    <ErrorNote error={new ApiError(status, operationId)} />
  );
}
