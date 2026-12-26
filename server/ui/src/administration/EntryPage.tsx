import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { deleteEntry } from "@/api/administration";
import type { Entry, EntryType } from "@/api/entry";
import { ApiError } from "@/api/request";
import { parseUuid } from "@/api/uuid";
import { CopyIcon } from "lucide-react";
import { useCopy } from "@/components/CopyButton";
import { useSay } from "@/components/Toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Detail } from "@/entry/DetailsCard";
import { entryQuery } from "@/entry/queries";
import { Message } from "@/layout/Message";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { PageTitle } from "@/layout/PageTitle";
import { useSession } from "@/session/SessionGate";
import { ActionDialog } from "./ActionDialog";
import { PAGES } from "./kinds";
import { useDialog } from "./useDialog";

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

/** Shows an entry once it is there. The address can have any `id`. */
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
        <Link to={PAGES[type].list} className={buttonVariants()}>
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
  state,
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
  const navigate = useNavigate();
  const { entry } = state;
  const { dialog, isOffered, open, close } = useDialog<"delete">(
    state,
    entry.canDelete,
    texts.deleteDenied,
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
      {canDelete && isOffered && (
        <Button variant="outline" className="text-destructive" onClick={() => open("delete")}>
          {t("entries.delete")}
        </Button>
      )}
      {dialog && (
        <ActionDialog
          title={t("entries.deleteTitle", { name: title })}
          description={texts.deleteText}
          action={t("entries.delete")}
          isDestructive
          change={() => deleteEntry(entry.uuid)}
          done={t("entries.deleted")}
          refused={t("entries.deleteRefused", { name: title })}
          onDone={() => navigate({ to: PAGES[type].list })}
          onClose={close}
        />
      )}
    </div>
  );
}

/** The last of the details of an entry. */
export function UuidDetail({ uuid }: { uuid: string }) {
  const { t } = useTranslation();
  return <CopyDetail name={t("entries.uuid")} label={t("entries.copyUuid")} value={uuid} />;
}

/** A detail to use somewhere else. */
export function CopyDetail({ name, label, value }: { name: string; label: string; value: string }) {
  const { t } = useTranslation();
  const say = useSay();
  const { copy } = useCopy(value, () => say(t("actions.copied")));
  return (
    <Detail name={name}>
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 font-mono text-sm">{value}</span>
        <Button variant="ghost" size="icon" className="-my-2" aria-label={label} onClick={copy}>
          <CopyIcon className="size-4" strokeWidth={1.8} aria-hidden />
        </Button>
      </span>
    </Detail>
  );
}
