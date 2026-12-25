// The starting content of a hand-written `component … extern from` module: a
// placeholder that renders the component's name and lists its props.  A hatch
// (`src/util/hatch.ts`): `ddd scaffold` writes it once, and `generate system`
// refuses while the file is missing.

import type { ParamIR } from "../../ir/types/loom-ir.js";
import { typeLabel } from "../../ir/util/type-label.js";
import { externComponentPropsAlias } from "../_frontend/extern-shim.js";

export function renderExternComponentStub(
  name: string,
  externPath: string,
  params: readonly ParamIR[],
): string {
  const props = params.map((p) => `${p.name}: ${typeLabel(p.type)}`);
  const list =
    props.length === 0
      ? `      <p>It takes no props.</p>`
      : [
          "      <ul>",
          ...props.map((p) => `        <li>{${JSON.stringify(p)}}</li>`),
          "      </ul>",
        ].join("\n");
  return `// This file is yours: it is written only when it is missing, and Loom never
// changes it afterwards.  It is the component \`${name}\`, declared
// \`extern from "${externPath}"\`.  Its props are \`${name}Props\`.
import type { ${name}Props } from "${externComponentPropsAlias(name)}";

export default function ${name}(_props: ${name}Props) {
  return (
    <div data-testid="extern-${name}" style={{ border: "1px dashed", padding: "0.5rem" }}>
      <strong>${name}</strong> is not written yet.
${list}
    </div>
  );
}
`;
}
