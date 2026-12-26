import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Reference } from "@/api/entry";
import type { AuthenticatedSession } from "@/api/session";
import { titleOf } from "@/entry/describe";
import { listQuery } from "@/entry/queries";
import { pageOf } from "./kinds";

/** The name of another entry, as a link if the user can see it. */
export function ReferenceLink({
  reference: { uuid, value },
  session,
}: {
  reference: Reference;
  session?: AuthenticatedSession;
}) {
  const { data, isPlaceholderData } = useQuery(
    listQuery("any", { filter: `uuid eq "${uuid}"` }, session),
  );
  const [entry] = (session && isPlaceholderData ? undefined : data?.entries) ?? [];
  const page = entry && pageOf(entry);
  if (!page) {
    return entry ? titleOf(entry) : value;
  }
  return (
    <Link to={page} params={{ id: uuid }} className="font-medium text-link hover:underline">
      {titleOf(entry)}
    </Link>
  );
}
