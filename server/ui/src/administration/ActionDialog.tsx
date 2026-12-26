import { useEffect, useRef, useState, type ReactNode } from "react";
import { focusFirstInvalid } from "@/components/focus";
import { useSay } from "@/components/Toast";
import { ChangeError } from "@/entry/ChangeError";
import { useChange } from "@/entry/useChange";
import { ChangeDialog } from "./ChangeDialog";

/** The problem of each field that has one. */
export type Problems = Record<string, string | null | undefined>;

const hasProblem = (problems: Problems) => Object.values(problems).some(Boolean);

interface Props {
  title: string;
  description: string;
  /** What the main button does. */
  action: string;
  isDestructive?: boolean;
  /** Called with what the user has entered by then. */
  change: () => Promise<unknown>;
  /** Shown for a moment after the change was made. */
  done: string;
  /** Shown if the user can't make the change. */
  refused: string;
  /** Called before the change, which is only made if there is no problem. */
  check?: () => Problems;
  /** The problems that the server had with a field. */
  problemsOf?: (error: Error) => Problems;
  onDone?: () => Promise<void> | void;
  onClose: () => void;
  children?: (state: { problems: Problems; isPending: boolean }) => ReactNode;
}

/** A dialog that makes one change and then closes. */
export function ActionDialog({
  change: make,
  done,
  refused,
  check = () => ({}),
  problemsOf = () => ({}),
  onClose,
  onDone = onClose,
  children,
  ...dialog
}: Props) {
  const say = useSay();
  const fields = useRef<HTMLDivElement>(null);
  const [problems, setProblems] = useState<Problems>({});
  useEffect(() => focusFirstInvalid(fields.current, problems), [problems]);
  const change = useChange({
    change: make,
    onSuccess: async () => {
      say(done);
      await onDone();
    },
    onError: (error) => setProblems(problemsOf(error)),
  });
  const submit = () => {
    const found = check();
    change.reset();
    setProblems(found);
    if (!hasProblem(found)) {
      change.submit(undefined);
    }
  };
  const { error, isPending } = change;
  return (
    <ChangeDialog
      {...dialog}
      change={change}
      note={
        error && !hasProblem(problemsOf(error)) && <ChangeError error={error} refused={refused} />
      }
      onSubmit={submit}
      onClose={onClose}
    >
      {children && (
        <div ref={fields} className="contents">
          {children({ problems, isPending })}
        </div>
      )}
    </ChangeDialog>
  );
}
