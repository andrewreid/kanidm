import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Reference } from "@/api/entry";
import { titleOf } from "@/entry/describe";
import { listQuery } from "@/entry/queries";
import { pageOf } from "./kinds";

/** The name of another entry, as a link if the user can see it. */
export function ReferenceLink({ reference: { uuid, value } }: { reference: Reference }) {
  const { data } = useQuery(listQuery("any", { filter: `uuid eq "${uuid}"` }));
  const [entry] = data?.entries ?? [];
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
