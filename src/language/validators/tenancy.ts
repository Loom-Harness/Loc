// Tenancy declaration checks (multi-tenancy —
// https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/multi-tenancy-implementation.md §1) — the system-level
// `tenancy using <Registry>` line.
//
// This file owns the single-document AST rules (mirrors `auth.ts`):
//   - the `tenancy using` block's own rules (`loom.tenancy-block-*`, `loom.tenancy-entry-*`)
//
// Since 1b.1 the claim / registry bindings are real Langium
// cross-references, so their existence checks are the LINKER's job — an
// unknown user field or aggregate is a parse-level "Could not resolve
// reference …" diagnostic, not a themed validator code (the former
// `loom.tenancy-unknown-claim` / `loom.tenancy-registry-unknown`).
//
// The per-aggregate stance lint needs the merged multi-file IR, so it
// lives in `src/ir/validate/checks/tenancy-checks.ts` (phase ⑦).

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { CURRENT_TENANT_ACCESSOR, REMOVED_ORG_CONTEXT } from "../../util/principal.js";
import {
  isComponent,
  isMacroCall,
  isMemberSuffix,
  isNameRef,
  isPage,
  isPostfixChain,
  isStoreDecl,
  isSubdomain,
  isUi,
  type Model,
  type System,
} from "../generated/ast.js";
import { boundEntry, declaredTenancies, writtenBinding } from "../tenancy-scope.js";
import { refuseAmbiguous } from "./ambiguous-names.js";
import { modelContents } from "./model-contents.js";

/** The entry kinds a `tenancy using` block takes. */
const TENANCY_ENTRY_KINDS = ["membership", "partnership"] as const;

/** `tenancy using <Registry> { … }` in a subdomain: the registry is declared in
 *  that subdomain, agrees with the system's `tenancy using <Registry>`, and
 *  each entry is one known kind, at most once, binding an aggregate. */
function checkTenancyBlocks(
  system: Pick<System, "name" | "members">,
  accept: ValidationAcceptor,
): void {
  // A context joins a tenancy by its registry's name, so no two share one.
  const declared = declaredTenancies(system.members);
  for (const [i, t] of declared.entries()) {
    const twin = declared.slice(0, i).find((o) => o.registry === t.registry);
    if (!twin || t.registry === "") continue;
    accept(
      "error",
      diagMessage("loom.tenancy-registry-duplicate", {
        registry: t.registry,
        subdomains: `'${twin.subdomain.name}', '${t.subdomain.name}'`,
      }),
      { node: t.block, property: "registry", code: "loom.tenancy-registry-duplicate" },
    );
  }
  // A namesake of the registry in another subdomain is no candidate; two in the
  // block's own are.  Any context of the tenancy may hold the other two.
  for (const t of declared) {
    refuseAmbiguous(
      t.registry,
      t.candidates("registry"),
      { node: t.block, property: "registry" },
      accept,
    );
    for (const kind of TENANCY_ENTRY_KINDS) {
      const entry = boundEntry(t, kind);
      if (entry)
        refuseAmbiguous(
          entry.binding.name,
          t.candidates(kind),
          { node: entry.binding, property: "name" },
          accept,
        );
    }
  }
  for (const sub of system.members.filter(isSubdomain)) {
    for (const block of sub.tenancies.slice(1)) {
      accept("error", diagMessage("loom.tenancy-block-duplicate", { name: sub.name }), {
        node: block,
        code: "loom.tenancy-block-duplicate",
      });
    }
    for (const block of sub.tenancies) {
      const registry = block.registry?.$refText;
      const t = declared.find((d) => d.block === block);
      const homes = (t?.candidates("registry") ?? []).map((a) =>
        AstUtils.getContainerOfType(a, isSubdomain),
      );
      if (registry && homes.length > 0 && !homes.some((h) => h?.name === sub.name)) {
        accept(
          "error",
          diagMessage("loom.tenancy-block-registry-elsewhere", { registry, subdomain: sub.name }),
          { node: block, property: "registry", code: "loom.tenancy-block-registry-elsewhere" },
        );
      }
      const seen = new Set<string>();
      for (const entry of block.entries) {
        if (!(TENANCY_ENTRY_KINDS as readonly string[]).includes(entry.kind)) {
          accept(
            "error",
            diagMessage("loom.tenancy-entry-kind", {
              kind: entry.kind,
              kinds: TENANCY_ENTRY_KINDS.join(", "),
            }),
            { node: entry, property: "kind", code: "loom.tenancy-entry-kind" },
          );
          continue;
        }
        if (seen.has(entry.kind)) {
          accept("error", diagMessage("loom.tenancy-entry-duplicate", { kind: entry.kind }), {
            node: entry,
            property: "kind",
            code: "loom.tenancy-entry-duplicate",
          });
        }
        seen.add(entry.kind);
        const bound = writtenBinding(entry);
        const kind = entry.kind as (typeof TENANCY_ENTRY_KINDS)[number];
        if (bound && t && t.candidates(kind).length === 0) {
          const code = "loom.tenancy-entry-unknown-aggregate";
          const message = diagMessage("loom.tenancy-entry-unknown-aggregate", {
            kind: entry.kind,
            name: bound,
          });
          if (entry.context) accept("error", message, { node: entry, property: "context", code });
          else accept("error", message, { node: entry.binding, property: "name", code });
        }
      }
    }
  }
}

/** `has multitenancy(<Registry>)` names the tenancy a context joins, bare
 *  (`Lab`) or qualified by its subdomain (`Directory.Lab`).  No other call
 *  takes a positional name. */
function checkTenancyJoins(system: Pick<System, "members">, accept: ValidationAcceptor): void {
  const registries = new Set<string>();
  for (const sub of system.members.filter(isSubdomain)) {
    for (const block of sub.tenancies) {
      const registry = block.registry?.$refText.split(".").pop();
      if (registry) registries.add(registry).add(`${sub.name}.${registry}`);
    }
  }
  // The members come from every file of the project, so there is no one node to
  // stream them from.
  const calls = system.members.flatMap((m) => AstUtils.streamAst(m).filter(isMacroCall).toArray());
  for (const call of calls) {
    if (!call.registry) continue;
    if (call.name !== "multitenancy") {
      accept(
        "error",
        diagMessage("loom.macro-positional-arg", { name: call.name, value: call.registry }),
        { node: call, property: "registry", code: "loom.macro-positional-arg" },
      );
    } else if (!registries.has(call.registry)) {
      const known = [...registries].filter((r) => !r.includes("."));
      accept(
        "error",
        diagMessage("loom.tenancy-join-unknown", {
          registry: call.registry,
          known: known.length > 0 ? known.map((r) => `'${r}'`).join(", ") : "none",
        }),
        { node: call, property: "registry", code: "loom.tenancy-join-unknown" },
      );
    }
  }
}

export function checkTenancyDecls(
  system: Pick<System, "name" | "members">,
  accept: ValidationAcceptor,
): void {
  checkTenancyBlocks(system, accept);
  checkTenancyJoins(system, accept);
}

// ---------------------------------------------------------------------------
// `currentTenant` — the OPERATING-scope accessor's surface.
//
// The accessor is the peer of `currentUser`: `currentUser` is the principal,
// `currentTenant` the tenant the request operates IN (a validated
// `x-tenant-context` switch, else the principal's home tenant).  Its surface is
// deliberately ONE member — `currentTenant`, an id — and it exists only
// where the fail-closed switch gate exists: in BACKEND code, where each
// backend's auth middleware resolves it once per request.  So two shapes are
// refused here, by name (`loom.tenant-context-surface`):
//
//   #member   — a bare `currentTenant`, any other member (`.tenantId`,
//               a claim), or a call.  The frame is not a value.
//   #frontend — any read inside a `ui` (page, component, layout, store).  A
//               frontend has no switch gate and no operating-scope frame: its
//               principal is the `/auth/me` projection of the declared claims.
//
// The GATE's own precondition (`auth: required` on every backend deployable
// that hosts a read) needs the merged multi-file IR
// and live in phase ⑦ (`tenancy-checks.ts` → `loom.tenant-context-gate-unmet`).
// ---------------------------------------------------------------------------

export function checkTenantContextSurface(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isNameRef(node)) continue;
    // The removed spelling points at its replacement.
    if (node.name === REMOVED_ORG_CONTEXT) {
      accept("error", diagMessage("loom.removed-organization-context", {}), {
        node,
        code: "loom.removed-organization-context",
      });
      continue;
    }
    if (node.name !== CURRENT_TENANT_ACCESSOR) continue;
    const chain = node.$container;
    const first = isPostfixChain(chain) && chain.head === node ? chain.suffixes[0] : undefined;
    if (first) {
      const shape = isMemberSuffix(first)
        ? `currentTenant.${first.member}${first.call ? "(…)" : ""}`
        : "currentTenant";
      accept("error", diagMessage("loom.tenant-context-surface#member", { shape }), {
        node,
        code: "loom.tenant-context-surface",
      });
      continue;
    }
    const uiHost = AstUtils.getContainerOfType(
      node,
      (n) => isUi(n) || isPage(n) || isComponent(n) || isStoreDecl(n),
    );
    if (uiHost) {
      accept("error", diagMessage("loom.tenant-context-surface#frontend"), {
        node,
        code: "loom.tenant-context-surface",
      });
    }
  }
}
