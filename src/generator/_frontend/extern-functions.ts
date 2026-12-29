// Extern frontend functions — the logic escape hatch
// (extern-function-hook-escape-hatch.md §3).  For each
// `function <name>(params): T extern from "<path>"` ui member, Loom owns
// two files in the machine-owned extern directory under `src/lib/`
// (`extern-shim.ts`) and imports the user's module:
//
//   ① `<name>.signature.ts` — the typed signature
//      (`export type <Name>Fn = (params) => T;`), wire-DTO-typed so a
//      domain change regenerates the type and breaks a stale impl.
//   ② `<name>.ts` — the conformance shim: a stable import for
//      call sites AND the contract enforcement point
//      (`export const <name>: <Name>Fn = _impl;`).  A missing module
//      fails the shim's import; a mismatched signature fails the
//      `const` annotation — `tsc` is the fail-fast, both ways.
//
// The user owns the module at the `from` path; Loom never writes it, so it
// may live anywhere under `src/` outside the extern directory, `src/lib/`
// included.
//
// Shared by the react and svelte frontends — the only frontend-shaped
// difference is where the wire-DTO api modules live (react `src/api/`,
// SvelteKit `src/lib/api/`), threaded as `apiImportRoot`.

import { diagMessage } from "../../diagnostics/messages.js";
import type { TypeIR, UiFunctionIR } from "../../ir/types/loom-ir.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import { resolveMarkers } from "../_imports/symbol.js";
import { refType, tsDefault, tsImportSlot, tsNamed } from "../_imports/ts.js";
import { clientTypeTs } from "./client-type.js";
import type { PropValueObject } from "./component-prop-type.js";
import { FILE_REF_TS } from "./component-prop-type.js";
import {
  externFunctionSignaturePath,
  externFunctionSignatureSpecifier,
  externFunctionUserSpecifier,
} from "./extern-shim.js";
import { finalizeFrontendModule } from "./ts-frontend-symbols.js";

/** INTERNAL FLOOR for a signature type with no TS spelling — the twin of
 *  `component-prop-type.ts`'s `propTypeFloor`, refused at phase ⑦ by the same
 *  `loom.frontend-prop-type-unsupported` gate.  Measured before that gate
 *  existed: `function fmt(m: money): string extern from "./fmt"` validated
 *  `0 error(s), 0 warning(s)` and then died here with a raw stack trace. */
function signatureFloor(what: string): Error {
  return new Error(diagMessage("loom.frontend-prop-type-unsupported#emit-invariant", { what }));
}

/** A signature type on the wire side.  Aggregates use the wire DTO
 *  (`<Agg>Response`). */
function wireTsType(
  t: TypeIR,
  apiImportRoot: string,
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  return clientTypeTs(t, {
    entity: (name) => refType(tsNamed(`${apiImportRoot}/${lowerFirst(name)}`, `${name}Response`)),
    money: () => refType(tsDefault("decimal.js", "Decimal")),
    fields: (name) => valueObjects.get(name)?.fields,
    floor: signatureFloor,
    file: FILE_REF_TS,
  });
}

/** ① The machine-owned typed signature (`externFunctionSignaturePath`). */
export function buildExternFunctionSignature(
  fn: UiFunctionIR,
  /** Where the wire-DTO api modules live, as seen from the extern directory
   *  under `src/lib/` — react `"../../api"`, SvelteKit `"../api"`. */
  apiImportRoot = "../../api",
  /** Declared value objects by name — `valueObjectIndex(bcByAggregate)`.  A
   *  `valueobject`-typed param/return spells its fields structurally, so this is
   *  the only way the signature file can see them. */
  valueObjects: ReadonlyMap<string, PropValueObject> = new Map(),
): string {
  const params = fn.params
    .map((p) => `${p.name}: ${wireTsType(p.type, apiImportRoot, valueObjects)}`)
    .join(", ");
  const ret = wireTsType(fn.returnType, apiImportRoot, valueObjects);
  const type = `(${params}) => ${ret}`;
  // Decimal's line, then a line per record in the order the signature names them.
  const slots = [
    "decimal.js",
    ...resolveMarkers(type).used.flatMap((s) => (s.module === "decimal.js" ? [] : [s.module])),
  ].map((module) => `${tsImportSlot(module)}\n`);
  return finalizeFrontendModule(
    `// Auto-generated — typed signature for extern function '${fn.name}'.
// Do not edit; overwritten on every generate.  Annotate your hand-written
// implementation with this type to get body-level contract checking.
${slots.join("")}export type ${upperFirst(fn.name)}Fn = ${type};
`,
    externFunctionSignaturePath(fn.name),
  );
}

/** ② The machine-owned conformance shim (`externFunctionShimPath`). */
export function buildExternFunctionShim(fn: UiFunctionIR): string {
  const user = externFunctionUserSpecifier(fn.externPath);
  const signature = externFunctionSignatureSpecifier(fn.name);
  return `// Auto-generated.  This file and '${signature}' are regenerated;
// '${user}' is yours to edit (declared via \`function ${fn.name}(...) extern from "${fn.externPath}"\`).
import { ${fn.name} as _impl } from "${user}";
import type { ${upperFirst(fn.name)}Fn } from "${signature}";

// Fails to compile when the hand-written function does not match the
// signature.
export const ${fn.name}: ${upperFirst(fn.name)}Fn = _impl;
`;
}
