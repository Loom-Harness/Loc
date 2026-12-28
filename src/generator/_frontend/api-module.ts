import type { ContractOperation, ContractRecord } from "../../ir/contract/frontend-contract.js";
import { formTextKindOf } from "../../ir/plan/form-text.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../ir/stdlib/generics.js";
import { unionInstanceName, variantTag } from "../../ir/stdlib/unions.js";
import type { ExprIR, InvariantIR, TypeIR } from "../../ir/types/loom-ir.js";
import {
  peelCollection,
  peelNullable,
  type WirePrimitive,
  wireTypeInfo,
} from "../../ir/types/wire-types.js";
import type { ContractResponse, ContractResponseField } from "../../ir/util/declared-response.js";
import {
  type AnyTypeScope,
  findValueObjectInScope,
  type ScopeEnum,
} from "../../ir/util/reachable-types.js";
import { AUDIT_ENTRY_TYPE, AUDIT_HISTORY_FIND } from "../../util/audit-names.js";
import { builtinAggregate } from "../../util/builtin-aggregates.js";
import { FROZEN_FILE_REF_ZOD } from "../../util/file-ref.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { declareLocals } from "../_imports/ts.js";
import { SCHEMA_NAMES } from "../_symbols/plan.js";
import { hookFnName, querySchemaName } from "../_walker/js-target-helpers.js";
import type { FrontendAggregate, FrontendField } from "./aggregate-model.js";
import type { ClientFind } from "./contract.js";
import { withFormTextImports } from "./form-text-runtime.js";
import {
  AUDIT_ENTRY_LIST_TYPE,
  emitAuditEntrySchemas,
  emitObjectWithRefines,
  emitValueObjectSchema,
  exactValueZod,
  isOptionalRequest,
  NO_RECORD_SCHEMAS,
  provenancedZod,
  schemaRef,
  zodForRequest,
} from "./zod-schemas.js";
// ---------------------------------------------------------------------------
// Per-aggregate API module: Zod schemas + TanStack Query hooks.
//
// FRAMEWORK-NEUTRAL — lives in `_frontend/` because the React and Vue
// SPAs share it verbatim: the zod schemas mirror the backend's wire
// shape exactly (see generator/typescript/routes-builder.ts and
// dotnet/dto-mapping.ts), and TanStack Query's `useQuery` /
// `useMutation` / `useQueryClient` call surface is identical across
// `@tanstack/react-query` and `@tanstack/vue-query` — the only
// per-framework divergence is the import specifier, threaded through
// `ApiModuleOptions.queryPackage`.  Hooks parse the response with the
// matching schema before returning, so callers get type-checked,
// validated data — no `as never` casts.
// ---------------------------------------------------------------------------

/** The hook of one write that goes out through a draft (`useWrite`,
 *  `src/generator/react/write-runtime.ts`).  `body` sends it with the draft's
 *  `headers`; `versionedRead` is the key of the read that holds the record whose
 *  version the server checks. */
export function draftWriteHook(
  hook: string,
  /** `to` where the path names the record. */
  to: string,
  input: string,
  body: readonly string[],
  versionedRead?: string,
): string[] {
  return [
    `export function ${hook}() {`,
    `  return useWrite(async (${to}, ${input}, headers) => {`,
    ...body.map((l) => `    ${l}`),
    versionedRead ? `  }, ${versionedRead});` : `  });`,
    `}`,
  ];
}

/** Per-framework knobs for the shared api-module emitter. */
export interface ApiModuleOptions {
  /** TanStack Query package the hooks import from —
   *  `"@tanstack/react-query"` (default, byte-identical to the
   *  pre-extraction React output) or `"@tanstack/vue-query"`. */
  queryPackage?: string;
  /** The aggregate's finds a client can call (`clientFinds`): the auto-`all`
   *  and each synthesized find with the route its target serves it on. */
  finds: readonly ClientFind[];
  /** The aggregate serves its entity-history trail. */
  history: boolean;
  /** The contract's response records, one per aggregate and part. */
  responses: readonly ContractResponse[];
  /** The aggregate's operations from the Frontend Contract: which REST
   *  surface exists (create, destroy) and which writes send `If-Match`. */
  operations: readonly ContractOperation[];
  /** The contract's declared request records: a create whose operation names
   *  one sends that record. */
  records: readonly ContractRecord[];
  /** The writes a page calls on a record it names at call time (`<Aggregate>.<operation>`):
   *  each also gets `use<Op><Agg>At()`. */
  perCallOps?: ReadonlySet<string>;
  /** An update's rules skip a masked field the form leaves out.  A frozen target
   *  judges them against the missing value, which refuses the form. */
  rulesSkipLeftOut?: boolean;
  /** Each write goes out through a draft (`draftWriteHook`).  A frozen target
   *  sends it from the hook, on the record the hook is bound to. */
  drafts?: boolean;
}

/** One field of a create request: its wire type, and the default the server
 *  applies when it is absent. */
interface CreateRequestField {
  name: string;
  type: TypeIR;
  default?: ExprIR;
}

/** The client read-hook name for an aggregate's entity-history trail.
 *
 *  Computed through the walker's OWN `hookFnName` formula rather than spelled
 *  out, so the emitted `export function useHistoryOrder(...)` and the page-body
 *  call site the walker generates for `<api>.Order.history(id)` agree by
 *  construction.  A hand-written `useHistory${agg}` here would be a second
 *  definition of the same rule, and the two would only disagree once. */
export function historyHookName(aggName: string): string {
  return hookFnName(aggName, AUDIT_HISTORY_FIND);
}

/** The module of a built-in aggregate each holding context serves at its own
 *  address: the response record the written routes answer with, and no hook,
 *  since the hooks of `routes.ts` read it. */
function recordModule(agg: FrontendAggregate, options: ApiModuleOptions): string {
  const lines = [
    "// Auto-generated.  Do not edit by hand.",
    `import { z } from "zod";`,
    "",
    ...agg.enums.flatMap(emitEnumSchema),
    ...agg.valueObjects.flatMap(emitValueObjectSchema),
    ...agg.parts.flatMap((part) => emitResponseSchema(part, options.responses)),
    ...emitResponseSchema(agg.name, options.responses),
    "",
  ];
  return declareLocals(lines.join("\n"), `src/api/${lowerFirst(agg.name)}.ts`);
}

export function buildApiModule(agg: FrontendAggregate, options: ApiModuleOptions): string {
  if (builtinAggregate(agg.name)?.perContext) return recordModule(agg, options);
  const contractOps = options.operations.filter((o) => o.aggregate === agg.name);
  const sendsIfMatch = (opName: string): boolean =>
    contractOps.some((o) => o.kind === "operation" && o.opName === opName && o.ifMatch === true);
  // The client sees only the finds it can reach over HTTP.
  const repo = { finds: options.finds };
  const queryPackage = options.queryPackage ?? "@tanstack/react-query";
  // The `Provenanced<T>` carrier's `lineage` member references
  // `provLineageSchema`, so the import rides on the aggregate declaring a
  // provenanced field at all — not on a per-frontend opt-in (M-T6.12).
  const carryProv = agg.carriesProvenance;
  // Vue's reactivity is pull-based: a parameterised `find` query takes a
  // `MaybeRefOrGetter` so a bound filter input live-refetches (React
  // re-renders and passes fresh args every render — no wrapper needed).
  const isVueQuery = queryPackage === "@tanstack/vue-query";
  const hasParamFind = !!repo?.finds.some((f) => f.name !== "all");
  // A paged `all` (paged-by-default findAll, M-T2.6) also takes a
  // `MaybeRefOrGetter` query in the Vue hook, so it needs the same vue imports
  // even when there's no other parameterised find.
  const hasVueGetterHook =
    hasParamFind || !!repo?.finds.some((f) => f.name === "all" && pagedReturn(f.returnType));
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { z } from "zod";`);
  if (options.drafts) {
    lines.push(`import { useQuery } from "${queryPackage}";`);
    if (agg.operations.length > 0 || contractOps.some((o) => o.kind !== "operation"))
      lines.push(`import { useWrite } from "../lib/write";`);
  } else {
    lines.push(`import { useQuery, useMutation, useQueryClient } from "${queryPackage}";`);
  }
  // A Vue op hook takes its record id as a `MaybeRefOrGetter`: `setup` runs
  // once, so a page that hoists the hook over an async QueryView record passes
  // a getter (`() => rec.data?.id ?? ""`) and the id is read when the mutation
  // or the `can_<op>` probe actually runs, not frozen at its pre-load `""`.
  const publicOps = agg.operations;
  const vueImports = new Set<string>();
  if (isVueQuery && hasVueGetterHook) {
    for (const n of ["type MaybeRefOrGetter", "computed", "toValue"]) vueImports.add(n);
  }
  if (isVueQuery && publicOps.length > 0) {
    vueImports.add("type MaybeRefOrGetter");
    vueImports.add("toValue");
    if (publicOps.some((o) => o.gated)) vueImports.add("computed");
  }
  if (vueImports.size > 0) {
    const order = ["type MaybeRefOrGetter", "computed", "toValue"];
    lines.push(`import { ${order.filter((n) => vueImports.has(n)).join(", ")} } from "vue";`);
  }
  // `ifMatch` only where an operation actually sends the precondition, so an
  // aggregate with no guarded write emits the import line it always did.
  const anyOcc = contractOps.some((o) => o.kind === "operation" && o.ifMatch === true);
  lines.push(
    `import { api,${anyOcc && !options.drafts ? " ifMatch," : ""} pathSegment } from "./client";`,
  );
  if (agg.usesMoney) {
    // Shared `moneySchema` — single home for the precise-decimal
    // wire shape; emitted to `src/lib/schemas.ts` whenever any
    // context uses money.  Both request and response sides of every
    // route reference this helper rather than redeclaring the
    // string-to-Decimal transform per field.
    lines.push(`import { moneySchema } from "../lib/schemas";`);
  }
  if (carryProv) {
    // Shared provenance-lineage schema — the nullable `provLineageSchema`
    // co-located sibling every provenanced response field references.
    lines.push(`import { provLineageSchema } from "../lib/schemas";`);
  }
  lines.push("");

  // Schemas — enums + value-objects + per-route DTOs.
  for (const e of agg.enums) lines.push(...emitEnumSchema(e));
  for (const vo of agg.valueObjects) lines.push(...emitValueObjectSchema(vo));
  lines.push("");

  // Request schemas.  `forCreateInput` drops server-controlled fields
  // (`managed`, `token`, `internal`) from the client-supplied payload,
  // keeping `immutable` (settable on create) and `secret` (client
  // provides password hashes / API keys).  Aligns with the Hono and
  // .NET CreateRequest shapes.  Gated on the contract's create operation
  // (symmetric with the `useDelete` gate below): an aggregate with no REST
  // create surface emits neither the `Create<Agg>Request` schema nor the
  // `useCreate<Agg>` hook, so we never ship a create hook POSTing to a route
  // that doesn't exist.
  const create = contractOps.find((o) => o.kind === "create");
  const restCreate = create !== undefined;
  const createRequest = create?.request
    ? options.records.find((r) => r.name === create.request)
    : undefined;
  // The declared create command record, as the contract carries it, and the
  // invariants over its fields.  A served create always has a record (the
  // scaffold splices one for every concrete aggregate of an exposed context).
  const requiredFields: readonly CreateRequestField[] = createRequest?.fields ?? [];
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
        // Only create-input fields can be validated at the wire boundary —
        // invariants over excluded fields (e.g. a `managed` collection) are
        // enforced server-side, so they must not refine an absent field.
        new Set(requiredFields.map((f) => f.name)),
      ),
    );
    lines.push(`export type Create${agg.name}Request = z.infer<typeof Create${agg.name}Request>;`);
    // Dual FormState/Payload aliases (frontend-acl.md) — only when
    // the schema carries a real transform (a money field somewhere in the
    // create input), so `z.input` ≠ `z.output`.
    if (requiredFields.some((f) => formStateDiffers(f.type, agg.scope))) {
      lines.push(...dualTypeAliases(`Create${agg.name}`));
    }
  }
  lines.push("");

  for (const op of contractOps.filter((o) => o.kind === "operation")) {
    // Field-level invariants (SYS-1): the update/mutating-op client schema gets
    // the SAME wire constraints as create, mirroring the server DTO, so the
    // client form validates an update as strictly as a create.  The contract
    // carries the rules that read only this operation's body.
    const base = publicOps.find((p) => p.name === op.opName)?.baseName ?? "";
    const body = op.params.filter((p) => p.location === "body");
    const optional = new Set(op.optionalParams ?? []);
    lines.push(
      ...emitObjectWithRefines(
        `${base}Request`,
        body.map((p) => ({
          name: p.name,
          optional: optional.has(p.name) || isOptionalRequest(p.type),
          base: optional.has(p.name)
            ? `${zodForRequest(p.type, NO_RECORD_SCHEMAS)}.optional()`
            : zodForRequest(p.type, NO_RECORD_SCHEMAS),
        })),
        // The refine renderer reads `expr` / `guard` / `message`; the rule's
        // `.ddd` text is not part of the contract.
        (op.invariants ?? []).map((inv) => ({ ...inv, source: "" })),
        new Set(body.map((p) => p.name)),
        options.rulesSkipLeftOut ? optional : undefined,
      ),
    );
    lines.push(`export type ${base}Request = z.infer<typeof ${base}Request>;`);
    if (body.some((p) => formStateDiffers(p.type, agg.scope))) {
      lines.push(...dualTypeAliases(base));
    }
  }
  lines.push("");

  // Find queries.  `all` has no user params, but a PAGED `all` (paged-by-default
  // findAll, M-T2.6) still needs its page/pageSize/sort/dir query schema — so
  // skip only a NON-paged `all` (the legacy unbounded shape).
  if (repo) {
    for (const find of repo.finds) {
      if (find.name === "all" && !pagedReturn(find.returnType)) continue;
      lines.push(`export const ${querySchemaName(agg.name, find.name)} = z.object({`);
      for (const p of find.params) {
        lines.push(`  ${p.name}: ${zodForRequest(p.type, NO_RECORD_SCHEMAS)},`);
      }
      // A paged find gains 1-based `page`/`pageSize` + server-side `sort`/`dir`
      // controls (P3b / M-T2.6).  `sort`/`dir` are plain strings (bound directly
      // to the list's `sortKey`/`sortDir` state, which starts empty = unsorted);
      // the repository whitelists the column server-side (unknown → `id`), so the
      // boundary needs no enum — an enum here would reject the empty initial sort.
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
      // A paged query carries `.default()`ed `page`/`pageSize`, so its
      // z.input (what a caller supplies) ≠ z.output (post-default): the
      // controls are optional going in, required coming out.  Expose the
      // input shape so the hook signature lets callers omit them.
      if (pagedReturn(find.returnType)) {
        lines.push(
          `export type ${querySchemaName(agg.name, find.name)}Input = z.input<typeof ${querySchemaName(agg.name, find.name)}>;`,
        );
      }
    }
  }
  lines.push("");

  // Response schemas.  Inner DTOs must come first so they're declared
  // before the root references them — and a nested part before the sibling
  // that references it (`z.array(LabelResponse)`), hence children-first.
  for (const part of agg.parts) lines.push(...emitResponseSchema(part, options.responses));
  lines.push(...emitResponseSchema(agg.name, options.responses));
  lines.push(`export const ${SCHEMA_NAMES.listResponse(agg.name)} = z.array(${agg.name}Response);`);
  lines.push(
    `export type ${SCHEMA_NAMES.listResponse(agg.name)} = z.infer<typeof ${SCHEMA_NAMES.listResponse(agg.name)}>;`,
  );
  // Paged response DTOs (P3b) — one per distinct `<carrier> paged` find return.
  // `items` reuses the carrier's response schema; the envelope mirrors the
  // backend's `<Agg>Paged` shape byte-for-byte.
  {
    const pagedSeen = new Set<string>();
    for (const find of repo?.finds ?? []) {
      const paged = pagedReturn(find.returnType);
      if (!paged || pagedSeen.has(paged.name)) continue;
      pagedSeen.add(paged.name);
      lines.push(
        // Integer pagination counters — match the backend wire contract
        // (every backend's OpenAPI types these `integer`; see the Hono
        // routes-builder paged schema).
        `export const ${paged.name} = z.object({ items: z.array(${zodForResponseInner(paged.arg)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() });`,
      );
      lines.push(`export type ${paged.name} = z.infer<typeof ${paged.name}>;`);
    }
  }
  // Entity-history entry DTOs (docs/audit.md) — emitted only when the
  // enrichment derived a history read for this aggregate.  The gate is
  // `repo.historyFind`, which sits BESIDE `finds` rather than in it (see
  // `RepositoryIR.historyFind`): every generic `finds` consumer assumes a find
  // reads the aggregate's own table at `/<name-snake>`, and this one reads
  // `audit_records` at `/{id}/history`.  That is exactly why the client has to
  // ask for it by name — iterating `finds` cannot see it.
  if (options.history) lines.push(...emitAuditEntrySchemas());

  // Single-success union finds emit no discriminated-union DTO: the client
  // parses the success variant's `<Agg>Response` at 200, with the error/absent
  // variant surfaced as a thrown non-2xx (exception-less.md §4).  A tagged
  // `oneOf` DTO would only be needed for a genuine multi-success union (none
  // exist today; gated at IR validation).
  lines.push("");

  // Union-returning OPERATION response DTOs (async-actions-and-effects.md
  // Stage 2).  Unlike a union find, an `operation foo(): X or Err` serves the
  // FULL tagged union at 200 (the domain method returns `{ type, … }`, the
  // route `c.json(result, 200)`s it) — so a frontend action awaiting it and
  // discriminating with `match` needs the discriminated-union TYPE.  The client
  // never receives the error variant at 200 (it's intercepted into a
  // ProblemDetails non-2xx and reified from the thrown `ApiError` at the call
  // site), but the type carries every arm so the `switch (result.type)` narrows.
  // The success payloads those unions `.extend(…)`, and the records they nest.
  for (const r of agg.unionRecords) lines.push(...emitRecordSchema(r));
  let emittedUnionResponse = false;
  for (const op of agg.operations) {
    if (!op.union) continue;
    lines.push(...emitOperationUnionResponse(op.baseName, op.union, agg.errorRecord));
    emittedUnionResponse = true;
  }
  // Only separate the union-response block from the Hooks section when one was
  // actually emitted — an aggregate with no `or`-union op stays byte-identical
  // to its pre-Stage-2 output (guards the baseline-fixture equivalence gate).
  if (emittedUnionResponse) lines.push("");

  // ---------------------------------------------------------------------
  // Hooks
  // ---------------------------------------------------------------------
  const tag = routeSegmentFor(agg.name);
  const aggKey = `["${tag}"]`;
  const onWritten = `    onSuccess: () => queryClient.invalidateQueries({ queryKey: ${aggKey} }),`;
  const detailKey = `["${tag}", id]`;

  // use<Agg>List — paged-by-default (M-T2.6): the implicit `all` returns the
  // `<Agg>Paged` envelope and accepts page/pageSize/sort/dir query controls, so
  // the hook takes an (optional-with-defaults) query object whose values ride
  // the query key (distinct pages/sorts cache separately) + the URL query
  // string.  A user-declared `find all(): T[]` (non-paged) keeps the legacy
  // no-arg array shape.
  const allFind = repo?.finds.find((f) => f.name === "all");
  const allPaged = allFind ? pagedReturn(allFind.returnType) : null;
  if (allPaged) {
    if (isVueQuery) {
      lines.push(
        `export function use${agg.name}List(query: MaybeRefOrGetter<${querySchemaName(agg.name, "all")}Input> = () => ({})) {`,
        `  const params = computed(() => ${querySchemaName(agg.name, "all")}.parse(toValue(query)));`,
        `  return useQuery({`,
        `    queryKey: ["${tag}", "list", params],`,
        `    queryFn: async () => {`,
        `      const search = new URLSearchParams(Object.entries(params.value).map(([k, v]) => [k, String(v)])).toString();`,
        `      const response = await api.get(\`/${tag}\${search ? "?" + search : ""}\`);`,
        `      return ${allPaged.name}.parse(response);`,
        `    },`,
        `  });`,
        `}`,
      );
    } else {
      lines.push(
        `export function use${agg.name}List(query: ${querySchemaName(agg.name, "all")}Input = {}) {`,
        `  const params = ${querySchemaName(agg.name, "all")}.parse(query);`,
        `  return useQuery({`,
        `    queryKey: ["${tag}", "list", params],`,
        `    queryFn: async () => {`,
        `      const search = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();`,
        `      const response = await api.get(\`/${tag}\${search ? "?" + search : ""}\`);`,
        `      return ${allPaged.name}.parse(response);`,
        `    },`,
        `  });`,
        `}`,
      );
    }
  } else {
    lines.push(`export function use${agg.name}List() {`);
    lines.push(`  return useQuery({`);
    lines.push(`    queryKey: ${aggKey},`);
    lines.push(`    queryFn: async () => {`);
    lines.push(`      const response = await api.get(\`/${tag}\`);`);
    lines.push(`      return ${SCHEMA_NAMES.listResponse(agg.name)}.parse(response);`);
    lines.push(`    },`);
    lines.push(`  });`);
    lines.push(`}`);
  }
  lines.push("");
  lines.push(...pickerOptionsHook(agg.name, tag, allPaged?.name));
  lines.push("");

  // use<Agg>ById
  lines.push(`export function use${agg.name}ById(id: string | undefined) {`);
  lines.push(`  return useQuery({`);
  lines.push(`    queryKey: ${detailKey},`);
  lines.push(`    enabled: !!id,`);
  lines.push(`    queryFn: async () => {`);
  lines.push(`      const response = await api.get(\`/${tag}/\${pathSegment(id)}\`);`);
  lines.push(`      return ${agg.name}Response.parse(response);`);
  lines.push(`    },`);
  lines.push(`  });`);
  lines.push(`}`);
  lines.push("");

  // useCreate<Agg> — gated on the REST create surface (`emitsRestCreate`),
  // symmetric with `useDelete` below: no canonical create ⇒ no POST route ⇒
  // no create hook.
  if (restCreate && options.drafts) {
    lines.push(
      ...draftWriteHook(`useCreate${agg.name}`, "_to", `input: Create${agg.name}Request`, [
        `const response = await api.post(\`/${tag}\`, input, headers);`,
        `return z.object({ id: z.string() }).parse(response);`,
      ]),
      "",
    );
  } else if (restCreate) {
    lines.push(`export function useCreate${agg.name}() {`);
    lines.push(`  const queryClient = useQueryClient();`);
    lines.push(`  return useMutation({`);
    lines.push(`    mutationFn: async (input: Create${agg.name}Request) => {`);
    lines.push(`      const response = await api.post(\`/${tag}\`, input);`);
    lines.push(`      return z.object({ id: z.string() }).parse(response);`);
    lines.push(`    },`);
    lines.push(onWritten);
    lines.push(`  });`);
    lines.push(`}`);
    lines.push("");
  }

  // useDelete<Agg> — canonical hard delete (DELETE /<tag>/{id}).  Gated on
  // the IR lifecycle: emitted only when the aggregate has a canonical
  // `destroy` (declared or via `crud`), so plain aggregates' API modules
  // are unchanged.  Pairs with the `api.delete` helper, which the shell
  // emits under the same condition.
  if (contractOps.some((o) => o.kind === "destroy") && options.drafts) {
    lines.push(
      ...draftWriteHook(`useDelete${agg.name}`, "to", "_input: void", [
        `await api.delete(\`/${tag}/\${pathSegment(to.id)}\`, headers);`,
      ]),
      "",
    );
  } else if (contractOps.some((o) => o.kind === "destroy")) {
    lines.push(`export function useDelete${agg.name}() {`);
    lines.push(`  const queryClient = useQueryClient();`);
    lines.push(`  return useMutation({`);
    lines.push(`    mutationFn: async (id: string) => {`);
    lines.push(`      await api.delete(\`/${tag}/\${pathSegment(id)}\`);`);
    lines.push(`    },`);
    lines.push(onWritten);
    lines.push(`  });`);
    lines.push(`}`);
    lines.push("");
  }

  // use<Op><Agg> — one per public operation.
  // Vue reads the id through `toValue` (see the import note above).
  const idParam = isVueQuery ? "id: MaybeRefOrGetter<string>" : "id: string";
  const ID = isVueQuery ? "toValue(id)" : "id";
  for (const op of publicOps) {
    // URL segment from routeSlug (D-URLSTYLE); the hook name + request
    // type stay keyed on op.name.
    const opSnake = op.segment;
    const u = op.union;
    const emitOpHook = (perCall: boolean): void => {
      // The per-call hook takes the record at invocation (`mutateAsync({ id, input })`), for a
      // caller that does not hold the id where the hook is hoisted (an action's parameter).
      const hookId = perCall ? "vars.id" : ID;
      const fnId = perCall ? "id" : ID;
      lines.push(`export function use${op.baseName}${perCall ? "At()" : `(${idParam})`} {`);
      lines.push(`  const queryClient = useQueryClient();`);
      lines.push(`  return useMutation({`);
      lines.push(
        perCall
          ? `    mutationFn: async ({ id, input }: { id: string; input: ${op.baseName}Request }) => {`
          : `    mutationFn: async (input: ${op.baseName}Request) => {`,
      );
      // F-023 — the optimistic-concurrency precondition.  The version comes from
      // the by-id query cache, which is the row the user is LOOKING AT: the same
      // object the detail page rendered and the edit form was seeded from, under
      // the key this hook already invalidates on success.  A cold cache (the form
      // was reached without reading the record) yields `undefined` → no header →
      // the previous behaviour, rather than a guess.
      const occArg = sendsIfMatch(op.name) ? `, ifMatch(loaded?.${ROW_VERSION_FIELD})` : "";
      if (occArg) {
        lines.push(
          `      const loaded = queryClient.getQueryData<${agg.name}Response>(["${tag}", ${fnId}]);`,
        );
      }
      if (u) {
        // Union-returning op: parse + RETURN the tagged success variant so the
        // awaiting action's `match` arm carries the payload (the error variant
        // never reaches 200 — it's a thrown non-2xx reified at the call site).
        lines.push(
          `      const response = await api.post(\`/${tag}/\${pathSegment(${fnId})}/${opSnake}\`, input${occArg});`,
        );
        lines.push(`      return ${op.baseName}Response.parse(response);`);
      } else {
        lines.push(
          `      await api.post(\`/${tag}/\${pathSegment(${fnId})}/${opSnake}\`, input${occArg});`,
        );
      }
      lines.push(`    },`);
      lines.push(perCall ? `    onSuccess: (_data, vars) => {` : `    onSuccess: () => {`);
      lines.push(`      queryClient.invalidateQueries({ queryKey: ["${tag}", ${hookId}] });`);
      lines.push(`      queryClient.invalidateQueries({ queryKey: ${aggKey} });`);
      lines.push(`    },`);
      lines.push(`  });`);
      lines.push(`}`);
      lines.push("");
    };
    if (options.drafts) {
      const post = `await api.post(\`/${tag}/\${pathSegment(to.id)}/${opSnake}\`, input, headers);`;
      lines.push(
        ...draftWriteHook(
          `use${op.baseName}`,
          "to",
          `input: ${op.baseName}Request`,
          u
            ? [`const response = ${post}`, `return ${op.baseName}Response.parse(response);`]
            : [post],
          sendsIfMatch(op.name) ? `(to) => ["${tag}", to.id]` : undefined,
        ),
        "",
      );
    } else emitOpHook(false);
    if (!options.drafts && options.perCallOps?.has(`${agg.name}.${op.name}`)) emitOpHook(true);
    // useCan<Op><Agg> — the `GET /{id}/can_<op>` probe of a `when`-gated op,
    // which disables the op's trigger while it answers `allowed: false`.  Its
    // key nests under the record's (`["<tag>", id, …]`), so every mutation
    // that invalidates the record — this op's included — re-queries it.
    if (op.gated) {
      // A page's `can <Api>.<write>(id)` passes the route id, which is absent
      // until the route matches; `enabled` holds the query until it is there.
      const probeIdParam = isVueQuery ? idParam : "id: string | undefined";
      lines.push(`export function useCan${op.baseName}(${probeIdParam}) {`);
      lines.push(`  return useQuery({`);
      // Vue: reactive options, so a getter id re-keys (and enables) the
      // probe once the record it reads has loaded.
      lines.push(
        isVueQuery
          ? `    queryKey: computed(() => ["${tag}", ${ID}, "can", "${op.name}"]),`
          : `    queryKey: ["${tag}", id, "can", "${op.name}"],`,
      );
      lines.push(isVueQuery ? `    enabled: computed(() => !!${ID}),` : `    enabled: !!id,`);
      lines.push(`    queryFn: async () => {`);
      lines.push(
        `      const response = await api.get(\`/${tag}/\${pathSegment(${ID})}/can_${opSnake}\`);`,
      );
      lines.push(`      return z.object({ allowed: z.boolean() }).parse(response);`);
      lines.push(`    },`);
      lines.push(`  });`);
      lines.push(`}`);
      lines.push("");
    }
  }

  // use<FindName> — one per non-`all` find.
  if (repo) {
    for (const find of repo.finds) {
      if (find.name === "all") continue;
      const findPath = find.path;
      if (findPath === undefined) continue;
      const findSnake = snake(find.name);
      const paged = pagedReturn(find.returnType);
      const isList = find.returnType.kind === "array";
      // A single-success union find (`Agg or Err`) returns the success variant
      // directly at 200 — the error/absent variant is a thrown non-2xx — so the
      // client parses `<Agg>Response`, identical to a plain find (mirrors the
      // backend route; exception-less.md §4).
      const responseSchema = paged
        ? paged.name
        : isList
          ? SCHEMA_NAMES.listResponse(agg.name)
          : find.returnType.kind === "optional"
            ? `${agg.name}Response.nullable()`
            : `${agg.name}Response`;
      // Paged finds accept the caller-facing input shape (page/pageSize
      // optional via their wire defaults); other finds have no input/output
      // divergence, so the plain (z.infer) Query type is precise.
      const queryType = paged
        ? `${querySchemaName(agg.name, find.name)}Input`
        : `${querySchemaName(agg.name, find.name)}`;
      // A ZERO-PARAMETER find (`find openIssues(): Issue[] where …`) has an
      // EMPTY query object, and every call site the walker emits for it passes
      // no argument at all (`adjustFindHookArgs` renders a bag only when the
      // call had args).  Without a default the emitted page is a TS2554
      // ("Expected 1 arguments, but got 0") and, if it ever ran, `Object.
      // entries(undefined)` would throw inside `queryFn`.  Defaulting the
      // parameter is what makes the zero-arg call site legal — `{}` is
      // assignable to both the empty `<Find>Query` and a paged
      // `<Find>QueryInput` (whose page/pageSize/sort/dir all carry wire
      // defaults, so `z.input` makes them optional).
      const queryDefault = find.params.length === 0 ? " = {}" : "";
      if (isVueQuery) {
        // Reactive: the arg is a getter/ref; `computed(toValue)` makes
        // the query key (and fetch) track its source so a bound filter
        // input live-refetches.
        lines.push(
          `export function use${upperFirst(find.name)}${agg.name}(query: MaybeRefOrGetter<${queryType}>${queryDefault}) {`,
        );
        lines.push(`  const queryArgs = computed(() => toValue(query));`);
        lines.push(`  return useQuery({`);
        lines.push(`    queryKey: ["${tag}", "find", "${findSnake}", queryArgs],`);
        lines.push(`    queryFn: async () => {`);
        lines.push(
          `      const search = new URLSearchParams(Object.entries(queryArgs.value).map(([k, v]) => [k, String(v)])).toString();`,
        );
        lines.push(
          `      const response = await api.get(\`${findPath}\${search ? "?" + search : ""}\`);`,
        );
        lines.push(`      return ${responseSchema}.parse(response);`);
        lines.push(`    },`);
        lines.push(`  });`);
        lines.push(`}`);
        lines.push("");
        continue;
      }
      lines.push(
        `export function use${upperFirst(find.name)}${agg.name}(query: ${queryType}${queryDefault}) {`,
      );
      lines.push(`  return useQuery({`);
      lines.push(`    queryKey: ["${tag}", "find", "${findSnake}", query],`);
      lines.push(`    queryFn: async () => {`);
      lines.push(
        // Stringify each value: query fields may be numbers (paged
        // page/pageSize, numeric find params), which a bare cast to
        // Record<string,string> rejects under strict tsc.
        `      const search = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)])).toString();`,
      );
      lines.push(
        `      const response = await api.get(\`${findPath}\${search ? "?" + search : ""}\`);`,
      );
      lines.push(`      return ${responseSchema}.parse(response);`);
      lines.push(`    },`);
      lines.push(`  });`);
      lines.push(`}`);
      lines.push("");
    }
  }

  // use<Agg>History — the derived per-entity audit trail (`GET /<tag>/{id}/
  // history`).  Its own hook rather than a `finds` arm above: those build a
  // `?<param>=…` query string against `/<tag>/<find>`, and history is a
  // path-nested read of a DIFFERENT table.  `enabled: !!id` matches `use<Agg>
  // ById` — a detail page mounts before the route param resolves.
  if (options.history) {
    lines.push(`export function ${historyHookName(agg.name)}(id: string | undefined) {`);
    lines.push(`  return useQuery({`);
    lines.push(`    queryKey: [...${detailKey}, "history"],`);
    lines.push(`    enabled: !!id,`);
    lines.push(`    queryFn: async () => {`);
    lines.push(`      const response = await api.get(\`/${tag}/\${pathSegment(id)}/history\`);`);
    lines.push(`      return ${AUDIT_ENTRY_LIST_TYPE}.parse(response);`);
    lines.push(`    },`);
    lines.push(`  });`);
    lines.push(`}`);
    lines.push("");
  }

  return declareLocals(
    withFormTextImports(narrowSegImport(lines.join("\n")), "../lib/form-text", "../lib/schemas"),
    `src/api/${lowerFirst(agg.name)}.ts`,
  );
}

// ---------------------------------------------------------------------------
// Schema emission helpers
// ---------------------------------------------------------------------------

/** One tagged variant of a union answer, as its zod schema. */
export function unionMemberSchema(
  v: TypeIR,
  errorRecord: (name: string) => { readonly fields: readonly FrontendField[] } | undefined,
): string {
  const tag = variantTag(v);
  const literal = `type: z.literal(${JSON.stringify(tag)})`;
  if (v.kind === "entity") {
    const payload = errorRecord(v.name);
    if (payload) {
      // Error variant — a `z.object` of the payload's own fields plus the tag.
      const fields = payload.fields.map(
        (f) => `${f.name}: ${zodForResponse(f.type, !!f.optional)}`,
      );
      return `z.object({ ${[literal, ...fields].join(", ")} })`;
    }
    // Success entity (typically the aggregate) — extend its response schema.
    return `${v.name}Response.extend({ ${literal} })`;
  }
  if (v.kind === "valueobject") return `${schemaRef(v.name)}.extend({ ${literal} })`;
  // Scalar / id / none variant — the tagged `{ type, value? }` carrier.
  if (v.kind === "none") return `z.object({ ${literal} })`;
  return `z.object({ ${literal}, value: ${zodForResponse(v, false)} })`;
}

/** The `<Op><Agg>Response` discriminated-union DTO for a union-returning
 *  operation (async-actions-and-effects.md Stage 2).  Each variant is tagged on
 *  the wire `type` discriminator (the cross-backend P4 convention): a success
 *  entity/value-object extends its response schema with the `type` literal; an
 *  error payload becomes a `z.object` of its own fields (never parsed at 200 —
 *  it exists so the arm binding + reification cast typecheck).  Emitted after
 *  the aggregate's response schemas so `<Agg>Response.extend(…)` resolves. */
export function emitOperationUnionResponse(
  /** The operation's base name. */
  base: string,
  variants: readonly TypeIR[],
  errorRecord: FrontendAggregate["errorRecord"],
): string[] {
  const name = `${base}Response`;
  return [
    `export const ${name} = z.discriminatedUnion("type", [`,
    ...variants.map((v) => `  ${unionMemberSchema(v, errorRecord)},`),
    `]);`,
    `export type ${name} = z.infer<typeof ${name}>;`,
  ];
}

function emitEnumSchema(e: ScopeEnum): string[] {
  const values = e.values.map((v) => `"${v}"`).join(", ");
  return [`export const ${e.name}Schema = z.enum([${values}]);`];
}

/** The `<Entity>Response` zod schema of the contract's declared response record. */
export function emitResponseSchema(
  entity: string,
  responses: readonly ContractResponse[],
): string[] {
  const lines: string[] = [];
  const name = `${entity}Response`;
  lines.push(`export const ${name} = z.object({`);
  const response = responses.find((r) => r.entity === entity);
  if (!response) {
    throw new Error(`internal: the contract carries no response record for '${entity}'`);
  }
  // The declared response record, as the contract carries it: the fields the
  // wire serves, in order.  A provenanced field rides inside its
  // `Provenanced<T>` carrier, whose lineage `zodForResponse`'s `provenanced`
  // arm renders from the one shape definition.
  for (const f of response.fields) {
    if (f.name === "id" && f.type.kind === "id") {
      lines.push(`  ${f.name}: z.string(),`);
    } else {
      lines.push(`  ${f.name}: ${zodForResponse(responseWireType(f), f.optional)},`);
    }
  }
  lines.push(`});`);
  lines.push(`export type ${name} = z.infer<typeof ${name}>;`);
  return lines;
}

/** The `<Record>Response` zod schema of a declared record a union return
 *  serves. */
function emitRecordSchema(record: FrontendAggregate["unionRecords"][number]): string[] {
  const name = `${record.name}Response`;
  return [
    `export const ${name} = z.object({`,
    ...record.fields.map((f) => `  ${f.name}: ${zodForResponse(f.type, f.optional)},`),
    `});`,
    `export type ${name} = z.infer<typeof ${name}>;`,
  ];
}

/** A response record field's wire type: the carrier around a provenanced
 *  field, and a contained part named by its entity rather than its
 *  `<Part>Response` record (the schema emitter appends the suffix). */
export function responseWireType(f: ContractResponseField): TypeIR {
  const t = recordRefsToEntities(f.type);
  return f.provenanced ? { kind: "genericInstance", ctor: "provenanced", arg: t } : t;
}

/** `t` with each `<X>Response` record named `<X>`: the schema emitters append the
 *  suffix. */
export function recordRefsToEntities(t: TypeIR): TypeIR {
  switch (t.kind) {
    case "entity":
      return t.declKind === "response" && t.name.endsWith("Response")
        ? { kind: "entity", name: t.name.slice(0, -"Response".length), declKind: "part" }
        : t;
    case "array":
      return { kind: "array", element: recordRefsToEntities(t.element) };
    case "optional":
      return { kind: "optional", inner: recordRefsToEntities(t.inner) };
    case "genericInstance":
      return { ...t, arg: recordRefsToEntities(t.arg) };
    default:
      return t;
  }
}

// ---------------------------------------------------------------------------
// Type → Zod helpers
// ---------------------------------------------------------------------------

// Form inputs hand back native JS types where Mantine has a typed
// primitive (number, boolean), and ISO strings for datetime — we use a
// plain <input type="datetime-local"> so values are easy to fill from
// Playwright tests.  JSON.stringify passes numbers and strings through
// untouched, so the request map is the same as response on most
// primitives — only money diverges (`moneySchema` inbound for the
// decimal.js parse chain; `moneySchema` outbound too because the
// response form already produces decimal-string JSON).

const RESPONSE_PRIMITIVE: Record<WirePrimitive, string> = {
  int: "z.number().int()",
  long: "z.number().int()",
  decimal: "z.number()",
  money: "moneySchema",
  string: "z.string()",
  bool: "z.boolean()",
  datetime: "z.string()",
  date: "z.string()",
  guid: "z.string()",
  json: "z.unknown()",
  File: FROZEN_FILE_REF_ZOD,
  // The entry schema the module defines when it serves a history read.
  AuditEntry: AUDIT_ENTRY_TYPE,
};

/** True when a form holds another type for a request field than the request
 *  carries, directly, through array/optional wrappers, or inside a value object:
 *
 *   - a parsed-text primitive (`int`, `long`, `decimal`, `money`), which the form
 *     holds as TEXT and the schema parses (`src/ir/plan/form-text.ts`);
 *   - an optional enum, which the form holds as `""` while nothing is picked and
 *     the schema reads as `null` (`zodForRequest`).
 *
 *  It gates the dual FormState/Payload aliases (frontend-acl.md — emitted only
 *  where `z.input` and `z.output` genuinely diverge). */
export function formStateDiffers(t: TypeIR, ctx: AnyTypeScope): boolean {
  if (t.kind === "primitive") return formTextKindOf(t.name) !== undefined;
  if (t.kind === "array") return formStateDiffers(t.element, ctx);
  if (t.kind === "optional") return t.inner.kind === "enum" || formStateDiffers(t.inner, ctx);
  if (t.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, t.name);
    return (vo?.fields ?? []).some((f) => formStateDiffers(f.type, ctx));
  }
  return false;
}

/** The dual-type aliases for a transform-bearing action schema
 *  (frontend-acl.md): `FormState` is what a form holds
 *  (`z.input` — money fields are decimal strings pre-parse), `Payload`
 *  what the API client sends after parse (`z.output` — Decimal).
 *
 *  Exported because the Svelte api-builder is a SECOND emitter of the same
 *  schema surface and its form emitter references `<Action>FormState` by name;
 *  it must produce the identical pair rather than a third spelling. */
export function dualTypeAliases(name: string): string[] {
  return [
    `/** Pre-parse form shape (z.input) — money fields are decimal strings. */`,
    `export type ${name}FormState = z.input<typeof ${name}Request>;`,
    `/** Post-parse payload shape (z.output) — money fields are Decimal. */`,
    `export type ${name}Payload = z.output<typeof ${name}Request>;`,
  ];
}

/** The lines that read a paged route to its last page and return every row: the
 *  body of a query function.  `path` holds the `${page}` of the walk.  A page
 *  that fails throws, so the caller never holds part of the rows. */
export function everyPage(rows: string, envelope: string, path: string): string[] {
  return [
    `      const rows: ${rows} = [];`,
    `      for (let page = 1; ; page++) {`,
    `        const batch = ${envelope}.parse(await api.get(\`${path}\`));`,
    `        rows.push(...batch.items);`,
    `        if (page >= batch.totalPages) return rows;`,
    `      }`,
  ];
}

/** `use<Plural>Options()` — every row of the aggregate, for a form's reference
 *  picker.  A paged list read is walked page by page at the largest page size
 *  the list route accepts, so a picker offers row 21 and row 2,001 alike; a
 *  bare-array read is already every row.  `data` is the bare array either way. */
export function pickerOptionsHook(
  aggName: string,
  tag: string,
  pagedName: string | undefined,
  /** Svelte's `createQuery` takes an options thunk; react/vue-query an object. */
  query: "useQuery" | "createQuery" = "useQuery",
): string[] {
  const [open, close] =
    query === "useQuery" ? ["useQuery({", "});"] : ["createQuery(() => ({", "}));"];
  const head = [
    `export function use${aggName}Options() {`,
    `  return ${open}`,
    `    queryKey: ["${tag}", "options"],`,
    `    queryFn: async () => {`,
  ];
  const body = pagedName
    ? everyPage(
        `${aggName}Response[]`,
        pagedName,
        `/${tag}?page=\${page}&pageSize=${PAGED_MAX_PAGE_SIZE}`,
      )
    : [`      return ${SCHEMA_NAMES.listResponse(aggName)}.parse(await api.get(\`/${tag}\`));`];
  return [...head, ...body, `    },`, `  ${close}`, `}`];
}

export function zodForResponse(t: TypeIR, optional: boolean): string {
  const z = zodForResponseInner(t);
  return optional ? `${z}.nullish()` : z;
}

function zodForResponseInner(t: TypeIR): string {
  // Inline discriminated union (`A or B`) → its emitted `<Name>Schema` (the
  // schema is emitted per find return that uses it).
  if (t.kind === "union") return unionInstanceName(t.variants);
  // A `T paged` answer read off an explicit route: the envelope, inline.
  const paged = pagedReturn(t);
  if (paged) {
    return `z.object({ items: z.array(${zodForResponseInner(paged.arg)}), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() })`;
  }
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return `${zodForResponseInner(peelNullable(t))}.nullish()`;
  if (info.isCollection) return `z.array(${zodForResponseInner(peelCollection(t))})`;
  switch (info.refKind) {
    case "primitive":
      return exactValueZod(t) ?? RESPONSE_PRIMITIVE[info.primitive!];
    case "id":
      return "z.string()";
    case "enum":
    case "valueObject":
      return schemaRef(info.base);
    case "entity":
      return `${info.base}Response`;
    case "provenanced":
      return provenancedZod(zodForResponseInner(info.carried!));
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
    : src
        .replace(
          'import { api, ifMatch, pathSegment } from "./client";',
          'import { api, ifMatch } from "./client";',
        )
        .replace('import { api, pathSegment } from "./client";', 'import { api } from "./client";');
}
