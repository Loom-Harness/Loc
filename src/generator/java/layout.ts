// ---------------------------------------------------------------------------
// The java backend's one layout module: the package (and so the directory) of
// every generated class.  Java files must live in the directory matching their
// package, so this module answers BOTH: `packageFor(...)` is the package an
// emitter declares, `pathFor(...)` derives the deployable-relative file path
// from it.  No emitter spells a layout package itself.
//
// Context-first, in the Spring Modulith convention
// (`src/ir/plan/code-layout.ts`): the shared units beside one package per
// hosted context and one per served api, all under `<base>` =
// `com.loom.<deployable>`.
//
//   <base>                        Application.java — the component-scan root
//   <base>.host                   wiring `@Configuration` classes
//   <base>.platform.config        request context, filters, metrics, tracing,
//                                 the in-process outbox / channel runtime
//   <base>.platform.web           exception advice, probes, the test reset,
//                                 the RFC 7807 contract, wrappers
//   <base>.platform.persistence   the audit / provenance tables, the outbox
//   <base>.platform.auth          the user, the claims accessor, the verifier
//   <base>.platform.resources     objectStore / queue / api client classes
//   <base>.kernel                 domain base types: the exceptions, the
//                                 paging carrier, the event base, and the
//                                 root-level value objects, enums and ids
//   <base>.<api>                  every controller of one served api
//   <base>.<context>              the context's PUBLISHED part: every
//                                 aggregate's id, and the events, enums and
//                                 value objects marked `published`
//   <base>.<context>.domain       aggregates, parts, repository ports,
//                                 criteria, domain services, internal types
//   <base>.<context>.application  services, workflows, handlers, views
//   <base>.<context>.application.requests / .responses / .validators
//   <base>.<context>.persistence  the Spring Data repositories and their
//                                 implementations, the saga / read-model rows
// ---------------------------------------------------------------------------

import type { CodeLayout, Home } from "../../ir/plan/code-layout.js";
import type { EmitCtx, EmittedArtifact } from "../_adapters/index.js";
import { javaPackageSegment, mainSourcePath, testSourcePath } from "./naming.js";

/** Categories every java artifact carries.  Emit sites tag artifacts so the
 *  layout routes them consistently; new file kinds add an arm. */
export type JavaArtifactCategory =
  // kernel: the exceptions, the paging carrier, the provenance carriers
  | "kernel"
  // context-owned declarations: published at the context's top-level package,
  // or inside `domain`; a root-level or foreign declaration lives in the kernel
  | "id"
  | "enum"
  | "valueobject"
  | "event"
  // context.domain
  | "entity" // aggregate root + parts
  | "repository-interface"
  | "criteria" // reified criterion Specification factories
  | "domain-service" // stateless pure-calculator domain services
  | "test-class"
  // context.application
  | "request-dto"
  | "response-dto"
  | "validator"
  | "service" // layered-style application service
  | "view-service"
  | "workflow-service"
  // context.persistence
  | "repository-impl"
  | "spring-data-repository"
  | "join-entity"
  | "infra-persistence"
  // the served api's unit
  | "controller" // a controller of an aggregate's routes
  | "route-controller" // the explicit routes of one api (subject: the api)
  // platform
  | "platform-persistence"
  | "resource-client" // objectStore / queue / api client classes
  | "web" // exception advice, wrappers, probes, the contract
  | "config"
  | "auth"
  // host
  | "wiring" // `@Configuration` wiring
  | "application-root";

/** Typed extension of the shared EmittedArtifact for java routing. */
export interface JavaArtifact extends EmittedArtifact {
  category: JavaArtifactCategory;
  /** What the artifact belongs to: the aggregate (or part, value object,
   *  enum, event) a per-declaration category routes by, or the api name of a
   *  `route-controller`. */
  aggregateName?: string;
}

/** The unit of a deployable that serves no declared api: the controllers it
 *  derives for its contexts still form one api. */
const IMPLICIT_API = "api";

// -- the shared units' packages ----------------------------------------------

export const hostPkg = (basePkg: string): string => `${basePkg}.host`;
export const kernelPkg = (basePkg: string): string => `${basePkg}.kernel`;
const platformPkg = (basePkg: string): string => `${basePkg}.platform`;
export const configPkg = (basePkg: string): string => `${platformPkg(basePkg)}.config`;
export const webPkg = (basePkg: string): string => `${platformPkg(basePkg)}.web`;
export const platformPersistencePkg = (basePkg: string): string =>
  `${platformPkg(basePkg)}.persistence`;
export const authPkg = (basePkg: string): string => `${platformPkg(basePkg)}.auth`;
export const resourcesPkg = (basePkg: string): string => `${platformPkg(basePkg)}.resources`;

/** The import line that binds every type the generated project declares that
 *  the unit's code names, wherever the layout filed it: the finalizer
 *  replaces it with one single-type import per such type (the closest package
 *  wins a name two packages declare). */
export const projectTypesImport = (basePkg: string): string => `import ${basePkg}.**;`;

/** A context's package: `<base>.<context>`. */
const contextPkg = (basePkg: string, context: string): string =>
  `${basePkg}.${javaPackageSegment(context)}`;

/** An api unit's package: `<base>.<api>`. */
export const apiPkg = (basePkg: string, api: string): string =>
  `${basePkg}.${javaPackageSegment(api)}`;

// -- the placement of one artifact -------------------------------------------

export interface JavaPlacer {
  readonly basePkg: string;
  /** The package of an artifact.  `subject` is what the category routes by
   *  (see {@link JavaArtifact.aggregateName}); `context` is the context whose
   *  code is being emitted, for a category with no subject. */
  packageFor(category: JavaArtifactCategory, subject?: string, context?: string): string;
}

/** The apis a deployable's controllers are filed under, and the unit of a
 *  context's derived controllers. */
function controllerApiOf(layout: CodeLayout, context: string): string {
  return layout.derivedRoutesApi(context) ?? IMPLICIT_API;
}

export function javaPlacer(basePkg: string, layout: CodeLayout): JavaPlacer {
  const homeOfSubject = (
    kinds: readonly ("aggregate" | "entity-part" | "enum" | "value-object" | "event")[],
    subject: string | undefined,
  ): Home | undefined => {
    if (subject === undefined) return undefined;
    for (const k of kinds) {
      const h = layout.homeOf(k, subject);
      if (h) return h;
    }
    return undefined;
  };
  const ctxOf = (
    kinds: readonly ("aggregate" | "entity-part" | "enum" | "value-object" | "event")[],
    subject: string | undefined,
    context: string | undefined,
  ): string => {
    const h = homeOfSubject(kinds, subject);
    if (h?.unit === "context") return h.context;
    if (context !== undefined) return context;
    throw new Error(
      `java layout: no hosted context declares '${subject ?? "<none>"}' and no context is being emitted`,
    );
  };
  const AGG = ["aggregate", "entity-part"] as const;
  const AGG_OR_VO = ["aggregate", "entity-part", "value-object"] as const;
  const inContext = (c: string, sub?: string): string =>
    sub === undefined ? contextPkg(basePkg, c) : `${contextPkg(basePkg, c)}.${sub}`;

  return {
    basePkg,
    packageFor(category, subject, context) {
      switch (category) {
        case "kernel":
          return kernelPkg(basePkg);
        case "id": {
          const h = homeOfSubject(AGG, subject);
          return h?.unit === "context" ? inContext(h.context) : kernelPkg(basePkg);
        }
        case "enum":
        case "valueobject":
        case "event": {
          const kind =
            category === "enum" ? "enum" : category === "valueobject" ? "value-object" : "event";
          const h = homeOfSubject([kind], subject);
          if (h?.unit !== "context") return kernelPkg(basePkg);
          const placed = layout.placeOf(
            kind === "value-object" ? "value-object" : kind,
            h,
            subject,
          );
          return placed.unit === "context" && placed.published
            ? inContext(h.context)
            : inContext(h.context, "domain");
        }
        case "entity":
        case "repository-interface":
          return inContext(ctxOf(AGG, subject, context), "domain");
        case "criteria":
        case "domain-service":
          return inContext(ctxOf(AGG, undefined, context), "domain");
        case "test-class": {
          // A value object's tests sit with the value object, a root-level
          // one in the kernel.
          const vo = homeOfSubject(["value-object"], subject);
          if (vo?.unit === "kernel") return kernelPkg(basePkg);
          return inContext(ctxOf(AGG_OR_VO, subject, context), "domain");
        }
        case "service":
        case "view-service":
        case "workflow-service":
          return inContext(ctxOf(AGG, subject, context), "application");
        case "request-dto":
          return inContext(ctxOf(AGG, subject, context), "application.requests");
        case "response-dto":
          return inContext(ctxOf(AGG, subject, context), "application.responses");
        case "validator":
          return inContext(ctxOf(AGG, subject, context), "application.validators");
        case "repository-impl":
        case "spring-data-repository":
        case "join-entity":
        case "infra-persistence":
          return inContext(ctxOf(AGG, subject, context), "persistence");
        case "controller": {
          const c = ctxOf(AGG, subject, context);
          return apiPkg(basePkg, controllerApiOf(layout, c));
        }
        case "route-controller":
          if (subject === undefined)
            throw new Error("java layout: route controller without an api");
          return apiPkg(basePkg, subject);
        case "platform-persistence":
          return platformPersistencePkg(basePkg);
        case "resource-client":
          return resourcesPkg(basePkg);
        case "web":
          return webPkg(basePkg);
        case "config":
          return configPkg(basePkg);
        case "auth":
          return authPkg(basePkg);
        case "wiring":
          return hostPkg(basePkg);
        case "application-root":
          return basePkg;
        default: {
          const never: never = category;
          throw new Error(`java layout: unknown category '${String(never)}'`);
        }
      }
    },
  };
}

/** The layout: `pathFor` routes one artifact to `src/main/java/<package>/…`
 *  (test classes land under `src/test/java/...`). */
export function javaPathFor(
  artifact: EmittedArtifact,
  ctx: EmitCtx,
  placer: JavaPlacer,
  context?: string,
): string {
  const a = artifact as JavaArtifact;
  if (!a.category) {
    throw new Error(
      `java layout: artifact '${artifact.name}' is missing a category (JavaArtifactCategory).`,
    );
  }
  const pkg = placer.packageFor(a.category, a.aggregateName, context);
  void ctx;
  return a.category === "test-class" ? testSourcePath(pkg, a.name) : mainSourcePath(pkg, a.name);
}
