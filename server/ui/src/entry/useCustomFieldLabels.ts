import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/session/SessionGate";
import type { Labels } from "./fields";
import { customFieldsQuery } from "./queries";

/** Empty until the labels are there. If they can't be loaded, the names have to do. */
export function useCustomFieldLabels(): Labels {
  const { data } = useQuery({ ...customFieldsQuery(useSession()), staleTime: 60_000 });
  return new Map(data?.fields.map(({ name, label }) => [name, label]));
}
