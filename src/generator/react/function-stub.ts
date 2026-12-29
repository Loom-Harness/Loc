// The starting content of a hand-written `function … extern from` module: one
// export per declaration of that path, each typed by its generated signature
// and throwing until it is written.  A hatch (`src/util/hatch.ts`), like the
// extern component's (`component-stub.ts`).

import type { UiFunctionIR } from "../../ir/types/loom-ir.js";
import { upperFirst } from "../../util/naming.js";
import { externFunctionSignatureAlias } from "../_frontend/extern-shim.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { refType, tsImportSlot, tsNamed } from "../_imports/ts.js";

/** The user's module as a file below the project root: the `from` path under
 *  `src/`, `.ts` unless it names an extension. */
export function externFunctionUserFile(externPath: string): string {
  const rel = externPath.replace(/^\.?\//, "");
  return `src/${/\.(tsx|jsx|ts|js)$/.test(rel) ? rel : `${rel}.ts`}`;
}

export function renderExternFunctionStub(fns: readonly UiFunctionIR[]): string {
  const imports = fns.map((fn) => tsImportSlot(externFunctionSignatureAlias(fn.name)));
  const exports = fns.map(
    (
      fn,
    ) => `export const ${fn.name}: ${refType(tsNamed(externFunctionSignatureAlias(fn.name), `${upperFirst(fn.name)}Fn`))} = () => {
  throw new Error("extern function '${fn.name}' is not written yet");
};`,
  );
  return finalizeFrontendModule(
    `// This file is yours: it is written only when it is missing, and Loom never
// changes it afterwards.  It holds the \`function … extern from\` declarations
// of this path.
${imports.join("\n")}

${exports.join("\n\n")}
`,
    externFunctionUserFile(fns[0]!.externPath),
  );
}
