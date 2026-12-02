// ---------------------------------------------------------------------------
// `loom.target-frozen-unsupported` — a construct added after the target freeze,
// used on a frozen target.
//
// `src/util/post-freeze-constructs.ts` lists the constructs the frozen targets
// do not render.  This check walks each deployable once and refuses every use
// of one of them on a frozen target: on the backend when the deployable's
// platform is frozen, on a ui when its framework or its design pack is.  The
// verdict is read from the target facts (`src/platform/target-facts.ts`), not
// from a per-target row, so freezing or unfreezing a target needs no edit
// here, and a construct added after the freeze needs no edit under a frozen
// target's directory.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { backendPlatformNames, factsFor } from "../../../platform/metadata.js";
import {
  frameworkFacts,
  PACK_FAMILY_FACTS,
  uiFrameworkNames,
} from "../../../platform/target-facts.js";
import { BUILTIN_AGGREGATES } from "../../../util/builtin-aggregates.js";
import { parseBuiltinDesignRef } from "../../../util/builtin-formats.js";
import {
  POST_FREEZE_CONSTRUCTS,
  type PostFreezeConstruct,
} from "../../../util/post-freeze-constructs.js";
import { appliesProducerPolicy, gatheredRead, subdomainLookup } from "../../plan/gathered-read.js";
import type { BoundedContextIR, DeployableIR, SystemIR, UiIR } from "../../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import type { ConstructUse } from "./target-capability-checks.js";
import { mountedUis } from "./ui-framework-checks.js";

/** How one post-freeze construct is found in a model.  A construct carries a
 *  backend detector, a ui detector, or both. */
export interface PostFreezeRow {
  /** The construct as the author wrote it, for the message (`` `undo` steps``). */
  readonly label: string;
  readonly backend?: (ctx: BoundedContextIR, sys: SystemIR, d: DeployableIR) => ConstructUse[];
  readonly ui?: (ui: UiIR, sys: SystemIR) => ConstructUse[];
}

/** Where each post-freeze construct is used.  A `Record` over the union, so a
 *  construct cannot be listed without its detector. */
export const POST_FREEZE_ROWS: Readonly<Record<PostFreezeConstruct, PostFreezeRow>> = {
  "stmt:asTenant@workflow": {
    label: "`as tenant` blocks",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      const bodies = [
        ...(ctx.workflows ?? []).flatMap((wf) => [
          ...wf.creates.map((c) => ({
            what: `workflow '${wf.name}'`,
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
            s: c.statements,
          })),
          ...(wf.subscriptions ?? []).map((on) => ({
            what: `workflow '${wf.name}'`,
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
            s: on.statements,
          })),
        ]),
        ...(ctx.commandHandlers ?? []).map((h) => ({
          what: `commandHandler '${h.name}'`,
          source: `${ctx.name}/${h.name}`,
          origin: undefined,
          s: h.statements,
        })),
      ];
      for (const b of bodies) {
        for (const top of b.s) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "as-tenant")
              uses.push({ what: b.what, source: b.source, origin: b.origin });
          });
        }
      }
      return uses;
    },
  },
  "read:producerPolicy@projection": {
    label: "another context's read gate or a joined aggregate's masks",
    backend: (ctx, sys, d) => {
      const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
      const subdomainOf = subdomainLookup(sys);
      const uses: ConstructUse[] = [];
      for (const p of ctx.projections ?? []) {
        const read = gatheredRead(p, ctx, {
          contexts,
          subdomainOf,
          deployment: { sys, dep: d },
        });
        const s = read.find(appliesProducerPolicy);
        if (!s) continue;
        uses.push({
          what: `projection '${ctx.name}.${p.name}' (reading '${s.context}.${s.aggregate.name}')`,
          source: `${ctx.name}/projection/${p.name}`,
          origin: p.origin,
        });
      }
      return uses;
    },
  },
  "aggregate:builtin@context": {
    label: "the built-in aggregates (`DeadLetter`)",
    backend: (ctx) => {
      const names = builtinNamesIn(ctx);
      return names.length === 0
        ? []
        : [
            {
              what: `context '${ctx.name}' (naming ${quoted(names)})`,
              source: ctx.name,
              origin: ctx.origin,
            },
          ];
    },
    ui: (ui) => {
      const names = builtinNamesIn(ui);
      return names.length === 0
        ? []
        : [
            {
              what: `ui '${ui.name}' (naming ${quoted(names)})`,
              source: ui.name,
              origin: undefined,
            },
          ];
    },
  },
};

const quoted = (names: readonly string[]): string => names.map((n) => `'${n}'`).join(", ");

/** The built-in declaration names (an aggregate, its repository, its response
 *  record) a lowered context or ui names, in a stable order.  A built-in's own
 *  declaration is not in a frozen-hosted context (enrichment keeps it only
 *  where a live backend serves it), so any name left is a use.  A string
 *  literal is text, not a use. */
function builtinNamesIn(root: unknown): string[] {
  const names = new Set(BUILTIN_AGGREGATES.flatMap((b) => [b.name, b.repository, b.response]));
  const hit = new Set<string>();
  const seen = new Set<unknown>();
  const visit = (v: unknown): void => {
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if ((v as { kind?: unknown }).kind === "literal") return;
    for (const [key, child] of Object.entries(v)) {
      if (key === "origin") continue;
      if (typeof child === "string") {
        if (names.has(child)) hit.add(child);
      } else visit(child);
    }
  };
  visit(root);
  return [...hit].sort();
}

/** The live ui frameworks, each with its live design packs, for the message. */
function liveUiTargets(): string {
  const packs = Object.entries(PACK_FAMILY_FACTS)
    .filter(([, f]) => !f.frozen)
    .map(([family]) => family);
  return uiFrameworkNames()
    .filter((fw) => frameworkFacts(fw)?.frozen === false)
    .map((fw) => (frameworkFacts(fw)?.designSlot === "pack" ? `${fw} (${packs.join(", ")})` : fw))
    .join(", ");
}

/** The live backends, for the message. */
function liveBackends(): string {
  return backendPlatformNames()
    .filter((p) => factsFor(p)?.frozen === false)
    .join(", ");
}

/** The frozen target a ui renders through, or `undefined` when it is live:
 *  its framework, else its built-in design pack. */
function frozenUiTarget(fw: string, d: DeployableIR): string | undefined {
  if (frameworkFacts(fw)?.frozen) return `ui framework ${fw}`;
  const family = d.design ? parseBuiltinDesignRef(d.design)?.family : undefined;
  if (family && PACK_FAMILY_FACTS[family]?.frozen) return `design pack ${family}`;
  return undefined;
}

function refuse(
  diags: LoomDiagnostic[],
  row: PostFreezeRow,
  use: ConstructUse,
  d: DeployableIR,
  target: string,
  rendered: string,
): void {
  diags.push({
    severity: "error",
    code: "loom.target-frozen-unsupported",
    message: diagMessage("loom.target-frozen-unsupported", {
      what: use.what,
      construct: row.label,
      dName: d.name,
      target,
      rendered,
    }),
    source: use.source,
    origin: use.origin,
  });
}

/** Refuse every use of a post-freeze construct on a frozen target.  `rows`
 *  defaults to the shipped list; a test passes its own. */
export function validateFrozenTargets(
  sys: SystemIR,
  diags: LoomDiagnostic[],
  constructs: readonly string[] = POST_FREEZE_CONSTRUCTS,
  rows: Readonly<Record<string, PostFreezeRow>> = POST_FREEZE_ROWS,
): void {
  if (constructs.length === 0) return;
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);
  for (const d of sys.deployables) {
    const backendFrozen = factsFor(d.platform)?.frozen === true;
    const uis = mountedUis(sys, d);
    for (const construct of constructs) {
      const row = rows[construct];
      if (!row) continue;
      if (row.backend && backendFrozen) {
        for (const ctxName of d.contextNames) {
          const ctx = ctxByName.get(ctxName);
          if (!ctx) continue;
          for (const use of row.backend(ctx, sys, d)) {
            refuse(diags, row, use, d, `platform ${d.platform}`, liveBackends());
          }
        }
      }
      if (row.ui) {
        for (const { ui, fw } of uis) {
          const target = frozenUiTarget(fw, d);
          if (target === undefined) continue;
          for (const use of row.ui(ui, sys)) refuse(diags, row, use, d, target, liveUiTargets());
        }
      }
    }
  }
}
