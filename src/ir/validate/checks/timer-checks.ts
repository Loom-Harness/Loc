// -------------------------------------------------------------------------
// Timer-source checks (scheduling.md) — `timerSource` fires a plain
// event on a wall-clock cadence, which workflows react to via the existing
// `on`/`create … by` triggers.  These gates keep the "time as an event source"
// model safe: the for-event must be a dedicated infrastructure tick (not a
// domain event some aggregate also emits), the owning deployable must bind a
// relational `state` resource (the single-fire advisory lock needs Postgres),
// the for-event carries no tenant (a timer fires in none),
// exactly one cadence field is set and is well-formed, and something actually
// reacts to the tick.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { descriptorFor } from "../../../platform/metadata.js";
import { timerOwner, timerTickEndpoints } from "../../enrich/hosting-facts.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  FieldIR,
  SystemIR,
  TimerSourceIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { eventKey, reactedEvents } from "../../util/event-key.js";
import { eventOrg } from "../../util/tenant-stance.js";
import { walkStmtsDeep, workflowEmits } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** Every event name that appears as an `emit` operand in any body of a
 *  context.  A timer's for-event must NOT be in this set (it is
 *  infrastructure-emitted only). */
function collectEmittedEvents(ctx: BoundedContextIR): Set<string> {
  const out = new Set<string>();
  eachContextBody(
    ctx,
    {
      expr: "an expression cannot emit",
      test: "a test body runs under the test runner, never in the deployed app",
    },
    (b) => {
      if (b.form === "stmts") {
        for (const top of b.stmts) {
          walkStmtsDeep(top, (s) => {
            if (s.kind === "emit") out.add(s.eventName);
          });
        }
      } else if (b.form === "workflow") {
        for (const e of workflowEmits(b.stmts)) out.add(e.eventName);
      }
    },
  );
  return out;
}

/** Resolve the deployable that owns a timer's emission — the DB owner of the
 *  for-event's context.  Derived from the subdomain's enrichment-computed
 *  `migrationsOwner` (the single-fire lock owner and the DB owner coincide). */
const timerOwnerDeployable = timerOwner;

export function validateTimerSources(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const timers = sys.timerSources ?? [];
  if (timers.length === 0) return;

  // Index every context by name (cheap, reused across timers).
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sub of sys.subdomains) for (const c of sub.contexts) ctxByName.set(c.name, c);

  for (const ts of timers) {
    const ctx = ctxByName.get(ts.context);
    const eventDecl = ctx?.events.find((e) => e.name === ts.event);

    // ── loom.timer-event-shape ──────────────────────────────────────────────
    // `for:` names the event by its bare name, which must mean one that runs.
    const hosts = [...ctxByName.values()].filter(
      (c) =>
        c.events.some((e) => e.name === ts.event) &&
        sys.deployables.some((d) => d.contextNames.includes(c.name)),
    );
    if (hosts.length > 1) {
      diags.push({
        severity: "error",
        code: "loom.timer-event-shape",
        message: diagMessage("loom.timer-event-shape#two-contexts", {
          name: ts.name,
          event: ts.event,
          contexts: hosts.map((c) => `'${c.name}'`).join(" and "),
        }),
        source: sys.name,
      });
      continue;
    }
    if (ctx && eventDecl) {
      const emitted = collectEmittedEvents(ctx);
      if (emitted.has(ts.event)) {
        diags.push({
          severity: "error",
          code: "loom.timer-event-shape",
          message: diagMessage("loom.timer-event-shape#not-infrastructure-only", {
            name: ts.name,
            event: ts.event,
            ctxName: ctx.name,
          }),
          source: sys.name,
        });
      }
      // ── loom.timer-event-tenant ──────────────────────────────────────────────
      // A timer fires with no tenant, so its tick carries none: an event that
      // carries a tenant would be raised with no tenant to carry.  A reaction
      // enters each tenant with `with currentTenant = … { … }`.
      if (eventOrg(sys, eventDecl) === "org") {
        diags.push({
          severity: "error",
          code: "loom.timer-event-tenant",
          message: diagMessage("loom.timer-event-tenant", { name: ts.name, event: ts.event }),
          source: sys.name,
        });
      }
      // A tick is the time and nothing else (ruling 199): no field a
      // listener could route on, so it is listened to without a key.
      const isAt = (f: FieldIR): boolean =>
        f.name === "at" && f.type.kind === "primitive" && f.type.name === "datetime";
      const extra = eventDecl.fields.filter((f) => !isAt(f));
      if (extra.length > 0) {
        diags.push({
          severity: "error",
          code: "loom.timer-event-shape",
          message: diagMessage("loom.timer-event-shape#extra-fields", {
            event: ts.event,
            name: ts.name,
            fields: extra.map((f) => `'${f.name}'`).join(", "),
          }),
          source: sys.name,
        });
      }
      if (!eventDecl.fields.some(isAt)) {
        diags.push({
          severity: "warning",
          code: "loom.timer-event-shape",
          message: diagMessage("loom.timer-event-shape#no-at-field", {
            event: ts.event,
            name: ts.name,
          }),
          source: sys.name,
        });
      }
    }

    // (Cadence well-formedness — both/neither set, cron range, every floor +
    // cron-expressibility — is an AST-level check in
    // `src/language/validators/timer.ts`, where both raw grammar fields are
    // still visible.  Lowering discriminates the cadence to one, so "both set"
    // would be invisible here.)

    // ── loom.timer-needs-state ──────────────────────────────────────────────
    const owner = timerOwnerDeployable(sys, ts);
    const ownerDeployable = sys.deployables.find((d) => d.name === owner);
    if (ownerDeployable) {
      const needsDb = descriptorFor(ownerDeployable.platform).needsDb;
      if (!needsDb) {
        diags.push({
          severity: "error",
          code: "loom.timer-needs-state",
          message: diagMessage("loom.timer-needs-state#owner-binds-no-state", {
            name: ts.name,
            owner,
          }),
          source: sys.name,
        });
      }
    } else {
      diags.push({
        severity: "error",
        code: "loom.timer-needs-state",
        message: diagMessage("loom.timer-needs-state#context-has-no-db-owner", {
          name: ts.name,
          context: ts.context,
        }),
        source: sys.name,
      });
    }

    // ── loom.timer-source-unbound (warning) ─────────────────────────────────
    // A reactor on ANY deployable counts, so long as the tick can reach it:
    // in-process on the timer's own deployable, or over a channel carrying the
    // tick (whose binding `loom.channel-consumer-unwired` enforces).  Without
    // deployables (legacy single-project mode) the system's contexts decide.
    if (ctx) {
      if (sys.deployables.length === 0) {
        const reactedAnywhere = sys.subdomains.some((sub) =>
          sub.contexts.some((c) => reactedEvents(c).has(eventKey(ts.context, ts.event))),
        );
        if (!reactedAnywhere) pushUnbound(ts, sys, diags);
      } else {
        const { consumers, reachable } = timerTickEndpoints(sys, ts);
        if (consumers.length === 0) {
          pushUnbound(ts, sys, diags);
        } else if (reachable.length === 0) {
          diags.push({
            severity: "warning",
            code: "loom.timer-source-unbound",
            message: diagMessage("loom.timer-source-unbound#unreachable", {
              name: ts.name,
              event: ts.event,
              owner: owner ?? "?",
              consumers: consumers.map((d) => d.name).join(", "),
            }),
            source: sys.name,
          });
        }
      }
    }
  }
}

function pushUnbound(ts: TimerSourceIR, sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  diags.push({
    severity: "warning",
    code: "loom.timer-source-unbound",
    message: diagMessage("loom.timer-source-unbound", { name: ts.name, event: ts.event }),
    source: sys.name,
  });
}
