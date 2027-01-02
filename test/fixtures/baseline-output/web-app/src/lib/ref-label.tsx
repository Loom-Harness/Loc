// Auto-generated.  Do not edit by hand.
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, pathSegment } from "../api/client";

/** Labels a cross-aggregate reference with the referenced record's
 *  `display`; renders `children` (the truncated id) until — or unless —
 *  there is one. */
export function RefLabel({ path, id, children }: { path: string; id: string; children: ReactNode }) {
  const ref = useQuery({
    queryKey: ["app-ref-label", path, id],
    enabled: !!id,
    queryFn: async () => (await api.get(`${path}${pathSegment(id)}`)) as { display?: unknown } | null,
  });
  const label = ref.data?.display;
  return <>{typeof label === "string" && label !== "" ? label : children}</>;
}
