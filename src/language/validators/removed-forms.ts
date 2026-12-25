// Spellings the language dropped.  The old form still parses (a `legacy…` flag on
// its rule) so the error lands on the keyword the author wrote; the replacement
// is named in the catalog text (`../../diagnostics/messages/removed.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { RETIRED_AUDITABLE } from "../../macros/expander.js";
import {
  isAggregate,
  isAsTenantStmt,
  isCapability,
  isColumnStep,
  isEventDecl,
  isHeaderItem,
  isImplementsDecl,
  isLayout,
  isLayoutProp,
  isMenuBlock,
  isPageMenuMeta,
  isPayloadDecl,
  isPolicyReadRule,
  isRepository,
  isResource,
  isRetrieval,
  isTenancyDecl,
  isUiApiParam,
  isUiChannelParam,
  isValueObject,
  isWorkflow,
  type Model,
  type Resource,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";
import { REMOVED_RESOURCE_KINDS } from "./value-menus.js";

/** The dropped knobs of a `resource`, as (AST property, keyword the author wrote). */
const REMOVED_KNOBS = [
  ["legacyEvery", "every"],
  ["legacyRetain", "retain"],
  ["legacyTtl", "ttl"],
] as const;

function checkRemovedResource(node: Resource, accept: ValidationAcceptor): void {
  if (node.kind && REMOVED_RESOURCE_KINDS.includes(node.kind)) {
    accept("error", diagMessage("loom.removed-resource-kind", { kind: node.kind }), {
      node,
      property: "kind",
      code: "loom.removed-resource-kind",
    });
  }
  for (const [property, knob] of REMOVED_KNOBS) {
    if (node[property] != null) {
      accept("error", diagMessage("loom.removed-resource-knob", { knob }), {
        node,
        property,
        code: "loom.removed-resource-knob",
      });
    }
  }
}

export function checkRemovedForms(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isResource(node)) checkRemovedResource(node, accept);
    if (isValueObject(node) && node.legacySpelling) {
      accept("error", diagMessage("loom.removed-valueobject", {}), {
        node,
        keyword: "valueobject",
        code: "loom.removed-valueobject",
      });
    }
    if (isTenancyDecl(node)) {
      accept(
        "error",
        diagMessage("loom.removed-tenancy-by", {
          claim: node.claim?.$refText ?? "<claim>",
          registry: node.registry?.$refText ?? "<Registry>",
        }),
        { node, keyword: "by", code: "loom.removed-tenancy-by" },
      );
    }
    if (isUiApiParam(node)) {
      accept(
        "error",
        diagMessage("loom.removed-ui-api-param", { name: node.name, api: node.api }),
        { node, code: "loom.removed-ui-api-param" },
      );
    }
    if (isUiChannelParam(node)) {
      accept(
        "error",
        diagMessage("loom.removed-ui-channel", { name: node.name, ctx: node.context }),
        { node, code: "loom.removed-ui-channel" },
      );
    }
    if (isAsTenantStmt(node)) {
      accept("error", diagMessage("loom.removed-as-tenant", {}), {
        node,
        property: "legacyAsTenant",
        code: "loom.removed-as-tenant",
      });
    }
    // An aggregate's own repository node is spliced in by the macro layer
    // (`macros/stdlib/aggregate-repositories.ts`) and carries no source text; one
    // an author wrote does.
    if (isRepository(node) && node.$cstNode) {
      accept("error", diagMessage("loom.removed-repository", { name: node.name }), {
        node,
        property: "name",
        code: "loom.removed-repository",
      });
    }
    if (isHeaderItem(node) && node.legacyWith) {
      accept("error", diagMessage("loom.removed-with-header", {}), {
        node,
        property: "legacyWith",
        code: "loom.removed-with-header",
      });
    }
    // A capability application a macro emitted carries no source text; one an
    // author wrote does.
    if (isImplementsDecl(node) && node.$cstNode) {
      accept("error", diagMessage("loom.removed-implements", { cap: node.cap }), {
        node,
        property: "cap",
        code: "loom.removed-implements",
      });
    }
    // `audited` left the language: audit is a property of the data, declared
    // as `is changeAudited` on the aggregate or context.
    if ((node as { audited?: boolean }).audited && node.$cstNode) {
      accept("error", diagMessage("loom.removed-audited", {}), {
        node,
        property: "audited" as never,
        code: "loom.removed-audited",
      });
    }
    // A declaration or an `ignoring` list naming the retired `auditable`
    // capability; an application is refused by the macro expander.
    if (isCapability(node) && node.name === RETIRED_AUDITABLE && node.$cstNode) {
      accept("error", diagMessage("loom.removed-auditable", {}), {
        node,
        property: "name",
        code: "loom.removed-auditable",
      });
    }
    if ((node as { bypass?: string[] }).bypass?.includes(RETIRED_AUDITABLE)) {
      accept("error", diagMessage("loom.removed-auditable", {}), {
        node,
        property: "bypass" as never,
        code: "loom.removed-auditable",
      });
    }
    // `crossTenant` left the language: an aggregate or event outside a
    // `has multitenancy` context is shared already.
    if ((isAggregate(node) || isEventDecl(node)) && node.crossTenant) {
      accept("error", diagMessage("loom.removed-cross-tenant", { name: node.name }), {
        node,
        property: "crossTenant",
        code: "loom.removed-cross-tenant",
      });
    }
    // …and from policy rules: cross-tenant reach is a share record or the
    // registry rung, both spelled without it.
    if (isPolicyReadRule(node) && node.crossTenant) {
      accept(
        "error",
        diagMessage("loom.removed-cross-tenant#policy", {
          target: node.target,
          verb: node.verb === "write" ? "write " : "",
        }),
        { node, property: "crossTenant", code: "loom.removed-cross-tenant" },
      );
    }
    if (isWorkflow(node) && node.legacyEventSourced) {
      accept("error", diagMessage("loom.removed-event-sourced", {}), {
        node,
        property: "legacyEventSourced",
        code: "loom.removed-event-sourced",
      });
    }
    if (isColumnStep(node) && node.legacyEquals) {
      accept("error", diagMessage("loom.removed-backfill-equals", {}), {
        node,
        property: "legacyEquals",
        code: "loom.removed-backfill-equals",
      });
    }
    if (isPayloadDecl(node) && node.legacyBar) {
      accept("error", diagMessage("loom.removed-union-bar", {}), {
        node,
        property: "legacyBar",
        code: "loom.removed-union-bar",
      });
    }
    if (isAggregate(node) && node.legacyShape) {
      accept(
        "error",
        diagMessage("loom.removed-aggregate-layout-header", {
          clause: "shape",
          value: node.legacyShape,
        }),
        { node, property: "legacyShape", code: "loom.removed-aggregate-layout-header" },
      );
    }
    if (isAggregate(node) && node.legacyInheritanceUsing) {
      accept(
        "error",
        diagMessage("loom.removed-aggregate-layout-header", {
          clause: "inheritanceUsing",
          value: node.legacyInheritanceUsing,
        }),
        { node, property: "legacyInheritanceUsing", code: "loom.removed-aggregate-layout-header" },
      );
    }
    if (isResource(node) && node.legacyShape) {
      accept(
        "error",
        diagMessage("loom.removed-binding-shape-scalar", { value: node.legacyShape }),
        { node, property: "legacyShape", code: "loom.removed-binding-shape-scalar" },
      );
    }
    if ((isLayout(node) || isLayoutProp(node)) && node.legacySpelling) {
      accept("error", diagMessage("loom.removed-layout", {}), {
        node,
        keyword: "layout",
        code: "loom.removed-layout",
      });
    }
    if ((isMenuBlock(node) || isPageMenuMeta(node)) && node.legacySpelling) {
      accept("error", diagMessage("loom.removed-menu", {}), {
        node,
        keyword: "menu",
        code: "loom.removed-menu",
      });
    }
    if (isRetrieval(node) && node.legacyColon) {
      accept("error", diagMessage("loom.removed-retrieval-where-colon", {}), {
        node,
        property: "legacyColon",
        code: "loom.removed-retrieval-where-colon",
      });
    }
  }
}
