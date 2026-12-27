// -------------------------------------------------------------------------
// Store checks (named-actions-and-stores.md §3, Stage 5) — gates on the
// fully-resolved `StoreIR` + the page/component action bodies that reference
// stores:
//
//   loom.store-action-view-effect    — a store action calls a view-scoped
//        effect (`navigate`/`toast`); those need a router/socket only a
//        page/component has (§3.2).
//   loom.store-init-not-constant      — a store field's initializer is not a
//        constant the shared React/Vue/Svelte/Angular store renderer can emit
//        (`ir/util/store-init.ts`); it would otherwise boot at the type's zero.
//   loom.store-state-inline-write     — a page/component action writes a store
//        field inline (`Cart.lines := …`); store state changes only inside
//        store actions (§3.1, encapsulation).
//   loom.store-current-user-unbound   — a store action reads `currentUser` on a
//        frontend whose store module binds no session (react / vue / svelte /
//        angular / flutter); the page passes the value as a parameter.
//   (The former loom.store-lifetime-unsupported gate is retired — the
//        `persist: memory|local|session|url` ladder now ships on every
//        frontend; a bad value is caught at the AST tier as
//        loom.store-lifetime-invalid, validators/ui.ts.)
//   loom.store-lifetime-target-unsupported — FIELD-scoped residue of that
//        ladder on feliz / flutter: persistence there round-trips each cell
//        through an untyped slot, so a type with no total F# / Dart codec
//        would be silently dropped.  Its platform-wide arm is gone with the
//        last entry of `LIFETIME_UNSUPPORTED_PLATFORMS`.
//   loom.store-cross-store-on-liveview-invalid — a store action that calls
//        a DIFFERENT store's action, on a `phoenixLiveView` deployable.  The
//        LiveView projection seeds each used store as its OWN per-page assign
//        (`assign(:cart, %Cart{})`), so a pure store fn has no handle to a
//        sibling store's struct; same-store action→action composition is fine
//        (a pure in-module call), cross-store is not.  React/Zustand reaches
//        the sibling hook freely, so the gate is LiveView-scoped.
//
// (Stores on the Phoenix LiveView frontend ARE supported — the
// `loom.store-on-liveview-unsupported` gate was lifted once the HEEx target
// gained the store-module + per-page-assign projection.)
//
// Plus a store→store action-composition acyclicity check so a store's
// `update` graph stays well-founded (a store→page call is impossible by
// scope — a store action can't see page state — so it needs no code).
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  frameworksWithScope,
  platformHasUiScope,
  platformUiOwnedBy,
} from "../../../util/target-capabilities.js";
import type {
  ComponentIR,
  EnrichedLoomModel,
  PageIR,
  StmtIR,
  StoreIR,
} from "../../types/loom-ir.js";
import { stmtUsesCurrentUser } from "../../types/loom-ir.js";
import { allHostBodies } from "../../util/bodies.js";
import { classifyFelizAsyncEffect } from "../../util/feliz-async-effect.js";
import { felizPersistCodec } from "../../util/feliz-persist-codec.js";
import { type FlutterPersistTier, flutterPersistCodec } from "../../util/flutter-persist-codec.js";
import { storeInitNonConstant } from "../../util/store-init.js";
import { walkStmtsDeep } from "../../util/walk.js";

/** A store's `lifetime` as the persist classifier's tier.  `memory` never
 *  reaches the classifier (the loop skips it), so the fallback is inert. */
function flutterTierOf(lifetime: string): FlutterPersistTier {
  if (lifetime === "url") return "url";
  return lifetime === "persistSession" ? "session" : "local";
}

import type { LoomDiagnostic } from "./diagnostic.js";
import { mountedUis } from "./ui-framework-checks.js";

/** Frameworks whose store is a server-side, per-process struct. */
const SERVER_PROCESS_STORES = frameworksWithScope("stores:server-process");

/** The frontends whose store fields boot through the shared JS store
 *  renderer (`_frontend/store-field-init.ts`); Feliz, Flutter and LiveView
 *  render a store initializer through their own expression emitters. */
const JS_STORE_FRAMEWORKS = new Set(["react", "vue", "svelte", "angular"]);

/** The frontends whose store module has no session in scope: Feliz reads it off
 *  the program's one model, so it is not among them. */
const SESSIONLESS_STORE_FRAMEWORKS = new Set([...JS_STORE_FRAMEWORKS, "flutter"]);

// View-scoped effect builtins — illegal inside a store action (§3.2).  Mirrors
// `VIEW_EFFECT_BUILTINS` in ui-checks.ts (a store has no router/socket).
const VIEW_EFFECT_BUILTINS = new Set<string>(["navigate", "toast", "signOut"]);

/** Render a `StoreIR.lifetime` enum back to its `persist:` source keyword for
 *  diagnostics (`persistLocal` → `local`). */
function lifetimeKeyword(lifetime: StoreIR["lifetime"]): string {
  switch (lifetime) {
    case "persistLocal":
      return "local";
    case "persistSession":
      return "session";
    default:
      return lifetime; // "url" | "memory"
  }
}

/** Walk a statement block, invoking `visit` on every nested statement
 *  (descending into block-body lambdas inside call/assign args).
 *
 *  Rides `walk.ts`'s exhaustively `never`-checked `walkStmtsDeep` rather than
 *  the flat loop this used to be.  The old shallow walk said the action-body
 *  set was "flat in v1" — but the whole point of the census rule (CLAUDE.md,
 *  "No hand-rolled IR walks") is that such a walk drifts SILENTLY the moment
 *  the IR grows a nesting site: a `match await` inside a `match` arm was
 *  invisible to every gate below, so it reached the emitters ungated. */
/** The actions of one page, component or store, each with its statements. */
function actionsOf(
  host: PageIR | ComponentIR | StoreIR,
): { name: string; body: readonly StmtIR[] }[] {
  const out: { name: string; body: readonly StmtIR[] }[] = [];
  allHostBodies(host, (b) => {
    if (b.kind === "action" && b.form === "stmts") out.push({ name: b.decl.name, body: b.stmts });
  });
  return out;
}

function forEachStmt(stmts: readonly StmtIR[], visit: (s: StmtIR) => void): void {
  for (const s of stmts) walkStmtsDeep(s, visit);
}

export function validateStores(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const sys of loom.systems) {
    // loom.store-init-not-constant — a store field on a JS-family frontend
    // whose initializer the shared store renderer cannot emit as a constant.
    const jsStoreUis = new Set<string>();
    for (const d of sys.deployables)
      for (const { ui, fw } of mountedUis(sys, d))
        if (JS_STORE_FRAMEWORKS.has(fw)) jsStoreUis.add(ui.name);
    for (const ui of sys.uis) {
      if (!jsStoreUis.has(ui.name)) continue;
      for (const store of ui.stores) {
        for (const f of store.state) {
          const bad = f.init ? storeInitNonConstant(f.init) : undefined;
          if (!bad) continue;
          const where = `store '${store.name}'`;
          diags.push({
            severity: "error",
            code: "loom.store-init-not-constant",
            message: diagMessage("loom.store-init-not-constant", {
              name: f.name,
              kind: bad.kind,
            }),
            source: where,
          });
        }
      }
    }

    // loom.store-current-user-unbound
    const sessionless = new Set<string>();
    for (const d of sys.deployables)
      for (const { ui, fw } of mountedUis(sys, d))
        if (SESSIONLESS_STORE_FRAMEWORKS.has(fw)) sessionless.add(ui.name);
    for (const ui of sys.uis) {
      if (!sessionless.has(ui.name)) continue;
      for (const store of ui.stores) {
        for (const action of actionsOf(store)) {
          if (!action.body.some(stmtUsesCurrentUser)) continue;
          const where = `store '${store.name}'`;
          diags.push({
            severity: "error",
            code: "loom.store-current-user-unbound",
            message: diagMessage("loom.store-current-user-unbound", {
              where,
              name: action.name,
            }),
            source: where,
          });
        }
      }
    }

    // ui-name → its stores, for the deployable-pairing (LiveView) check.
    const storesByUi = new Map<string, StoreIR[]>();
    for (const ui of sys.uis) {
      if (ui.stores.length > 0) storesByUi.set(ui.name, ui.stores);
      const storeNames = new Set(ui.stores.map((s) => s.name));

      for (const store of ui.stores) {
        const where = `store '${store.name}'`;

        // The lifetime ladder (`persist: memory|local|session|url`) now ships
        // on every frontend, so the former `loom.store-lifetime-unsupported`
        // gate is retired.  A malformed `persist:` value is rejected earlier at
        // the AST tier (`loom.store-lifetime-invalid`, validators/ui.ts).

        // loom.store-url-field-invalid — a `persist: url` store reflects its
        // fields into query params, which carry only scalars.  Arrays and nested
        // entity/value-object fields have no faithful, round-trippable query
        // encoding in v1, so reject them loudly rather than silently drop them
        // from the sync (frontend-state-management.md §3.1).
        if (store.lifetime === "url") {
          for (const f of store.state) {
            const k = f.type.kind;
            if (k === "array" || k === "entity" || k === "valueobject") {
              diags.push({
                severity: "error",
                code: "loom.store-url-field-invalid",
                message: diagMessage("loom.store-url-field-invalid", {
                  where,
                  name: f.name,
                  k,
                }),
                source: where,
              });
            }
          }
        }

        // loom.store-action-view-effect — a store action may not call a
        // view-scoped effect; the calling page owns navigation (§3.2).
        for (const action of actionsOf(store)) {
          forEachStmt(action.body, (s) => {
            if (
              s.kind === "call" &&
              VIEW_EFFECT_BUILTINS.has(s.name) &&
              s.target !== "store-action"
            ) {
              diags.push({
                severity: "error",
                code: "loom.store-action-view-effect",
                message: diagMessage("loom.store-action-view-effect", {
                  where,
                  name: action.name,
                  sName: s.name,
                }),
                source: where,
              });
            }
          });
        }
      }

      // store→store action-composition acyclicity.  Build the call graph
      // (store-action → store-actions it calls) and reject any cycle so each
      // store's `update` reduction stays well-founded (§8.4).  Keyed by
      // `<store>.<action>` so two stores' same-named actions don't collide.
      const edges = new Map<string, Set<string>>();
      for (const store of ui.stores) {
        for (const action of actionsOf(store)) {
          const from = `${store.name}.${action.name}`;
          const outs = new Set<string>();
          forEachStmt(action.body, (s) => {
            if (s.kind === "call" && s.target === "store-action" && s.store) {
              outs.add(`${s.store}.${s.name}`);
            }
          });
          edges.set(from, outs);
        }
      }
      const reported = new Set<string>();
      const onStack = new Set<string>();
      const visited = new Set<string>();
      const walk = (node: string, path: string[]): void => {
        if (onStack.has(node)) {
          // Found a back-edge — report the cycle once (anchored at the
          // store whose action closes it).
          if (!reported.has(node)) {
            reported.add(node);
            diags.push({
              severity: "error",
              code: "loom.store-action-cycle",
              message: diagMessage("loom.store-action-cycle", {
                node,
                path: [...path, node].join(" → "),
              }),
              source: node,
            });
          }
          return;
        }
        if (visited.has(node)) return;
        onStack.add(node);
        for (const next of edges.get(node) ?? []) walk(next, [...path, node]);
        onStack.delete(node);
        visited.add(node);
      };
      for (const node of edges.keys()) walk(node, []);

      // loom.store-state-inline-write — a page/component action that writes a
      // store field inline (`Cart.lines := …`).  After lowering, such a write
      // is an assign/add/remove whose root path segment is a store name (a
      // store action's own writes use the bare field name, never `Store.field`).
      const checkInlineWrites = (
        actions: readonly { name: string; body: readonly StmtIR[] }[],
        surfaceWhere: string,
      ): void => {
        for (const action of actions) {
          forEachStmt(action.body, (s) => {
            if (
              (s.kind === "assign" || s.kind === "add" || s.kind === "remove") &&
              s.target.segments.length >= 2 &&
              storeNames.has(s.target.segments[0]!)
            ) {
              const [storeSeg, fieldSeg] = s.target.segments;
              diags.push({
                severity: "error",
                code: "loom.store-state-inline-write",
                message: diagMessage("loom.store-state-inline-write", {
                  surfaceWhere,
                  name: action.name,
                  storeSeg,
                  fieldSeg,
                }),
                source: surfaceWhere,
              });
            }
          });
        }
      };
      for (const page of ui.pages) checkInlineWrites(actionsOf(page), `page '${page.name}'`);
      for (const comp of ui.components) {
        checkInlineWrites(actionsOf(comp), `component '${comp.name}'`);
      }
    }

    // loom.store-cross-store-on-liveview-invalid — a ui mounted by a
    // `phoenixLiveView` deployable whose store has an action that calls a
    // DIFFERENT store's action.  The HEEx projection seeds each used store as
    // its own per-page assign (`assign(:cart, %Cart{})`) and renders a store
    // action as a pure `def <action>(%__MODULE__{} = state, …)` fn — which has
    // no handle to a sibling store's struct.  Same-store action→action calls
    // are fine (a pure in-module call); cross-store is gated here so the HEEx
    // store emitter never mis-emits an unbound reference.
    for (const dep of sys.deployables) {
      const mounted = [dep.uiName, ...(dep.hostedUiNames ?? [])].filter((n): n is string => !!n);
      for (const uiName of mounted) {
        const stores = storesByUi.get(uiName);
        if (!stores || stores.length === 0) continue;
        const ui = sys.uis.find((u) => u.name === uiName);
        const isLiveView =
          SERVER_PROCESS_STORES.has(dep.uiFramework ?? "") ||
          SERVER_PROCESS_STORES.has(ui?.framework ?? "");
        if (!isLiveView) continue;
        // loom.store-lifetime-liveview-invalid — the persistence tiers of
        // the lifetime ladder don't map onto a server-rendered LiveView store:
        // `local`/`session` are browser storage (no server-side equivalent),
        // and `url` needs page-level `handle_params`/`push_patch` wiring the
        // per-process struct module can't own.  v1 supports `memory` on
        // LiveView; the rest ship on the SPA frontends (React/Vue/Svelte/
        // Angular).  A LiveView store therefore stays in-memory.
        for (const store of stores) {
          if (store.lifetime !== "memory") {
            const where = `store '${store.name}'`;
            diags.push({
              severity: "error",
              code: "loom.store-lifetime-liveview-invalid",
              message: diagMessage("loom.store-lifetime-liveview-invalid", {
                where,
                lifetime: lifetimeKeyword(store.lifetime),
              }),
              source: where,
            });
          }
          for (const action of actionsOf(store)) {
            forEachStmt(action.body, (s) => {
              if (
                s.kind === "call" &&
                s.target === "store-action" &&
                s.store &&
                s.store !== store.name
              ) {
                const where = `store '${store.name}' action '${action.name}'`;
                diags.push({
                  severity: "error",
                  code: "loom.store-cross-store-on-liveview-invalid",
                  message: diagMessage("loom.store-cross-store-on-liveview-invalid", {
                    where,
                    store: s.store,
                    name: s.name,
                    storeName: store.name,
                    actionName: action.name,
                  }),
                  source: where,
                });
              }
            });
          }
        }
      }
    }

    // loom.store-lifetime-target-unsupported — FIELD-SCOPED now, on the two
    // frontends whose `persist:` implementation crosses an UNTYPED boundary.
    //
    // The platform-wide arm of this code is GONE.  It named a frontend whose
    // store emitter ignored `persist:` outright and built an in-memory store
    // regardless, and `LIFETIME_UNSUPPORTED_PLATFORMS` was the ratchet holding
    // it: the task that implements the ladder on a target deletes that target's
    // entry in the same PR.  Both remaining entries have now been deleted —
    // feliz by `generator/feliz/store-persist.ts` (Web Storage hydration at
    // `init`, an `updateWithPersist` write-back wrapper, a `popstate` Elmish
    // subscription for the `url` tier) and flutter by
    // `generator/flutter/store-persist.ts` (a shared_preferences seed + a
    // `ref.listenSelf` mirror, `Uri.base` / `SystemNavigator` for the `url`
    // tier).  The ladder ships on every frontend, so the set drained to empty
    // and its arm went with it rather than lingering as unreachable code.
    //
    // What SURVIVES on those two is narrower and per FIELD.  Persistence there
    // round-trips each cell through an untyped slot — a raw string out of Web
    // Storage / the query string, converted in F#; a `dynamic` out of the
    // decoded blob, in Dart — so a field type rides the ladder only when that
    // language's codec has a TOTAL conversion for it.  On feliz that leaves out
    // datetime / duration / guid / enum / entity / value object (and arrays of
    // them); on flutter, json / File / entity / value object / optional.  Those
    // cells would be silently dropped from the stored state, so they are named
    // loudly instead — and the same ratchet applies: widen the codec table,
    // delete the platform's block here.
    //
    // Scoped by the deployable's OWN platform table (its `stores:persist-*`
    // scope): Feliz and Flutter each self-host only their own framework, and a
    // backend embedding a bundle does not run that bundle's store codec.
    for (const dep of sys.deployables) {
      if (!platformHasUiScope(dep.platform, "stores:persist-fsharp-codec")) continue;
      const mounted = [dep.uiName, ...(dep.hostedUiNames ?? [])].filter((n): n is string => !!n);
      for (const uiName of mounted) {
        for (const store of storesByUi.get(uiName) ?? []) {
          if (store.lifetime === "memory") continue;
          for (const f of store.state) {
            if (felizPersistCodec(f.type)) continue;
            const where = `store '${store.name}'`;
            diags.push({
              severity: "error",
              code: "loom.store-lifetime-target-unsupported",
              message: diagMessage("loom.store-lifetime-target-unsupported#field", {
                where,
                name: f.name,
                lifetime: lifetimeKeyword(store.lifetime),
              }),
              source: where,
            });
          }
        }
      }
    }

    for (const dep of sys.deployables) {
      if (!platformHasUiScope(dep.platform, "stores:persist-dart-codec")) continue;
      const mounted = [dep.uiName, ...(dep.hostedUiNames ?? [])].filter((n): n is string => !!n);
      for (const uiName of mounted) {
        for (const store of storesByUi.get(uiName) ?? []) {
          if (store.lifetime === "memory") continue;
          for (const f of store.state) {
            // The TIER matters for one shape: a nullable cell round-trips
            // through the blob but not through the query string, because
            // `hydrateFromUrl` re-seeds via `copyWith`, which cannot set a cell
            // to null.  Passing it keeps the gate and the emitter reading the
            // same classifier rather than two.
            if (flutterPersistCodec(f.type, flutterTierOf(store.lifetime))) continue;
            const where = `store '${store.name}'`;
            diags.push({
              severity: "error",
              code: "loom.store-lifetime-target-unsupported",
              message: diagMessage("loom.store-lifetime-target-unsupported#flutter-field", {
                where,
                name: f.name,
                lifetime: lifetimeKeyword(store.lifetime),
              }),
              source: where,
            });
          }
        }
      }
    }

    // Every aggregate name reachable in this system — the shared async-effect
    // classifier resolves the awaited op's aggregate + success variant against it.
    const aggregateNames = new Set<string>();
    for (const sd of sys.subdomains ?? []) {
      for (const c of sd.contexts ?? [])
        for (const a of c.aggregates ?? []) aggregateNames.add(a.name);
    }
    for (const dep of sys.deployables) {
      if (
        !platformUiOwnedBy(
          dep.platform,
          "stmt:match-await@component-action",
          "loom.feliz-async-effect-unsupported",
        )
      ) {
        continue;
      }
      const mounted = [dep.uiName, ...(dep.hostedUiNames ?? [])].filter((n): n is string => !!n);
      for (const uiName of mounted) {
        // async-effect gate — loom.feliz-async-effect-unsupported.  A frontend
        // `match await <op>()` (async-actions-and-effects.md Stage 2) lowers to a
        // `variant-match` statement.  On a PAGE the Feliz MVU renderer handles the
        // full shape: an aggregate instance op with or without params, ONE OR MORE
        // named arms (success aggregate + named error variants, reified from the
        // RFC-7807 `type` URI), and an OPTIONAL `else` — projected to a
        // trigger→result MVU pair with a tagged-union decoder.
        //
        // ONE FELIZ-SPECIFIC case stays gated here: a COMPONENT host — the
        // Feliz generator projects async effects only on pages (a component isn't
        // walked for them, so gating avoids a silent drop).
        //
        // The SUBJECT shape used to be gated here too, as the second Feliz case.
        // It was never Feliz-specific (audit F66): the identical model reports
        // `0 error(s), 0 warning(s)` on React and emits `await
        // Promise.reject(new Error("no remote op for variant-match"))`, and
        // crashes the LiveView emitter outright.  It is now the target-agnostic
        // `loom.async-effect-subject-unsupported` above, so this arm reports the
        // component-host limitation only — and only when the subject is
        // otherwise fine, so one statement never draws two diagnostics.
        //
        // The route-id requirement is NOT here: a paramless-page instance-op
        // `match await` is invalid on EVERY frontend (no record in scope), so it is
        // rejected by the target-agnostic `loom.instance-effect-needs-route-id`
        // (ui-checks.ts, M-T6.17) — not double-gated as a Feliz quirk.
        const ui = sys.uis.find((u) => u.name === uiName);
        if (!ui) continue;
        const apiParamNames = new Set(ui.apiParams.map((p) => p.name));
        const hosts: {
          where: string;
          kind: "page" | "component";
          actions: readonly { name: string; body: readonly StmtIR[] }[];
        }[] = [
          ...ui.pages.map((p) => ({
            where: `page '${p.name}'`,
            kind: "page" as const,
            actions: actionsOf(p),
          })),
          ...ui.components.map((c) => ({
            where: `component '${c.name}'`,
            kind: "component" as const,
            actions: actionsOf(c),
          })),
        ];
        for (const host of hosts) {
          for (const action of host.actions) {
            forEachStmt(action.body, (s) => {
              if (s.kind !== "variant-match") return;
              const cls = classifyFelizAsyncEffect(s, apiParamNames, aggregateNames);
              // A page projects the effect.  A component is not projected by the
              // Feliz generator, so it gates — but an unsupported SUBJECT is the
              // target-agnostic gate's business, and reporting both would name
              // two blockers for one statement.
              if (host.kind !== "component" || !cls.supported) return;
              const where = `${host.where} action '${action.name}'`;
              const reason =
                "it is hosted by a component — the Feliz generator projects async effects only on " +
                "pages; move it to a page action";
              diags.push({
                severity: "error",
                code: "loom.feliz-async-effect-unsupported",
                message: diagMessage("loom.feliz-async-effect-unsupported", {
                  where,
                  uiName,
                  name: dep.name,
                  reason,
                }),
                source: where,
              });
            });
          }
        }
      }
    }

    // loom.async-effect-subject-unsupported — the TARGET-AGNOSTIC gate on the
    // awaited SUBJECT (audit F66).
    //
    // `match await <subject> { … }` lowers to a `variant-match` statement, and
    // EVERY frontend renderer resolves the subject the same way: an aggregate
    // instance operation, optionally api-qualified.  None of them renders
    // anything else — and each failed differently, none of them honestly:
    //
    //   react / vue / svelte / angular — `walker-core`'s `tryDetectApiHook`
    //     returns nothing, so the target emits `await Promise.reject(new
    //     Error("no remote op for variant-match"))`: a guaranteed unhandled
    //     rejection on every invocation, from a `.ddd` reporting `0 error(s),
    //     0 warning(s)`.  The fallback is commented as "a typed placeholder …
    //     so the statement is never dropped" — the intent was to avoid a silent
    //     drop and the result was a runtime bomb.
    //   phoenixLiveView — `heex-walker-core`'s `renderVariantMatchStmt` THROWS
    //     at codegen ("a subject the LiveView emitter cannot resolve to an
    //     aggregate operation"), i.e. a generator crash on a validated model.
    //   feliz / flutter — honestly refused, but behind a PLATFORM check, which
    //     is what made the same model legal on React and illegal on Feliz.
    //
    // `classifyFelizAsyncEffect` (`ir/util/feliz-async-effect.ts`) was already
    // an IR-pure, target-neutral classifier of exactly this predicate; this is
    // the promotion the audit asked for, not a new analysis.  It stays the
    // owner of a bad statement SUBJECT: the statement form's `subjectType` is
    // a union only for the supported awaited-op shape (typed by the single
    // typing pass, M-T5.47; gated by M-T5.43 V14), so `validateVariantMatch` runs the variant
    // gates on a union subject and leaves every other subject to this
    // SHAPE-based gate, which needs no type resolution.
    //
    // Scoped by the SET of mounted ui names, not by deployable × ui: two
    // deployables can serve the same bundle (a `web` deployable rendering the ui its
    // backend also mounts), and the answer is a property of the ui, so a
    // deployable loop would report one statement twice.
    const mountedUiNames = new Set<string>();
    for (const dep of sys.deployables) {
      for (const n of [dep.uiName, ...(dep.hostedUiNames ?? [])]) if (n) mountedUiNames.add(n);
    }
    for (const uiName of mountedUiNames) {
      const ui = sys.uis.find((u) => u.name === uiName);
      if (!ui) continue;
      // `?? []` — this loop reaches EVERY mounted ui, incl. the LiveView /
      // embedded hosts whose uis need no api handle at all.
      const apiParamNames = new Set((ui.apiParams ?? []).map((p) => p.name));
      const hosts: {
        where: string;
        actions: readonly { name: string; body: readonly StmtIR[] }[];
      }[] = [
        ...ui.pages.map((p) => ({ where: `page '${p.name}'`, actions: actionsOf(p) })),
        ...ui.components.map((c) => ({ where: `component '${c.name}'`, actions: actionsOf(c) })),
      ];
      for (const host of hosts) {
        for (const action of host.actions) {
          forEachStmt(action.body, (st) => {
            if (st.kind !== "variant-match") return;
            const cls = classifyFelizAsyncEffect(st, apiParamNames, aggregateNames);
            if (cls.supported) return;
            const where = `${host.where} action '${action.name}'`;
            diags.push({
              severity: "error",
              code: "loom.async-effect-subject-unsupported",
              message: diagMessage("loom.async-effect-subject-unsupported", {
                uiName,
                reason: cls.reason,
              }),
              source: where,
            });
          });
        }
      }
    }

    // loom.flutter-async-effect-unsupported — the SAME component-host limitation
    // as the Feliz arm above, on the frontend that fails it SILENTLY.
    //
    // `flutter/component-emit.ts`'s `candidates()` filters out every component
    // with a `variant-match` action (`hasAsyncEffectAction`) because an async
    // effect needs the page shell's notifier + route id.  A filtered component
    // emits NO widget at all, and every call site of it renders
    // `SizedBox.shrink() /* unknown layout component */` — the component, its
    // body, and its effect vanish from the app with no diagnostic, no comment in
    // the Dart, and a clean `flutter analyze`.  Feliz gates the identical
    // limitation honestly; Flutter did not, so the same `.ddd` was refused on one
    // target and silently emptied on the other.
    //
    // ONLY the component host gates: a PAGE-level `match await` renders fine on
    // Flutter (the page notifier owns the effect), so — unlike the Feliz arm —
    // there is no subject-shape classification here.  The Flutter filter keys on
    // the statement KIND alone, and this gate mirrors exactly that.
    //
    // Scoped by the deployable's own platform table, whose
    // `stmt:match-await@component-action` row this check owns; the row moves to
    // `supported` when the Flutter component emitter grows the async-effect
    // path.
    for (const dep of sys.deployables) {
      if (
        !platformUiOwnedBy(
          dep.platform,
          "stmt:match-await@component-action",
          "loom.flutter-async-effect-unsupported",
        )
      ) {
        continue;
      }
      const mounted = [dep.uiName, ...(dep.hostedUiNames ?? [])].filter((n): n is string => !!n);
      for (const uiName of mounted) {
        const ui = sys.uis.find((u) => u.name === uiName);
        if (!ui) continue;
        for (const comp of ui.components) {
          for (const action of actionsOf(comp)) {
            forEachStmt(action.body, (s) => {
              if (s.kind !== "variant-match") return;
              const where = `component '${comp.name}' action '${action.name}'`;
              diags.push({
                severity: "error",
                code: "loom.flutter-async-effect-unsupported",
                message: diagMessage("loom.flutter-async-effect-unsupported", {
                  where,
                  uiName,
                  name: dep.name,
                }),
                source: where,
                origin: comp.origin,
              });
            });
          }
        }
      }
    }
  }
}
