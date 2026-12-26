import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../ir/stdlib/generics.js";
import type { InvariantIR } from "../../ir/types/loom-ir.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import type { FrontendAggregate } from "../_frontend/aggregate-model.js";
import {
  type ApiModuleOptions,
  dualTypeAliases,
  emitOperationUnionResponse,
  emitResponseSchema,
  formStateDiffers,
  historyHookName,
  pickerOptionsHook,
} from "../_frontend/api-module.js";
import { withFormTextImports } from "../_frontend/form-text-runtime.js";
import {
  AUDIT_ENTRY_LIST_TYPE,
  emitAuditEntrySchemas,
  emitEnumSchema,
  emitObjectWithRefines,
  emitValueObjectSchema,
  isOptionalRequest,
  NO_RECORD_SCHEMAS,
  zodForRequest,
  zodForResponseInner,
} from "../_frontend/zod-schemas.js";
import { declareLocals } from "../_imports/ts.js";
import { SCHEMA_NAMES } from "../_symbols/plan.js";
import { querySchemaName } from "../_walker/js-target-helpers.js";
// ---------------------------------------------------------------------------
// Per-aggregate API module: Zod schemas + svelte-query factories.
//
// The schema half is byte-identical with the React generator's output
// (shared via src/generator/_frontend/zod-schemas.ts) — the wire
// contract is framework-independent.  The data layer swaps React
// Query hooks for @tanstack/svelte-query v6 factories: `createQuery`
// takes a thunk of options and returns a runes-reactive object with
// the same `.data` / `.isPending` / `.mutate` surface, so pages wire
// against the same `use<Plural>List` / `useCreate<Single>` names the
// TSX target uses.  Parameterised reads take accessors (`id: () =>
// string`) so route-param changes re-run the query without a remount.
// ---------------------------------------------------------------------------

export function buildSvelteApiModule(
  agg: FrontendAggregate,
  options: Omit<ApiModuleOptions, "queryPackage">,
): string {
  const contractOps = options.operations.filter((o) => o.aggregate === agg.name);
  const sendsIfMatch = (opName: string): boolean =>
    contractOps.some((o) => o.kind === "operation" && o.opName === opName && o.ifMatch === true);
  // The client sees only the finds it can reach over HTTP.
  const repo = { finds: options.finds };
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { z } from "zod";`);
  lines.push(
    `import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";`,
  );
  // `ifMatch` only where an operation actually sends the optimistic-concurrency
  // precondition (`_frontend/occ.ts` — the same predicate react/vue/angular use).
  const anyOcc = contractOps.some((o) => o.kind === "operation" && o.ifMatch === true);
  lines.push(`import { api,${anyOcc ? " ifMatch," : ""} pathSegment } from "./client";`);
  if (agg.usesMoney) {
    lines.push(`import { moneySchema } from "../schemas";`);
  }
  // Provenance lineage rides the response schema when this aggregate has a
  // `provenanced` field, so the scaffold's `ProvenanceInfo` "?" disclosure has a
  // typed lineage to read (mirrors React/Vue).
  const carryProv = agg.carriesProvenance;
  if (carryProv) {
    lines.push(`import { provLineageSchema } from "../schemas";`);
  }
  lines.push("");

  // Schemas — identical emission path to the React module.
  for (const e of agg.enums) lines.push(...emitEnumSchema(e));
  for (const vo of agg.valueObjects) lines.push(...emitValueObjectSchema(vo));
  lines.push("");

  // The create request schema and hook exist only for a served create (the
  // same gate as `useDelete` below): an aggregate with no create route gets
  // neither, so no hook POSTs to a route that does not exist.
  const create = contractOps.find((o) => o.kind === "create");
  const restCreate = create !== undefined;
  const createRequest = create?.request
    ? options.records.find((r) => r.name === create.request)
    : undefined;
  const requiredFields = createRequest?.fields ?? [];
  // The refine renderer reads `expr` / `guard` / `message`; the rule's `.ddd`
  // text is not part of the contract.
  const createInvariants: InvariantIR[] = createRequest
    ? (create?.invariants ?? []).map((inv) => ({ ...inv, source: "" }))
    : [];
  if (restCreate) {
    lines.push(
      ...emitObjectWithRefines(
        `Create${agg.name}Request`,
        requiredFields.map((f) => ({
          name: f.name,
          base: zodForRequest(f.type, NO_RECORD_SCHEMAS),
          optional: isOptionalRequest(f.type),
        })),
        createInvariants,
        new Set(requiredFields.map((f) => f.name)),
      ),
    );
    lines.push(`export type Create${agg.name}Request = z.infer<typeof Create${agg.name}Request>;`);
  }
  // Dual FormState/Payload aliases — emitted only where the schema carries a
  // real transform (`moneySchema`: decimal string in, `Decimal` out), so
  // `z.input` genuinely differs from `z.output`.  The Svelte form emitter
  // imports `Create<Agg>FormState` whenever it renders a money field, so
  // without this the generated app fails svelte-check with "Module
  // '$lib/api/<agg>' has no exported member 'Create<Agg>FormState'" — a break
  // that stayed invisible for exactly the same reason as M-T1.23's duplicate
  // import: no Svelte build-matrix example had a money field in a form.
  if (requiredFields.some((f) => formStateDiffers(f.type, agg.scope))) {
    lines.push(...dualTypeAliases(`Create${agg.name}`));
  }
  lines.push("");

  for (const op of contractOps.filter((o) => o.kind === "operation")) {
    // Field-level invariants (SYS-1): the update/mutating-op client schema gets
    // the same wire constraints as create, mirroring the server DTO.  The
    // contract carries the rules that read only this operation's body; a masked
    // merge-patch key is optional.
    const opName = upperFirst(op.opName ?? "");
    const body = op.params.filter((p) => p.location === "body");
    const optional = new Set(op.optionalParams ?? []);
    lines.push(
      ...emitObjectWithRefines(
        `${opName}${agg.name}Request`,
        body.map((p) => ({
          name: p.name,
          optional: optional.has(p.name) || isOptionalRequest(p.type),
          base: optional.has(p.name)
            ? `${zodForRequest(p.type, NO_RECORD_SCHEMAS)}.optional()`
            : zodForRequest(p.type, NO_RECORD_SCHEMAS),
        })),
        (op.invariants ?? []).map((inv) => ({ ...inv, source: "" })),
        new Set(body.map((p) => p.name)),
      ),
    );
    lines.push(
      `export type ${opName}${agg.name}Request = z.infer<typeof ${opName}${agg.name}Request>;`,
    );
    if (body.some((p) => formStateDiffers(p.type, agg.scope))) {
      lines.push(...dualTypeAliases(`${opName}${agg.name}`));
    }
  }
  lines.push("");
  for (const find of repo.finds) {
    // A PAGED `all` (paged-by-default findAll, M-T2.6) still needs its
    // page/pageSize/sort/dir query schema — skip only a NON-paged `all`.
    if (find.name === "all" && !pagedReturn(find.returnType)) continue;
    lines.push(`export const ${querySchemaName(agg.name, find.name)} = z.object({`);
    for (const p of find.params) {
      lines.push(`  ${p.name}: ${zodForRequest(p.type, NO_RECORD_SCHEMAS)},`);
    }
    // A paged find gains 1-based page/pageSize + server-side sort/dir controls;
    // sort/dir are plain strings (the repository whitelists the column).
    if (pagedReturn(find.returnType)) {
      lines.push(
        // The declared bounds mirror the server's paged query schema so the
        // client cannot compose a request its own contract rejects
        // (schemathesis F4).
        `  page: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE}).default(${PAGED_DEFAULT_PAGE}),`,
        `  pageSize: z.coerce.number().int().min(1).max(${PAGED_MAX_PAGE_SIZE}).default(${PAGED_DEFAULT_PAGE_SIZE}),`,
        `  sort: z.string().default(${JSON.stringify(find.sortDefault ?? "id")}),`,
        `  dir: z.string().default("asc"),`,
      );
    }
    lines.push(`});`);
    lines.push(
      `export type ${querySchemaName(agg.name, find.name)} = z.infer<typeof ${querySchemaName(agg.name, find.name)}>;`,
    );
    // z.input ≠ z.output for a defaulted schema: controls are optional going
    // in, required coming out — expose the input shape for the hook signature.
    if (pagedReturn(find.returnType)) {
      lines.push(
        `export type ${querySchemaName(agg.name, find.name)}Input = z.input<typeof ${querySchemaName(agg.name, find.name)}>;`,
      );
    }
  }
  lines.push("");

  for (const part of agg.parts) lines.push(...emitResponseSchema(part, options.responses));
  lines.push(...emitResponseSchema(agg.name, options.responses));
  lines.push(`export const ${SCHEMA_NAMES.listResponse(agg.name)} = z.array(${agg.name}Response);`);
  lines.push(
    `export type ${SCHEMA_NAMES.listResponse(agg.name)} = z.infer<typeof ${SCHEMA_NAMES.listResponse(agg.name)}>;`,
  );
  {
    const pagedSeen = new Set<string>();
    for (const find of repo.finds) {
      const paged = pagedReturn(find.returnType);
      if (!paged || pagedSeen.has(paged.name)) continue;
      pagedSeen.add(paged.name);
      lines.push(
        // Integer pagination counters — match the backend wire contract
        // (every backend's OpenAPI types these `integer`).
        `export const ${paged.name} = z.object({ items: z.array(${zodForResponseInner(paged.arg)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });`,
      );
      lines.push(`export type ${paged.name} = z.infer<typeof ${paged.name}>;`);
    }
  }
  // Entity-history entry DTOs (docs/audit.md) — the history read sits beside
  // the finds, so the loops above cannot surface it and it is asked for by name.
  if (options.history) lines.push(...emitAuditEntrySchemas());
  // Union-returning OPERATION response DTOs (async-actions-and-effects.md
  // Stage 2) — the full tagged union served at 200, which a frontend action
  // awaiting the op discriminates with `match`.  Byte-identical to the shared
  // (React/Vue) module's emission; the wire contract is framework-independent.
  for (const op of agg.operations) {
    if (!op.union) continue;
    lines.push(
      ...emitOperationUnionResponse(`${upperFirst(op.name)}${agg.name}`, op.union, agg.errorRecord),
    );
  }
  lines.push("");

  // ---------------------------------------------------------------------
  // svelte-query factories — same exported names as the React hooks.
  // ---------------------------------------------------------------------
  const tag = routeSegmentFor(agg.name);
  const aggKey = `["${tag}"]`;

  // use<Agg>List — paged-by-default (M-T2.6): a paged `all` returns the
  // `<Agg>Paged` envelope and accepts a page/pageSize/sort/dir query getter
  // (svelte-query re-reads the options thunk reactively, so the query rides its
  // values); a user-declared non-paged `find all(): T[]` keeps the no-arg array.
  const allFind = repo.finds.find((f) => f.name === "all");
  const allPaged = allFind ? pagedReturn(allFind.returnType) : null;
  if (allPaged) {
    lines.push(
      `export function use${agg.name}List(query: () => ${querySchemaName(agg.name, "all")}Input = () => ({})) {`,
    );
    lines.push(`  return createQuery(() => {`);
    lines.push(`    const params = ${querySchemaName(agg.name, "all")}.parse(query());`);
    lines.push(`    return {`);
    lines.push(`      queryKey: ["${tag}", "list", params],`);
    lines.push(`      queryFn: async () => {`);
    lines.push(
      `        const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();`,
    );
    lines.push(
      `        const response = await api.get(\`/${tag}\${search ? "?" + search : ""}\`);`,
    );
    lines.push(`        return ${allPaged.name}.parse(response);`);
    lines.push(`      },`);
    lines.push(`    };`);
    lines.push(`  });`);
    lines.push(`}`);
  } else {
    lines.push(`export function use${agg.name}List() {`);
    lines.push(`  return createQuery(() => ({`);
    lines.push(`    queryKey: ${aggKey},`);
    lines.push(`    queryFn: async () => {`);
    lines.push(`      const response = await api.get(\`/${tag}\`);`);
    lines.push(`      return ${SCHEMA_NAMES.listResponse(agg.name)}.parse(response);`);
    lines.push(`    },`);
    lines.push(`  }));`);
    lines.push(`}`);
  }
  lines.push("");
  lines.push(...pickerOptionsHook(agg.name, tag, allPaged?.name, "createQuery"));
  lines.push("");

  lines.push(`export function use${agg.name}ById(id: () => string | undefined) {`);
  lines.push(`  return createQuery(() => ({`);
  lines.push(`    queryKey: ["${tag}", id()],`);
  lines.push(`    enabled: !!id(),`);
  lines.push(`    queryFn: async () => {`);
  lines.push(`      const response = await api.get(\`/${tag}/\${pathSegment(id())}\`);`);
  lines.push(`      return ${agg.name}Response.parse(response);`);
  lines.push(`    },`);
  lines.push(`  }));`);
  lines.push(`}`);
  lines.push("");

  if (restCreate) {
    lines.push(`export function useCreate${agg.name}() {`);
    lines.push(`  const queryClient = useQueryClient();`);
    lines.push(`  return createMutation(() => ({`);
    lines.push(`    mutationFn: async (input: Create${agg.name}Request) => {`);
    lines.push(`      const response = await api.post(\`/${tag}\`, input);`);
    lines.push(`      return z.object({ id: z.string() }).parse(response);`);
    lines.push(`    },`);
    lines.push(`    onSuccess: () => queryClient.invalidateQueries({ queryKey: ${aggKey} }),`);
    lines.push(`  }));`);
    lines.push(`}`);
    lines.push("");
  }

  if (contractOps.some((o) => o.kind === "destroy")) {
    lines.push(`export function useDelete${agg.name}() {`);
    lines.push(`  const queryClient = useQueryClient();`);
    lines.push(`  return createMutation(() => ({`);
    lines.push(`    mutationFn: async (id: string) => {`);
    lines.push(`      await api.delete(\`/${tag}/\${pathSegment(id)}\`);`);
    lines.push(`    },`);
    lines.push(`    onSuccess: () => queryClient.invalidateQueries({ queryKey: ${aggKey} }),`);
    lines.push(`  }));`);
    lines.push(`}`);
    lines.push("");
  }

  for (const op of agg.operations) {
    const opSnake = op.segment;
    const u = op.union;
    lines.push(`export function use${upperFirst(op.name)}${agg.name}(id: () => string) {`);
    lines.push(`  const queryClient = useQueryClient();`);
    lines.push(`  return createMutation(() => ({`);
    lines.push(`    mutationFn: async (input: ${upperFirst(op.name)}${agg.name}Request) => {`);
    // F-023 — the version comes from the by-id query cache: the row the user is
    // looking at, under the key this hook already invalidates on success.
    const occArg = sendsIfMatch(op.name) ? `, ifMatch(loaded?.${ROW_VERSION_FIELD})` : "";
    if (occArg) {
      lines.push(
        `      const loaded = queryClient.getQueryData<${agg.name}Response>(["${tag}", id()]);`,
      );
    }
    if (u) {
      // Union-returning op: parse + RETURN the tagged success variant so the
      // awaiting action's `match` arm carries the payload (the error variant
      // never reaches 200 — it's a thrown non-2xx reified at the call site).
      lines.push(
        `      const response = await api.post(\`/${tag}/\${pathSegment(id())}/${opSnake}\`, input${occArg});`,
      );
      lines.push(`      return ${upperFirst(op.name)}${agg.name}Response.parse(response);`);
    } else {
      lines.push(
        `      await api.post(\`/${tag}/\${pathSegment(id())}/${opSnake}\`, input${occArg});`,
      );
    }
    lines.push(`    },`);
    lines.push(`    onSuccess: () => {`);
    lines.push(`      queryClient.invalidateQueries({ queryKey: ["${tag}", id()] });`);
    lines.push(`      queryClient.invalidateQueries({ queryKey: ${aggKey} });`);
    lines.push(`    },`);
    lines.push(`  }));`);
    lines.push(`}`);
    lines.push("");
    // useCan<Op><Agg> — the `GET /{id}/can_<op>` probe of a `when`-gated op;
    // keyed under the record so every record mutation re-queries it.
    if (op.gated) {
      lines.push(`export function useCan${upperFirst(op.name)}${agg.name}(id: () => string) {`);
      lines.push(`  return createQuery(() => ({`);
      lines.push(`    queryKey: ["${tag}", id(), "can", "${op.name}"],`);
      lines.push(`    enabled: !!id(),`);
      lines.push(`    queryFn: async () => {`);
      lines.push(
        `      const response = await api.get(\`/${tag}/\${pathSegment(id())}/can_${opSnake}\`);`,
      );
      lines.push(`      return z.object({ allowed: z.boolean() }).parse(response);`);
      lines.push(`    },`);
      lines.push(`  }));`);
      lines.push(`}`);
      lines.push("");
    }
  }
  for (const find of repo.finds) {
    if (find.name === "all") continue;
    const findRoute = find.path !== undefined ? { path: find.path } : undefined;
    if (!findRoute) continue;
    const findSnake = snake(find.name);
    const paged = pagedReturn(find.returnType);
    const isList = find.returnType.kind === "array";
    const responseSchema = paged
      ? paged.name
      : isList
        ? SCHEMA_NAMES.listResponse(agg.name)
        : find.returnType.kind === "optional"
          ? `${agg.name}Response.nullable()`
          : `${agg.name}Response`;
    // Zero-parameter find → an EMPTY query object, and the walker's call
    // site passes nothing (`useOpenIssuesIssue()`), which svelte-check
    // reports as "Expected 1 arguments, but got 0".  Default the accessor so
    // the zero-arg call is legal.
    //
    // This used to be gated on `!paged`, on the premise that svelte "does not
    // emit the `z.input` alias the react/vue module uses" — it does
    // (`<Find>QueryInput`, emitted right beside `<Find>Query`), so a PAGED
    // zero-parameter find was the one shape left un-defaulted and every page
    // reading one failed svelte-check.  Take the caller-facing INPUT type for
    // a paged find, exactly as the react/vue module does: page/pageSize/sort/
    // dir all carry wire defaults, so `z.input` makes them optional and
    // `() => ({})` satisfies it.
    const queryType = paged
      ? `${querySchemaName(agg.name, find.name)}Input`
      : `${querySchemaName(agg.name, find.name)}`;
    const queryDefault = find.params.length === 0 ? " = () => ({})" : "";
    lines.push(
      `export function use${upperFirst(find.name)}${agg.name}(query: () => ${queryType}${queryDefault}) {`,
    );
    lines.push(`  return createQuery(() => ({`);
    lines.push(`    queryKey: ["${tag}", "find", "${findSnake}", query()],`);
    lines.push(`    queryFn: async () => {`);
    lines.push(
      `      const search = new URLSearchParams(Object.entries(query()).map(([k, v]) => [k, String(v)])).toString();`,
    );
    lines.push(
      `      const response = await api.get(\`${findRoute.path}\${search ? "?" + search : ""}\`);`,
    );
    lines.push(`      return ${responseSchema}.parse(response);`);
    lines.push(`    },`);
    lines.push(`  }));`);
    lines.push(`}`);
    lines.push("");
  }

  // The derived per-entity audit trail (`GET /<tag>/{id}/history`).  Accessor-
  // shaped like `use<Agg>ById` — svelte-query v6 re-reads the options thunk, so
  // a route-param change refetches without a remount.
  if (options.history) {
    lines.push(`export function ${historyHookName(agg.name)}(id: () => string | undefined) {`);
    lines.push(`  return createQuery(() => ({`);
    lines.push(`    queryKey: ["${tag}", id(), "history"],`);
    lines.push(`    enabled: !!id(),`);
    lines.push(`    queryFn: async () => {`);
    lines.push(`      const response = await api.get(\`/${tag}/\${pathSegment(id())}/history\`);`);
    lines.push(`      return ${AUDIT_ENTRY_LIST_TYPE}.parse(response);`);
    lines.push(`    },`);
    lines.push(`  }));`);
    lines.push(`}`);
    lines.push("");
  }

  return declareLocals(
    withFormTextImports(narrowSegImport(lines.join("\n")), "../form-text", "../schemas"),
    `src/lib/api/${lowerFirst(agg.name)}.ts`,
  );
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
    : src
        .replace(
          'import { api, ifMatch, pathSegment } from "./client";',
          'import { api, ifMatch } from "./client";',
        )
        .replace('import { api, pathSegment } from "./client";', 'import { api } from "./client";');
}
