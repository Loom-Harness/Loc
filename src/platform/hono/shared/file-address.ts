// `platform/file-address.ts`: the address a stored file is answered with.
//
// A browser follows it as a link, with the session cookie and no header.  So
// when the request's tenant is not the one the cookie implies, the address
// names it: as the path prefix under `tenant: path`, else in the query, which
// the middleware reads on link-only routes (`src/ir/plan/link-tenant.ts`).

import { authModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import type { TenantSourceIR } from "../../../ir/types/loom-ir.js";
import { FILES_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { LINK_TENANT_PARAM } from "../../../util/principal.js";

/** `source` is how the deployable's request names its tenant, when a request
 *  can act in another tenant than the caller's own. */
export function renderFileAddress(source: TenantSourceIR | undefined): string {
  const plain = `\`${FILES_PATH}/\${key}\``;
  if (!source) {
    return lines(
      "// Auto-generated.",
      "/** The address a stored file is downloaded from. */",
      `export const fileAddress = (key: string): string => ${plain};`,
      "",
    );
  }
  // A claim is the caller's own tenant, which the cookie implies.
  const own = source.kind === "claim" ? ` || tenant === user?.${source.claim}` : "";
  const named =
    source.kind === "path"
      ? `\`/\${encodeURIComponent(tenant)}${FILES_PATH}/\${key}\``
      : `\`${FILES_PATH}/\${key}?${LINK_TENANT_PARAM}=\${encodeURIComponent(tenant)}\``;
  return lines(
    "// Auto-generated.",
    `import type { User } from "${authModule("user-types")}";`,
    "",
    "/** The address a stored file is downloaded from.  A browser follows it as a",
    " *  link, which sends no header, so the address names the tenant itself when it",
    source.kind === "claim" ? " *  is not the caller's own. */" : " *  is known. */",
    "export function fileAddress(key: string): string {",
    `  const user = ${T.requestContext}()?.currentUser as User | null | undefined;`,
    "  const tenant = user?.operatingTenant ?? null;",
    `  if (tenant === null${own}) return ${plain};`,
    `  return ${named};`,
    "}",
    "",
  );
}
