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
import { FailureAlert } from "./FailureAlert";
import { LoginFlow } from "./LoginFlow";
import { currentPage } from "./returnTo";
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
      returnTo: currentPage(),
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

  usePageRestore(useCallback(() => setIsOpen(false), []));
  useEffect(() => (isOpen ? () => attempt?.flow.reset() : undefined), [isOpen, attempt]);

  return (
    <UnlockContext value={open}>
      {children}
      <Dialog open={isOpen} onOpenChange={setIsOpen} disablePointerDismissal>
        {attempt && (
          <UnlockDialog flow={attempt.flow} opener={attempt.opener} username={session.spn} />
        )}
      </Dialog>
    </UnlockContext>
  );
}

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
  const cancel = (
    <DialogClose className={buttonVariants({ variant: "outline" })}>
      {t("unlock.cancel")}
    </DialogClose>
  );

  switch (step.name) {
    case "opening":
      return (
        <>
          {failure ? (
            <FailureAlert state={state} purpose="unlock" />
          ) : (
            <output className="text-muted-foreground">{t("app.loading")}</output>
          )}
          <Actions>
            {cancel}
            {failure && <RetryButton onClick={() => void flow.open()} />}
          </Actions>
        </>
      );
    case "form":
      return (
        <>
          <DialogDescription>
            {step.code ? t("unlock.code") : t("unlock.password")}
          </DialogDescription>
          <CredentialForm
            key={step.code}
            state={state}
            purpose="unlock"
            code={step.code}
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
    case "key":
      return (
        <>
          <DialogDescription>
            {step.key === "passkey" ? t("unlock.passkey") : t("unlock.securityKey")}
          </DialogDescription>
          <FailureAlert state={state} purpose="unlock" />
          <Actions>
            {cancel}
            <KeyButton
              key={step.key}
              isDisabled={isWaiting}
              onClick={() => void flow.submitKey()}
              label={step.key === "passkey" ? t("unlock.usePasskey") : t("login.useSecurityKey")}
            />
          </Actions>
        </>
      );
    case "leaving": {
      const { host } = new URL(step.location);
      return (
        <>
          <DialogDescription>{t("login.leaving", { host })}</DialogDescription>
          <Actions>
            {cancel}
            <a href={step.location} className={buttonVariants()}>
              {t("login.leavingLink", { host })}
            </a>
          </Actions>
        </>
      );
    }
    case "username":
    case "method":
    case "done":
      return null;
  }
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2.5">{children}</div>;
}

function RetryButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button ref={useInitialFocus<HTMLButtonElement>()} onClick={onClick}>
      {t("actions.retry")}
    </Button>
  );
}

interface KeyButtonProps {
  isDisabled: boolean;
  onClick: () => void;
  label: string;
}

function KeyButton({ isDisabled, onClick, label }: KeyButtonProps) {
  return (
    <Button
      ref={useInitialFocus<HTMLButtonElement>()}
      focusableWhenDisabled
      disabled={isDisabled}
      onClick={onClick}
    >
      <KeyIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
      {label}
    </Button>
  );
}
