import { createInputFields, isRequiredCreateInput } from "../../../ir/enrich/wire-projection.js";
import { createRequestRequiredNames } from "../../../ir/plan/create-request-required.js";
import { answersIdOf, observableWorkflows } from "../../../ir/plan/index.js";
import { provenancedCarrier } from "../../../ir/stdlib/generics.js";
import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  EnrichedEntityPartIR,
  FieldIR,
  ParamIR,
  PayloadIR,
  TypeIR,
  WireField,
} from "../../../ir/types/loom-ir.js";
import { emitsRestCreate } from "../../../ir/util/canonical-lifecycle.js";
import { operationNameOf } from "../../../ir/util/declared-request.js";
import { declaredResponseFor } from "../../../ir/util/declared-response.js";
import { fieldMask, wireMask } from "../../../ir/util/mask-of.js";
import { type MergePatchField, mergePatchFields } from "../../../ir/util/merge-patch.js";
import { isPermissionQueryOp } from "../../../ir/util/op-gates.js";
import { valueObjectFieldLookup } from "../../../ir/util/reachable-types.js";
import { responseMaskPlan, responseWireFor } from "../../../ir/util/response-wire.js";
import { lines } from "../../../util/code-builder.js";
import { upperFirst } from "../../../util/naming.js";
import { javaProjectRef, javaRef } from "../../_imports/java.js";
import { CLOSE, OPEN } from "../../_imports/symbol.js";
import type { RequestComponentOwner } from "../../_openapi/request-component-names.js";
import { wireSurfaceTypes } from "../../_payload/union-wire.js";
import { SCHEMA_NAMES } from "../../_symbols/plan.js";
import { jid, jsonProp } from "../java-ident.js";
import { J } from "../java-symbols.js";
import { authPkg, kernelPkg, projectTypesImport, webPkg } from "../layout.js";
import { renderJavaExpr } from "../render-expr.js";
import { javaRecordSchemaAnnotation, requiredParams, requiredWireFields } from "./openapi-docs.js";
import { JAVA_PROVENANCED_RECORD, javaProvSibling } from "./provenance.js";
import {
  bearsNestedRecord,
  domainToWire,
  JAVA_PRIMITIVES,
  javaIdValueType,
  referencedValueObjects,
  type WireDir,
  wireJavaType,
} from "./wire.js";

/** Whether a rendered member type spells the shared `FileRef` record bare.  A
 *  project reference (an enum or value object the model named `FileRef`) is a
 *  marker the finalizer resolves to its own package, so it does not count. */
function spellsFileRef(type: string): boolean {
  return /\bFileRef\b/.test(type.replace(MARKER_RE, ""));
}

const MARKER_RE = new RegExp(`${OPEN}[^${CLOSE}]*${CLOSE}`, "g");

// ---------------------------------------------------------------------------
// Request / response DTO records.  One record per file (Java's rule);
// component order is wireShape order, so the JSON property order matches
// every other backend by construction.  Response records carry a static
// `from(<domain>)` mapper; request mapping to domain values lives in the
// service (it needs the VO constructors).
// ---------------------------------------------------------------------------

export interface DtoFile {
  name: string;
  category: "request-dto" | "response-dto";
  content: string;
}

const SCHEMA = javaRef("io.swagger.v3.oas.annotations.media", "Schema");
const VALID = javaRef("jakarta.validation", "Valid");
const NOT_NULL = javaRef("jakarta.validation.constraints", "NotNull");
const noNulChar = (basePkg: string): string => javaRef(webPkg(basePkg), "NoNulChar");

function isOptionalType(t: TypeIR): boolean {
  return t.kind === "optional";
}

/** Normalise the optional flag into the type so wire helpers see one
 *  canonical shape. */
function eff(t: TypeIR, optional: boolean): TypeIR {
  return optional && t.kind !== "optional" ? { kind: "optional", inner: t } : t;
}

function recordFile(
  pkg: string,
  basePkg: string,
  name: string,
  components: string[],
  body: string[],
  imports: Set<string>,
  entityImport?: string,
  /** The PUBLISHED OpenAPI schema name, when it differs from the record's own
   *  class name (F-026).  springdoc names a schema after the short class name,
   *  so two request records in different packages that share a short name
   *  collapse onto one component -- the same collision .NET already qualifies
   *  via `CustomSchemaIds`.  Renaming the CLASS is not an option here: it is
   *  part of the generated code's own API (a controller signature, a service
   *  parameter), so only the published name diverges, via `@Schema(name = ...)`.
   *  Omitted (or equal to `name`) emits nothing, so every non-colliding record
   *  stays byte-identical. */
  schemaName?: string,
  /** The fields the published schema marks required — the set every backend
   *  derives from the IR (openapi-docs.ts); springdoc on its own marks only
   *  `@NotNull` members. */
  required?: readonly string[],
): string {
  // A `File` component is the shared `FileRef` record in domain.common (M-T1.2)
  // — imported precisely (not wildcarded) so a File-free DTO stays byte-identical.
  const usesFileRef = components.some(spellsFileRef);
  const publishAs = schemaName && schemaName !== name ? schemaName : undefined;
  return lines(
    `package ${pkg};`,
    ``,
    ...[...imports].sort().map((i) => `import ${i};`),
    imports.size > 0 ? `` : null,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    usesFileRef ? `import ${kernelPkg(basePkg)}.FileRef;` : null,
    entityImport ? entityImport : null,
    ``,
    javaRecordSchemaAnnotation({ name: publishAs, required }),
    `public record ${name}(${components.join(", ")}) {`,
    ...body,
    `}`,
    ``,
  );
}

/** All DTO files for one aggregate: nested VO request/response records,
 *  the create request, per-op requests, part responses, the aggregate
 *  response, and the `{ id }` create response. */
export function renderDtoFiles(
  agg: EnrichedAggregateIR,
  voLookup: ReadonlyMap<string, readonly FieldIR[]>,
  /** The packages of the request records and of the response records. */
  pkgs: { request: string; response: string },
  basePkg: string,
  entityPkg: string,
  /** Event-sourced create-input override: the `create` action's params
   *  (the command shape) replace the field-derived create inputs. */
  esCreateParams?: readonly ParamIR[],
  /** M-T5.10: the context's declared payload records.  When a
   *  `response <Agg>Response` is present it drives the aggregate response DTO
   *  (read-path replacement for the `wireShape` derivation). */
  payloads: readonly PayloadIR[] = [],
  /** M-T2.6 / F2-W-07: SOME route on this aggregate returns the paged wire —
   *  the implicit findAll (plain relational), or an author-declared
   *  `find … : T paged`.  Emit a concrete `<Agg>Paged` envelope record the
   *  controller returns, so springdoc names + shapes the OpenAPI schema
   *  `<Agg>Paged` (matching every backend).  Named for the auto-all case it was
   *  introduced for; a DECLARED paged find needs the identical record, and
   *  before F2-W-07 it got the raw generic instead (springdoc named that
   *  component `Paged<Agg>Response` — a name no sibling backend publishes). */
  pagedAutoAll = false,
  /** Deployable-wide request-component name lookup (F-026).  Resolved once by
   *  `emitProjectFromContexts` -- springdoc's schema namespace is the whole
   *  document, so the collision set has to be decided across every hosted
   *  context, not per aggregate. */
  reqNameFor: (owner: RequestComponentOwner) => string = (o) =>
    o.kind === "create"
      ? `Create${o.aggregate}Request`
      : o.kind === "operation"
        ? `${upperFirst(o.operation)}${o.aggregate}Request`
        : `${upperFirst(o.workflow)}Request`,
  /** The aggregate's bounded context — resolves the value objects named only
   *  inside an `or`-union operation return's variants. */
  ctx?: EnrichedBoundedContextIR,
): DtoFile[] {
  const out: DtoFile[] = [];
  const entityImport = entityPkg !== pkgs.response ? `import ${entityPkg}.${agg.name};` : undefined;
  const partImport = (partName: string): string | undefined =>
    entityPkg !== pkgs.response ? `import ${entityPkg}.${partName};` : undefined;

  // --- nested value-object records ------------------------------------------
  const voNames = new Set<string>();
  referencedValueObjects(
    createInputFields(agg).map((f) => f.type),
    voNames,
  );
  for (const op of agg.operations) {
    referencedValueObjects(
      op.params.map((p) => p.type),
      voNames,
    );
    // A value object named only inside a union return's variant still needs
    // its `<Vo>Response` for the controller's variant mapping.
    if (ctx) referencedValueObjects([...wireSurfaceTypes(op.returnType, ctx)], voNames);
  }
  referencedValueObjects(
    responseWireFor(payloads, agg).map((w) => w.type),
    voNames,
  );
  for (const part of agg.parts) {
    referencedValueObjects(
      responseWireFor(payloads, part).map((w) => w.type),
      voNames,
    );
  }
  // Close over nested VOs (a VO field may itself be a VO).
  const queue = [...voNames];
  while (queue.length > 0) {
    const vo = queue.pop()!;
    const before = voNames.size;
    referencedValueObjects(
      (voLookup.get(vo) ?? []).map((f) => f.type),
      voNames,
    );
    if (voNames.size > before) {
      for (const v of voNames) if (!queue.includes(v)) queue.push(v);
    }
  }
  for (const vo of [...voNames].sort()) {
    const fields = voLookup.get(vo) ?? [];
    out.push(voRecord(vo, fields, "Request", pkgs.request, basePkg));
    out.push(voRecord(vo, fields, "Response", pkgs.response, basePkg));
  }

  // --- create request (aggregates exposing a REST create; event-sourced ones
  // via their `create` action's params) -------------------------
  const createInputs = createInputFields(agg);
  if (emitsRestCreate(agg)) {
    const imports = new Set<string>();
    const components = (
      esCreateParams ??
      // Every OMITTABLE create input must be boxed, so an absent key
      // deserializes to null instead of 400ing, and the service materializes
      // the value (RS-6 / RST-10, parity with node/python).
      //
      // Driven by `isRequiredCreateInput` — the canonical rule — rather than
      // re-derived.  The re-derived form here was `f.optional || f.default !=
      // null`, which misses the third omittable arm: a BARE `bool`, whose
      // implicit `false` is a language-defined default with no `= expr` to
      // test for.  That left `boolean flag` primitive while this backend's own
      // `RequiredSet` listed the create request as requiring only `name`, so
      // Java advertised the field as omittable and then rejected the omission
      // — Jackson 3 (Spring Boot 4) enables FAIL_ON_NULL_FOR_PRIMITIVES, so a
      // missing primitive is a hard HttpMessageNotReadableException → 400
      // "Malformed request body", not the silent `false` Jackson 2 supplied.
      createInputs.map((f) => ({
        name: f.name,
        type: eff(f.type, !isRequiredCreateInput(f)),
      }))
    ).map((f) => {
      // F23 — a REQUIRED create input that arrives as JSON `null` used to bind
      // null and reach the domain, which dereferenced it: `Cannot invoke
      // "String.codePoints()" because "sku" is null` → NullPointerException →
      // 500, for a body the contract already forbids. Operation requests have
      // carried `@NotNull` since RS-26; the create request never did, and it is
      // the same absence, one slot over. `@Valid` is already on the
      // controller's `@RequestBody`, so this lands in the advice's
      // `onValidation` arm: 422 with `pointer: /sku`, exactly what .NET's
      // `[Required]` answers.
      //
      // `@Valid` on a nested record makes the walk DESCEND — without it
      // `{"price":{"amount":null}}` passes the outer check and NPEs inside the
      // value object instead.
      const javaType = wireJavaType(f.type, "Request");
      const nested = bearsNestedRecord(f.type);
      // A required input whose wire form is a Java PRIMITIVE gets no `@NotNull`:
      // a primitive can never be null, so the annotation is inert, and the
      // absence it would describe is already answered — Jackson 3 (Spring Boot
      // 4) enables FAIL_ON_NULL_FOR_PRIMITIVES, so a missing `int qty` is a
      // hard HttpMessageNotReadableException. The create request deliberately
      // leaves required inputs unboxed (unlike an operation body, RS-26), so
      // this is where that decision shows up.
      const guardable = !isOptionalType(f.type) && !JAVA_PRIMITIVES.has(javaType);
      // The NUL guard rides every wire string, required or not: null passes it,
      // so an optional component is not made required by carrying it (F20).
      const noNul = bearsWireString(f.type);
      const marks = `${guardable ? `@${NOT_NULL} ` : ""}${nested ? `@${VALID} ` : ""}`;
      return `${jsonProp(f.name, imports)}${marks}${noNul ? nulGuarded(javaType, basePkg) : javaType} ${jid(f.name)}`;
    });
    out.push({
      name: `Create${agg.name}Request.java`,
      category: "request-dto",
      content: recordFile(
        pkgs.request,
        basePkg,
        `Create${agg.name}Request`,
        components,
        [],
        imports,
        undefined,
        reqNameFor({ kind: "create", aggregate: agg.name }),
        createRequestRequiredNames(payloads, agg),
      ),
    });
  }

  // --- per-operation requests (ops with params only) ----------------------------
  for (const op of agg.operations) {
    if (op.params.length === 0) continue;
    const patch = mergePatchFields(op);
    if (patch) {
      const name = `${operationNameOf(payloads, agg, op.name)}Request`;
      out.push({
        name: `${name}.java`,
        category: "request-dto",
        content: mergePatchRequestFile(
          pkgs.request,
          basePkg,
          name,
          patch,
          reqNameFor({ kind: "operation", aggregate: agg.name, operation: op.name }),
        ),
      });
      continue;
    }
    const imports = new Set<string>();
    const components = op.params.map((p) => {
      if (isOptionalType(p.type))
        return `${jsonProp(p.name, imports)}${wireJavaType(p.type, "Request")} ${jid(p.name)}`;
      // RS-26: an omitted operation param must be REJECTED, not silently
      // zero-valued.  A primitive component cannot express absence — Jackson
      // deserializes a missing `boolean active` to `false` and a missing
      // `int qty` to `0`, so a PUT that left out a field quietly overwrote
      // stored state, while this backend's own RequiredSet claimed the field
      // was required.  Boxing gives us a null to detect and `@NotNull` turns
      // it into the 400 the contract promises (`@Valid` is already on the
      // controller's @RequestBody).
      const boxed = eff(p.type, true);
      // …and `@Valid` where the component is itself a record, so a null INSIDE
      // a value object is caught too rather than NPE-ing in the mapper.
      const nested = bearsNestedRecord(p.type);
      const noNul = bearsWireString(p.type);
      const boxedType = wireJavaType(boxed, "Request");
      return `${jsonProp(p.name, imports)}@${NOT_NULL} ${nested ? `@${VALID} ` : ""}${noNul ? nulGuarded(boxedType, basePkg) : boxedType} ${jid(p.name)}`;
    });
    out.push({
      name: `${operationNameOf(payloads, agg, op.name)}Request.java`,
      category: "request-dto",
      content: recordFile(
        pkgs.request,
        basePkg,
        `${operationNameOf(payloads, agg, op.name)}Request`,
        components,
        [],
        imports,
        undefined,
        reqNameFor({ kind: "operation", aggregate: agg.name, operation: op.name }),
        requiredParams(op.params),
      ),
    });
  }

  // --- part responses ------------------------------------------------------------
  for (const part of agg.parts) {
    out.push(
      wireRecord(
        part,
        `${part.name}Response`,
        pkgs.response,
        basePkg,
        partImport(part.name),
        undefined,
        agg.parts,
        payloads,
      ),
    );
  }

  // --- aggregate response ----------------------------------------------------------
  const declaredRootResponse = declaredResponseFor(payloads, agg);
  out.push(
    wireRecord(
      agg,
      `${agg.name}Response`,
      pkgs.response,
      basePkg,
      entityImport,
      declaredRootResponse ? { payload: declaredRootResponse, payloads } : undefined,
      agg.parts,
      payloads,
    ),
  );

  // --- paged envelope (`<Agg>Paged`) ------------------------------------------------
  // A concrete record (not the generic `Paged<T>`) so springdoc names the
  // OpenAPI component `<Agg>Paged` and marks its record components required —
  // matching the Hono/.NET/Phoenix/Python paged schema exactly.
  if (pagedAutoAll) {
    out.push({
      name: `${SCHEMA_NAMES.paged(agg.name)}.java`,
      category: "response-dto",
      content: recordFile(
        pkgs.response,
        basePkg,
        SCHEMA_NAMES.paged(agg.name),
        [
          `${J.List}<${agg.name}Response> items`,
          "int page",
          "int pageSize",
          "int total",
          "int totalPages",
        ],
        [],
        new Set<string>(),
        undefined,
        undefined,
        ["items", "page", "pageSize", "total", "totalPages"],
      ),
    });
  }

  // --- create response (`{ id }`) ---------------------------------------------------
  if (emitsRestCreate(agg) || (ctx && answersIdOf(ctx, agg.name))) {
    const idJava = javaIdValueType();
    const imports = new Set<string>();
    out.push({
      name: `Create${agg.name}Response.java`,
      category: "response-dto",
      content: recordFile(
        pkgs.response,
        basePkg,
        `Create${agg.name}Response`,
        [`${idJava} id`],
        [],
        imports,
        undefined,
        undefined,
        ["id"],
      ),
    });
  }

  // --- can response (`{ allowed }`) -------------------------------------------------
  // The side-effect-free `can_<op>` permission query of an operation
  // (criterion.md, use site 2) returns this shape.  One per aggregate, emitted
  // when the aggregate serves any permission query.
  if (agg.operations.some(isPermissionQueryOp)) {
    out.push({
      name: "CanResponse.java",
      category: "response-dto",
      content: recordFile(
        pkgs.response,
        basePkg,
        "CanResponse",
        ["boolean allowed"],
        [],
        new Set<string>(),
      ),
    });
  }

  return out;
}

/** True when the wire form of this type is a bare STRING — the one that lands
 *  in a `text` column and so carries the NUL guard (F20). `guid`, `datetime`
 *  and `money` cross as strings too, but each already has a parse or pattern a
 *  NUL cannot pass, so they are deliberately not matched. */
/** Places the NUL guard where Bean Validation can actually RUN it — on the
 *  `String` itself, not on a container holding strings.
 *
 *  `NoNulChar.Validator` implements `ConstraintValidator<NoNulChar, String>`,
 *  so annotating a `List<String>` component makes Hibernate Validator throw
 *  `UnexpectedTypeException` ("No validator could be found for constraint …
 *  validating type java.util.List<java.lang.String>") the first time a request
 *  carrying that field is validated. That escapes the advice as a **500** — the
 *  exact status F20 exists to remove, on the exact fixture that declares a
 *  `string[]` create input. A CONTAINER-ELEMENT annotation (`List<@NoNulChar
 *  String>`, which is why the constraint also targets `TYPE_USE`) validates
 *  each element instead, which is what the guard meant all along. */
function nulGuarded(javaType: string, basePkg: string): string {
  // `List` arrives as an import marker from the type renderer (M-T9.86).
  const list = [`${J.List}<`, "List<"].find((p) => javaType.startsWith(p));
  const mark = `@${noNulChar(basePkg)} `;
  return list ? javaType.replace(list, `${list}${mark}`) : `${mark}${javaType}`;
}

/** The merge-patch update request (RS-47): a class, not a record, because the
 *  question it has to answer is which keys the body CARRIED.  Jackson calls a
 *  setter only for a key present in the JSON — an explicit `null` included —
 *  so each setter records its wire key and `has(key)` answers it.  Every
 *  member is a boxed reference with no `@NotNull`: an absent key keeps the
 *  stored value.  `null` on a required member is refused by the request's
 *  validator (`NotNull` → `"<field> is required"`).  Record-style accessors
 *  keep the validator and service reading `request.<field>()` as for any
 *  other request; the JavaBeans getters are what `Errors.rejectValue` reads
 *  the refused value through. */
function mergePatchRequestFile(
  pkg: string,
  basePkg: string,
  name: string,
  fields: readonly MergePatchField[],
  schemaName: string,
): string {
  const jsonProperty = javaRef("com.fasterxml.jackson.annotation", "JsonProperty");
  const members = fields.map((f) => {
    const boxed = wireJavaType(eff(f.type, true), "Request");
    const type = bearsWireString(f.type) ? nulGuarded(boxed, basePkg) : boxed;
    const nested = bearsNestedRecord(f.type) ? `@${VALID} ` : "";
    return { f, type, plain: boxed, nested, id: jid(f.name) };
  });
  // A `File` member is the shared `FileRef` record in domain.common, imported
  // precisely as `recordFile` does.
  const usesFileRef = members.some((m) => spellsFileRef(m.plain));
  return lines(
    `package ${pkg};`,
    ``,
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    projectTypesImport(basePkg),
    usesFileRef ? `import ${kernelPkg(basePkg)}.FileRef;` : null,
    ``,
    schemaName !== name ? `@${SCHEMA}(name = ${JSON.stringify(schemaName)})` : null,
    `public final class ${name} {`,
    `    private final ${javaRef("java.util", "Set")}<String> present = new ${javaRef("java.util", "HashSet")}<>();`,
    ``,
    ...members.map(
      (m) =>
        `    @${jsonProperty}(${JSON.stringify(m.f.name)}) ${m.nested}private ${m.type} ${m.id};`,
    ),
    ``,
    ...members.flatMap((m) => [
      `    @${jsonProperty}(${JSON.stringify(m.f.name)})`,
      `    public void set${upperFirst(m.id)}(${m.plain} value) {`,
      `        this.${m.id} = value;`,
      `        present.add(${JSON.stringify(m.f.name)});`,
      `    }`,
      ``,
      `    public ${m.plain} ${m.id}() {`,
      `        return ${m.id};`,
      `    }`,
      ``,
      `    @${jsonProperty}(${JSON.stringify(m.f.name)})`,
      `    public ${m.plain} get${upperFirst(m.id)}() {`,
      `        return ${m.id};`,
      `    }`,
      ``,
    ]),
    `    /** True when the body carried this wire key. */`,
    `    public boolean has(String key) {`,
    `        return present.contains(key);`,
    `    }`,
    ``,
    `    /** The wire keys the body carried. */`,
    `    public Set<String> keys() {`,
    `        return Set.copyOf(present);`,
    `    }`,
    `}`,
    ``,
  );
}

function bearsWireString(t: TypeIR): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "string";
    case "array":
      return bearsWireString(t.element);
    case "optional":
      return bearsWireString(t.inner);
    default:
      return false;
  }
}

export function voRecord(
  vo: string,
  fields: readonly FieldIR[],
  dir: WireDir,
  pkg: string,
  basePkg: string,
): DtoFile {
  const imports = new Set<string>();
  const components = fields.map((f) => {
    const t = eff(f.type, f.optional);
    // REQUEST only: a value object's own required members get the same
    // `@NotNull` the enclosing create/operation body now carries, so
    // `{"price":{"amount":null}}` is refused at the boundary instead of
    // NPE-ing in `toMoney` (F23). A RESPONSE record is serialized, never
    // validated — annotating it would only add noise to the published schema.
    const javaType = wireJavaType(t, dir);
    const noNul = dir === "Request" && bearsWireString(t);
    const guardedType = noNul ? nulGuarded(javaType, basePkg) : javaType;
    if (dir === "Response" || f.optional || JAVA_PRIMITIVES.has(javaType)) {
      return `${jsonProp(f.name, imports)}${guardedType} ${jid(f.name)}`;
    }
    const nested = bearsNestedRecord(t);
    return `${jsonProp(f.name, imports)}@${NOT_NULL} ${nested ? `@${VALID} ` : ""}${guardedType} ${jid(f.name)}`;
  });
  const body =
    dir === "Response"
      ? [
          `    public static ${vo}Response from(${javaProjectRef(vo, "valueobject")} value) {`,
          `        return new ${vo}Response(${fields
            .map((f) => domainToWire(eff(f.type, f.optional), `value.${jid(f.name)}()`))
            .join(", ")});`,
          `    }`,
        ]
      : [];
  return {
    name: `${vo}${dir}.java`,
    category: dir === "Request" ? "request-dto" : "response-dto",
    // One value object is ONE component on every backend: the Request and
    // Response records (distinct Java types) publish under the VO's own name.
    content: recordFile(pkg, basePkg, `${vo}${dir}`, components, body, imports, undefined, vo),
  };
}

/** Response record over an entity's wireShape (aggregate root or part).
 *  `forApiRead` drops `internal`/`secret` fields — an internal field
 *  (softDeletable's `isDeleted`) never crosses a read response on any
 *  backend, so the DTO must not carry it either (SquadResponse parity). */
function wireRecord(
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  recordName: string,
  pkg: string,
  basePkg: string,
  entityImport?: string,
  /** M-T5.10: when present, the declared `response <Agg>Response` record drives
   *  the DTO's field selection + order + component types instead of `wireShape`.
   *  The `from(<domain>)` mapper is still reconstructed from the domain (a
   *  containment field is already `<Part>Response`, so its mapper peels the
   *  `Response` name to `<Part>Response::from` — never `<Part>ResponseResponse`).
   *  Byte-identical to the `wireShape` path for a scaffolded record. */
  declared?: { payload: PayloadIR; payloads: readonly PayloadIR[] },
  /** Every part of the owning aggregate — a containment whose part carries a
   *  mask projects through that part's `fromMasked`. */
  parts: readonly EnrichedEntityPartIR[] = [],
  /** The context's payloads — the declared records a part's mask plan reads. */
  payloads: readonly PayloadIR[] = [],
): DtoFile {
  const imports = new Set<string>();
  const components: string[] = [];
  const args: string[] = [];
  const maskedArgs: string[] = [];
  let maskedAny = false;
  if (declared) {
    // The record omits `id` (grammar-reserved) — re-prepend it exactly as the
    // wireShape id row derives, so the leading component/mapper match.
    const idW = responseWireFor(payloads, entity).find((w) => w.source === "id");
    if (idW) {
      const t = wireFieldType(idW);
      components.push(
        `${jsonProp(idW.name, imports)}${wireJavaType(t, "Response")} ${jid(idW.name)}`,
      );
      args.push(domainToWire(t, `value.${accessor(idW)}`));
      maskedArgs.push(domainToWire(t, `value.${accessor(idW)}`));
    }
    // A DECLARED record names DOMAIN types, so a field the aggregate declares
    // `provenanced` is wrapped in the wire carrier here — the same wrap
    // `responseWireFor` applies to a response row, so both paths emit the
    // identical component.
    const provNames = new Set(entity.fields.filter((f) => f.provenanced).map((f) => f.name));
    for (const declaredField of declared.payload.fields) {
      // A masked field is redacted to null by `fromMasked`, so its component
      // takes the nullable wire type, exactly as on the derived path.
      const f = fieldMask(declaredField) ? { ...declaredField, optional: true } : declaredField;
      let projected: string;
      if (provNames.has(f.name)) {
        imports.add(`${kernelPkg(basePkg)}.${JAVA_PROVENANCED_RECORD}`);
        imports.add(`${kernelPkg(basePkg)}.ProvLineage`);
        components.push(
          `${jsonProp(f.name, imports)}${JAVA_PROVENANCED_RECORD}<${wireJavaType(f.type, "Response", true)}> ${jid(f.name)}`,
        );
        projected = `new ${JAVA_PROVENANCED_RECORD}<>(${payloadFieldToWire(f)}, value.${javaProvSibling(f.name)}())`;
      } else {
        components.push(`${jsonProp(f.name, imports)}${payloadFieldJavaType(f)} ${jid(f.name)}`);
        projected = payloadFieldToWire(f);
      }
      args.push(projected);
      const maskedContainment = declaredMaskedPart(f, parts, payloads);
      const seenWhen = fieldMask(f);
      if (seenWhen) {
        maskedAny = true;
        const pred = renderJavaExpr(seenWhen, {
          thisName: "value",
          currentUserExpr: "__viewer",
        });
        maskedArgs.push(`(__viewer != null && (${pred})) ? ${projected} : null`);
      } else if (maskedContainment) {
        maskedAny = true;
        maskedArgs.push(
          projected.replace(
            new RegExp(`\\b${maskedContainment}Response(::|\\.)from\\b`, "g"),
            `${maskedContainment}Response$1fromMasked`,
          ),
        );
      } else {
        maskedArgs.push(projected);
      }
    }
  } else {
    const shape = responseWireFor(payloads, entity);
    for (const w of shape) {
      const seenWhen = wireMask(w);
      const masked = seenWhen !== undefined;
      // A `mask unless` field can be redacted to null on a RESPONSE (fail-closed),
      // so its component must admit null — force the boxed/nullable wire type even
      // when the field is declared non-optional (authorization.md §5).  The
      // component is shared by both mappers; `from` still projects the real value
      // (auto-boxed), only `fromMasked` may pass null.
      const t = masked ? eff(wireFieldType(w), true) : wireFieldType(w);
      const carried = provenancedCarrier(t);
      if (carried) {
        // The carrier is a generated `domain.common` record (M-T6.12); its
        // `lineage` component is the ProvLineage the same package declares.
        imports.add(`${kernelPkg(basePkg)}.${JAVA_PROVENANCED_RECORD}`);
        imports.add(`${kernelPkg(basePkg)}.ProvLineage`);
      }
      components.push(`${jsonProp(w.name, imports)}${wireJavaType(t, "Response")} ${jid(w.name)}`);
      // A provenanced field folds the domain's two co-located accessors into
      // the one carrier: `new Provenanced<>(value.total(), value.totalProvenance())`.
      const projected = carried
        ? `new ${JAVA_PROVENANCED_RECORD}<>(${domainToWire(carried, `value.${accessor(w)}`)}, value.${javaProvSibling(w.name)}())`
        : domainToWire(t, `value.${accessor(w)}`);
      // `from` stays UNMASKED — internal audit before/after snapshots project
      // through it and must record the real value.
      args.push(projected);
      if (seenWhen) {
        // `fromMasked` redacts unless the ambient principal satisfies the
        // predicate.  `__viewer` is bound off the STATIC `CurrentUserAccessor
        // .currentOrNull()` (a static mapper injects no bean); an unauthenticated
        // request (`__viewer == null`) always redacts.
        maskedAny = true;
        const pred = renderJavaExpr(seenWhen, {
          thisName: "value",
          currentUserExpr: "__viewer",
        });
        maskedArgs.push(`(__viewer != null && (${pred})) ? ${projected} : null`);
      } else if (w.source === "containment" && maskedPart(w, entity, parts, payloads)) {
        // A contained part carrying a mask projects through ITS `fromMasked`,
        // so the root's redacting mapper redacts the part's members too.
        maskedAny = true;
        const part = maskedPart(w, entity, parts, payloads)!;
        maskedArgs.push(
          projected.replace(
            new RegExp(`\\b${part}Response(::|\\.)from\\b`, "g"),
            `${part}Response$1fromMasked`,
          ),
        );
      } else {
        maskedArgs.push(projected);
      }
    }
  }
  // No trailing `<field>_provenance` component: the lineage rides INSIDE the
  // provenanced field's own component as the `Provenanced<T>` carrier, so the
  // wire key is the field's own name and no `@JsonProperty` rename is needed —
  // the carrier's `value` / `lineage` members match every other target's
  // spelling.
  // A `mask unless` field redacts fail-closed on a RESPONSE via a SECOND mapper,
  // `fromMasked` — `from` stays unmasked for audit snapshots.  `fromMasked` binds
  // the ambient principal once off the STATIC accessor (a static mapper injects
  // no bean), then each masked arg guards on it (authorization.md §5).  The
  // imports + second method ride in only when a mask is present, so mask-free
  // records stay byte-identical.
  const body = [
    `    public static ${recordName} from(${javaProjectRef(entity.name)} value) {`,
    `        return new ${recordName}(${args.join(", ")});`,
    `    }`,
    ...(maskedAny
      ? [
          ``,
          `    /** Response projection with \`mask unless\` fields redacted to null`,
          `     *  unless the ambient principal satisfies each field's predicate`,
          `     *  (fail-closed — unauthenticated redacts). */`,
          `    public static ${recordName} fromMasked(${javaProjectRef(entity.name)} value) {`,
          `        ${javaRef(authPkg(basePkg), "User")} __viewer = ${javaRef(authPkg(basePkg), "CurrentUserAccessor")}.currentOrNull();`,
          `        return new ${recordName}(${maskedArgs.join(", ")});`,
          `    }`,
        ]
      : []),
  ];
  return {
    name: `${recordName}.java`,
    category: "response-dto",
    content: recordFile(
      pkg,
      basePkg,
      recordName,
      components,
      body,
      imports,
      entityImport,
      undefined,
      requiredWireFields(responseWireFor(payloads, entity)),
    ),
  };
}

/** The part a containment wire field projects, when that part carries a
 *  `mask unless` member on its wire (or below it) — and so has a `fromMasked`
 *  mapper the redacting root mapper must call. */
function maskedPart(
  w: WireField,
  entity: EnrichedAggregateIR | EnrichedEntityPartIR,
  parts: readonly EnrichedEntityPartIR[],
  payloads: readonly PayloadIR[],
): string | undefined {
  const el = w.type.kind === "array" ? w.type.element : w.type;
  if (el.kind !== "entity") return undefined;
  const part = parts.find((p) => p.name === el.name && p.name !== entity.name);
  return part && responseMaskPlan(payloads, part, parts) ? part.name : undefined;
}

/** The part a DECLARED record's containment field (`reviews: ReviewResponse[]`)
 *  projects, when that part carries a mask on its wire (or below it) — the
 *  declared-record twin of `maskedPart`. */
function declaredMaskedPart(
  f: FieldIR,
  parts: readonly EnrichedEntityPartIR[],
  payloads: readonly PayloadIR[],
): string | undefined {
  const t = f.type.kind === "optional" ? f.type.inner : f.type;
  const el = t.kind === "array" ? t.element : t;
  if (el.kind !== "entity" || el.declKind !== "response" || !el.name.endsWith("Response")) {
    return undefined;
  }
  const part = parts.find((p) => `${p.name}Response` === el.name);
  return part && responseMaskPlan(payloads, part, parts) ? part.name : undefined;
}

function wireFieldType(w: WireField): TypeIR {
  if (w.source === "id") {
    // The id wire field carries the bare value type.
    return w.type;
  }
  return eff(w.type, w.optional);
}

/** Java component type for a field of a DECLARED `response` record.  A
 *  value-object / scalar / enum field carries its DOMAIN type, so `wireJavaType`
 *  maps it exactly as the wireShape path does; a CONTAINMENT field is ALREADY
 *  the wire name (`lines: LineResponse[]` — context scope can't reference a raw
 *  entity part, so PR1 rewrote it to the sibling `<Part>Response` record, which
 *  lowers to an `entity` whose name is a declared `response`).  That name is
 *  rendered DIRECTLY (peel + re-wrap `List<...>`); running it through
 *  `wireJavaType` would append a second `Response` (`LineResponseResponse`). */
function payloadFieldJavaType(f: FieldIR): string {
  const t = eff(f.type, f.optional);
  const base = t.kind === "array" ? t.element : t;
  if (base.kind === "entity" && base.declKind === "response") {
    if (t.kind === "array") return `${J.List}<${base.name}>`;
    return base.name;
  }
  if (optionalResponsePart(t) && t.kind === "optional" && t.inner.kind === "entity")
    return t.inner.name;
  return wireJavaType(t, "Response");
}

/** The contained PART behind an optional single containment of a declared
 *  record (`optional<MemoResponse>` → the `Memo` entity), or undefined. */
function optionalResponsePart(t: TypeIR): TypeIR | undefined {
  if (t.kind !== "optional" || t.inner.kind !== "entity") return undefined;
  const name = t.inner.name;
  if (t.inner.declKind !== "response" || !name.endsWith("Response")) return undefined;
  return { ...t.inner, name: name.slice(0, -"Response".length), declKind: "part" };
}

/** The `from(<domain>)` mapper argument for a DECLARED `response` field.  A
 *  scalar / VO field maps via `domainToWire` on its (domain) type; a CONTAINMENT
 *  field's declared type is the `<Part>Response` name, so the mapper is built
 *  from the domain accessor with that name's `::from` directly — NOT via
 *  `domainToWire`, which would double-suffix (`LineResponseResponse::from`). */
function payloadFieldToWire(f: FieldIR): string {
  const t = eff(f.type, f.optional);
  const accessorExpr = `value.${jid(f.name)}()`;
  const base = t.kind === "array" ? t.element : t;
  if (base.kind === "entity" && base.declKind === "response") {
    if (t.kind === "array") return `${accessorExpr}.stream().map(${base.name}::from).toList()`;
    return `${accessorExpr} == null ? null : ${base.name}.from(${accessorExpr})`;
  }
  // An OPTIONAL single containment (`note: MemoResponse?`) projects exactly as
  // the derived `Memo` + optional row does, so map it through the part's
  // domain type rather than re-suffixing the record name.
  const part = optionalResponsePart(t);
  if (part) return domainToWire({ kind: "optional", inner: part }, accessorExpr);
  return domainToWire(t, accessorExpr);
}

/** `<Vo>Response` records for a set of value objects, emitted into `pkg` (so a
 *  read-model DTO / row in that package resolves the wire type in-package).  The
 *  seed `voNames` are closed over nested VOs (a VO field may itself be a VO) —
 *  the same fixpoint the aggregate DTO pass runs — then each is rendered.  Used
 *  wherever a read shape surfaces a VO outside an aggregate's own
 *  `application.<agg>` package (workflow-instance / projection reads →
 *  `application.workflows`, projection read rows → `application.views`). */
export function voResponseRecords(
  voNames: Iterable<string>,
  voLookup: ReadonlyMap<string, readonly FieldIR[]>,
  pkg: string,
  basePkg: string,
): DtoFile[] {
  const names = new Set(voNames);
  const queue = [...names];
  while (queue.length > 0) {
    const vo = queue.pop()!;
    const before = names.size;
    referencedValueObjects(
      (voLookup.get(vo) ?? []).map((f) => f.type),
      names,
    );
    if (names.size > before) {
      for (const v of names) if (!queue.includes(v)) queue.push(v);
    }
  }
  return [...names]
    .sort()
    .map((vo) => voRecord(vo, voLookup.get(vo) ?? [], "Response", pkg, basePkg));
}

/** `<Vo>Response` records for every value object surfaced on a read-model wire
 *  shape — workflow-instance views (`instanceWireShape`) and projection rows
 *  (`wireShape`).  These land in the shared `application.workflows` package
 *  (`pkg`), co-located with the `<Wf>InstanceResponse` / `<Proj>Response` DTOs
 *  that reference them and imported wildcard by the instance / projection
 *  controllers — so a VO-typed saga-state / read-model field resolves the same
 *  way an aggregate response does (a VO used only in saga/projection state,
 *  never on an aggregate response, has no record in any `application.<agg>`
 *  package, so it is emitted here rather than import-resolved).  Deduped by VO
 *  name across both read paths. */
export function renderReadModelVoResponseDtos(
  ctx: EnrichedBoundedContextIR,
  pkg: string,
  basePkg: string,
): DtoFile[] {
  const voLookup = valueObjectFieldLookup(ctx);
  const voNames = new Set<string>();
  for (const wf of observableWorkflows(ctx.workflows)) {
    referencedValueObjects(
      (wf.instanceWireShape ?? []).map((w) => w.type),
      voNames,
    );
  }
  for (const proj of ctx.projections) {
    referencedValueObjects(
      (proj.wireShape ?? []).map((w) => w.type),
      voNames,
    );
  }
  return voResponseRecords(voNames, voLookup, pkg, basePkg);
}

function accessor(w: WireField): string {
  return `${jid(w.name)}()`;
}
