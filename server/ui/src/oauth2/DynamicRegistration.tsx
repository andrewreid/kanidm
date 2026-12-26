import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { EntryState } from "@/administration/EntryPage";
import {
  applyRegistrationPolicy,
  getRegistrationStatus,
  type PolicyCommand,
  type RegistrationStatus,
} from "@/api/dynamicRegistration";
import { getEntry } from "@/api/entry";
import { ApiError, InvalidResponseError, ServerUnreachableError } from "@/api/request";
import type { Session } from "@/api/session";
import { Button } from "@/components/ui/button";
import { ENTRIES_KEY } from "@/entry/queries";
import { ErrorNote, InfoNote, Note } from "@/layout/Note";
import { LoadingCard } from "@/layout/PageStatus";
import { refreshSession, sessionQuery } from "@/session/queries";
import { useSession } from "@/session/SessionGate";
import {
  RegistrationInventory,
  RevocationOutcome,
  type RevocationResult,
} from "./RegistrationInventory";
import { RegistrationPolicy } from "./RegistrationPolicy";
import {
  RegistrationCheckError,
  registrationQueryKey,
  registrationResourceKey,
  registrationStatusQuery,
} from "./registrationQueries";

type PolicyNotice = "check" | "conflict" | "unknown" | "unavailable" | "denied";

export function DynamicRegistration({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const session = useSession();
  const client = useQueryClient();
  const resource = state.entry.uuid;
  const statusQuery = registrationStatusQuery(session, resource);
  const query = useQuery(statusQuery);
  const viewer = JSON.stringify(registrationQueryKey(session, resource));
  const [view, setView] = useState({ key: viewer, revision: 0 });
  if (view.key !== viewer) {
    setView({ key: viewer, revision: view.revision + 1 });
  }
  const currentViewerRevision = useRef(view.revision);
  useEffect(() => {
    currentViewerRevision.current = view.revision;
  }, [view.revision]);
  const [revision, setRevision] = useState(0);
  const [policyRevision, setPolicyRevision] = useState(0);
  const [notice, setNotice] = useState<{ kind: PolicyNotice } | null>(null);
  const [policySavedBy, setPolicySavedBy] = useState<number | null>(null);
  const [revocationStartedBy, setRevocationStartedBy] = useState<number | null>(null);
  const [revocation, setRevocation] = useState<{
    viewerRevision: number;
    outcome: RevocationResult;
  } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: registrationResourceKey(resource) }),
      client.invalidateQueries({ queryKey: ENTRIES_KEY }),
    ]);
  }

  async function reload() {
    setRevision((current) => current + 1);
    await refresh();
    const status = client.getQueryState(statusQuery.queryKey);
    if (
      mounted.current &&
      currentViewerRevision.current === view.revision &&
      status?.status === "success" &&
      !status.isInvalidated
    ) {
      setNotice((current) => (current === notice ? null : current));
      setPolicySavedBy((current) => (current === policySavedBy ? null : current));
    }
  }

  function rememberRevocation(outcome: RevocationResult | null) {
    if (mounted.current) {
      if (outcome) {
        setRevocationStartedBy(null);
      }
      setRevocation((last) => {
        if (outcome) {
          return { viewerRevision: view.revision, outcome };
        }
        return last?.viewerRevision === view.revision ? null : last;
      });
    }
  }

  function checkSession(current: Session | undefined) {
    if (
      !mounted.current ||
      currentViewerRevision.current !== view.revision ||
      current?.state !== "authenticated" ||
      current.uuid !== session.uuid ||
      current.expires_at !== session.expires_at ||
      current.privilege.state !== "active" ||
      session.privilege.state !== "active" ||
      current.privilege.expires_at !== session.privilege.expires_at
    ) {
      throw new RegistrationCheckError();
    }
  }

  async function checkCurrentAccess(): Promise<RegistrationStatus> {
    try {
      checkSession(await refreshSession(client));
      const [entry, status] = await Promise.all([
        getEntry("oauth2_client", resource),
        getRegistrationStatus(resource),
      ]);
      checkSession(client.getQueryData(sessionQuery.queryKey));
      if (entry.uuid !== resource || !entry.canChange("oauth2_rs_scope_map")) {
        throw new ApiError(403, null);
      }
      return status;
    } catch (error) {
      throw error instanceof RegistrationCheckError ? error : new RegistrationCheckError(error);
    }
  }

  async function save(command: PolicyCommand) {
    setNotice(null);
    setPolicySavedBy(null);
    try {
      const status = await checkCurrentAccess();
      if (!hasExpectedGeneration(status, command)) {
        throw new ApiError(409, null);
      }
      const result = await applyRegistrationPolicy(resource, command);
      if (mounted.current && currentViewerRevision.current !== view.revision) {
        setPolicySavedBy(view.revision);
      }
      return result;
    } catch (error) {
      const next = policyNotice(error);
      if (next && mounted.current) {
        setPolicyRevision((current) => current + 1);
        setNotice({ kind: next });
      }
      throw error;
    } finally {
      void refresh();
    }
  }

  const isPolicyUnavailable =
    query.error instanceof ApiError && [403, 404].includes(query.error.status);
  const retainedRevocation = revocation && revocation.viewerRevision !== view.revision;
  const waitingForRevocation =
    revocationStartedBy !== null && revocationStartedBy !== view.revision;
  const noticeText = {
    check: t("dcr.check"),
    conflict: t("dcr.conflict"),
    denied: t("dcr.denied"),
    unavailable: t("dcr.unavailable"),
    unknown: t("dcr.unknown"),
  };
  return (
    <>
      <Button
        variant="outline"
        className="self-start"
        onClick={() => void reload()}
        disabled={query.isFetching}
        focusableWhenDisabled
      >
        {t("dcr.reload")}
      </Button>
      {notice && <Note>{noticeText[notice.kind]}</Note>}
      {policySavedBy !== null && policySavedBy !== view.revision && (
        <InfoNote>{t("dcr.savedAfterLock")}</InfoNote>
      )}
      {waitingForRevocation && <InfoNote>{t("dcr.revocationPending")}</InfoNote>}
      {retainedRevocation && (
        <div className="flex flex-col gap-3 rounded-xl border p-4">
          <RevocationOutcome outcome={revocation.outcome} />
          <Button variant="outline" className="self-start" onClick={() => setRevocation(null)}>
            {t("dcr.dismissReceipt")}
          </Button>
        </div>
      )}
      {query.error &&
        (query.error instanceof ApiError && query.error.status === 404 ? (
          <Note>{noticeText.unavailable}</Note>
        ) : (
          <ErrorNote error={query.error} />
        ))}
      {query.data ? (
        <>
          {!isPolicyUnavailable && (
            <RegistrationPolicy
              key={`${view.revision}-${revision}-${policyRevision}`}
              state={state}
              status={query.data}
              canEditStatus={!query.isFetching && !query.isError}
              save={save}
            />
          )}
          <RegistrationInventory
            key={`${view.revision}-${revision}`}
            state={state}
            refresh={refresh}
            onOutcome={rememberRevocation}
            onReviewSubmit={() => setRevocationStartedBy(view.revision)}
            revokeDisabled={waitingForRevocation || retainedRevocation === true}
            beforeMutation={async () => {
              await checkCurrentAccess();
            }}
          />
        </>
      ) : (
        query.isPending && <LoadingCard />
      )}
    </>
  );
}

function hasExpectedGeneration(status: RegistrationStatus, command: PolicyCommand): boolean {
  if ("enable" in command) {
    return !status.policy && status.conflicting_generations.length === 0;
  }
  if ("disable" in command) {
    return (
      status.policy?.generation === command.disable.generation ||
      status.conflicting_generations.includes(command.disable.generation)
    );
  }
  const { generation } = "set_scopes" in command ? command.set_scopes : command.update_eligible;
  return status.policy?.generation === generation && status.conflicting_generations.length === 0;
}

function policyNotice(error: unknown): PolicyNotice | null {
  const response = error instanceof RegistrationCheckError ? error.cause : error;
  if (response instanceof ApiError) {
    switch (response.status) {
      case 403:
        return "denied";
      case 404:
        return "unavailable";
      case 409:
        return "conflict";
    }
  }
  if (error instanceof RegistrationCheckError) {
    return "check";
  }
  if (
    error instanceof ServerUnreachableError ||
    error instanceof InvalidResponseError ||
    (error instanceof ApiError && error.status >= 500)
  ) {
    return "unknown";
  }
  return null;
}
