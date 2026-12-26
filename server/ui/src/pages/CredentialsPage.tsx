import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LockOpenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { openOwn } from "@/api/credentials";
import { Card } from "@/components/Card";
import { Toast, useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { OpenEditor, useEndText } from "@/credentials/OpenEditor";
import { DeviceDialog, NetworkPasswordDialog } from "@/credentials/OtherDialogs";
import { Row, Section } from "@/credentials/Sections";
import { useCredentialEditor } from "@/credentials/useCredentialEditor";
import { Note } from "@/layout/Note";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { useUnlockEditing } from "@/login/UnlockEditing";
import { useSession, useSetCredentialsSaved } from "@/session/SessionGate";
import { refreshSession, sessionQuery } from "@/session/queries";

/** The credentials of the user's own account. */
export function CredentialsPage() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { uuid, privilege } = useSession();
  const unlock = useUnlockEditing();
  const endText = useEndText();
  const [toast, say] = useToast();
  const isUnlocked = privilege.state === "active";
  const { editor, state } = useCredentialEditor(() => openOwn(uuid), {
    onReturn: (stopped) => isUnlocked && void stopped.start(),
  });
  const { name } = state;

  // Once open, the editor stays open when editing locks again. The server allows that too.
  const shouldStart = isUnlocked && name === "idle";
  useEffect(() => {
    if (shouldStart) {
      void editor.start();
    }
  }, [editor, shouldStart]);

  const isSaved = name === "saved";
  const { isFetching } = useQuery(sessionQuery);
  const [hasRefreshed, setHasRefreshed] = useState(false);
  const setCredentialsSaved = useSetCredentialsSaved();
  useEffect(() => {
    if (!isSaved) {
      return undefined;
    }
    say(t("credentials.saved"));
    document.querySelector<HTMLElement>("h1")?.focus();
    // Changing how the user signs in can end their session, or lock editing.
    setCredentialsSaved(true);
    refreshSession(client).then(
      (session) => {
        if (session.state === "authenticated") {
          setCredentialsSaved(false);
        }
        setHasRefreshed(true);
      },
      () => setHasRefreshed(true),
    );
    return () => setHasRefreshed(false);
  }, [isSaved, client, say, setCredentialsSaved, t]);
  // Whether editing is still unlocked decides what comes next.
  const isFinished = isSaved && hasRefreshed && !isFetching;
  useEffect(() => {
    if (isFinished) {
      editor.stop();
    }
  }, [isFinished, editor]);

  const startAgain = () => {
    editor.stop();
    // This does nothing if it is not needed.
    unlock();
  };

  return (
    <>
      <div className="flex flex-col gap-1">
        <PageTitle>{t("credentials.title")}</PageTitle>
        <p className="text-muted-foreground">{t("credentials.intro")}</p>
      </div>
      {name === "idle" && !isUnlocked && <Locked isReadOnly={privilege.state === "read_only"} />}
      {(name === "opening" || name === "saved" || shouldStart) && <LoadingCard />}
      {state.name === "failed" && <LoadError error={state.error} onRetry={startAgain} />}
      {state.name === "ended" && (
        <>
          <Note>{endText(state.reason)}</Note>
          <Button className="self-start" onClick={startAgain}>
            {t("actions.startAgain")}
          </Button>
        </>
      )}
      {state.name === "open" && (
        <OpenEditor editor={editor} state={state} onDiscard={() => editor.stop()}>
          <OtherSection
            uuid={uuid}
            whenUnlocked={(action) => (isUnlocked ? action() : unlock(action))}
          />
        </OpenEditor>
      )}
      <Toast text={toast} />
    </>
  );
}

function Locked({ isReadOnly }: { isReadOnly: boolean }) {
  const { t } = useTranslation();
  const unlock = useUnlockEditing();
  return (
    <Card className="flex flex-col items-start gap-3.5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold">
          {isReadOnly ? t("credentials.readOnlyTitle") : t("credentials.lockedTitle")}
        </h2>
        <p className="text-muted-foreground">
          {isReadOnly ? t("credentials.readOnly") : t("credentials.locked")}
        </p>
      </div>
      {!isReadOnly && (
        <Button onClick={() => unlock()}>
          <LockOpenIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
          {t("unlock.title")}
        </Button>
      )}
    </Card>
  );
}

/** What does not belong to the credential session. */
function OtherSection({
  uuid,
  whenUnlocked,
}: {
  uuid: string;
  whenUnlocked: (action: () => void) => void;
}) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<"device" | "network" | null>(null);
  const close = () => setDialog(null);
  return (
    <Section title={t("credentials.other.title")} description={t("credentials.other.description")}>
      <Row>
        <div className="min-w-0 flex-1">
          <p>{t("credentials.other.device")}</p>
          <p className="text-muted-foreground">{t("credentials.other.deviceDescription")}</p>
        </div>
        <Button variant="outline" onClick={() => whenUnlocked(() => setDialog("device"))}>
          {t("credentials.other.showCode")}
        </Button>
      </Row>
      <Row>
        <div className="min-w-0 flex-1">
          <p>{t("credentials.other.network")}</p>
          <p className="text-muted-foreground">{t("credentials.other.networkDescription")}</p>
        </div>
        <Button
          variant="outline"
          aria-label={t("credentials.other.showNetwork")}
          onClick={() => whenUnlocked(() => setDialog("network"))}
        >
          {t("credentials.other.show")}
        </Button>
      </Row>
      {dialog === "device" && <DeviceDialog uuid={uuid} onClose={close} />}
      {dialog === "network" && <NetworkPasswordDialog uuid={uuid} onClose={close} />}
    </Section>
  );
}
