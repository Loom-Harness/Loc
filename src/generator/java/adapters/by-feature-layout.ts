// ---------------------------------------------------------------------------
// byFeature — the java platform's one directory layout, package-by-feature
// (idiomatic in Spring / Spring Modulith).  Java files must live in the
// directory matching their package, so the layout is the single source of
// truth for BOTH: `packageFor(...)` answers the package an emitter should
// declare, `pathFor(...)` derives the deployable-relative file path from it.
//
//   <base>.features.<plural>       — per aggregate: root + parts, repository
//                                    interface + impl, DTOs, service,
//                                    controller, tests
//   <base>.domain.ids / .enums / .valueobjects / .events / .common
//   <base>.domain.criteria / .services
//   <base>.application.views / .workflows
//   <base>.infrastructure.persistence / .repositories
//   <base>.resources               — objectStore / queue / api clients
//   <base>.api                     — exception advice, wrappers, workflow
//                                    controllers
//   <base>.config                  — Jackson / Spring configuration
//   <base>                         — Application.java
// ---------------------------------------------------------------------------

import { plural } from "../../../util/naming.js";
import type { EmitCtx, EmittedArtifact } from "../../_adapters/index.js";
import { basePackageFor, javaPackageSegment, mainSourcePath, testSourcePath } from "../naming.js";

/** Categories every java artifact carries.  Emit sites tag artifacts so
 *  layout adapters can route consistently; new file kinds add an arm. */
export type JavaArtifactCategory =
  // domain
  | "id"
  | "enum"
  | "valueobject"
  | "event"
  | "domain-common"
  | "entity" // aggregate root + parts
  | "repository-interface"
  | "criteria" // reified criterion Specification factories
  | "domain-service" // stateless pure-calculator domain services
  // application
  | "request-dto"
  | "response-dto"
  | "service" // layered-style application service
  | "view-service"
  | "workflow-service"
  // infrastructure
  | "repository-impl"
  | "spring-data-repository"
  | "join-entity"
  | "infra-persistence"
  | "resource-client" // objectStore / queue / api client classes
  // api
  | "controller"
  | "api-common" // exception advice, wrappers
  // shell
  | "config"
  | "application-root"
  | "test-class";

/** Typed extension of the shared EmittedArtifact for java routing. */
export interface JavaArtifact extends EmittedArtifact {
  category: JavaArtifactCategory;
  /** Aggregate the artifact belongs to — required for per-aggregate
   *  categories so the package picks up the plural segment. */
  aggregateName?: string;
}

/** Per-aggregate package segment: `Order` → `orders`. */
const aggSegment = (name: string): string => javaPackageSegment(plural(name));

/** The package for one artifact category. */
function javaPackage(
  category: JavaArtifactCategory,
  basePkg: string,
  aggregateName?: string,
): string {
  // A per-aggregate artifact lives in its aggregate's feature package.  A
  // controller or repository that belongs to no aggregate (a workflow's
  // controller, a pooled repository) lives in the shared package below.
  const feature = aggregateName ? `${basePkg}.features.${aggSegment(aggregateName)}` : undefined;
  switch (category) {
    case "entity":
    case "repository-interface":
    case "request-dto":
    case "response-dto":
    case "service":
    case "test-class":
      if (!feature) {
        throw new Error(`java layout: '${category}' artifact is missing aggregateName`);
      }
      return feature;
    case "controller":
      return feature ?? `${basePkg}.api`;
    case "repository-impl":
    case "spring-data-repository":
      return feature ?? `${basePkg}.infrastructure.repositories`;
    case "id":
      return `${basePkg}.domain.ids`;
    case "enum":
      return `${basePkg}.domain.enums`;
    case "valueobject":
      return `${basePkg}.domain.valueobjects`;
    case "event":
      return `${basePkg}.domain.events`;
    case "domain-common":
      return `${basePkg}.domain.common`;
    case "criteria":
      return `${basePkg}.domain.criteria`;
    case "domain-service":
      return `${basePkg}.domain.services`;
    case "view-service":
      return `${basePkg}.application.views`;
    case "workflow-service":
      return `${basePkg}.application.workflows`;
    case "join-entity":
    case "infra-persistence":
      return `${basePkg}.infrastructure.persistence`;
    case "resource-client":
      return `${basePkg}.resources`;
    case "api-common":
      return `${basePkg}.api`;
    case "config":
      return `${basePkg}.config`;
    case "application-root":
      return basePkg;
  }
}

/** The java layout: the package router alongside `pathFor` — emitters
 *  resolve the `package …;` declaration through the SAME object that routes
 *  the file, so package and path can't drift. */
export const javaLayout = {
  packageFor: javaPackage,
  /** `src/main/java/<pkg-path>/<Name>.java` (test classes land under
   *  `src/test/java/...`). */
  pathFor(artifact: EmittedArtifact, ctx: EmitCtx): string {
    const a = artifact as JavaArtifact;
    if (!a.category) {
      throw new Error(
        `java layout: artifact '${artifact.name}' is missing a category (JavaArtifactCategory).`,
      );
    }
    const pkg = javaPackage(
      a.category,
      basePackageFor(ctx.deployable?.name ?? "app"),
      a.aggregateName,
    );
    return a.category === "test-class" ? testSourcePath(pkg, a.name) : mainSourcePath(pkg, a.name);
  },
};
