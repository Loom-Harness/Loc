// Auto-generated.  Do not edit by hand.
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError, api, pathSegment } from "../api/client";
import { t } from "../i18n";

/** Labels a cross-aggregate reference with the referenced record's
 *  `display`; renders `children` (the truncated id) until — or unless —
 *  there is one, or says that the reader may not see it. */
export function RefLabel({ path, id, children }: { path: string; id: string; children: ReactNode }) {
  const ref = useQuery({
    queryKey: ["app-ref-label", path, id],
    enabled: !!id,
    queryFn: async () => (await api.get(`${path}${pathSegment(id)}`)) as { display?: unknown } | null,
  });
  if (ref.error instanceof ApiError && ref.error.status === 403) {
    return <span className="text-muted-foreground">{t("chrome.refHidden", "No access")}</span>;
  }
  const label = ref.data?.display;
  return <>{typeof label === "string" && label !== "" ? label : children}</>;
}
