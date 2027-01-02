// Timeline(of: <entries>) — the entity's audit trail, rendered as an ordered
// list of what changed, when, and by whom.
//
// Consumes the `AuditEntry[]` a backend serves at `GET /<agg>/{id}/history`
// (docs/audit.md).  One entry per SUCCESSFUL command, oldest first; each
// carries `action` / `at` / `actor` plus a `changes` list of
// `{field, before, after}` derived at READ time from the row's two snapshots.
//
// Native markup — `<ol>`/`<li>`/`<time>`/`<dl>` — like `ProvenanceInfo`, and for
// the same reasons: no design-pack component to keep in sync across 13 packs,
// no client state, and semantics that carry their own accessibility.  A
// timeline IS an ordered list; saying so in HTML is better than styling a
// `<div>` to look like one.
//
// Two things the renderers deliberately do NOT do:
//
//   - They do not render `changes` as "field: null → value" for a create.  An
//     entry whose `changes` is empty (a command that touched only fields the
//     diff boundary excludes) still renders its header, because "someone ran
//     `recalc` at 14:02" is information even when nothing user-visible moved.
//   - They do not print the masked-field placeholder, because there isn't one:
//     a masked field's change is DROPPED server-side, not redacted, so the
//     client never learns it existed.  Nothing to render, by construction.

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { modelTextEntry } from "../../../util/model-text-key.js";
import { giveUp } from "../give-up.js";
import {
  type HistoryField,
  heldValueObject,
  historyActions,
  historyFields,
  historyShow,
} from "../history-rows.js";
import { localizedModelText, localizedPageChromeValue } from "../i18n-emit.js";
import { enumBadgeValueExpr } from "../model-text-sites.js";
import { nameFrom } from "../name-from.js";
import { isReferencePair } from "../reference-pair.js";
import { I18N_MODULE } from "../render-primitive.js";
import { namedArgValue, positionalArgs } from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import { emitExpr, testidAttr } from "../walker-core.js";
import { carriesDisplay } from "./controls.js";

export function emitTimeline(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Whole-primitive fork hook (Feliz/Flutter render their own markup), matching
  // `renderFileLink` / `renderProvenanceInfo`.
  const override = ctx.target.renderTimeline?.(call, ctx, depth);
  if (override != null) return override;

  const entriesArg = namedArgValue(call, "of") ?? positionalArgs(call)[0];
  if (!entriesArg)
    return giveUp(ctx.target, "loom.page-primitive-arg-missing", "Timeline: missing entries");
  const entries = guardedList(emitExpr(entriesArg, ctx));
  const testid = testidAttr(call, ctx);

  // Under i18n the timestamp formats in the ACTIVE locale (the one `t()` and
  // every pack formatter read), not the browser default.
  if (isReferencePair(ctx)) return liveTimeline(entriesArg, entries, testid, ctx);
  const locale = (): string =>
    ctx.i18nPrefix ? `${nameFrom(ctx, I18N_MODULE, "getLocale")}()` : "";
  switch (ctx.target.framework) {
    case "react":
      return reactTimeline(entries, testid, locale());
    case "vue":
      return vueTimeline(entries, testid, locale());
    case "svelte":
      return svelteTimeline(entries, testid, locale());
    case "angular":
      return angularTimeline(entries, testid);
    default:
      return giveUp(
        ctx.target,
        "loom.page-primitive-target-gap",
        `Timeline: not yet supported on ${ctx.target.framework}`,
      );
  }
}

/** The live frontend's section: `src/lib/timeline.tsx`, told the labels and the value
 *  kinds of the aggregate whose history the enclosing `QueryView` reads.  Without
 *  one (a page that got its entries another way) the names stand as words. */
function liveTimeline(of: ExprIR, entries: string, testid: string, ctx: WalkContext): string {
  const bound = of.kind === "member" ? of.receiver : of;
  const aggName = bound.kind === "ref" ? ctx.historyRows?.get(bound.name) : undefined;
  const agg = aggName === undefined ? undefined : ctx.aggregatesByName.get(aggName);
  const home = agg && ctx.model.homeOfAggregate(agg.name);
  const tag = nameFrom(ctx, "../lib/timeline", "Timeline");
  const props = [`entries={${entries}}`];
  if (agg && home) {
    const owner = ctx.model.modelTextType(agg.name, home);
    const label = (facet: "op" | "field", member: string): string => {
      const { key, defaultText } = modelTextEntry({ ...owner, facet, member });
      return localizedModelText(ctx, key, defaultText);
    };
    const shown = (name: string): boolean => {
      const other = ctx.aggregatesByName.get(name);
      return other !== undefined && carriesDisplay(other);
    };
    const members = ({ type, part }: HistoryField): readonly { readonly name: string }[] => {
      const vo = heldValueObject(type);
      if (vo) return findValueObjectInScope(home, vo)?.fields ?? [];
      return agg.parts.find((p) => p.name === part)?.fields ?? [];
    };
    const word = (name: string): string => localizedPageChromeValue(ctx, name);
    const field = (of: HistoryField): string => {
      const { name, type } = of;
      const held = members(of)
        .map((m) => m.name)
        .filter((m) => m !== "id");
      const show = historyShow(type, shown);
      const how = !show
        ? []
        : "as" in show
          ? show.as === "flag"
            ? [`text: (value) => (value === "true" ? ${word("yes")} : ${word("no")})`]
            : [`as: ${JSON.stringify(show.as)}`]
          : "ref" in show
            ? [`refers: ${JSON.stringify(show.ref)}`]
            : [`text: (value) => ${enumBadgeValueExpr(ctx, show.enum, "value")}`];
      const order = held.length > 1 ? [`members: ${JSON.stringify(held)}`] : [];
      return `${name}: { ${[`label: ${label("field", name)}`, ...how, ...order].join(", ")} }`;
    };
    props.push(
      `actions={{ ${historyActions(agg)
        .map((op) => `${op}: ${label("op", op)}`)
        .join(", ")} }}`,
      `fields={{ ${historyFields(agg).map(field).join(", ")} }}`,
    );
  }
  if (ctx.authUi) {
    ctx.usesCurrentUser = true;
    props.push("me={currentUser}");
  }
  return `<${tag} ${props.join(" ")}${testid} />`;
}

/** `(expr ?? [])` — the in-flight guard.  It matters: the history query has
 *  not resolved on first render, so the binding is undefined before the
 *  response lands and an unguarded iteration would throw.
 *
 *  Applied ONCE.  A `QueryView`'s data-lambda binding arrives ALREADY guarded
 *  on the targets whose read handle is nullable (`(orderHistory.data() ?? [])`
 *  on Angular, `(orderHistory.data ?? [])` on the others), and re-guarding it
 *  is not merely noisy — Angular's template typechecker rejects the second
 *  `??` outright (TS2869, "right operand is unreachable"), so a scaffolded
 *  History section would fail `ng build`. */
function guardedList(entries: string): string {
  const trimmed = entries.trim();
  return /^\(.*\?\?\s*\[\]\)$/.test(trimmed) ? trimmed : `(${entries} ?? [])`;
}

/** The text an actor object shows: the resolved name, else the stored copy's
 *  email, else its id.  `actor` is `unknown` on the wire, so the label reads it
 *  through a record cast; a non-object actor prints as itself. */
const REACT_ACTOR_LABEL = (v: string): string =>
  `typeof ${v} === "object" && ${v} !== null ? String((${v} as Record<string, unknown>).name ?? (${v} as Record<string, unknown>).email ?? (${v} as Record<string, unknown>).id ?? "") : String(${v})`;

/** The text a changed value shows: a `provenanced` field's `{ value, lineage }`
 *  shows its value, any other object its JSON, anything else itself. */
const REACT_CHANGE_VALUE = (v: string): string =>
  `typeof ${v} === "object" && ${v} !== null ? ("value" in ${v} ? String((${v} as { value: unknown }).value ?? "—") : JSON.stringify(${v})) : String(${v} ?? "—")`;

/** React — `{(entries ?? []).map(...)}`. */
function reactTimeline(entries: string, testid: string, locale: string): string {
  return [
    `<ol className="app-timeline"${testid}>`,
    `  {${entries}.map((__e) => (`,
    `    <li key={__e.auditId} className="app-timeline-entry">`,
    `      <span className="app-timeline-action">{__e.action}</span>`,
    `      <time dateTime={__e.at}>{new Date(__e.at).toLocaleString(${locale})}</time>`,
    `      {__e.actor != null ? <span className="app-timeline-actor">{${REACT_ACTOR_LABEL("__e.actor")}}</span> : null}`,
    `      {__e.changes.length > 0 ? (`,
    `        <dl className="app-timeline-changes">`,
    `          {__e.changes.map((__c) => (`,
    `            <div key={__c.field}>`,
    `              <dt>{__c.field}</dt>`,
    `              <dd>{${REACT_CHANGE_VALUE("__c.before")}} → {${REACT_CHANGE_VALUE("__c.after")}}</dd>`,
    `            </div>`,
    `          ))}`,
    `        </dl>`,
    `      ) : null}`,
    `    </li>`,
    `  ))}`,
    `</ol>`,
  ].join("\n");
}

/** Vue — `v-for` over the same guarded list. */
function vueTimeline(entries: string, testid: string, locale: string): string {
  return [
    `<ol class="app-timeline"${testid}>`,
    `  <li v-for="__e in ${entries}" :key="__e.auditId" class="app-timeline-entry">`,
    `    <span class="app-timeline-action">{{ __e.action }}</span>`,
    `    <time :datetime="__e.at">{{ new Date(__e.at).toLocaleString(${locale}) }}</time>`,
    `    <span v-if="__e.actor != null" class="app-timeline-actor">{{ String(__e.actor) }}</span>`,
    `    <dl v-if="__e.changes.length > 0" class="app-timeline-changes">`,
    `      <div v-for="__c in __e.changes" :key="__c.field">`,
    `        <dt>{{ __c.field }}</dt>`,
    `        <dd>{{ String(__c.before ?? "—") }} → {{ String(__c.after ?? "—") }}</dd>`,
    `      </div>`,
    `    </dl>`,
    `  </li>`,
    `</ol>`,
  ].join("\n");
}

/** Svelte — `{#each}` / `{#if}`. */
function svelteTimeline(entries: string, testid: string, locale: string): string {
  return [
    `<ol class="app-timeline"${testid}>`,
    `  {#each ${entries} as __e (__e.auditId)}`,
    `    <li class="app-timeline-entry">`,
    `      <span class="app-timeline-action">{__e.action}</span>`,
    `      <time datetime={__e.at}>{new Date(__e.at).toLocaleString(${locale})}</time>`,
    `      {#if __e.actor != null}<span class="app-timeline-actor">{String(__e.actor)}</span>{/if}`,
    `      {#if __e.changes.length > 0}`,
    `        <dl class="app-timeline-changes">`,
    `          {#each __e.changes as __c (__c.field)}`,
    `            <div><dt>{__c.field}</dt><dd>{String(__c.before ?? "—")} → {String(__c.after ?? "—")}</dd></div>`,
    `          {/each}`,
    `        </dl>`,
    `      {/if}`,
    `    </li>`,
    `  {/each}`,
    `</ol>`,
  ].join("\n");
}

/** Angular — `@for` / `@if` control flow.
 *
 *  `actor` / `before` / `after` are `unknown` on the wire (an entry's snapshot
 *  values are arbitrary JSON), and the template language has no `String(...)`
 *  to reach for the way the JSX targets do.  `$any(...)` is the escape hatch,
 *  and the same one the `ProvenanceInfo` disclosure uses for its
 *  `computedValue` — so the two read alike.
 *
 *  Honest about what enforces it: MEASURED against the pinned Angular version
 *  by the `history` cell of `test/e2e/generated-angular-build.test.ts`,
 *  `strictTemplates` does NOT reject a bare `unknown` in an interpolation
 *  (interpolations stringify, so any type is assignable).  The `$any(...)` is
 *  therefore deliberate style, not a compiler requirement — dropping it does
 *  not fail `ng build` today.  The thing that DOES fail there is one line
 *  down: the double `?? []` guardedList() avoids (TS2869). */
function angularTimeline(entries: string, testid: string): string {
  return [
    `<ol class="app-timeline"${testid}>`,
    `  @for (__e of ${entries}; track __e.auditId) {`,
    `    <li class="app-timeline-entry">`,
    `      <span class="app-timeline-action">{{ __e.action }}</span>`,
    `      <time [attr.datetime]="__e.at">{{ formatDateTime(__e.at) }}</time>`,
    `      @if (__e.actor != null) { <span class="app-timeline-actor">{{ $any(__e.actor) }}</span> }`,
    `      @if (__e.changes.length > 0) {`,
    `        <dl class="app-timeline-changes">`,
    `          @for (__c of __e.changes; track __c.field) {`,
    `            <div><dt>{{ __c.field }}</dt><dd>{{ $any(__c.before) ?? "—" }} → {{ $any(__c.after) ?? "—" }}</dd></div>`,
    `          }`,
    `        </dl>`,
    `      }`,
    `    </li>`,
    `  }`,
    `</ol>`,
  ].join("\n");
}
