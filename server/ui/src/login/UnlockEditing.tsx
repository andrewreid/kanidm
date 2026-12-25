import { useQueryClient } from "@tanstack/react-query";
import { KeyIcon } from "lucide-react";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { refreshSession } from "@/session/queries";
import { CredentialForm } from "./CredentialForm";
import { FailureNote } from "./FailureNote";
import { LoginFlow, type LoginState } from "./LoginFlow";
import { useInitialFocus, useLoginState, usePageRestore } from "./useLogin";

const UnlockContext = createContext<(() => void) | null>(null);

/**
 * Ask the user to unlock editing. The page keeps its state, and must let the user confirm a change
 * again afterwards instead of repeating it.
 */
export function useUnlockEditing(): () => void {
  const unlock = use(UnlockContext);
  if (!unlock) {
    throw new Error("There is no session");
  }
  return unlock;
}

interface Attempt {
  flow: LoginFlow;
  /** What had the focus, to return it there. */
  opener: Element | null;
}

/** Provides `useUnlockEditing`, and its dialog. */
export function UnlockEditing({
  session,
  children,
}: {
  session: AuthenticatedSession;
  children: ReactNode;
}) {
  const client = useQueryClient();
  const { uuid, privilege } = session;
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  // Only a session in this state can be unlocked. The server decides this too.
  const canUnlock = privilege.state === "reauth_required";
  if (isOpen && !canUnlock) {
    // The session shows that editing is unlocked, which can also happen in another tab.
    setIsOpen(false);
  }

  const open = useCallback(() => {
    if (!canUnlock || isOpen) {
      return;
    }
    const flow = new LoginFlow({
      purpose: "unlock",
      isSameAccount: async () => {
        const current = await refreshSession(client);
        return current.state === "authenticated" && current.uuid === uuid;
      },
      confirm: async () => {
        const current = await refreshSession(client);
        return (
          current.state === "authenticated" &&
          current.uuid === uuid &&
          current.privilege.state === "active"
        );
      },
    });
    setAttempt({ flow, opener: document.activeElement });
    setIsOpen(true);
    void flow.open();
  }, [canUnlock, isOpen, client, uuid]);

  const changeOpen = (shouldOpen: boolean) => {
    const state = attempt?.flow.getState();
    if (!shouldOpen && state?.waitingFor === "key") {
      // Go back to the step before this one.
      attempt?.flow.cancelKey();
    } else if (shouldOpen || !state || !isSending(state)) {
      setIsOpen(shouldOpen);
    }
  };

  usePageRestore(useCallback(() => setIsOpen(false), []));
  useEffect(() => (isOpen ? () => attempt?.flow.reset() : undefined), [isOpen, attempt]);

  return (
    <UnlockContext value={open}>
      {children}
      <Dialog open={isOpen} onOpenChange={changeOpen} disablePointerDismissal>
        {attempt && (
          <UnlockDialog flow={attempt.flow} opener={attempt.opener} username={session.spn} />
        )}
      </Dialog>
    </UnlockContext>
  );
}

/** Whether the server may already be unlocking editing, so that it is too late to cancel. */
const isSending = ({ step, waitingFor }: LoginState) =>
  waitingFor === "server" && step.name !== "opening";

interface DialogProps {
  flow: LoginFlow;
  opener: Element | null;
  username: string;
}

function UnlockDialog({ flow, opener, username }: DialogProps) {
  const { t } = useTranslation();
  const popup = useRef<HTMLDivElement>(null);
  return (
    <DialogContent
      ref={popup}
      // The first step can have the focus already.
      initialFocus={() => !popup.current?.contains(document.activeElement) && popup.current}
      // The button in the top bar is gone once editing is unlocked.
      finalFocus={() =>
        opener instanceof HTMLElement && opener.isConnected
          ? opener
          : document.querySelector<HTMLElement>("#content h1")
      }
    >
      <DialogTitle>{t("unlock.title")}</DialogTitle>
      <UnlockStep flow={flow} username={username} />
    </DialogContent>
  );
}

function UnlockStep({ flow, username }: Omit<DialogProps, "opener">) {
  const { t } = useTranslation();
  const state = useLoginState(flow);
  const { step, waitingFor, failure } = state;
  const isWaiting = waitingFor !== null;
  const note = <FailureNote state={state} purpose="unlock" />;
  const cancel = (
    <DialogClose disabled={isSending(state)} className={buttonVariants({ variant: "outline" })}>
      {t("unlock.cancel")}
    </DialogClose>
  );

  switch (step.name) {
    case "opening":
      return (
        <>
          {!failure && <output className="text-muted-foreground">{t("app.loading")}</output>}
          {note}
          <Actions>
            {cancel}
            {failure && (
              <FirstButton onClick={() => void flow.open()}>{t("actions.retry")}</FirstButton>
            )}
          </Actions>
        </>
      );
    case "form": {
      const text = step.code ? t("unlock.code") : t("unlock.password");
      return (
        <>
          <DialogDescription id="unlock-description">
            {step.isAfterKey ? t("login.securityKeyAccepted") : text}
          </DialogDescription>
          {note}
          <CredentialForm
            key={step.code}
            state={state}
            purpose="unlock"
            code={step.code}
            {...(step.isAfterKey && { describedBy: "unlock-description" })}
            username={username}
            onSubmit={(values) => void flow.submitForm(values)}
          >
            <Actions>
              {cancel}
              <Button type="submit" focusableWhenDisabled disabled={isWaiting}>
                {t("unlock.submit")}
              </Button>
            </Actions>
          </CredentialForm>
        </>
      );
    }
    case "key": {
      const isPasskey = step.key === "passkey";
      if (isWaiting) {
        return (
          <>
            <DialogDescription>{t("login.followBrowser")}</DialogDescription>
            <WaitForKey>
              {isPasskey ? t("unlock.waitForPasskey") : t("unlock.waitForSecurityKey")}
            </WaitForKey>
            <Actions>
              <DialogClose
                disabled={isSending(state)}
                className={buttonVariants({ variant: "outline" })}
              >
                {t("actions.cancel")}
              </DialogClose>
            </Actions>
          </>
        );
      }
      return (
        <>
          <DialogDescription>
            {isPasskey ? t("unlock.passkey") : t("unlock.securityKey")}
          </DialogDescription>
          {note}
          <Actions>
            {cancel}
            <FirstButton onClick={() => void flow.submitKey()}>
              {isPasskey ? t("unlock.usePasskey") : t("unlock.useSecurityKey")}
            </FirstButton>
          </Actions>
        </>
      );
    }
    case "leaving":
    case "username":
    case "method":
    case "done":
      return null;
  }
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2.5">{children}</div>;
}

/** A button that has the focus when it appears. */
function FirstButton({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <Button ref={useInitialFocus<HTMLButtonElement>()} onClick={onClick}>
      {children}
    </Button>
  );
}

function WaitForKey({ children }: { children: string }) {
  return (
    <output
      ref={useInitialFocus<HTMLOutputElement>()}
      tabIndex={-1}
      className="flex items-center gap-3 rounded-md bg-secondary p-3.5 outline-none"
    >
      <KeyIcon className="size-5.5" strokeWidth={1.8} aria-hidden />
      {children}
    </output>
  );
}
