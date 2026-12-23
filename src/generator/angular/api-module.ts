import type {
  ContractEnum,
  ContractOperation,
  ContractValueObject,
  FrontendContract,
} from "../../ir/contract/frontend-contract.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  PAGED_MAX_PAGE_SIZE,
  pagedReturn,
} from "../../ir/stdlib/generics.js";
import { variantTag } from "../../ir/stdlib/unions.js";
import type { TypeIR } from "../../ir/types/loom-ir.js";
import { peelCollection, peelNullable, wireTypeInfo } from "../../ir/types/wire-types.js";
import {
  AUDIT_ENTRY_TYPE,
  AUDIT_FIELD_CHANGE_TYPE,
  auditEntryWireShape,
  auditFieldChangeWireShape,
} from "../../ir/util/audit-wire.js";
import type { ContractResponse } from "../../ir/util/declared-response.js";
import { enumPool, type TypeScope, valueObjectPool } from "../../ir/util/reachable-types.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst, snake, upperFirst } from "../../util/naming.js";
import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import {
  type FrontendAggregate,
  frontendAggregateOfContract,
} from "../_frontend/aggregate-model.js";
import { historyHookName, responseWireType } from "../_frontend/api-module.js";
import type { ClientFind } from "../_frontend/contract.js";
import { provenancedEntries } from "../_payload/provenanced-wire.js";
import { SCHEMA_NAMES } from "../_symbols/plan.js";
import { hookFnName } from "../_walker/js-target-helpers.js";

// ---------------------------------------------------------------------------
// Per-aggregate Angular API module (`src/api/<agg>.ts`).
//
// TanStack Angular Query (the senior-Angular-idiomatic server-state layer): a
// `@Injectable` service wraps `HttpClient` for the raw requests, and each
// `use<Op><Agg>()` factory returns a TanStack `injectQuery` / `injectMutation`
// result the page-shell hoists as a class field (the field initializer is the
// injection context both require).  Reads share the query cache (dedup +
// caching), keyed by the collection / record tag; mutations invalidate exactly
// the keys the generator knows they touch.  The result shape (`data` /
// `isLoading` / `isError` / `mutate*`) is what the SHARED QueryView walker
// reads — only the signal-call syntax diverges (`()`), owned by the angular
// QueryView template + the `renderQueryDataAccess` seam.
//
// Response types are plain TS interfaces derived from the aggregate's
// `wireShape` (the same ordered field list every backend's DTO emitter
// consumes).  Primitive + id fields map precisely.  RESPONSE-side value-object,
// enum, and containment-part fields are typed precisely too — VO fields as
// `<VO>Response`, enum fields as a `<Enum>` string union, containment parts as
// `<Part>Response` (all emitted as nested interfaces alongside) — so a
// detail page that dereferences `x.price.amount`, narrows an enum, or walks
// `order.lines[i].quantity` compiles under `ng build`, where a blanket
// `unknown` is TS2571.  REQUEST-side value-object / enum fields stay `unknown`
// (the reactive
// form holds a VO field as a nested `FormGroup` and an enum as a `""` control,
// both assignable to `unknown`); request-side precise typing is a separate
// concern.  (Request-side `id` fields are always `string`, not `unknown` — the
// FK Select binds the chosen id string.)
// ---------------------------------------------------------------------------

/** Map a wire `TypeIR` to a TS type string for an interface field.  `precise`
 *  (response-side only) types value objects / enums by name instead of
 *  `unknown`; the referenced `<VO>Response` / `<Enum>` types are emitted by
 *  `collectResponseTypes` for the same field set. */
function wireTsType(t: TypeIR, precise = false): string {
  const info = wireTypeInfo(t, "response");
  if (info.isNullable) return `${wireTsType(peelNullable(t), precise)} | null`;
  if (info.isCollection) return `${wireTsType(peelCollection(t), precise)}[]`;
  switch (info.refKind) {
    case "primitive":
      switch (info.primitive) {
        case "int":
        case "long":
        case "decimal":
          return "number";
        // Money rides the wire as a decimal string; `formatMoney` accepts it.
        case "money":
          return "string";
        case "bool":
          return "boolean";
        case "string":
        case "date":
        case "datetime":
        case "guid":
          return "string";
        // A `File` field rides the wire as the object-store REF the api client
        // already declares (`FileRef` = `{ url, key, contentType, size }`).
        // `unknown` here is what made `FileLink`'s `row.blob.url` a TS2571 —
        // the ONE frontend where that shows, since the others derive their
        // response types from the zod schema, which spells the ref out.
        // REQUEST-side stays `unknown`: the form's control is
        // `FormControl<FileRef | null>` and `getRawValue()` has to stay
        // assignable for a REQUIRED File field too.
        case "File":
          return precise ? "FileRef" : "unknown";
        default:
          return "unknown";
      }
    case "id":
      return "string";
    case "provenanced":
      // `{ value: number; lineage: ProvLineage | null }` (M-T6.12) — the wire
      // carrier, spelled inline (Angular's api module emits plain interfaces,
      // no shared generic).  The members come from the shared carrier shape, so
      // the key set matches every other target's by construction.
      return `{ ${provenancedEntries(wireTsType(info.carried!, precise), "ProvLineage | null")
        .map(([k, v]) => `${k}: ${v}`)
        .join("; ")} }`;
    default:
      if (precise && t.kind === "valueobject") return `${t.name}Response`;
      if (precise && t.kind === "enum") return t.name;
      // Containment parts peel to `entity { name }` — type them as the part's
      // own `<Part>Response` interface (emitted from `agg.parts`) so a detail
      // page that walks `order.lines[i].quantity` compiles.  Request-side
      // (`precise` off) stays `unknown`.
      if (precise && t.kind === "entity") return `${t.name}Response`;
      return "unknown";
  }
}

/** True iff a RESPONSE interface this module emits carries a `File` field —
 *  the aggregate's own wire shape, a containment part's, or a value object
 *  reached from either.  Gates the `FileRef` import, so an aggregate without a
 *  File field keeps its import block byte-identical.
 *
 *  Takes the three field sets the emitter actually writes rather than the
 *  aggregate, so the gate cannot drift from what it gates. */
function emitsFileRef(...fieldSets: ReadonlyArray<ReadonlyArray<{ type: TypeIR }>>): boolean {
  const isFile = (t: TypeIR): boolean => {
    const base = baseType(t);
    return base.kind === "primitive" && base.name === "File";
  };
  return fieldSets.some((fs) => fs.some((f) => isFile(f.type)));
}

/** Peel array/optional wrappers to the base type. */
function baseType(t: TypeIR): TypeIR {
  if (t.kind === "array") return baseType(t.element);
  if (t.kind === "optional") return baseType(t.inner);
  return t;
}

/** The type scope a response field set resolves in: the context's value
 *  objects and enums, then its siblings'. */
export type ResponseTypeScope = TypeScope<ContractEnum, ContractValueObject>;

/** A response record row: the `id`, or a field with its wire type. */
interface ResponseRow {
  readonly name: string;
  readonly isId: boolean;
  readonly type: TypeIR;
}

/** The rows of `entity`'s declared response record, as the wire serves them. */
function responseRows(responses: readonly ContractResponse[], entity: string): ResponseRow[] {
  const response = responses.find((r) => r.entity === entity);
  if (!response) {
    throw new Error(`internal: the contract carries no response record for '${entity}'`);
  }
  return response.fields.map((f) => {
    const type = responseWireType(f);
    return {
      name: f.name,
      isId: f.name === "id" && f.type.kind === "id",
      // An optional record field (a masked one among them) is `T | null`.
      type: f.optional && type.kind !== "optional" ? { kind: "optional", inner: type } : type,
    };
  });
}

/** A value object's wire fields: its declared fields, then its derived ones. */
function valueObjectWireFields(vo: ContractValueObject): { name: string; type: TypeIR }[] {
  return [...vo.fields, ...vo.derived];
}

/** The value objects + enums a response field set references, transitively
 *  (a VO field may reference another VO or an enum).  Their `<VO>Response` /
 *  `<Enum>` types must be emitted so the precise response interface resolves. */
export function collectResponseTypes(
  types: readonly TypeIR[],
  scope: ResponseTypeScope,
): { vos: ContractValueObject[]; enums: ContractEnum[] } {
  // POOL, not emission list: a `valueobject` declared in a SIBLING context and
  // referenced from this one is legal, and resolves through the pool.  `visit`
  // only walks what the wire shape reaches, so an unreferenced sibling VO
  // emits nothing.
  const voByName = new Map(valueObjectPool(scope).map((v) => [v.name, v] as const));
  const enumByName = new Map(enumPool(scope).map((e) => [e.name, e]));
  const vos = new Map<string, ContractValueObject>();
  const enums = new Map<string, ContractEnum>();
  const visit = (t: TypeIR): void => {
    const b = baseType(t);
    if (b.kind === "valueobject" && !vos.has(b.name)) {
      const vo = voByName.get(b.name);
      if (!vo) return;
      vos.set(b.name, vo);
      for (const f of valueObjectWireFields(vo)) visit(f.type);
    } else if (b.kind === "enum" && !enums.has(b.name)) {
      const e = enumByName.get(b.name);
      if (e) enums.set(b.name, e);
    }
  };
  for (const t of types) visit(t);
  return { vos: [...vos.values()], enums: [...enums.values()] };
}

/** The response-side types the aggregate module `api/<agg>.ts` EXPORTS: the
 *  `<Enum>` unions and `<Vo>Response` interfaces it declares ahead of its own
 *  response interface.  A VO / enum reached only through a containment part
 *  (e.g. `OrderLine.price: Money`) is collected too, by seeding with each
 *  part's own response fields.
 *
 *  Exported so a SIBLING module can ask which aggregate module — if any —
 *  already exports a type name it needs.  `workflows-module.ts` asks exactly
 *  that: an enum reachable only from a workflow's persisted state is exported
 *  by no aggregate module, and must be declared locally rather than imported
 *  from one that does not have it. */
export function exportedResponseTypes(
  contract: FrontendContract,
  aggregate: string,
  scope: ResponseTypeScope,
): { vos: ContractValueObject[]; enums: ContractEnum[] } {
  const parts = frontendAggregateOfContract(contract, aggregate)?.parts ?? [];
  const responses = contract.wire.responses;
  return collectResponseTypes(
    [aggregate, ...parts].flatMap((entity) =>
      responseRows(responses, entity)
        .filter((f) => !f.isId)
        .map((f) => f.type),
    ),
    scope,
  );
}

/** `export type <Enum> = "A" | "B";` — the response-side enum union. */
function emitEnumType(e: ContractEnum): string {
  return `export type ${e.name} = ${e.values.map((v) => JSON.stringify(v)).join(" | ")};`;
}

/** `export interface <VO>Response { … }` over the VO's canonical wire shape. */
export function emitVoResponseInterface(vo: ContractValueObject): string[] {
  return [
    `export interface ${vo.name}Response {`,
    ...valueObjectWireFields(vo).map((f) => `  ${f.name}: ${wireTsType(f.type, true)};`),
    "}",
    "",
  ];
}

/** The shared `ProvLineage` TS interface — the Angular analogue of the
 *  React/Vue/Svelte `provLineageSchema` (there is no shared zod lib on Angular,
 *  so the type is emitted inline into each api module that carries lineage).
 *  Mirrors the Hono `ProvenanceLineage` wire shape. */
const PROV_LINEAGE_INTERFACE: string[] = [
  "export interface ProvLineage {",
  "  snapshotId: string;",
  "  target: { type: string; field: string };",
  "  inputs: { path: string; value: unknown }[];",
  "  computedValue: unknown;",
  "}",
  "",
];

/** `export interface <Part>Response { … }` over a containment part's canonical
 *  wire shape (its `id` + declared fields + nested containments + derived) — the
 *  precise type an aggregate's `contains lines: OrderLine[]` field points at.
 *  Nested containments in the part peel to their own `<Part>Response` too, so
 *  the parts must be emitted children-first (`partsChildrenFirst`). */
function emitPartResponseInterface(part: string, responses: readonly ContractResponse[]): string[] {
  return [
    `export interface ${part}Response {`,
    ...responseRows(responses, part).map(
      (f) => `  ${f.name}: ${f.isId ? "string" : wireTsType(f.type, true)};`,
    ),
    "}",
    "",
  ];
}

/** The `<Op><Agg>Response` discriminated-union alias for a union-returning
 *  operation (async-actions-and-effects.md Stage 2) — the TS analogue of the
 *  React api-module's zod discriminated union.  Each variant is tagged on the
 *  wire `type` discriminator (the cross-backend P4 convention): a success
 *  entity/value-object intersects its response interface with the tag literal;
 *  an error payload becomes an object of its own fields plus the tag (never seen
 *  at 200 — it exists so the reified-error cast + arm binding typecheck). */
function unionResponseTypeName(opName: string, agg: { readonly name: string }): string {
  return `${upperFirst(opName)}${agg.name}Response`;
}

function emitAngularUnionResponseType(
  opName: string,
  agg: FrontendAggregate,
  variants: readonly TypeIR[],
): string[] {
  const name = unionResponseTypeName(opName, agg);
  const member = (v: TypeIR): string => {
    const lit = `type: ${JSON.stringify(variantTag(v))}`;
    if (v.kind === "entity") {
      const payload = agg.errorRecord(v.name);
      if (payload) {
        // Error variant — an object type of the payload's own fields plus the tag.
        const fields = payload.fields.map(
          (f) => `${f.name}${f.optional ? "?" : ""}: ${wireTsType(f.type)}`,
        );
        return `{ ${[lit, ...fields].join("; ")} }`;
      }
      // Success entity (typically the aggregate) — intersect its response type.
      return `(${v.name}Response & { ${lit} })`;
    }
    if (v.kind === "valueobject") return `(${v.name}Response & { ${lit} })`;
    if (v.kind === "none") return `{ ${lit} }`;
    // Scalar / id variant — the tagged `{ type, value }` carrier.
    return `{ ${lit}; value: ${wireTsType(v)} }`;
  };
  const memberLines = variants.map((v) => `  | ${member(v)}`);
  if (memberLines.length > 0) memberLines[memberLines.length - 1] += ";";
  return [`export type ${name} =`, ...memberLines, ""];
}

/** Entity-history entry interfaces (docs/audit.md) — the Angular twin of the
 *  zod DTOs the JS-family clients emit, derived from the SAME platform-neutral
 *  `auditEntryWireShape()` so the two cannot drift.  As there, `changes` is
 *  narrowed from the wire shape's `json[]` to `AuditFieldChange[]`: `TypeIR`
 *  has no nested-record leaf to say that, and `unknown[]` would make
 *  `__c.field` a template-type error in the `Timeline`. */
function emitAngularAuditEntryTypes(): string[] {
  return [
    `export interface ${AUDIT_FIELD_CHANGE_TYPE} {`,
    ...auditFieldChangeWireShape().map(
      (f) => `  ${f.name}${f.optional ? "?" : ""}: ${wireTsType(f.type, true)};`,
    ),
    "}",
    "",
    `export interface ${AUDIT_ENTRY_TYPE} {`,
    ...auditEntryWireShape().map((f) =>
      f.name === "changes"
        ? `  ${f.name}: ${AUDIT_FIELD_CHANGE_TYPE}[];`
        : `  ${f.name}${f.optional ? "?" : ""}: ${wireTsType(f.type, true)};`,
    ),
    "}",
    "",
  ];
}

/** Emit the `src/api/<agg>.ts` module for one aggregate. */
export function buildAngularApiModule(
  agg: FrontendAggregate,
  options: {
    /** The contract: its response records, operations and value objects. */
    readonly contract: FrontendContract;
    /** The type scope the aggregate's context resolves its response types in. */
    readonly scope: ResponseTypeScope;
    /** The aggregate's finds a client can call (`clientFinds`). */
    readonly finds: readonly ClientFind[];
    /** The aggregate serves its entity-history trail. */
    readonly history: boolean;
    /** The fields of its create request record. */
    readonly createFields: readonly { readonly name: string; readonly type: TypeIR }[];
  },
): string {
  const responses = options.contract.wire.responses;
  const contractOps: readonly ContractOperation[] = options.contract.wire.operations.filter(
    (o) => o.aggregate === agg.name,
  );
  const opOf = (name: string): ContractOperation | undefined =>
    contractOps.find((o) => o.kind === "operation" && o.opName === name);
  const sendsIfMatch = (name: string): boolean => opOf(name)?.ifMatch === true;
  const single = agg.name;
  const serviceName = `${single}Service`;
  const responseName = `${single}Response`;
  const createName = `Create${single}Request`;
  const tag = routeSegmentFor(single);
  const oneTag = snake(single);
  const allFn = hookFnName(single, "all");
  const allVar = `${lowerFirst(single)}All`;
  const byIdFn = `use${single}ById`;
  const createFn = `useCreate${single}`;
  const deleteFn = `useDelete${single}`;
  // The canonical destroy (declared `destroy { }` or via `crud`) drives the
  // `DELETE /<tag>/{id}` route + `useDelete<Agg>` factory the `DestroyForm`
  // renderer hoists.  Plain aggregates' modules stay delete-free.
  const hasDelete = contractOps.some((o) => o.kind === "destroy");

  // Paged-by-default findAll (M-T2.6): a paged `all` returns the `<Agg>Paged`
  // envelope and accepts a page/pageSize/sort/dir query getter.  A user-declared
  // non-paged `find all(): T[]` keeps the legacy no-arg array shape.
  const allFind = options.finds.find((f) => f.name === "all");
  const allPaged = allFind ? pagedReturn(allFind.returnType) : null;
  const pagedName = SCHEMA_NAMES.paged(agg.name);

  const fields = responseRows(responses, agg.name);
  const createFields = options.createFields;
  // Containment parts → a `<Part>Response` interface each, children-first so a
  // nested part is declared before the sibling that references it.  The
  // aggregate's `contains` fields (and any nested part field) are typed against
  // these precisely instead of `unknown[]`.
  const parts = agg.parts;
  // VO / enum types referenced by the response field set — emitted before the
  // response interface so its precise (non-`unknown`) field types resolve.  A
  // VO / enum reached only through a containment part (e.g. `OrderLine.price:
  // Money`) is collected too by seeding with each part's own response fields.
  const { vos: responseVos, enums: responseEnums } = exportedResponseTypes(
    options.contract,
    agg.name,
    options.scope,
  );

  // Public domain operations → a `POST /<tag>/:id/<op>` mutation each
  // (request type = op params, mirrors the React op-mutation shape).  The
  // op-form / Modal renderers hoist `use<Op><Agg>(id)` and submit its params.
  const ops = agg.operations;
  const opRequests = ops.flatMap((op) => {
    const served = opOf(op.name);
    const optional = new Set(served?.optionalParams ?? []);
    return [
      `export interface ${upperFirst(op.name)}${single}Request {`,
      // A masked merge-patch key may be left out (the stored value stays).
      ...(served?.params ?? [])
        .filter((p) => p.location === "body")
        .map((p) => `  ${p.name}${optional.has(p.name) ? "?" : ""}: ${wireTsType(p.type)};`),
      "}",
      "",
    ];
  });
  const opMethods = ops.flatMap((op) => {
    // A union-returning op (`operation foo(): X or Err`) serves the FULL tagged
    // union at 200 — the service method types the response as the discriminated
    // union so `mutateAsync` resolves the tagged variant; a plain op stays `void`.
    const respType = op.union ? unionResponseTypeName(op.name, agg) : "void";
    return [
      "",
      // F-023 — a guarded write takes the caller's `If-Match` precondition.  The
      // factory below reads the version out of the by-id query cache; the
      // service stays transport-only and just forwards the header.
      `  ${op.name}(id: string, input: ${upperFirst(op.name)}${single}Request${
        sendsIfMatch(op.name) ? ", headers?: Record<string, string>" : ""
      }) {`,
      // The REST path segment is the SNAKE-cased op name (`add_line`) — the
      // convention the Hono route emitter registers (`POST /{id}/add_line`) and
      // every other client posts to.  The TS method keeps its camelCase name.
      `    return this.http.post<${respType}>(\`\${API_BASE_URL}/${tag}/\${id}/${snake(op.name)}\`, input${
        // `headers ?? {}` rather than `{ headers }`: a `headers: undefined`
        // property makes HttpClient's overload set ambiguous, and an empty
        // record is byte-equivalent on the wire.
        sendsIfMatch(op.name) ? ", { headers: headers ?? {} })" : ")"
      };`,
      "  }",
      // The side-effect-free `GET /{id}/can_<op>` probe of a `when`-gated op.
      ...(op.gated
        ? [
            "",
            `  can${upperFirst(op.name)}(id: string) {`,
            `    return this.http.get<{ allowed: boolean }>(\`\${API_BASE_URL}/${tag}/\${id}/can_${op.segment}\`);`,
            "  }",
          ]
        : []),
    ];
  });
  // `useCan<Op><Agg>(id)` — the `can_<op>` probe of a `when`-gated op, which
  // disables the op's trigger while it answers `allowed: false`.  Keyed under
  // the record (`[oneTag, id, …]`), so the op mutation's record invalidation
  // re-queries it.  `id` is a getter: the trigger's record is usually an async
  // QueryView read that resolves after field initialisers run.
  const canProbeFactory = (op: (typeof ops)[number]): string[] =>
    op.gated
      ? [
          `/** \`can_${op.name}\` probe (TanStack \`injectQuery\`) for the \`when\` gate. */`,
          `export function useCan${upperFirst(op.name)}${single}(id: () => string) {`,
          `  const service = inject(${serviceName});`,
          `  return injectQuery(() => ({`,
          `    queryKey: ["${oneTag}", id(), "can", "${op.name}"] as const,`,
          `    queryFn: () => firstValueFrom(service.can${upperFirst(op.name)}(id())),`,
          `    enabled: !!id(),`,
          `  }));`,
          "}",
          "",
        ]
      : [];
  const opFactories = ops.flatMap((op) => {
    const reqType = `${upperFirst(op.name)}${single}Request`;
    if (op.union) {
      // Union-returning op (async-actions-and-effects.md Stage 2): bind the record
      // `id` at hook time (mirroring the React op-mutation shape the awaiting
      // action's variant-match envelope expects) so `mutateAsync(input)` resolves
      // the parsed tagged union.  The client never receives the error variant at
      // 200 — it's intercepted into a non-2xx ProblemDetails and reified from the
      // thrown `ApiError` at the call site — but the type carries every arm so the
      // action's `switch (result.type)` narrows.
      return [
        `/** \`${op.name}\` union-returning operation mutation (TanStack \`injectMutation\`).`,
        " *  `mutateAsync(input)` POSTs the payload and resolves with the tagged",
        " *  success variant; on success it invalidates the affected record + the",
        " *  collection so the cached reads refetch. */",
        `export function use${upperFirst(op.name)}${single}(id: string) {`,
        `  const service = inject(${serviceName});`,
        "  const queryClient = inject(QueryClient);",
        "  return injectMutation(() => ({",
        ...(sendsIfMatch(op.name)
          ? [
              `    mutationFn: (input: ${reqType}) =>`,
              `      firstValueFrom(`,
              `        service.${op.name}(id, input, ifMatch(queryClient.getQueryData<${responseName}>(["${oneTag}", id])?.${ROW_VERSION_FIELD})),`,
              `      ),`,
            ]
          : [
              `    mutationFn: (input: ${reqType}) => firstValueFrom(service.${op.name}(id, input)),`,
            ]),
        "    onSuccess: () =>",
        `      queryClient`,
        `        .invalidateQueries({ queryKey: ["${oneTag}", id] })`,
        `        .then(() => queryClient.invalidateQueries({ queryKey: ["${tag}"] })),`,
        "  }));",
        "}",
        "",
        ...canProbeFactory(op),
      ];
    }
    return [
      `/** \`${op.name}\` operation mutation (TanStack \`injectMutation\`).  Call`,
      " *  `mutateAsync({ id, input })` — the variables carry the record id, so an",
      " *  async QueryView record (resolved after field initialisers run) still",
      " *  targets the right row.  On success it invalidates exactly the affected",
      " *  record + the collection, so the cached reads refetch. */",
      `export function use${upperFirst(op.name)}${single}() {`,
      `  const service = inject(${serviceName});`,
      "  const queryClient = inject(QueryClient);",
      "  return injectMutation(() => ({",
      `    mutationFn: (vars: { id: string; input: ${reqType} }) =>`,
      ...(sendsIfMatch(op.name)
        ? [
            `      firstValueFrom(`,
            `        service.${op.name}(vars.id, vars.input, ifMatch(queryClient.getQueryData<${responseName}>(["${oneTag}", vars.id])?.${ROW_VERSION_FIELD})),`,
            `      ),`,
          ]
        : [`      firstValueFrom(service.${op.name}(vars.id, vars.input)),`]),
      "    onSuccess: (_data, vars) =>",
      `      queryClient`,
      `        .invalidateQueries({ queryKey: ["${oneTag}", vars.id] })`,
      `        .then(() => queryClient.invalidateQueries({ queryKey: ["${tag}"] })),`,
      "  }));",
      "}",
      "",
      ...canProbeFactory(op),
    ];
  });
  // Union-returning-operation response TYPES (emitted before the service so the
  // service method + factory can reference them).
  const opUnionTypes = ops.flatMap((op) =>
    op.union ? emitAngularUnionResponseType(op.name, agg, op.union) : [],
  );

  // Parameterised finds → a `GET /<tag>/<find>?<params>` service method each +
  // an `injectQuery` factory keyed on the rendered param values.  The find's
  // return type decides the response TS type: an array find returns
  // `<Agg>Response[]`, an optional/single find `<Agg>Response | null`.  (Paged /
  // discriminated-union returns fall back to the list shape — the precise
  // envelope typing is a later slice; the read path only needs the row shape.)
  const finds = options.finds.filter((f) => f.name !== "all");
  const findReturnTs = (f: ClientFind): string =>
    pagedReturn(f.returnType)
      ? pagedName
      : f.returnType.kind === "array"
        ? `${responseName}[]`
        : f.returnType.kind === "optional"
          ? `${responseName} | null`
          : responseName;
  // The find query type — the shared walker (`adjustFindHookArgs`) renders a
  // find's args into a single `{ <param>: <value>, … }` object, so the Angular
  // factory takes one `<Find><Agg>Query` object (matching that call shape) and
  // the service method spreads it into the query string.
  const findQueryType = (f: ClientFind): string => `${upperFirst(f.name)}${single}Query`;
  const findQueryInterfaces = finds.flatMap((f) => [
    `export interface ${findQueryType(f)} {`,
    ...f.params.map((p) => `  ${p.name}: ${wireTsType(p.type)};`),
    // A paged find's page controls ride the same query bag the walker builds
    // (`adjustFindHookArgs`); they default server-side, so each is optional.
    ...(pagedReturn(f.returnType)
      ? ["  page?: number;", "  pageSize?: number;", "  sort?: string;", "  dir?: string;"]
      : []),
    "}",
    "",
  ]);
  const findMethods = finds.flatMap((f) => {
    const path = f.path;
    if (path === undefined) return [];
    return [
      "",
      `  ${f.name}(query: ${findQueryType(f)}) {`,
      "    const search = new URLSearchParams(",
      "      Object.entries(query).map(([k, v]) => [k, String(v)]),",
      "    ).toString();",
      `    return this.http.get<${findReturnTs(f)}>(\`\${API_BASE_URL}${path}\${search ? "?" + search : ""}\`);`,
      "  }",
    ];
  });
  const findFactories = finds.flatMap((f) => {
    const fn = `use${upperFirst(f.name)}${single}`;
    return [
      `/** \`${f.name}\` parameterised find (TanStack \`injectQuery\`) — hoisted as a`,
      " *  component field; the field initializer is the injection context.  Takes",
      " *  a REACTIVE getter (not a snapshot): the `injectQuery(() => …)` options",
      " *  callback re-reads `query()` so a page-state-bound filter live-refetches",
      " *  (the query key + fetch track the getter).  Keyed on the resolved query as",
      " *  the shared cache's `[tag, find, name, query]` entry. */",
      // A zero-parameter find's query interface is EMPTY and the walker's call
      // site passes nothing (`useOpenIssuesIssue()`) — an "Expected 1
      // arguments, but got 0" under `ng build`.  Default the reactive getter
      // so the zero-arg call site type-checks; the interface only ever carries
      // the find's own params, so `{}` satisfies it exactly.
      `export function ${fn}(query: () => ${findQueryType(f)}${f.params.length === 0 ? " = () => ({})" : ""}) {`,
      `  const service = inject(${serviceName});`,
      "  return injectQuery(() => ({",
      `    queryKey: ["${tag}", "find", "${snake(f.name)}", query()] as const,`,
      `    queryFn: () => firstValueFrom(service.${f.name}(query())),`,
      "  }));",
      "}",
      "",
    ];
  });

  // The derived per-entity audit trail (`GET /<tag>/{id}/history`).  Gated on
  // `repo.historyFind`, which sits BESIDE `finds` (see
  // `RepositoryIR.historyFind`) — the `paramFinds(repo)` loop above cannot see
  // it, and its route is path-nested over a different table, so it gets its own
  // service method + factory rather than a `finds` arm.
  const historyFind = options.history;
  const historyFn = historyHookName(single);
  const historyMethod = historyFind
    ? [
        "",
        `  history(id: string) {`,
        `    return this.http.get<${AUDIT_ENTRY_TYPE}[]>(\`\${API_BASE_URL}/${tag}/\${id}/history\`);`,
        "  }",
      ]
    : [];
  const historyFactory = historyFind
    ? [
        "/** Entity-history query (TanStack `injectQuery`) — the audit trail the",
        " *  `Timeline` primitive renders.  `enabled: !!id` keeps it idle until the",
        " *  route param resolves, exactly like `findById`. */",
        `export function ${historyFn}(id: string | undefined) {`,
        `  const service = inject(${serviceName});`,
        `  return injectQuery(() => ({`,
        `    queryKey: ["${oneTag}", id, "history"] as const,`,
        `    queryFn: () => firstValueFrom(service.history(id as string)),`,
        `    enabled: !!id,`,
        `  }));`,
        "}",
        "",
      ]
    : [];

  return lines(
    "// Auto-generated.  Do not edit by hand.",
    'import { HttpClient } from "@angular/common/http";',
    'import { Injectable, inject } from "@angular/core";',
    'import { QueryClient, injectMutation, injectQuery } from "@tanstack/angular-query-experimental";',
    'import { firstValueFrom } from "rxjs";',
    'import { API_BASE_URL } from "./config";',
    // `ifMatch` — the shared entity-tag builder in the emitted api client, used
    // only when an operation sends the optimistic-concurrency precondition.
    ...(ops.some((o) => sendsIfMatch(o.name)) ? ['import { ifMatch } from "./client";'] : []),
    // The `File` field's response type — imported only when one is emitted, so
    // an aggregate without a File field keeps its import block byte-identical.
    ...(emitsFileRef(
      fields,
      ...responseVos.map(valueObjectWireFields),
      ...parts.map((p) => responseRows(responses, p)),
    )
      ? ['import type { FileRef } from "./client";']
      : []),
    "",
    // Response-side value objects + enums, typed by name (nested interfaces /
    // enum unions) so a detail-page dereference compiles.
    ...responseEnums.map(emitEnumType).flatMap((l) => [l, ""]),
    // Provenance lineage carrier — emitted before the response interfaces that
    // reference it, when this aggregate (or a part) has a `provenanced` field.
    ...(agg.carriesProvenance ? PROV_LINEAGE_INTERFACE : []),
    ...responseVos.flatMap(emitVoResponseInterface),
    // Containment-part response interfaces (children-first) — the precise types
    // the aggregate's `contains` fields point at.
    ...parts.flatMap((p) => emitPartResponseInterface(p, responses)),
    `export interface ${responseName} {`,
    ...fields.map((f) => `  ${f.name}: ${f.isId ? "string" : wireTsType(f.type, true)};`),
    "}",
    "",
    // Client-suppliable create payload (server-controlled fields dropped).
    `export interface ${createName} {`,
    ...createFields.map((f) => `  ${f.name}: ${wireTsType(f.type)};`),
    "}",
    "",
    ...opRequests,
    ...opUnionTypes,
    ...(historyFind ? emitAngularAuditEntryTypes() : []),
    ...findQueryInterfaces,
    // Paged-by-default findAll envelope + query input (M-T2.6).
    ...(allPaged || finds.some((f) => pagedReturn(f.returnType))
      ? [
          `export interface ${pagedName} {`,
          `  items: ${responseName}[];`,
          "  page: number;",
          "  pageSize: number;",
          "  total: number;",
          "  totalPages: number;",
          "}",
          "",
        ]
      : []),
    ...(allPaged
      ? [
          "export interface ListQuery {",
          "  page?: number;",
          "  pageSize?: number;",
          "  sort?: string;",
          "  dir?: string;",
          "}",
          "",
        ]
      : []),
    `@Injectable({ providedIn: "root" })`,
    `export class ${serviceName} {`,
    "  private readonly http = inject(HttpClient);",
    "",
    ...(allPaged
      ? [
          `  findAll(query: ListQuery = {}) {`,
          `    const params = { page: ${PAGED_DEFAULT_PAGE}, pageSize: ${PAGED_DEFAULT_PAGE_SIZE}, sort: "id", dir: "asc", ...query };`,
          "    const search = new URLSearchParams(",
          "      Object.entries(params).map(([k, v]) => [k, String(v)]),",
          "    ).toString();",
          `    return this.http.get<${pagedName}>(\`\${API_BASE_URL}/${tag}\${search ? "?" + search : ""}\`);`,
          "  }",
        ]
      : [
          `  findAll() {`,
          `    return this.http.get<${responseName}[]>(\`\${API_BASE_URL}/${tag}\`);`,
          "  }",
        ]),
    "",
    `  findById(id: string) {`,
    `    return this.http.get<${responseName}>(\`\${API_BASE_URL}/${tag}/\${id}\`);`,
    "  }",
    "",
    `  create(input: ${createName}) {`,
    `    return this.http.post<{ id: string }>(\`\${API_BASE_URL}/${tag}\`, input);`,
    "  }",
    ...(hasDelete
      ? [
          "",
          `  delete(id: string) {`,
          `    return this.http.delete<void>(\`\${API_BASE_URL}/${tag}/\${id}\`);`,
          "  }",
        ]
      : []),
    ...opMethods,
    ...findMethods,
    ...historyMethod,
    "}",
    "",
    "/** `findAll` query (TanStack `injectQuery`) — hoisted as a component field;",
    " *  the injection context is the field initializer.  The shared query cache,",
    " *  keyed by the collection tag, dedupes concurrent reads and is invalidated",
    " *  by the matching mutations.  `data` (a `T[] | undefined` signal — defaulted",
    " *  to `[]` at the read site) / `isLoading` / `isError` are read via `()`. */",
    ...(allPaged
      ? [
          `export function ${allFn}(query: () => ListQuery = () => ({})) {`,
          `  const service = inject(${serviceName});`,
          `  return injectQuery(() => ({`,
          `    queryKey: ["${tag}", "list", query()] as const,`,
          `    queryFn: () => firstValueFrom(service.findAll(query())),`,
          `  }));`,
          "}",
        ]
      : [
          `export function ${allFn}() {`,
          `  const service = inject(${serviceName});`,
          `  return injectQuery(() => ({`,
          `    queryKey: ["${tag}"] as const,`,
          `    queryFn: () => firstValueFrom(service.findAll()),`,
          `  }));`,
          "}",
        ]),
    "",
    "/** Every row of the collection, for a form's reference picker — a paged read",
    " *  is walked page by page at the largest page size the list route accepts,",
    " *  so a picker offers row 21 and row 2,001 alike.  `data` is the bare array. */",
    `export function use${single}Options() {`,
    `  const service = inject(${serviceName});`,
    `  return injectQuery(() => ({`,
    `    queryKey: ["${tag}", "options"] as const,`,
    ...(allPaged
      ? [
          `    queryFn: async () => {`,
          `      const rows: ${responseName}[] = [];`,
          `      for (let page = 1; ; page++) {`,
          `        const batch = await firstValueFrom(service.findAll({ page, pageSize: ${PAGED_MAX_PAGE_SIZE} }));`,
          `        rows.push(...batch.items);`,
          `        if (page >= batch.totalPages) return rows;`,
          `      }`,
          `    },`,
        ]
      : [`    queryFn: () => firstValueFrom(service.findAll()),`]),
    `  }));`,
    "}",
    "",
    "/** `findById` query — the single-record sibling.  `enabled: !!id` keeps the",
    " *  query idle (no request) when the route param is absent; the record is",
    " *  cached under `[tag, id]`, so an op-mutation can later invalidate exactly",
    " *  this row.  `data` is `T | undefined` until it resolves. */",
    `export function ${byIdFn}(id: string | undefined) {`,
    `  const service = inject(${serviceName});`,
    `  return injectQuery(() => ({`,
    `    queryKey: ["${oneTag}", id] as const,`,
    `    queryFn: () => firstValueFrom(service.findById(id as string)),`,
    `    enabled: !!id,`,
    `  }));`,
    "}",
    "",
    "/** Create mutation (TanStack `injectMutation`) — hoisted as a component",
    " *  field; `mutateAsync(input)` POSTs the form payload and resolves with the",
    " *  new id.  On success it invalidates the collection query so the list",
    " *  refetches.  `isPending` is a signal the form template reads via `()`. */",
    `export function ${createFn}() {`,
    `  const service = inject(${serviceName});`,
    "  const queryClient = inject(QueryClient);",
    "  return injectMutation(() => ({",
    `    mutationFn: (input: ${createName}) => firstValueFrom(service.create(input)),`,
    `    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["${tag}"] }),`,
    "  }));",
    "}",
    "",
    // Delete mutation (canonical destroy) — `mutateAsync(id)` DELETEs the record
    // and invalidates the collection so the list refetches.  `isPending` is a
    // signal the confirm-delete button reads via `()`.
    ...(hasDelete
      ? [
          `export function ${deleteFn}() {`,
          `  const service = inject(${serviceName});`,
          "  const queryClient = inject(QueryClient);",
          "  return injectMutation(() => ({",
          `    mutationFn: (id: string) => firstValueFrom(service.delete(id)),`,
          `    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["${tag}"] }),`,
          "  }));",
          "}",
          "",
        ]
      : []),
    ...opFactories,
    ...findFactories,
    ...historyFactory,
    // Reference the var names the page-shell will hoist so the naming stays
    // discoverable next to the factories.
    `// hoisted as: readonly ${allVar} = ${allFn}();`,
    `// hoisted as: readonly ${lowerFirst(single)}Create = ${createFn}();`,
    "",
  );
}
