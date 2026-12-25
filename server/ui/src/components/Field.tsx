import { cn } from "cn";
import { useId, type ComponentProps } from "react";

interface Props extends ComponentProps<"input"> {
  label: string;
  error?: string | null | undefined;
}

/** A text field with its label and error. */
export function Field({
  label,
  error,
  className,
  "aria-describedby": describedBy,
  ...props
}: Props) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : describedBy}
        className={cn(
          "min-h-10.5 w-full rounded-md border border-input bg-card px-3 placeholder:text-muted-foreground aria-invalid:border-destructive max-md:min-h-11",
          className,
        )}
        {...props}
      />
      {error && (
        <p id={errorId} role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
