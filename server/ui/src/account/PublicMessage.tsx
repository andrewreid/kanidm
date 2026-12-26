import { Link } from "@tanstack/react-router";
import { buttonVariants } from "@/components/ui/button";
import { Message } from "@/layout/Message";

/** The end of what the user can do on a page without a session. */
export function PublicMessage({
  title,
  description,
  action,
  to = "/login",
}: {
  title: string;
  description: string;
  action: string;
  to?: "/login" | "/recover" | "/signup";
}) {
  return (
    <Message title={title} description={<p>{description}</p>}>
      <Link to={to} className={buttonVariants()}>
        {action}
      </Link>
    </Message>
  );
}
