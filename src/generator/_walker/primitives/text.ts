// Leaf text & media primitives: Heading, Text, Money, DateDisplay,
// EnumBadge, Anchor, Image, Avatar, Loader, Empty, KeyValueRow. Each
// renders through the active design pack; KeyValueRow recurses into a
// value child via the shared `walk`.

import { moneyDisplayOptional, moneyDisplayValue } from "../../../ir/plan/money-ops.js";
import type { ExprIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { isMoneyLocaleFormatCall } from "../../../ir/util/money-locale-format.js";
import { bodyTypeOf } from "../../../util/expr-body-type.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { rowShapeByKey } from "../../_frontend/optional-member.js";
import { giveUp } from "../give-up.js";
import {
  localizedChromeAria,
  localizedPageChromeValue,
  localizedPositionalAttr,
  localizedRichText,
  localizedText,
} from "../i18n-emit.js";
import { enumBadgeValueExpr } from "../model-text-sites.js";
import { nameFrom } from "../name-from.js";
import { isReferencePair } from "../reference-pair.js";
import { renderPrimitive } from "../render-primitive.js";
import {
  boolNamed,
  namedArgValue,
  numericNamed,
  positionalArgs,
  stringNamed,
} from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import {
  emitExpr,
  emitHref,
  navArgValue,
  navAttrFragment,
  navExprUnderRouteBase,
  styleAttr,
  styleWith,
  testidAttr,
  walk,
} from "../walker-core.js";
import { carriesDisplay } from "./controls.js";

/** Read a named arg as an attribute VALUE — ANY expression, via `navArgValue`
 *  (the A12 machinery `Anchor`/`Button`'s `to:` already rides), not the pre-A12
 *  `stringOrRefArgValue` `Image`/`Avatar` were still on (M-T1.26): a computed
 *  value (`src: "/img/" + slug`) came back `undefined` and was silently
 *  dropped, and a route-param ref came back as a JS TEMPLATE LITERAL
 *  (`` `${id}` ``) — invalid F#/Dart, AND invalid in a markup attribute
 *  position on every JSX-family target too (confirmed against `tsc`: a bare
 *  `` src=`${id}` `` fails to parse as JSX at all, braces or not).
 *
 *  Every `Image`/`Avatar` pack template hardcodes the attribute NAME and `=`
 *  (` src={{{src}}}`, unlike `Anchor`'s `{{{navAttr "to"}}}`, which lets
 *  `navAttrFragment` spell the WHOLE fragment including the name) — so unlike
 *  `navArgValue`'s callers, this can only complete what the template already
 *  started.  For the LITERAL case that's exactly `nav.expr` (byte-identical:
 *  `ctx.target.exprLiteral("string", …)` is `JSON.stringify` on every
 *  JSX-family target, the same output `stringOrRefArgValue` produced).  For a
 *  DYNAMIC value, `src=` + a bare expression is invalid JSX/Svelte too — so
 *  those two targets get the value brace-wrapped (`src=` + `{expr}` =
 *  `src={expr}`, valid).  Feliz/Flutter consume `src`/`alt` as a raw
 *  expression in their own language (their packs read the value directly, not
 *  spliced markup), so the bare `nav.expr` is already correct there.
 *
 *  Vue and Angular remain UNFIXED for a dynamic value: they need a differently
 *  SPELLED attribute (`:src="expr"` / `[src]="expr"`), which requires the `=`
 *  the template hardcodes to not be there at all — an `{{{srcAttr}}}`-shaped
 *  template change (mirroring `{{{navAttr "to"}}}`) across every pack's
 *  `primitive-image.hbs`/`primitive-avatar.hbs`, out of this file's reach.
 *  See the M-T1.26 hand-off note for the exact shape. */
function attrArgValue(
  call: ExprIR & { kind: "call" },
  name: string,
  ctx: WalkContext,
): string | undefined {
  const nav = navArgValue(call, name, ctx);
  return nav && attrExprValue(nav, ctx);
}

/** The brace-wrap decision `attrArgValue` applies to a `NavTarget` — shared
 *  with `emitImage`'s positional `src` shorthand (`Image { row.thumbnailUrl }`),
 *  which reads a bare positional `ExprIR` rather than a named arg. */
function attrExprValue(nav: { expr: string; dynamic: boolean }, ctx: WalkContext): string {
  if (!nav.dynamic) return nav.expr;
  if (ctx.target.framework === "react" || ctx.target.framework === "svelte") {
    return `{${nav.expr}}`;
  }
  return nav.expr;
}

/** True when `Money { …, format: "locale" }` opts into locale-formatted
 *  display.  The accepted values are the closed `Money.format` vocabulary in
 *  `src/util/walker-primitive-arg-values.ts`. */
function moneyLocaleFormat(call: ExprIR & { kind: "call" }): boolean {
  return isMoneyLocaleFormatCall(call);
}

/** `, a, undefined, c` for `[a, undefined, c]` — optional trailing positional
 *  arguments with the gaps filled and the unset tail dropped. */
function positionalTail(parts: readonly (string | undefined)[]): string {
  let last = parts.length - 1;
  while (last >= 0 && parts[last] === undefined) last--;
  return parts
    .slice(0, last + 1)
    .map((p) => `, ${p ?? "undefined"}`)
    .join("");
}

/** An authored value as a complete attribute fragment, leading space included:
 *  a string literal quoted, anything else bound through the target.  Empty
 *  when the value is absent. */
function attrFragment(arg: ExprIR | undefined, ctx: WalkContext, name: string): string {
  if (!arg) return "";
  const nav =
    arg.kind === "literal" && arg.lit === "string"
      ? { expr: ctx.target.exprLiteral("string", arg.value), dynamic: false, literal: arg.value }
      : { expr: emitHref(arg, ctx), dynamic: true };
  return navAttrFragment(nav, ctx, name);
}

export function emitMoney(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  void depth;
  const value = namedArgValue(call, "value") ?? positionalArgs(call)[0];
  // A built-in `Money` value shows its amount with its own currency code.
  const moneyValue = moneyDisplayValue(call);
  const moneyText = moneyValue ? emitExpr(moneyValue, ctx) : undefined;
  // An absent one reads as no amount, which the pack shows as its dash.
  const dot = moneyValue && moneyDisplayOptional(moneyValue) ? "?." : ".";
  const valueExpr = moneyText ? `${moneyText}${dot}amount` : value ? emitExpr(value, ctx) : "0";
  const currency = moneyText ? undefined : stringNamed(call, "currency");
  const decimals = numericNamed(call, "decimals");
  const localeFormat = moneyLocaleFormat(call);
  const currencyLit = currency !== undefined ? JSON.stringify(currency) : "";
  const decimalsLit = decimals !== undefined ? String(decimals) : "";
  return renderPrimitive(ctx, "primitive-money", {
    valueExpr,
    hasCurrency: currency !== undefined || moneyText !== undefined,
    currency: moneyText ? `${moneyText}${dot}currency` : currencyLit,
    currencyDynamic: moneyText !== undefined,
    hasDecimals: decimals !== undefined,
    decimals: decimalsLit,
    hasLocaleFormat: localeFormat,
    // Feliz reads the active locale off its generated `I18n` module, which
    // exists exactly when the ui has translatable strings.
    hasI18n: ctx.i18nPrefix !== undefined,
    // The positional tail the call-style packs append to `formatMoney(value…)`:
    // `(currency?, decimals?, localized?)`, trimmed of trailing gaps.
    moneyTail: positionalTail([
      moneyText ? `${moneyText}${dot}currency` : currency !== undefined ? currencyLit : undefined,
      decimals !== undefined ? decimalsLit : undefined,
      localeFormat ? "true" : undefined,
    ]),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** DateDisplay(iso, testid?).  Renders through the
 *  pack's `DateTimeValue` runtime helper (locale-formatted with
 *  the raw ISO surfaced in a tooltip).  Accepts a string or null;
 *  empty values render as the shared dimmed em-dash. */
export function emitDateDisplay(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  void depth;
  const value = namedArgValue(call, "value") ?? positionalArgs(call)[0];
  const valueExpr = value ? emitExpr(value, ctx) : '""';
  return renderPrimitive(ctx, "primitive-date-display", {
    valueExpr,
    hasValue: value !== undefined,
    // A server-rendering target (HEEx) formats through its own locale runtime,
    // which exists exactly when the ui has translatable strings.
    hasI18n: ctx.i18nPrefix !== undefined,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** EnumBadge(value, color?, testid?).  Renders the
 *  per-pack Badge with an optional explicit colour.  Mantine
 *  passes `color={…}`; shadcn maps `color` to the Badge `variant`
 *  prop in the template (so the same DSL surface works on both
 *  packs). */
export function emitEnumBadge(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  void depth;
  const value = namedArgValue(call, "value") ?? positionalArgs(call)[0];
  const raw = value ? emitExpr(value, ctx) : '""';
  // The badge shows the value's identity-keyed label when its enum is known.
  const valueExpr = enumBadgeValueExpr(ctx, enumTypeOf(value, ctx), raw);
  const color = stringNamed(call, "color");
  return renderPrimitive(ctx, "primitive-enum-badge", {
    valueExpr,
    valueText: value ? ctx.target.renderEnumBadgeText?.(value, ctx) : undefined,
    hasColor: color !== undefined,
    color: color !== undefined ? JSON.stringify(color) : "",
    colorName: color ?? "",
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** The enum a badge's value reads: the member's resolved type, else — for a
 *  table/grid row binding, whose member types are not resolved — the field's
 *  declared type on the row aggregate. */
export function enumTypeOf(value: ExprIR | undefined, ctx: WalkContext): string | undefined {
  const unwrap = (t: TypeIR | undefined): TypeIR | undefined =>
    t?.kind === "optional" ? unwrap(t.inner) : t;
  if (value?.kind !== "member") {
    // A parameter, a state cell, a derived value, a choice of two: on the
    // reference pair the value's own type decides.
    const own = isReferencePair(ctx) && value ? unwrap(bodyTypeOf(value)) : undefined;
    return own?.kind === "enum" ? own.name : undefined;
  }
  const typed = unwrap(value.memberType);
  if (typed?.kind === "enum") return typed.name;
  if (value.receiver.kind !== "ref") return undefined;
  const rowAgg = ctx.listRowAggregates?.get(value.receiver.name);
  const field = rowShapeByKey(rowAgg, ctx)?.fields.find((f) => f.name === value.member);
  const declared = unwrap(field?.type);
  return declared?.kind === "enum" ? declared.name : undefined;
}

export function emitEmpty(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Empty("No results yet") — empty-state placeholder.  No
  // dedicated component on either pack; both compose a centred
  // dimmed text block.  The first positional is the message;
  // refs / ops welcome (routes through renderTextContent).
  return renderPrimitive(ctx, "primitive-empty", {
    text: localizedText(call, ctx, "empty", '"No results."'),
    hasText: positionalArgs(call).length > 0,
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

export function emitLoader(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Loader() — spinner.  Optional `size:` string literal.
  void depth;
  const size = stringNamed(call, "size");
  return renderPrimitive(ctx, "primitive-loader", {
    size,
    hasSize: size !== undefined,
    // Pack-chrome: the spinner's `aria-label="Loading"` translates through the
    // shared `chrome.loading` catalog under i18n (M-T1.11), else byte-identical.
    loadingAria: localizedChromeAria(ctx, "loading", "Loading"),
    // The same name as a target-native VALUE, for the packs that build the
    // spinner in F# / Dart (`prop.ariaLabel …`, `Semantics(label: …)`).
    loadingValue: ctx.i18nPrefix
      ? localizedPageChromeValue(ctx, "loading")
      : (ctx.target.renderStringLiteral?.("Loading") ?? JSON.stringify("Loading")),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** A link whose text is a reference (`Anchor { i.order, to: … }`) reads as the
 *  record's `display`, as an `IdLink` does; the id stands until it is there. */
function recordLabel(call: ExprIR & { kind: "call" }, label: string, ctx: WalkContext): string {
  const value = positionalArgs(call)[0];
  if (!isReferencePair(ctx) || value?.kind !== "member" || value.member === "id") return label;
  const type = value.memberType.kind === "optional" ? value.memberType.inner : value.memberType;
  const agg = type.kind === "id" ? ctx.aggregatesByName.get(type.targetName) : undefined;
  if (!agg || !carriesDisplay(agg)) return label;
  const wrap = ctx.target.renderRefLabelWrap?.(
    { apiPath: `/${routeSegmentFor(agg.name)}/`, idExpr: emitExpr(value, ctx) },
    ctx,
  );
  return wrap ? `${wrap.open}${label}${wrap.close}` : label;
}

/** Whether the address `e` computes begins with a fixed place of the app
 *  (`"/orders/" + id`), which no later part can turn into another site's. */
function startsInside(e: ExprIR | undefined): boolean {
  if (e?.kind === "literal") return e.lit === "string" && /^\/[\w-]/.test(e.value);
  if (e?.kind === "paren") return startsInside(e.inner);
  return e?.kind === "binary" && e.op === "+" && startsInside(e.left);
}

export function emitAnchor(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Anchor("label", to: "/path") — text-style link.  With `to:`,
  // routes via React Router's Link; without, falls through to a
  // bare anchor (no href — visible no-op).
  //
  // `to:` takes ANY expression (`to: "/greet/" + who`), not just a literal path:
  // the pack splices the destination through `{{{navAttr "<attr>"}}}`, which
  // spells a static path as a plain attribute and a computed one as the
  // framework's bound attribute (A12).
  void depth;
  const nav = navArgValue(call, "to", ctx);
  // A computed target names a place inside the app or is no link (`appPath`).
  const guarded =
    isReferencePair(ctx) && nav?.dynamic === true && !startsInside(namedArgValue(call, "to"));
  const guardedLink = guarded ? nameFrom(ctx, "../lib/page-per-path", "AppLink") : undefined;
  if (nav && !guarded) ctx.usesRouterLink = true;
  // `href:` is a plain link out of the app (an api route's download or redirect), never routed.
  const hrefArg = namedArgValue(call, "href");
  return renderPrimitive(ctx, "primitive-anchor", {
    hasHref: hrefArg !== undefined,
    hrefAttr: () => attrFragment(hrefArg, ctx, "href"),
    label: recordLabel(call, localizedText(call, ctx, "anchor", '"link"'), ctx),
    // The pack names the attribute; the walker owns its framework spelling.
    navAttr: (name: unknown) => navAttrFragment(nav, ctx, String(name)),
    // The destination as a bare EXPRESSION in the target's own language — what
    // the two procedural packs (Feliz's `prop.href`, Flutter's `pushNamed`)
    // consume, since neither renders HTML attributes.
    to: nav ? navExprUnderRouteBase(nav, ctx) : undefined,
    // The destination's source text when it is a literal.
    toLiteral: nav?.literal,
    hasTo: nav !== undefined,
    guardedLink,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

export function emitImage(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Image(src: "...", alt: "...") — packs render a styled image tag.  Both
  // attrs accept ANY expression (A12 semantics — `attrArgValue`), not just a
  // string literal or a bare ref.  The first POSITIONAL arg is shorthand for
  // `src` (`Image { "/logo.png" }`, or `Image { row.thumbnailUrl }`),
  // mirroring how Text/Money/EnumBadge read their primary value.
  void depth;
  const positional = positionalArgs(call)[0];
  const positionalSrc = positional
    ? attrExprValue(
        positional.kind === "literal" && positional.lit === "string"
          ? { expr: ctx.target.exprLiteral("string", positional.value), dynamic: false }
          : { expr: emitExpr(positional, ctx), dynamic: true },
        ctx,
      )
    : undefined;
  const src = attrArgValue(call, "src", ctx) ?? positionalSrc;
  // `decorative: true` (accessibility.md) renders an explicit empty
  // alt (`alt=""`), hiding a purely-decorative image from assistive tech; a
  // real `alt:` wins over it.  The validator guarantees one of the two is
  // present when the image has a src.
  const alt = attrArgValue(call, "alt", ctx) ?? (boolNamed(call, "decorative") ? '""' : undefined);
  return renderPrimitive(ctx, "primitive-image", {
    src,
    alt,
    // The same values as complete attribute fragments (` src="…"` /
    // ` src={…}`), for a pack whose markup spells the binding itself.
    srcAttr: () => attrFragment(namedArgValue(call, "src") ?? positional, ctx, "src"),
    altAttr: () =>
      namedArgValue(call, "alt") !== undefined
        ? attrFragment(namedArgValue(call, "alt"), ctx, "alt")
        : boolNamed(call, "decorative")
          ? ` alt=""`
          : "",
    hasSrc: src !== undefined,
    hasAlt: alt !== undefined,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

export function emitAvatar(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Avatar(src: "...", alt: "...") — packs render a circle-cropped image.
  // Both attrs accept ANY expression (A12 semantics — `attrArgValue`).
  // Without src, packs render their user-icon fallback.
  void depth;
  const src = attrArgValue(call, "src", ctx);
  // `decorative: true` → explicit empty alt (see emitImage); real `alt:` wins.
  const alt = attrArgValue(call, "alt", ctx) ?? (boolNamed(call, "decorative") ? '""' : undefined);
  return renderPrimitive(ctx, "primitive-avatar", {
    src,
    alt,
    srcAttr: () => attrFragment(namedArgValue(call, "src"), ctx, "src"),
    altAttr: () => attrFragment(namedArgValue(call, "alt"), ctx, "alt"),
    hasSrc: src !== undefined,
    hasAlt: alt !== undefined,
    // A NAMING alt (not the decorative `""`).  With no `src:` there is no
    // `<img>` to carry it, so the fallback element itself takes it as its
    // accessible name (`role="img"` + `aria-label`).
    hasAltLabel: alt !== undefined && alt !== '""',
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

export function emitHeading(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // First positional is the heading text — accepts a string
  // literal OR a ref (e.g. a route-param name).  Optional `level:`
  // named arg controls the heading rank (1..6); when absent the rank is
  // DERIVED from the `Section`/`Card` nesting depth (accessibility.md
  // `min(6, 2 + headingDepth)`, so levels never skip) rather
  // than a flat default.  At page top (depth 0) this is `<h2>`; the page
  // chrome owns the single `<h1>`.
  const text = localizedText(call, ctx, "heading", '"Heading"');
  const level = numericNamed(call, "level") ?? Math.min(6, 2 + (ctx.headingDepth ?? 0));
  void depth;
  // Explicit typography control, decoupled from the semantic level.
  // `size:` overrides the level's default size; `weight:` sets the
  // font weight; `gradient:` applies a CSS gradient as the text fill
  // via `background: <gradient>; background-clip: text; color:
  // transparent` on the rendered element.
  const size = stringNamed(call, "size");
  const weight = numericNamed(call, "weight");
  const gradient = stringNamed(call, "gradient");
  return renderPrimitive(ctx, "primitive-heading", {
    text,
    level,
    size,
    hasSize: size !== undefined,
    weight,
    hasWeight: weight !== undefined,
    gradient,
    hasGradient: gradient !== undefined,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
    // `gradient:` / `weight:` become pack-authored CSS declarations, which used
    // to be emitted as a hardcoded `style="…"` NEXT TO `{{{styleAttr}}}` — two
    // `style` attributes on one element (F2).  `styleWith` merges them.
    styleWith: styleWith(call, ctx),
  });
}

export function emitText(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  const rich = localizedRichText(call, ctx);
  return renderPrimitive(ctx, "primitive-text", {
    text: rich ?? localizedText(call, ctx, "text", '""'),
    // The positionals after the first, walked as children — a thunk, so only a
    // pack that renders them (one element per child) walks them.
    restChildren:
      rich === undefined
        ? () =>
            positionalArgs(call)
              .slice(1)
              .map((a) => walk(a, ctx, depth + 1))
        : () => [],
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** `Bold { "..." }` — inline strong-emphasis span.  Same shape as
 *  `emitText`; lowers to the pack-specific `<strong>` equivalent. */
export function emitBold(call: ExprIR & { kind: "call" }, ctx: WalkContext, depth: number): string {
  return renderPrimitive(ctx, "primitive-bold", {
    text: localizedText(call, ctx, "bold", '""'),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** `Italic { "..." }` — inline emphasis span.  Same shape as
 *  `emitText`; lowers to the pack-specific `<em>` equivalent. */
export function emitItalic(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  return renderPrimitive(ctx, "primitive-italic", {
    text: localizedText(call, ctx, "italic", '""'),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** `InlineCode { "..." }` — inline `<code>` span for mono-styled
 *  terms (e.g. `.ddd`, `docker compose`) embedded in running prose. */
export function emitInlineCode(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  return renderPrimitive(ctx, "primitive-inline-code", {
    text: localizedText(call, ctx, "code", '""'),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

export function emitKeyValueRow(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const positionals = positionalArgs(call);
  const labelArg = positionals[0];
  const childArg = positionals[1];
  // The VALUE slot splits two ways.  A nested primitive (`KeyValueRow { "Total",
  // Money { o.total } }`) is an ELEMENT and walks; a plain string LITERAL is
  // authored PROSE and must translate — `Stat { "Status", "Open" }` t()-wraps
  // both halves, and the visually identical `KeyValueRow { "Status", "Open" }`
  // shipped `"Open"` raw and absent from `contracts/messages.en.json` (G2667 §D9:
  // two rows that render the same, one translatable and one not, with nothing
  // in the DSL to tell the author which they wrote).  Routed through the same
  // `localizedText` the label uses, under its own `keyValueValue` role so the
  // two halves of a row keep distinct catalog keys — exactly the
  // `statLabel`/`statValue` split.  With i18n off `localizedRawOf` falls
  // through to `renderTextContent`, which spells a string literal the same way
  // `walk` does, so non-i18n output is byte-identical.
  const childIsLiteral = childArg?.kind === "literal" && childArg.lit === "string";
  const childJsx = childArg
    ? childIsLiteral
      ? localizedText(call, ctx, "keyValueValue", '""', 1)
      : walk(childArg, ctx, depth + 2)
    : giveUp(ctx.target, "loom.page-primitive-arg-missing", "missing value");
  return renderPrimitive(ctx, "primitive-key-value-row", {
    // The label is a user-visible slot (`keyValue`), and the packs split on how
    // they render it — a `<span>` on the seven layout-markup packs, a component
    // PROP on the eight that delegate to a `<KeyValueRow>`.  So both spellings
    // of the one name are supplied, from the same `messageKey()`:
    //   `label`     — the text/children token, for `<span>{{{label}}}</span>`;
    //   `labelAttr` — the complete bound attribute, for `<KeyValueRow{{{labelAttr}}}>`.
    label: localizedText(call, ctx, "keyValue", '""'),
    // A missing label emits `label=""` rather than dropping the attribute.
    labelAttr: labelArg ? localizedPositionalAttr(call, ctx, "keyValue", "label") : ' label=""',
    childJsx,
    // For a pack that lays the row out over several lines: the absolute indent
    // of its later lines.
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}
