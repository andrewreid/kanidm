import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { deleteEntry } from "@/api/administration";
import type { Entry, EntryType } from "@/api/entry";
import { ApiError } from "@/api/request";
import { parseUuid } from "@/api/uuid";
import { CopyIcon } from "lucide-react";
import { useCopy } from "@/components/CopyButton";
import { useSay } from "@/components/Toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { ChangeError } from "@/entry/ChangeError";
import { Detail } from "@/entry/DetailsCard";
import { entryQuery } from "@/entry/queries";
import { useChange } from "@/entry/useChange";
import { useWhenUnlocked } from "@/entry/useWhenUnlocked";
import { Message } from "@/layout/Message";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { useSession } from "@/session/SessionGate";
import { ChangeDialog } from "./ChangeDialog";

export interface EntryState {
  entry: Entry;
  /** Whether the entry is from after the last time that editing was unlocked or locked. */
  isCurrent: boolean;
  /**
   * Whether the server has said what the user can change. It says that they can't change anything
   * until editing is unlocked, so controls are shown until then.
   */
  isKnown: boolean;
}

/** Shows a person or group once it is there. The address can have any `id`. */
export function EntryPage({
  type,
  id,
  missing,
  children,
}: {
  type: EntryType;
  id: string;
  missing: { title: string; text: string; back: string };
  children: (state: EntryState) => ReactNode;
}) {
  const uuid = parseUuid(id);
  const session = useSession();
  const query = useQuery({ ...entryQuery(type, uuid ?? "", session), enabled: uuid !== null });
  const { data: entry, error, isPlaceholderData } = query;
  if (!uuid || (error instanceof ApiError && error.status === 404)) {
    return (
      <Message title={missing.title} description={<p>{missing.text}</p>}>
        <Link to={type === "person" ? "/people" : "/groups"} className={buttonVariants()}>
          {missing.back}
        </Link>
      </Message>
    );
  }
  if (entry) {
    const isCurrent = !isPlaceholderData;
    return children({
      entry,
      isCurrent,
      isKnown: isCurrent && session.privilege.state === "active",
    });
  }
  return error ? <LoadError error={error} onRetry={() => void query.refetch()} /> : <LoadingCard />;
}

/** The name of an entry, and a way to delete it. */
export function EntryHeader({
  type,
  state: { entry, isCurrent, isKnown },
  title,
  subtitle,
  badge,
  canDelete,
  texts,
}: {
  type: EntryType;
  state: EntryState;
  title: string;
  subtitle: string | undefined;
  badge: ReactNode;
  /** Whether it makes sense to offer this at all. */
  canDelete: boolean;
  texts: { deleteText: string; deleteDenied: string };
}) {
  const { t } = useTranslation();
  const say = useSay();
  const [isDeleting, setIsDeleting] = useState(false);
  const ask = useWhenUnlocked(isCurrent, () =>
    entry.canDelete ? setIsDeleting(true) : say(texts.deleteDenied),
  );
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <PageTitle>{title}</PageTitle>
          {badge}
        </div>
        <p className="wrap-anywhere text-muted-foreground empty:hidden">{subtitle}</p>
      </div>
      {canDelete && (!isKnown || entry.canDelete) && (
        <Button variant="outline" className="text-destructive" onClick={() => ask(null)}>
          {t("entries.delete")}
        </Button>
      )}
      {isDeleting && (
        <DeleteDialog
          type={type}
          uuid={entry.uuid}
          title={title}
          text={texts.deleteText}
          onClose={() => setIsDeleting(false)}
        />
      )}
    </div>
  );
}

function DeleteDialog({
  type,
  uuid,
  title,
  text,
  onClose,
}: {
  type: EntryType;
  uuid: string;
  title: string;
  text: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const say = useSay();
  const navigate = useNavigate();
  const change = useChange({
    change: () => deleteEntry(uuid),
    onSuccess: async () => {
      say(t("entries.deleted"));
      await navigate({ to: type === "person" ? "/people" : "/groups" });
    },
  });
  return (
    <ChangeDialog
      title={t("entries.deleteTitle", { name: title })}
      description={text}
      action={t("entries.delete")}
      isDestructive
      change={change}
      note={
        change.error && (
          <ChangeError error={change.error} refused={t("entries.deleteRefused", { name: title })} />
        )
      }
      onSubmit={() => change.submit(undefined)}
      onClose={onClose}
    />
  );
}

/** The last of the details of an entry. */
export function UuidDetail({ uuid }: { uuid: string }) {
  const { t } = useTranslation();
  const say = useSay();
  const { copy } = useCopy(uuid, () => say(t("actions.copied")));
  return (
    <Detail name={t("entries.uuid")}>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-sm">{uuid}</span>
        <Button
          variant="ghost"
          size="icon"
          className="-my-2"
          aria-label={t("entries.copyUuid")}
          onClick={copy}
        >
          <CopyIcon className="size-4" strokeWidth={1.8} aria-hidden />
        </Button>
      </span>
    </Detail>
  );
}
