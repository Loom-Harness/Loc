import type { ContractWorkflow, FrontendContract } from "../../ir/contract/frontend-contract.js";
import {
  type BoundedContextIR,
  contextUsesMoney,
  type TypeIR,
  type WorkflowIR,
} from "../../ir/types/loom-ir.js";
import {
  enumPool,
  findValueObjectInScope,
  type ScopeEnum,
  type TypeScope,
} from "../../ir/util/reachable-types.js";
import { type FrontendRequestNames, requestNamesForContexts } from "../../ir/util/request-names.js";
import { FROZEN_FILE_REF_ZOD } from "../../util/file-ref.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { UUID_WIRE_REGEX_LITERAL } from "../../util/uuid-wire.js";
import { declareLocals } from "../_imports/ts.js";
import { SCHEMA_NAMES } from "../_symbols/plan.js";
import { contractHomes } from "../_walker/walker-model.js";
import {
  contractAggregate,
  type FrontendField,
  type SchemaValueObject,
} from "./aggregate-model.js";
import { draftWriteHook, dualTypeAliases, formStateDiffers, zodForResponse } from "./api-module.js";
import { clientAggregates, clientFinds } from "./contract.js";
import { payloadTypeName, typeBlankBlocks, typeFormText } from "./form-spec.js";
import { withFormTextImports } from "./form-text-runtime.js";
import { contractUsesMoney } from "./usage-flags.js";
import {
  collectUsedTypes,
  emitEnumSchema,
  emitValueObjectSchema,
  formTextZod,
  schemaRef,
  zodForRequest as zodForFormRequest,
} from "./zod-schemas.js";

// ---------------------------------------------------------------------------
// Workflow API module + Playwright page object emission.
//
// The page-side emission (workflows index, per-workflow form) lives in
// src/generator/react/templating/preparers/workflow-{index,form}.ts.
// What remains here is two emission paths that aren't pack-shaped:
//
//   buildWorkflowsApiModule  — Zod schemas + react-query mutation
//                              hooks for every workflow
//   buildWorkflowPageObject  — Playwright page object per workflow
//
// Plus the `allWorkflows` / `hasAnyWorkflow` iterators that the
// orchestrator and the templating preparers share.
// ---------------------------------------------------------------------------

/** What a workflows API module resolves its workflows' types against, beside
 *  the workflows themselves (which the Frontend Contract carries): the request
 *  identifier bases minted over the deployable's whole universe, whether the
 *  served contexts use money, and each workflow's owning context — the
 *  sibling aggregate modules that already export a schema it names, and the
 *  value objects it declares. */
export interface WorkflowsModuleScope {
  names: FrontendRequestNames;
  usesMoney: boolean;
  /** The types context `name` resolves a workflow's params in. */
  typeScope: (context: string) => TypeScope<ScopeEnum, SchemaValueObject>;
  /** The aggregate of `context` whose api module exports `<name>Schema`, or
   *  `undefined` when none does. */
  exporterOf: (context: string, kind: "enum" | "valueobject", name: string) => string | undefined;
  /** The fields of the `payload` record `name` declared in `context` (a
   *  workflow parameter typed as a payload is a nested object), or `undefined`
   *  when `name` is no such record. */
  payloadFields: (context: string, name: string) => readonly FrontendField[] | undefined;
}

/** {@link WorkflowsModuleScope} over bounded contexts, which also hands out
 *  each context itself. */
export interface ContextWorkflowsModuleScope extends WorkflowsModuleScope {
  contextOf: (name: string) => BoundedContextIR;
}

/** The scope of a deployable serving `contexts`. */
/** The `<Wf>FormState` / `<Wf>Payload` aliases of a command workflow's
 *  request, or none.  Same gate as the aggregate create/operation schemas
 *  (`dualTypeAliases`): only a request with a field that parses form text has
 *  `z.input ≠ z.output`, and a `WorkflowForm` over one imports the `FormState`
 *  name (`formStateTypeFor`).  Every frontend's workflows module emits them
 *  through this one gate, so the alias exists exactly where a form imports it. */
export function workflowFormStateAliases(
  wf: { name: string; context: string; params?: readonly { type: TypeIR }[] },
  scope: WorkflowsModuleScope,
): string[] {
  if (!wf.params?.some((p) => formStateDiffers(p.type, scope.typeScope(wf.context)))) return [];
  return dualTypeAliases(scope.names.workflow(wf.name));
}

export function workflowsModuleScope(
  contexts: readonly BoundedContextIR[],
): ContextWorkflowsModuleScope {
  const byName = new Map(contexts.map((c) => [c.name, c]));
  const contextOf = (name: string): BoundedContextIR => {
    const ctx = byName.get(name);
    if (!ctx) throw new Error(`internal: workflow context '${name}' is not served`);
    return ctx;
  };
  return {
    names: requestNamesForContexts(contexts),
    usesMoney: contexts.some(contextUsesMoney),
    contextOf,
    typeScope: contextOf,
    exporterOf: (context, kind, name) => findAggregateExporting(contextOf(context), kind, name),
    payloadFields: (context, name) => {
      const p = contextOf(context).payloads.find((x) => x.name === name);
      return p && p.kind === "payload" && !p.variants ? p.fields : undefined;
    },
  };
}

/** The scope read off the Frontend Contract, for a deployable serving
 *  `contextNames` through the apis `serves`. */
export function workflowsModuleScopeOfContract(
  contract: FrontendContract,
  contextNames: readonly string[],
  serves: readonly string[],
): WorkflowsModuleScope {
  const homes = contractHomes(contract, contextNames);
  const bases = new Map(contract.wire.workflows.map((w) => [w.name, w.requestBase]));
  return {
    names: { workflow: (wf) => bases.get(wf) ?? upperFirst(wf) },
    usesMoney: contractUsesMoney(contract, contextNames),
    typeScope: (context) => {
      const home = homes.get(context);
      if (!home) throw new Error(`internal: workflow context '${context}' is not served`);
      return home;
    },
    payloadFields: (context, name) =>
      contract.wire.records
        .find((r) => r.name === name && r.kind === "payload" && r.context === context)
        ?.fields.map((f) => ({
          name: f.name,
          type: f.type,
          optional: f.optional,
          ...(f.default !== undefined ? { default: f.default } : {}),
        })),
    exporterOf: (context, kind, name) =>
      clientAggregates(contract, [context]).find((a) => {
        const m = contractAggregate(contract, a.name, clientFinds(contract, a.name, serves));
        return (kind === "enum" ? m.enums : m.valueObjects).some((t) => t.name === name);
      })?.name,
  };
}

/** Gather every workflow with its owning context, sorted by name for
 *  stable emission. */
export function allWorkflows(
  contexts: BoundedContextIR[],
): Array<{ wf: WorkflowIR; ctx: BoundedContextIR }> {
  const out: Array<{ wf: WorkflowIR; ctx: BoundedContextIR }> = [];
  for (const ctx of contexts) {
    for (const wf of ctx.workflows) out.push({ wf, ctx });
  }
  out.sort((a, b) => a.wf.name.localeCompare(b.wf.name));
  return out;
}

// ---------------------------------------------------------------------------
// API module — Zod schemas + mutation hooks for every workflow in the
// deployable.  One file at `src/api/workflows.ts` aggregating them all.
// ---------------------------------------------------------------------------

export function buildWorkflowsApiModule(
  workflows: readonly ContractWorkflow[],
  scope: WorkflowsModuleScope,
  /** `drafts`: a run goes out through a draft (`ApiModuleOptions`). */
  options: { queryPackage?: string; drafts?: boolean } = {},
): string {
  const queryPackage = options.queryPackage ?? "@tanstack/react-query";
  // Identifier bases, minted against the deployable's WHOLE universe so a
  // workflow's request schema cannot alias an aggregate's create/operation one
  // (`request-names.ts`).  Collision-free model ⇒ `base === upperFirst(name)`.
  const { names } = scope;
  // Observable workflows (a persisted correlation-state row) get read-only
  // instance query hooks (workflow-instance-visibility.md) — `useQuery` is
  // only imported when at least one exists, so a saga-less project's module
  // stays byte-identical.
  const anyInstances = workflows.some((wf) => wf.instance);
  // Only a command-startable workflow gets a request schema + mutation hook —
  // an event-only saga has no `POST /workflows/<wf>` route on any backend.
  const anyCommands = workflows.some((wf) => wf.params);
  const hooks = [
    anyCommands && !options.drafts ? "useMutation" : "",
    anyInstances ? "useQuery" : "",
  ].filter(Boolean);
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { z } from "zod";`);
  if (hooks.length > 0) lines.push(`import { ${hooks.join(", ")} } from "${queryPackage}";`);
  if (anyCommands && options.drafts) lines.push(`import { useWrite } from "../lib/write";`);
  lines.push(`import { api, pathSegment } from "./client";`);
  if (scope.usesMoney) {
    lines.push(`import { moneySchema } from "../lib/schemas";`);
  }
  const { imports: schemaImports, locals: schemaLocals } = collectSchemaDeps(workflows, scope);
  lines.push(...schemaImports);
  lines.push("");
  if (schemaLocals.length > 0) {
    lines.push(...schemaLocals);
    lines.push("");
  }

  for (const wf of workflows) {
    if (!wf.params) {
      if (wf.instance) lines.push(...emitInstanceHooks(wf));
      continue;
    }
    const base = names.workflow(wf.name);
    lines.push(`export const ${base}Request = z.object({`);
    const isRecord = (name: string): boolean => !!scope.payloadFields(wf.context, name);
    for (const p of wf.params) {
      // The reference frontend parses a start form as it does an aggregate's: a
      // blank optional field is no value.
      const zod = options.refreshesAll ? zodForFormRequest : zodForRequest;
      lines.push(`  ${p.name}: ${zod(p.type, isRecord)},`);
    }
    lines.push(`});`);
    lines.push(`export type ${base}Request = z.infer<typeof ${base}Request>;`);
    lines.push(...workflowFormStateAliases(wf, scope));
    lines.push("");
    // A start route that answers the created record's id hands it back, so
    // the form can open that record.
    const start = (sent: string): string => {
      const call = `await api.post(\`${wf.runPath ?? `/workflows/${snake(wf.name)}`}\`, ${sent})`;
      return wf.resultSegment ? `return String(${call});` : `${call};`;
    };
    if (options.drafts) {
      lines.push(
        ...draftWriteHook(`use${base}Workflow`, "_to", `input: ${base}Request`, [
          start("input, headers"),
        ]),
        "",
      );
    } else {
      lines.push(`export function use${base}Workflow() {`);
      lines.push(`  return useMutation({`);
      lines.push(`    mutationFn: async (input: ${base}Request) => {`);
      lines.push(`      ${start("input")}`);
      lines.push(`    },`);
      lines.push(`  });`);
      lines.push(`}`);
      lines.push("");
    }
    if (wf.instance) {
      lines.push(...emitInstanceHooks(wf));
    }
  }

  return declareLocals(
    withFormTextImports(narrowSegImport(lines.join("\n")), "../lib/form-text", "../lib/schemas"),
    "src/api/workflows.ts",
  );
}

/** Read-only instance query hooks for an observable workflow
 *  (workflow-instance-visibility.md): the `<Wf>InstanceResponse` /
 *  `<Wf>InstanceListResponse` Zod schemas (the React mirror of the Hono DTOs)
 *  plus `use<Wf>InstanceList()` / `use<Wf>InstanceById(id)` — the same
 *  react-query shape as an aggregate's `use<Agg>List` / `use<Agg>ById`. */
function emitInstanceHooks(wf: ContractWorkflow): string[] {
  const T = upperFirst(wf.name);
  const slug = snake(wf.name);
  const key = `["workflow_instances", "${slug}"]`;
  const lines: string[] = [];
  lines.push(`export const ${SCHEMA_NAMES.instanceResponse(wf.name)} = z.object({`);
  for (const f of wf.instance ?? []) {
    lines.push(`  ${f.name}: ${f.id ? "z.string()" : zodForResponse(f.type, f.optional)},`);
  }
  lines.push(`});`);
  lines.push(
    `export type ${SCHEMA_NAMES.instanceResponse(wf.name)} = z.infer<typeof ${SCHEMA_NAMES.instanceResponse(wf.name)}>;`,
  );
  lines.push(
    `export const ${SCHEMA_NAMES.instanceListResponse(wf.name)} = z.array(${SCHEMA_NAMES.instanceResponse(wf.name)});`,
  );
  lines.push("");
  lines.push(`export function use${T}InstanceList() {`);
  lines.push(`  return useQuery({`);
  lines.push(`    queryKey: ${key},`);
  lines.push(`    queryFn: async () => {`);
  lines.push(`      const response = await api.get(\`/workflows/${slug}/instances\`);`);
  lines.push(`      return ${SCHEMA_NAMES.instanceListResponse(wf.name)}.parse(response);`);
  lines.push(`    },`);
  lines.push(`  });`);
  lines.push(`}`);
  lines.push("");
  lines.push(`export function use${T}InstanceById(id: string | undefined) {`);
  lines.push(`  return useQuery({`);
  lines.push(`    queryKey: [...${key}, id],`);
  lines.push(`    enabled: !!id,`);
  lines.push(`    queryFn: async () => {`);
  lines.push(
    `      const response = await api.get(\`/workflows/${slug}/instances/\${pathSegment(id)}\`);`,
  );
  lines.push(`      return ${SCHEMA_NAMES.instanceResponse(wf.name)}.parse(response);`);
  lines.push(`    },`);
  lines.push(`  });`);
  lines.push(`}`);
  lines.push("");
  return lines;
}

/** The types a workflow's API surface references: its command params plus —
 *  for an observable workflow — its instance wire-shape fields (whose response
 *  schema may name enum / value-object schemas that must be in scope). */
export function apiSurfaceTypes(wf: ContractWorkflow): TypeIR[] {
  return [...(wf.params ?? []), ...(wf.instance ?? [])].map((f) => f.type);
}

/** The aggregate module that actually EXPORTS `<name>Schema`, or `undefined`
 *  when none does.
 *
 *  A per-aggregate module (`api/<agg>.ts`) emits a schema for exactly the types
 *  `collectUsedTypes` reaches from that aggregate's own surface, so asking the
 *  same collector is the only resolution that cannot disagree with what was
 *  emitted.  This replaces a `ctx.aggregates[0]` fallback that aimed the import
 *  at an arbitrary unrelated module whenever NO aggregate used the type — which
 *  is precisely the case an enum reachable only from a workflow's persisted
 *  state hits, so `claimState: ClaimState` emitted
 *  `import { ClaimStateSchema } from "./agency";` against a module that exports
 *  no such name (#2864 T3). */
function findAggregateExporting(
  ctx: BoundedContextIR,
  kind: "enum" | "valueobject",
  name: string,
): string | undefined {
  for (const a of ctx.aggregates) {
    const repo = ctx.repositories.find((r) => r.aggregateName === a.name);
    const used = collectUsedTypes(a, repo, ctx);
    const pool = kind === "enum" ? used.enums : used.valueObjects;
    if (pool.some((t) => t.name === name)) return a.name;
  }
  return undefined;
}

/** Every enum / value-object schema this module's own schemas name, split into
 *  the ones an aggregate module exports (import them) and the ones no module
 *  exports (declare them here, the way the Hono workflow router declares its
 *  own `const <Enum>Schema` rather than reaching for one).
 *
 *  An IMPORTED `<Vo>Schema` carries its whole transitive body in the module it
 *  came from, so nothing beneath it needs to enter this module's scope — which
 *  is why the closure is walked only through LOCALLY declared value objects.
 *  Emitting an import for a name this file never writes would leave a dead
 *  specifier behind and trip the generated-code Biome gate. */
export function collectSchemaDeps(
  workflows: readonly ContractWorkflow[],
  scope: WorkflowsModuleScope,
): {
  imports: string[];
  locals: string[];
} {
  // Enums are kept ahead of value objects in both buckets: a `<Vo>Schema` body
  // names its field schemas, so every `<Enum>Schema` it can reference has to be
  // declared above it.
  const enumImports: string[] = [];
  const voImports: string[] = [];
  const enumLocals: string[] = [];
  const voLocals: string[] = [];
  const resolved = new Set<string>();

  const ensure = (context: string, t: TypeIR): void => {
    const ctx = scope.typeScope(context);
    if (t.kind === "array") {
      ensure(context, t.element);
      return;
    }
    if (t.kind === "optional") {
      ensure(context, t.inner);
      return;
    }
    const record = payloadTypeName(t);
    if (record !== undefined) {
      const fields = scope.payloadFields(context, record);
      if (!fields || resolved.has(record)) return;
      resolved.add(record);
      // Declared here, after the schemas its field schemas name.
      for (const f of fields) ensure(context, f.type);
      voLocals.push(...emitValueObjectSchema({ name: record, fields, invariants: [] }));
      return;
    }
    if (t.kind !== "enum" && t.kind !== "valueobject") return;
    if (resolved.has(t.name)) return;
    resolved.add(t.name);

    const owner = scope.exporterOf(context, t.kind, t.name);
    if (owner) {
      const line = `import { ${t.name}Schema } from "./${lowerFirst(owner)}";`;
      (t.kind === "enum" ? enumImports : voImports).push(line);
      return;
    }
    if (t.kind === "enum") {
      const e = enumPool(ctx).find((x) => x.name === t.name);
      if (e) enumLocals.push(...emitEnumSchema(e));
      return;
    }
    const vo = findValueObjectInScope(ctx, t.name);
    if (!vo) return;
    // Declared here, so its field schemas must be in scope here too.
    for (const f of vo.fields) ensure(context, f.type);
    voLocals.push(...emitValueObjectSchema(vo));
  };

  for (const wf of workflows) {
    for (const t of apiSurfaceTypes(wf)) ensure(wf.context, t);
  }
  return {
    imports: [...enumImports, ...voImports],
    locals: [...enumLocals, ...voLocals],
  };
}

// ---------------------------------------------------------------------------
// Playwright page object — moved to `workflow-page-object.ts` (the
// selectStyle-aware builder the svelte frontend parameterizes; the
// defaults reproduce this module's original output byte-for-byte).
// ---------------------------------------------------------------------------

export { buildWorkflowPageObject } from "./workflow-page-object.js";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** A reference to the schema of a payload record the module declares, if `t` is
 *  one. */
function recordSchemaName(t: TypeIR, isRecord: (name: string) => boolean): string | undefined {
  const name = payloadTypeName(t);
  return name !== undefined && isRecord(name) ? schemaRef(name) : undefined;
}

function zodForRequest(t: TypeIR, isRecord: (name: string) => boolean): string {
  switch (t.kind) {
    // biome-ignore lint/suspicious/noFallthroughSwitchClause: inner switch on the primitive name union is exhaustive (every arm returns)
    case "primitive":
      switch (t.name) {
        case "bytes":
          throw new Error("zod: a `bytes` field stands only on a request record");
        case "int":
        case "long":
        case "decimal":
        case "money":
          return formTextZod(t.name, false);
        case "string":
        case "guid":
          return "z.string()";
        case "bool":
          return "z.boolean()";
        case "date":
        case "datetime":
          return "z.string()";
        case "json":
          return "z.unknown()";
        case "AuditEntry":
          // A record that stands only as a queryHandler return, never a
          // workflow request field (`loom.audit-entry-position`).
          throw new Error("internal: 'AuditEntry' is never a workflow request field");
        case "File":
          return FROZEN_FILE_REF_ZOD;
        case "duration":
          // A5: expression-only primitive — never a request / wire type.
          throw new Error("internal: 'duration' is expression-only and never reaches a request");
      }
    case "id":
      // Same reference-is-a-uuid rule the aggregate request schemas use — see
      // `zodForRequest` in ./zod-schemas.ts, on the same shared
      // `UUID_WIRE_PATTERN` every backend validates against.  The pattern
      // refuses the blank too, which is how a required reference with nothing
      // picked holds the submit (`formBlankBlocks`).
      return typeBlankBlocks(t) ? `z.string().regex(${UUID_WIRE_REGEX_LITERAL})` : "z.string()";
    case "enum":
    case "valueobject":
      return schemaRef(t.name);
    case "entity":
      return recordSchemaName(t, isRecord) ?? "z.unknown()";
    case "array":
      return `z.array(${zodForRequest(t.element, isRecord)})`;
    case "optional": {
      const text = typeFormText(t.inner);
      return text ? formTextZod(text, true) : `${zodForRequest(t.inner, isRecord)}.nullish()`;
    }
    case "action":
    case "slot":
      throw new Error(
        "zodForRequest: 'slot' type is UI-only and should not reach a workflow request schema.",
      );
    case "genericInstance":
      throw new Error(
        `zodForRequest: generic carrier '${t.ctor}' is not emittable yet (P3b); IR-validate should have rejected it.`,
      );
    case "union":
    case "none":
      throw new Error(
        `zodForRequest: discriminated unions are not emittable yet (P4); IR-validate should have rejected '${t.kind}'.`,
      );
  }
}

/** Drop the `pathSegment` specifier when the module emitted no path interpolation —
 *  a workflow module with no instance-by-id read, say.  Same deferred-import
 *  shape the Hono route builder uses for `./problem-details`: emit the wide
 *  import, then narrow it once the body is known.  Without this the generated
 *  file carries an unused import, which `test:biome-gen` flags (and which the
 *  generated projects' own Biome config would too). */
function narrowSegImport(src: string): string {
  return /\$\{pathSegment\(/.test(src)
    ? src
    : src.replace(
        'import { api, pathSegment } from "./client";',
        'import { api } from "./client";',
      );
}
