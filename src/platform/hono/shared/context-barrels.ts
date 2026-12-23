// ---------------------------------------------------------------------------
// The model barrels of a node deployable, one set per hosted context plus the
// kernel's and the host's (src/generator/typescript/layout.ts).
//
//   <context>/ids.ts, value-objects.ts, events.ts
//       the context's own declarations, re-exporting the kernel's and every
//       other hosted context's barrel of the same kind — so code inside a
//       context reads one module per kind, as before the layout was per
//       context;
//   <context>/public.ts
//       the published part: every aggregate's id and each declaration the
//       plan publishes (`codeLayout(...).publishedTypes`);
//   kernel/ids.ts, value-objects.ts, events.ts
//       what no hosted context declares (the root-level value objects and
//       enums, the value types and id brands of contexts hosted elsewhere),
//       everything those declarations name (`ir/plan/kernel-closure.ts`), and
//       the event boundary every context dispatches through;
//   host/ids.ts, value-objects.ts, events.ts
//       the deployable-wide view code outside a context reads: every
//       context's and the kernel's barrel, and the union of every event the
//       deployable handles.
//
// A name is declared once across all of them, so a re-export never conflicts.
// ---------------------------------------------------------------------------

import { refType, tsNamed } from "../../../generator/_imports/ts.js";
import {
  domainEventUnion,
  renderEventDispatch,
  renderEvents,
} from "../../../generator/typescript/emit/events.js";
import { renderIds } from "../../../generator/typescript/emit/ids.js";
import {
  renderEnumsAndValueObjects,
  valueTypesNamed,
} from "../../../generator/typescript/emit/value-objects.js";
import {
  barrel,
  contextFiles,
  contextModules,
  NODE_FILES,
  NODE_MODULES,
} from "../../../generator/typescript/layout.js";
import { type CodeLayout, isKernelDecl } from "../../../ir/plan/code-layout.js";
import { kernelClosure } from "../../../ir/plan/kernel-closure.js";
import type { BoundedContextIR, EventIR } from "../../../ir/types/loom-ir.js";
import { emissionSink } from "../../../util/emission-sink.js";

export interface ContextBarrelsInput {
  readonly contexts: readonly BoundedContextIR[];
  /** The deployable's merged view: every context's declarations, the
   *  foreign value types and the foreign consumed events folded in. */
  readonly merged: BoundedContextIR;
  /** Id brands of aggregates hosted elsewhere that this deployable names. */
  readonly foreignIdNames: readonly string[];
  /** Events of contexts hosted elsewhere that a wired channel delivers. */
  readonly foreignEvents: readonly EventIR[];
  readonly keepEventFrame: boolean;
  /** The persistence adapter keeps its transaction in an async context (MikroORM). */
  readonly ormTransactionContext: boolean;
  readonly layout: CodeLayout;
}

const star = (module: string): string => `export * from "${module}";`;

/** `content` with the re-export lines after its leading comment line. */
/** `content` as an ES module even when it declares nothing (a context with no
 *  value objects): another barrel re-exports it. */
export function asModule(content: string): string {
  return /^export\s/m.test(content) ? content : `${content.trimEnd()}\nexport {};\n`;
}

/** `content` with `imports` after its import header. */
function withImports(content: string, imports: readonly string[]): string {
  if (imports.length === 0) return content;
  const lines = content.split("\n");
  lines.splice(headerEnd(lines), 0, ...imports);
  return lines.join("\n");
}

/** The line index after a module's import header: its leading comments,
 *  imports and import slots. */
function headerEnd(lines: readonly string[]): number {
  let at = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^import\s/.test(line) || line.includes("\uE002")) at = i + 1;
    else if (line.startsWith("//")) at = Math.max(at, i + 1);
    else break;
  }
  return at;
}

/** `content` with one `export * from` line per module, after its import
 *  header (the leading comments, imports and import slots). */
export function withReexports(content: string, modules: readonly string[]): string {
  if (modules.length === 0) return content;
  const lines = content.split("\n");
  lines.splice(headerEnd(lines), 0, ...modules.map(star));
  return lines.join("\n");
}

export function renderContextBarrels(input: ContextBarrelsInput): Map<string, string> {
  const out = emissionSink("hono/context-barrels");
  const { contexts, merged } = input;
  const hostedValues = new Set(
    contexts.flatMap((c) =>
      [...c.enums, ...c.valueObjects].filter((d) => !isKernelDecl(d)).map((d) => d.name),
    ),
  );
  // What no hosted context declares, and everything those declarations name.
  const kernel = kernelClosure(
    [...merged.enums, ...merged.valueObjects]
      .map((d) => d.name)
      .filter((n) => !hostedValues.has(n)),
    merged,
  );
  const own = contexts.map((c) => ({
    ctx: c,
    enums: c.enums.filter((e) => !isKernelDecl(e) && !kernel.values.has(e.name)),
    valueObjects: c.valueObjects.filter((v) => !isKernelDecl(v) && !kernel.values.has(v.name)),
  }));
  const kernelEnums = merged.enums.filter((e) => kernel.values.has(e.name));
  const kernelValueObjects = merged.valueObjects.filter((v) => kernel.values.has(v.name));
  const kernelValues = kernelEnums.length + kernelValueObjects.length > 0;
  const kernelIdNames = [...new Set([...input.foreignIdNames, ...kernel.ids])];
  const kernelIds = kernelIdNames.length > 0;

  const others = (c: BoundedContextIR, pick: (m: ReturnType<typeof contextModules>) => string) =>
    contexts.filter((o) => o !== c).map((o) => pick(contextModules(o.name)));

  // ids
  if (kernelIds) {
    out.set(NODE_FILES.kernelIds, renderIds({ ...merged, aggregates: [] }, kernelIdNames));
  }
  for (const c of contexts) {
    out.set(
      contextFiles(c.name).ids,
      withReexports(renderIds(c, [], kernel.ids), [
        ...(kernelIds ? [NODE_MODULES.kernelIds] : []),
        ...others(c, (m) => m.ids),
      ]),
    );
  }
  out.set(
    NODE_FILES.hostIds,
    withReexports("// Auto-generated.\n", [
      ...(kernelIds ? [NODE_MODULES.kernelIds] : []),
      ...contexts.map((c) => contextModules(c.name).ids),
    ]),
  );

  // value objects and enums
  if (kernelValues) {
    out.set(
      NODE_FILES.kernelValueObjects,
      renderEnumsAndValueObjects({
        ...merged,
        enums: kernelEnums,
        valueObjects: kernelValueObjects,
      }),
    );
  }
  // Where each value type no context's own module declares lives, for the
  // value objects of another module that name it in a field or signature.
  const valueHome = new Map<string, string>();
  for (const d of [...kernelEnums, ...kernelValueObjects])
    valueHome.set(d.name, NODE_MODULES.kernelValueObjects);
  for (const o of own)
    for (const d of [...o.enums, ...o.valueObjects])
      valueHome.set(d.name, contextModules(o.ctx.name).valueObjects);
  for (const o of own) {
    const mine = contextModules(o.ctx.name).valueObjects;
    const foreign = new Map<string, string[]>();
    for (const n of valueTypesNamed(o.valueObjects)) {
      const home = valueHome.get(n);
      if (home === undefined || home === mine) continue;
      foreign.set(home, [...(foreign.get(home) ?? []), n]);
    }
    out.set(
      contextFiles(o.ctx.name).valueObjects,
      withReexports(
        withImports(
          renderEnumsAndValueObjects({ ...o.ctx, enums: o.enums, valueObjects: o.valueObjects }),
          [...foreign].map(([m, names]) => `import { ${names.sort().join(", ")} } from "${m}";`),
        ),
        [
          ...(kernelValues ? [NODE_MODULES.kernelValueObjects] : []),
          ...others(o.ctx, (m) => m.valueObjects),
        ],
      ),
    );
  }
  out.set(
    NODE_FILES.hostValueObjects,
    withReexports("// Auto-generated.\n", [
      ...(kernelValues ? [NODE_MODULES.kernelValueObjects] : []),
      ...contexts.map((c) => contextModules(c.name).valueObjects),
    ]),
  );

  // events: each context's own events; the host's union of every event the
  // deployable handles (the foreign ones declared there) and the dispatch
  // boundary typed by it, which every context re-exports
  const homeOfEvent = new Map<string, string>();
  for (const c of contexts)
    for (const e of c.events) homeOfEvent.set(e.name, contextModules(c.name).events);
  for (const c of contexts) {
    out.set(
      contextFiles(c.name).events,
      withReexports(renderEvents(c, { union: false }), [NODE_MODULES.hostEvents]),
    );
  }
  const foreign = renderEvents({ ...merged, events: [...input.foreignEvents] }, { union: false });
  const nl = foreign.indexOf("\n");
  out.set(
    NODE_FILES.hostEvents,
    [
      foreign.slice(0, nl),
      ...contexts.map((c) => star(contextModules(c.name).events)),
      foreign.slice(nl + 1).trimEnd(),
      // A hosted context's event is referenced from its module; a foreign
      // one is declared above.
      domainEventUnion(
        merged.events.map((e) => {
          const home = homeOfEvent.get(e.name);
          return { name: home ? refType(tsNamed(home, e.name)) : e.name };
        }),
      ),
      renderEventDispatch(input.keepEventFrame, input.ormTransactionContext),
    ].join("\n"),
  );

  // the published part
  for (const c of contexts) {
    const published = input.layout.publishedTypes(c.name);
    const ids = c.aggregates
      .flatMap((a) => [a.name, ...a.parts.map((p) => p.name)])
      .map((n) => `${n}Id`);
    const events = c.events.filter((e) => published.has(e.name)).map((e) => e.name);
    const values = [...c.enums, ...c.valueObjects]
      .filter((d) => !isKernelDecl(d) && published.has(d.name))
      .map((d) => d.name);
    out.set(
      contextFiles(c.name).published,
      [
        `// Auto-generated.  The published part of ${c.name}: what another context may import.`,
        ids.length > 0 ? `export { ${ids.join(", ")} } from "${barrel("ids")}";` : null,
        values.length > 0
          ? `export { ${values.join(", ")} } from "${barrel("value-objects")}";`
          : null,
        events.length > 0
          ? `export type { ${events.join(", ")} } from "${barrel("events")}";`
          : null,
        "",
      ]
        .filter((l) => l !== null)
        .join("\n"),
    );
  }
  return new Map([...out].map(([path, content]) => [path, asModule(content)]));
}
