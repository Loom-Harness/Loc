// One record per event, implementing the DomainEvent marker.  Field
// order is the declaration order — the statement renderer's `emit`
// orders its constructor args by the same EventIR, so the positional
// construction can't drift.
//
// The jMolecules annotation shares the marker's simple name
// (`DomainEvent`), so it is applied fully-qualified — an explicit import
// would shadow the same-package marker interface the record implements.

import type { EventIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { jsonProp } from "../java-ident.js";
import { projectTypesImport } from "../layout.js";
import { renderJavaType } from "../render-expr.js";

export function renderJavaEvent(e: EventIR, basePkg: string, pkg: string): string {
  const javaImports = new Set<string>();
  // An event record component is a WIRE name: it is the key in the event
  // store's jsonb payload, in the outbox row and in the CloudEvents envelope
  // every other backend writes with the `.ddd` spelling.
  const params = e.fields
    .map(
      (f) =>
        `${jsonProp(f.name, javaImports)}${renderJavaType(f.type)} ${DOMAIN_NAMES.java.binding(f.name)}`,
    )
    .join(", ");
  return lines(
    `package ${pkg};`,
    ``,
    ...[...javaImports].sort().map((i) => `import ${i};`),
    javaImports.size > 0 ? `` : null,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    ``,
    `@org.jmolecules.event.annotation.DomainEvent`,
    `public record ${e.name}(${params}) implements DomainEvent {`,
    `}`,
    ``,
  );
}
