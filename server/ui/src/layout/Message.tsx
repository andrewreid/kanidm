import type { ReactNode } from "react";
import { Card } from "@/components/Card";
import { PageTitle } from "./PageTitle";

interface Props {
  title: string;
  /** Shown below the title. */
  description: ReactNode;
  /** What to do next. */
  children?: ReactNode;
}

/** A page that only has a message, with or without a session. */
export function Message({ title, description, children }: Props) {
  return (
    <Card className="mx-auto flex w-full max-w-message flex-col gap-4.5 p-7">
      <div className="flex flex-col gap-2 text-center text-muted-foreground">
        <PageTitle className="text-card-foreground">{title}</PageTitle>
        {description}
      </div>
      {children}
    </Card>
  );
}
