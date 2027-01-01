// `platform/file-address.ts`: the address a stored file is answered with.
//
// A browser follows it as a link, with the session cookie and no header.  So
// when the request's tenant is not the one the cookie implies, the address
// names it: as the path prefix under `tenant: path`, else in the query, which
// the middleware reads on link-only routes (`src/ir/plan/link-tenant.ts`).

import { authModule } from "../../../generator/typescript/layout.js";
import type { TenantSourceIR } from "../../../ir/types/loom-ir.js";
import { FILES_PATH } from "../../../util/api-base.js";
import { lines } from "../../../util/code-builder.js";
import { LINK_TENANT_PARAM } from "../../../util/principal.js";

/** `source` is how the deployable's request names its tenant, when a request
 *  can act in another tenant than the caller's own. */
export function renderFileAddress(source: TenantSourceIR | undefined): string {
  const shape = [
    "/** Whether `key` has a shape a stored file's key has: minted here, or a bare uuid. */",
    "export const isFileKey = (key: string): boolean =>",
    "  /^(?:[0-9a-f]{32}~[0-9a-f]{32}~)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(key);",
    "",
  ];
  const plain = `\`${FILES_PATH}/\${key}\``;
  if (!source) {
    return lines(
      "// Auto-generated.",
      ...shape,
      "/** The address a stored file is downloaded from. */",
      `export const fileAddress = ({ key }: { key: string }): string => ${plain};`,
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
    ...shape,
    "/** The tenant each file was loaded from, or a save took it in.  A body can read or save",
    " *  one in another tenant than its request works in, and then answer that same value. */",
    "const keptIn = new WeakMap<object, string>();",
    "",
    "/** Remember `file` as one of `tenant`, where there is one. */",
    "export function keepIn(file: { key: string }, tenant: string | null | undefined): void {",
    "  if (tenant != null) keptIn.set(file, tenant);",
    "}",
    "",
    "/** The address of a stored file.  A browser follows it as a link, which sends no",
    " *  header, so the address names the tenant itself when it is known.  That is the",
    " *  tenant of the row the file is on or was read from, else the one a save took it in,",
    " *  else the one its reader works in.",
    " *  `user` is whoever the address is answered to; null for one that is kept, which",
    source.kind === "claim"
      ? " *  names the tenant to everybody.  For a reader it is left out where it is their own. */"
      : " *  is read by others. */",
    "export function fileAddress(file: { key: string }, user: User | null, rowTenant?: string | null): string {",
    "  const { key } = file;",
    "  const tenant = rowTenant ?? keptIn.get(file) ?? user?.operatingTenant ?? null;",
    `  if (tenant === null${own}) return ${plain};`,
    `  return ${named};`,
    "}",
    "",
    "/** The address kept with a file that a save in `tenant` takes. */",
    "export function savedAddress(file: { key: string }, tenant: string | null | undefined): string {",
    "  keepIn(file, tenant);",
    "  return fileAddress(file, null);",
    "}",
    "",
  );
}
