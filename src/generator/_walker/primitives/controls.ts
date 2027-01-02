// Interactive control primitives: Button, IdLink, QueryView, and the
// user-defined-component invocation path. These reach into the api-hook
// detection (via emitExpr), navigation, lambda handlers, and aggregate
// lookups, so they pull the core walk/expr/stmt helpers.

import { pageStateOf } from "../../../ir/plan/paged-view.js";
import { type ExprIR, isPayloadDeclKind, type TypeIR } from "../../../ir/types/loom-ir.js";
import { rowSetLambdaParam } from "../../../ir/util/collection-op-site.js";
import { bodyTypeOf } from "../../../util/expr-body-type.js";
import { lowerFirst } from "../../../util/naming.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import {
  accessErrorType,
  boundCallee,
  type DataAccess,
  detectDataAccess,
  noteWait,
} from "../data-access.js";
import { giveUp, giveUpNotice } from "../give-up.js";
import { skipsEntityHistoryRead } from "../history-read.js";
import { historyAggregate } from "../history-rows.js";
import {
  localizedAriaLabelAttr,
  localizedNamedValue,
  localizedPageChromeText,
  localizedText,
} from "../i18n-emit.js";
import { lookupBuiltinIcon } from "../icons.js";
import { stateSetter } from "../js-target-helpers.js";
import { actionButtonLabel } from "../model-text-sites.js";
import { navigator, refusalToast } from "../name-from.js";
import { opGateFor, opRequiresClientGate, opTriggerShown } from "../op-gate.js";
import { queryShape } from "../paged-query.js";
import { isReferencePair } from "../reference-pair.js";
import { renderPrimitive } from "../render-primitive.js";
import {
  actionRefArg,
  boolNamed,
  lambdaArg,
  namedArgValue,
  positionalArgs,
  stringNamed,
} from "../shared/args.js";
import { bindWholeList } from "../shared/whole-list.js";
import type { EventHandlerSource } from "../target.js";
import type { HeldRecord, WalkContext } from "../walker-core.js";
import {
  emitArgument,
  emitExpr,
  emitStmt,
  enterScope,
  extendLambdaParams,
  handlerLocal,
  navArgValue,
  navAttrFragment,
  propagateChildFlags,
  STANDARD_AGG_OPS,
  styleAttr,
  targetIdent,
  testidAttr,
  tryRenderNavigateCall,
  underRouteBase,
  walk,
} from "../walker-core.js";
import type { WalkerAggregate, WalkerOperation } from "../walker-model.js";
import { recordRoute } from "./generated-routes.js";
export function emitIdLink(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  void depth;
  const id = namedArgValue(call, "id") ?? positionalArgs(call)[0];
  const idExpr = id ? emitExpr(id, ctx) : '""';
  const ofArg = namedArgValue(call, "of");
  const aggName =
    ofArg && ofArg.kind === "ref"
      ? ofArg.name
      : ofArg && ofArg.kind === "literal" && ofArg.lit === "string"
        ? ofArg.value
        : undefined;
  if (!aggName) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `IdLink: missing 'of:' aggregate ref`,
    );
  }
  // When aggregate IR is in scope, prefer the official
  // aggregate's plural-snake slug over our local pluralisation
  // pass — `agg.name` is canonical (already validated) and any
  // future irregular-plural rules live with the IR.  When the
  // aggregate isn't visible (e.g. a deployable that excludes its
  // module), we still emit a working link, just without IR-level
  // verification.
  const agg = ctx.aggregatesByName.get(aggName);
  const slug = agg ? routeSegmentFor(agg.name) : routeSegmentFor(aggName);
  // The Detail page may stand at a route of its own; one that asks for more than the
  // record cannot be linked by its id, so the id is shown without a link.
  const route = recordRoute(ctx, slug);
  const linked = route !== undefined || !ctx.pageRoutes?.has(`/${slug}/:id`);
  const [before, after] = (route ?? `/${slug}/:id`).split(/:\w+/) as [string, string];
  if (linked) ctx.usesRouterLink = true;
  // The link LABEL is the referenced record's `display` when it has one, read
  // by a per-cell child the target wraps around the pack's truncated-id label
  // (which stays as the loading / error / no-display fallback).  Not for a
  // row's link to ITSELF (`IdLink(row.id, of: <own aggregate>)`, the scaffold's
  // id column): that column is the id by name, and the row already holds the
  // display, so a by-id read there would be a pure N+1.
  const wrap =
    agg && id && carriesDisplay(agg) && !isSelfIdRead(id)
      ? ctx.target.renderRefLabelWrap?.({ apiPath: `/${routeSegmentFor(agg.name)}/`, idExpr }, ctx)
      : undefined;
  return renderPrimitive(ctx, "primitive-id-link", {
    idExpr,
    unlinked: !linked,
    pathPrefix: underRouteBase(before, ctx),
    pathSuffix: after,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
    refOpen: wrap?.open ?? "",
    refClose: wrap?.close ?? "",
  });
}

/** Whether the aggregate ships a `display` member on the wire — the
 *  `derived display` the scaffold and the id-select picker label by, or a
 *  plain field of that name. */
export function carriesDisplay(agg: WalkerAggregate): boolean {
  return agg.display || agg.fields.some((f) => f.name === "display");
}

/** `<receiver>.id` — the row's own identity, not a cross-aggregate reference. */
function isSelfIdRead(e: ExprIR): boolean {
  return e.kind === "member" && e.member === "id";
}

export function emitButton(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // `onClick:` lambda named arg wires the button to
  // a multi-statement event handler.  Takes priority over `to:` if
  // both are written.
  // A named-action reference (`onClick: confirm`) binds the hoisted handler
  // the page-shell emits from `page.actions` (named-actions-and-stores.md,
  // Proposal A Stage 1).  An onClick action is nullary (a button supplies no
  // payload); JSX binds the bare function value (`onClick={confirm}`),
  // statement-binding targets (Angular `(click)`) bind the call (`confirm()`)
  // through the event-handler seam.
  const onClickAction = actionRefArg(call, "onClick");
  const onClick = lambdaArg(call, "onClick");
  // A target whose handler bodies live outside the view binds the handler
  // itself and hands back what the button names.
  const source: EventHandlerSource | undefined = onClickAction?.storeName
    ? {
        kind: "store-action",
        storeName: onClickAction.storeName,
        actionName: onClickAction.actionName,
      }
    : onClickAction
      ? { kind: "action", actionName: onClickAction.actionName }
      : onClick && (onClick.block || onClick.body)
        ? { kind: "lambda", lambda: onClick }
        : undefined;
  let onClickHandler = source ? ctx.target.bindEventHandler?.(source, ctx) : undefined;
  // The destination of a navigating button, for a pack that renders one as a
  // link rather than through a click handler.
  const navigateTo = navArgValue(call, "to", ctx);
  if (onClickHandler !== undefined) {
    // Bound by the target.
  } else if (onClickAction) {
    const handler = handlerLocal(onClickAction, ctx);
    // `onClick: ship(row.id)` hands the action the arguments the control stands beside.
    const supplied = onClickAction.callArgs?.map((a) => emitArgument(a, ctx)).join(", ");
    onClickHandler = ctx.target.renderEventHandler
      ? ctx.target.renderEventHandler([`${handler}(${supplied ?? ""});`], undefined)
      : supplied !== undefined
        ? `() => ${handler}(${supplied})`
        : handler;
  } else if (onClick && (onClick.block || onClick.body)) {
    onClickHandler = emitLambdaBody(onClick, ctx);
  } else {
    // `to:` named arg wires the button to a React
    // Router navigate call.  Accepts ANY expression — a literal path, a route
    // param, or a computed one (`to: "/greet/" + who`).  Accepting only the
    // literal and param forms would leave a button that renders but navigates
    // nowhere.
    const to = navigateTo?.expr;
    if (to) {
      ctx.usesNavigate = true;
      // Route through the navigate + event-handler seams so statement-binding
      // targets (Angular `(click)`) get `router.navigateByUrl(<to>)` instead of
      // a JSX arrow.  JSX family: both seams are omitted → `() => navigate(<to>)`
      // (byte-identical to the prior hardcoded form).
      const navExpr = ctx.target.renderNavigateExpr?.(to) ?? `${navigator(ctx)}(${to})`;
      onClickHandler = ctx.target.renderEventHandler
        ? ctx.target.renderEventHandler(undefined, navExpr)
        : `() => ${navExpr}`;
    }
  }
  // `disabled:` and `loading:` named args.  Both
  // accept any expression (typically a hook accessor like
  // `Sales.Customer.create.isPending` — emitExpr triggers hook
  // injection so the local hook var is available at page-top).
  const disabled = anyNamedArgExpr(call, "disabled", ctx);
  const loading = anyNamedArgExpr(call, "loading", ctx);
  // The control of an action that awaits waits with it.
  const busy =
    onClickAction?.storeName === undefined
      ? onClickAction && busyExpr(onClickAction.actionName, ctx)
      : onClickAction.awaits
        ? `${handlerLocal(onClickAction, ctx)}.busy`
        : undefined;
  // Variant + icon slot.  `variant: "primary" | "secondary"
  // | "ghost"` maps to each pack's idiomatic rank ("filled" / "outline"
  // / "subtle" on Mantine, "default" / "outline" / "ghost" on shadcn).
  // `icon:` + `iconPosition:` lets a button display an SVG glyph from
  // the builtin Icon set (or an inline svg via `iconSvg:`).
  const variant = stringNamed(call, "variant");
  const icon = stringNamed(call, "icon");
  const iconSvg = stringNamed(call, "iconSvg");
  const iconPosition = stringNamed(call, "iconPosition") ?? "right";
  // (`label:` supplies an explicit accessible name — the command's a11y contract
  // needs a name, and the visible text can be an unhelpful glyph or the default
  // "Button" when the button leads with an `icon:`.  It is read below through
  // the i18n seam, in both an attribute-fragment and a value spelling.)
  // Resolve a builtin icon name to its inline SVG so the template
  // doesn't need to know the registry.  Custom SVG passes through.
  let resolvedIconSvg: string | undefined = iconSvg;
  if (!resolvedIconSvg && icon) {
    resolvedIconSvg = lookupBuiltinIcon(icon);
  }
  const button = renderPrimitive(ctx, "primitive-button", {
    label: localizedText(call, ctx, "button", '"Button"'),
    toAttr: navigateTo ? navAttrFragment(navigateTo, ctx, "to") : "",
    hasText: positionalArgs(call).length > 0,
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    onClick: onClickHandler,
    hasOnClick: onClickHandler !== undefined,
    ...busyControl(joinBusy(busy, isReferencePair(ctx) ? loading : undefined), disabled),
    loading,
    hasLoading: loading !== undefined,
    variant,
    hasVariant: variant !== undefined,
    iconSvg: resolvedIconSvg,
    hasIcon: resolvedIconSvg !== undefined,
    iconPosition,
    // HTML-ish frontends consume the ready-made ` aria-label="…"` fragment —
    // translated through `t()` on an i18n frontend (M-T1.11, `buttonAria` slot),
    // static otherwise (byte-identical).  The two frontends whose markup is not
    // HTML build a prop from `ariaLabelExpr` instead: the SAME accessible name,
    // already translated, as a target-native expression (D-I18N-ATTR).
    a11yAttr: localizedAriaLabelAttr(call, ctx, "buttonAria"),
    ariaLabelExpr: localizedNamedValue(call, ctx, "buttonAria"),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
  const gate = createLinkGate(call, ctx);
  return gate === null ? button : ctx.target.renderConditionalChild(gate, button, "null", depth);
}

/** Whether a run of the action a control starts is under way: the page's own
 *  awaiting actions, or the caller's when the action is a component's param. */
function busyExpr(actionName: string, ctx: WalkContext): string | undefined {
  if (!isReferencePair(ctx)) return undefined;
  if (ctx.paramNames.has(actionName)) return `${targetIdent(ctx, actionName)}?.busy`;
  const awaited = ctx.awaiting?.get(actionName) ?? [];
  return awaited.length > 0
    ? awaited.map((name) => `${targetIdent(ctx, name)}.busy`).join(" || ")
    : undefined;
}

/** The waits of a control's own `loading:` and of the action it starts, as one. */
function joinBusy(busy: string | undefined, loading: string | undefined): string | undefined {
  return busy && loading ? `(${loading}) || ${busy}` : (busy ?? loading);
}

/** The click of a button that sends a write of its own: `useWrite` runs it once,
 *  and shows a refusal in a toast. */
export function clickedWrite(
  write: string,
  id: string,
  input: string,
  thenJs: string | undefined,
): string {
  return `${write}.click({ id: ${id} }, ${input}${thenJs ? `, () => { ${thenJs}; }` : ""})`;
}

/** The template values of a control that is disabled and marked `aria-busy`
 *  while `busy` holds, beside its own `disabled`. */
function busyControl(
  busy: string | undefined,
  disabled: string | undefined,
): {
  disabled: string | undefined;
  hasDisabled: boolean;
  busy: string | undefined;
  hasBusy: boolean;
} {
  const both = busy && disabled ? `(${disabled}) || ${busy}` : (busy ?? disabled);
  return { disabled: both, hasDisabled: both !== undefined, busy, hasBusy: busy !== undefined };
}

/** The template values of a button that waits for its own write: `busy` on the
 *  reference pair, whose button is disabled by it, else the pack's `loading`. */
export function pendingControl(pending: string, disabled: string | undefined, ctx: WalkContext) {
  const reference = isReferencePair(ctx);
  return {
    ...busyControl(reference ? pending : undefined, disabled),
    loading: pending,
    hasLoading: !reference,
  };
}

/** The client gate of a list page's "New <agg>" link: a caller the create's
 *  `requires` refuses is not offered the form.  The link is known by the testid
 *  the scaffold gives it, so an unfolded page keeps the behaviour. */
function createLinkGate(call: ExprIR & { kind: "call" }, ctx: WalkContext): string | null {
  const testid = stringNamed(call, "testid");
  if (!testid) return null;
  const agg = [...ctx.aggregatesByName.values()].find(
    (a) => testid === `${routeSegmentFor(a.name)}-list-create`,
  );
  return agg
    ? opRequiresClientGate(
        { clientGates: agg.createGates, personGates: agg.personCreateGates },
        ctx,
      )
    : null;
}

/** `Action(<instance>.<operation>, then?: <effect>)` — a button bound
 *  to an aggregate operation invoked on an in-scope instance.  The
 *  operation is referenced through the instance (`order.confirm`), so
 *  the receiver carries both the aggregate (resolved via
 *  `ctx.paramTypes`) and the id to mutate (`order.id`).  Records the
 *  mutation hook on `ctx.actionMutations` for the shell to declare at
 *  function top, then renders a button whose onClick fires the
 *  mutation and runs the optional `then:` effect on success. */
export function emitAction(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // A target may fork the whole primitive (Angular renders an inline
  // statement-bound button + an id-at-mutate hoist instead of a JSX arrow).
  const override = ctx.target.renderAction?.(call, ctx, depth);
  if (override != null) return override;
  const opRef = positionalArgs(call)[0];
  if (opRef?.kind !== "member" || opRef.receiver.kind !== "ref") {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-invalid",
      `Action: first argument must be <instance>.<operation> (e.g. order.confirm)`,
    );
  }
  const instanceName = opRef.receiver.name;
  const opName = opRef.member;
  // A component param / detail record (`paramTypes`), or a ROW of a list —
  // the item of a `Table` column or `For` lambda (`listRowAggregates`).
  const rowAgg = ctx.paramTypes?.has(instanceName)
    ? undefined
    : ctx.listRowAggregates?.get(instanceName);
  const aggName = ctx.paramTypes?.get(instanceName) ?? rowAgg;
  if (!aggName) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `Action(${instanceName}.${opName}): '${instanceName}' is not an in-scope aggregate instance`,
    );
  }
  const agg = ctx.aggregatesByName.get(aggName);
  if (!agg) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `Action(${instanceName}.${opName}): aggregate ${aggName} not found`,
    );
  }
  const op = agg.operations.find((o) => o.name === opName && o.visibility === "public");
  if (!op) {
    return giveUp(
      ctx.target,
      "loom.page-ref-unreachable",
      `Action(${instanceName}.${opName}): no public operation '${opName}' on ${agg.name}`,
    );
  }
  const record = emitExpr(opRef.receiver, ctx);
  if (rowAgg) {
    const row = emitRowAction(call, ctx, agg, op, opRef.receiver);
    return gateAction(row, op, record, ctx, depth);
  }
  // Hoist the mutation hook to function top (React requires hooks at
  // component scope, not inside the onClick handler).
  const localVar = lowerFirst(op.baseName);
  const hookName = `use${op.baseName}`;
  // Optional-chain the receiver: on a byId/single detail page the receiver is
  // the query `data`, which is `undefined` until the fetch resolves.  React
  // re-runs the hook per render (so it captures the real id once loaded); Vue
  // (setup runs once) and Svelte (getter) tolerate the `undefined`.  Without
  // the `?.`, React/Vue crash on mount dereferencing `.id` of pending data.
  //
  // …and COALESCE it, because `use<Op><Agg>` is typed `(id: string)` (svelte:
  // `(id: () => string)`), so the `undefined` the `?.` admits is a TS2345 on
  // the page — the scaffolded Detail page's leave-the-page op (`softDelete`)
  // failed `tsc`/`vue-tsc`/`svelte-check` this way while every SIBLING hoist on
  // the same page compiled.  `?? ""` is the shape those siblings already use
  // (`routeIdExpr`, `_walker/primitives/forms.ts` → `id ?? ""`); it changes no
  // loaded-state behaviour, since the coalesce is only reachable while the
  // receiver is still pending.
  const idExpr = `${record}?.id ?? ""`;
  const drafts = isReferencePair(ctx);
  if (!ctx.actionMutations.some((m) => m.localVar === localVar)) {
    ctx.actionMutations.push({
      localVar,
      hookName,
      aggCamel: lowerFirst(agg.name),
      // A draft names its record when it opens.
      ...(drafts ? {} : { idExpr }),
    });
  }
  // `when`-gated op: hoist its `can_<op>` probe the same way (every shell
  // already declares a hook-time-id hook with its own decoration — Vue's
  // `reactive`, Svelte's accessor thunk) and disable the button on it.
  const gate = opGateFor(ctx, agg, op, `can${op.baseName}`);
  if (gate && !ctx.actionMutations.some((m) => m.localVar === gate.local)) {
    ctx.actionMutations.push({
      localVar: gate.local,
      hookName: gate.hook,
      aggCamel: lowerFirst(agg.name),
      idExpr,
    });
  }
  const thenArg = namedArgValue(call, "then");
  const thenJs = thenArg ? emitActionThen(thenArg, ctx) : undefined;
  // A refused action leaves the page as it was and shows the refusal in a toast.
  const onClick = drafts
    ? `() => ${clickedWrite(localVar, idExpr, "{}", thenJs)}`
    : `() => void ${localVar}.mutateAsync({}).then(${thenJs ? `() => { ${thenJs}; }` : "undefined"}, ${refusalToast(ctx)})`;
  const button = renderPrimitive(ctx, "primitive-button", {
    label: actionButtonLabel(ctx, agg, op.name),
    onClick,
    hasOnClick: true,
    ...pendingControl(`${localVar}.isPending`, gate?.disabledExpr, ctx),
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
    // Action button's visible text (the humanised op) is its accessible name;
    // a `when`-gated op adds the disabled reason as its title.
    a11yAttr: gate
      ? ctx.target.renderAttrBinding(
          "title",
          `(${gate.disabledExpr}) ? ${gate.reasonExpr} : undefined`,
        )
      : "",
  });
  return gateAction(button, op, record, ctx, depth);
}

/** A ROW-scoped `Action { o.<op> }` — one button per row of a `Table` column
 *  or `For` lambda, each mutating ITS row.  The op hooks bind their id when
 *  the hook is called, and a hook cannot be called per row inside the render
 *  loop, so:
 *
 *  - React gives each row a component of its own (hoisted to module scope),
 *    whose hook is bound to the row's id — so each row also has its own
 *    pending state;
 *  - Vue and Svelte read the id through a getter, so one hook serves every
 *    row: the row's click writes its id into a holder the getter reads, then
 *    mutates.  The shared mutation's pending flag is not per row, so the
 *    button carries no loading state.
 *
 *  A `when`-gated op's `can_<op>` probe is per record, so the row button does
 *  not pre-disable on it; the server still answers the op's own refusal. */
function emitRowAction(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  agg: WalkerAggregate,
  op: WalkerOperation,
  receiver: ExprIR,
): string {
  const hookName = `use${op.baseName}`;
  const rowId = `${emitExpr(receiver, ctx)}.id`;
  const thenArg = namedArgValue(call, "then");
  const thenJs = thenArg ? emitActionThen(thenArg, ctx) : undefined;
  const label = actionButtonLabel(ctx, agg, op.name);
  const drafts = isReferencePair(ctx);
  if (ctx.target.framework === "react") {
    const child = `${op.baseName}RowAction`;
    if (!ctx.actionMutations.some((m) => m.localVar === child)) {
      ctx.actionMutations.push({
        localVar: child,
        hookName,
        aggCamel: lowerFirst(agg.name),
        importOnly: true,
      });
      const local = lowerFirst(`${op.name}${agg.name}`);
      const callee = boundCallee(ctx, agg.name, hookName);
      const button = renderPrimitive(ctx, "primitive-button", {
        label,
        onClick: drafts
          ? `() => ${local}.click({ id }, {}, onDone)`
          : `() => void ${local}.mutateAsync({}).then(() => onDone?.(), ${refusalToast(ctx)})`,
        hasOnClick: true,
        ...pendingControl(`${local}.isPending`, undefined, ctx),
        testidAttr: " data-testid={testid}",
        styleAttr: "",
        a11yAttr: "",
      });
      ctx.hoistedModuleDecls ??= [];
      ctx.hoistedModuleDecls.push(
        [
          `/** One row's \`${op.name}\` button: its own component, so ${drafts ? "it waits for its own write" : "its hook is bound to that row's id"}. */`,
          `function ${child}({ id, testid, onDone }: { id: string; testid?: string; onDone?: () => void }) {`,
          `  const ${local} = ${callee}(${drafts ? "" : "id"});`,
          `  return ${button};`,
          `}`,
        ].join("\n"),
      );
    }
    const tidArg = namedArgValue(call, "testid");
    let testidProp = "";
    if (tidArg?.kind === "literal" && tidArg.lit === "string") {
      ctx.collectedTestids.add(tidArg.value);
      testidProp = ` testid=${JSON.stringify(tidArg.value)}`;
    } else if (tidArg) {
      testidProp = ` testid={${emitExpr(tidArg, ctx)}}`;
    }
    const onDone = thenJs ? ` onDone={() => { ${thenJs}; }}` : "";
    return `<${child} id={${rowId}}${testidProp}${onDone} />`;
  }
  const localVar = `${lowerFirst(op.name)}${agg.name}Row`;
  const holder = `${localVar}Id`;
  if (!ctx.actionMutations.some((m) => m.localVar === localVar)) {
    ctx.actionMutations.push({
      localVar,
      hookName,
      aggCamel: lowerFirst(agg.name),
      rowIdHolder: holder,
    });
  }
  const mutate = `${localVar}.mutateAsync({})`;
  return renderPrimitive(ctx, "primitive-button", {
    label,
    onClick: `() => { ${holder}.current = ${rowId}; void ${mutate}.then(${thenJs ? `() => { ${thenJs}; }` : "undefined"}, ${refusalToast(ctx)}); }`,
    hasOnClick: true,
    disabled: undefined,
    hasDisabled: false,
    loading: undefined,
    hasLoading: false,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
    a11yAttr: "",
  });
}

/** Action-button gating (D-AUTH-OIDC, the action-level mirror of the page
 *  `requires` guard).  On an `auth: ui` frontend, hide the button at runtime
 *  when EVERY `requires` predicate on the operation is currentUser-only (the
 *  verified session claims can decide it client-side).  If the op has no
 *  `requires`, or ANY predicate touches `this.<field>` / params (not
 *  client-evaluable — `tryRenderGate` returns null), the button stays
 *  ungated; the backend 403 still enforces the gate (defence-in-depth). */
function gateAction(
  button: string,
  op: WalkerOperation,
  record: string,
  ctx: WalkContext,
  depth: number,
): string {
  const clientGate = opTriggerShown(op, record, ctx);
  if (clientGate !== null) {
    return ctx.target.renderConditionalChild(clientGate, button, "null", depth);
  }
  return button;
}

/** Render an `Action`'s `then:` effect — the JS run after the
 *  mutation resolves.  `navigate(<Page>, { …params })` delegates
 *  to `tsxTarget.renderNavigate` (cross-framework contract — see
 *  src/generator/_walker/target.ts); any other expression falls
 *  through to `emitExpr`.
 *
 *  The page-ref → route slug derivation stays walker-local (it
 *  reads `ctx.pageRoutes` which is a walker concern); the contract
 *  consumes a pre-resolved route template.  The `usesNavigate`
 *  side-effect (drives the shell's `useNavigate` import) also stays
 *  walker-local. */
export function emitActionThen(then: ExprIR, ctx: WalkContext): string {
  if (then.kind === "call") {
    // ONE resolver, shared with the action-BODY statement arm in walker-core:
    // the two spellings of `navigate(<Page>)` diverged (this one worked, the
    // statement one emitted an unresolved sentinel), and a single call site is
    // what keeps them from diverging again.
    const nav = tryRenderNavigateCall(then.name, then.args, ctx);
    if (nav !== undefined) return nav;
  }
  // A named action (`then: close`) runs.  The frozen frameworks only name it.
  if (then.kind === "action-ref" && ctx.target.framework === "react")
    return `${emitExpr(then, ctx)}()`;
  return emitExpr(then, ctx);
}

/** Render any named arg's value through emitExpr.
 *  Used for boolean prop pass-through (`disabled:`, `loading:`)
 *  where the value is an arbitrary expression — refs, hook
 *  accessors, binary ops are all admissible. */
function anyNamedArgExpr(
  call: ExprIR & { kind: "call" },
  name: string,
  ctx: WalkContext,
): string | undefined {
  const arg = namedArgValue(call, name);
  return arg !== undefined ? emitExpr(arg, ctx) : undefined;
}

/** Render a Lambda IR as a TS arrow function suitable for an event
 *  handler position.  The lambda's source-side `param` name is
 *  dropped — v0 walker output is event-data-agnostic and emitting
 *  `() => …` keeps the generated code clean (no unused-var
 *  warnings).  Block-body lambdas emit a brace-wrapped sequence of
 *  statements; expression-body lambdas emit a single expression. */
function emitLambdaBody(lam: ExprIR & { kind: "lambda" }, ctx: WalkContext): string {
  const statements =
    lam.block && lam.block.length > 0 ? lam.block.map((s) => emitStmt(s, ctx)) : undefined;
  const expr = !statements && lam.body ? emitExpr(lam.body, ctx) : undefined;
  // Frameworks whose event bindings take a STATEMENT, not a function
  // value (Angular `(click)`), override the wrapping; the JSX family
  // keeps the arrow default.
  if (ctx.target.renderEventHandler) {
    return ctx.target.renderEventHandler(statements, expr);
  }
  if (statements) return `() => { ${statements.join(" ")} }`;
  if (expr !== undefined) return `() => ${expr}`;
  return `() => {}`;
}

/** Resolve the aggregate a single-record QueryView yields, from its
 *  `of:` query expression.  Conventionally `<handle>.<Agg>.byId(id)`
 *  (a method-call whose receiver names the aggregate) or `<Agg>.byId`
 *  with no api handle.  Returns the aggregate name when it's known to
 *  this UI, else undefined. */
function singleAggregateOfQuery(ofArg: ExprIR, ctx: WalkContext): string | undefined {
  // An api read by id (`SalesApi.getOrderById(id: id)`) names its aggregate.
  if (ofArg.kind === "call" && ofArg.callKind === "page-api-op") {
    const op = ofArg.pageApiOp;
    return op.kind === "getById" && ctx.aggregatesByName.has(op.aggregate)
      ? op.aggregate
      : undefined;
  }
  let recv = ofArg.kind === "method-call" ? ofArg.receiver : ofArg;
  // `<handle>.<Agg>.all` is a plain MEMBER chain, not a method call, so one hop
  // down lands on the VERB (`all`), not the aggregate — and the lookup below
  // silently returned undefined, leaving the data-lambda binding untyped so
  // every `OperationForm { row.<op> }` inside it degraded to a comment on
  // react / vue / svelte / feliz / flutter, and to NOTHING at all on Angular
  // (its forked resolver returned undefined).  `byId(id)` never hit it,
  // because a method call's NAME is not part
  // of the receiver chain.  Only step past a verb that is not itself a declared
  // aggregate, so an aggregate legitimately named after one still resolves.
  if (
    recv.kind === "member" &&
    STANDARD_AGG_OPS.has(recv.member) &&
    !ctx.aggregatesByName.has(recv.member)
  ) {
    recv = recv.receiver;
  }
  const name = recv.kind === "member" ? recv.member : recv.kind === "ref" ? recv.name : undefined;
  return name && ctx.aggregatesByName.has(name) ? name : undefined;
}

/** The record a single api read holds, whatever route serves it. */
export function heldRecord(
  ofArg: ExprIR,
  access: string,
  ctx: WalkContext,
): HeldRecord | undefined {
  if (ofArg.kind !== "call" || ofArg.callKind !== "page-api-op") return undefined;
  const op = ofArg.pageApiOp;
  const answer =
    op.kind === "getById"
      ? { aggregate: op.aggregate, fields: ctx.aggregatesByName.get(op.aggregate)?.fields ?? [] }
      : op.responseType && ctx.model.answeredRecord?.(op.responseType);
  if (!answer) return undefined;
  const ids = ofArg.args.flatMap((arg, i) => {
    const type = op.params.find((p) => p.name === ofArg.argNames?.[i])?.type;
    const id = type?.kind === "optional" ? type.inner : type;
    // An aggregate's own by-id read takes its `id` as a plain guid.
    const target =
      op.kind === "getById" ? op.aggregate : id?.kind === "id" ? id.targetName : undefined;
    return target === undefined ? [] : [{ aggregate: target, value: emitExpr(arg, ctx) }];
  });
  return { ...answer, read: op.operationId, access, ids };
}

/** Walk one `QueryView` branch slot, or the target's "renders nothing" token. */
function walkBranch(
  slot: ExprIR | undefined,
  ctx: WalkContext,
  depth: number,
  nothing: string,
): string {
  // Every `QueryView` branch is a single-expression slot (the pack template
  // splices ONE value into its `{ … && ( <branch> ) }`), never a children
  // sequence — so a `For` here may not splice.
  return slot ? walk(slot, ctx, depth + 2, "value") : nothing;
}

/** Lift a walked branch from CHILD position into EXPRESSION position.
 *
 *  Every `QueryView` branch is spliced into a JS expression slot — the pack
 *  template renders `{ <query>.data && … && ( <branch> ) }`.  Most primitives
 *  emit an element there and are fine, but the ones that emit a JSX BRACE
 *  BLOCK (`For` → `{rows.map((r, i) => …)}`; anything else whose child form is
 *  `{…}`) are not: the inner `{` opens an OBJECT LITERAL in expression
 *  position, so
 *
 *      { itemAll.data.items.length > 0 && (
 *        {itemAll.data.items.map((r, rIdx) => ( … ))}
 *      ) }
 *
 *  does not parse at all — `QueryView { of: X.all, data: rows => For { … } }`
 *  emitted a page that could not be built.  Wrapping it in a fragment
 *  (`<>{…}</>`) makes it a single valid expression, which is exactly what the
 *  `wrapMultiRoot` seam already does for a multi-root `Table` in this same
 *  slot.
 *
 *  Only reached when the branch actually starts with `{`, so every existing
 *  branch is byte-identical.  The strict-template frameworks
 *  (Vue `v-if` / Svelte `{#if}` / Angular `@if`) put the branch in a markup
 *  BLOCK where a child form is already legal, and they omit `wrapMultiRoot` —
 *  so they are untouched too. */
function asBranchExpr(branch: string, ctx: WalkContext): string {
  const wrap = ctx.target.wrapMultiRoot;
  if (!wrap || !branch.trimStart().startsWith("{")) return branch;
  return wrap(branch);
}

export function emitQueryView(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  return renderQueryView(call, ctx, depth);
}

export function renderQueryView(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
  /** The view an element over an api's answer renders in (`shared/api-answer.ts`):
   *  only its `data:` arm, once there is an answer.  `deferred`: the arm reads
   *  the answer in a callback, where TypeScript forgets that it is there. */
  answer?: { readonly deferred: boolean; readonly handle: boolean },
): string {
  const ofArg = namedArgValue(call, "of");
  if (!ofArg) {
    return giveUp(
      ctx.target,
      "loom.page-primitive-arg-missing",
      `QueryView: missing 'of:' query expression`,
    );
  }
  // Entity-history read on a frontend that can't serve one — skip the WHOLE
  // view (see `_walker/history-read.ts`).  Bail BEFORE `emitExpr` below, which
  // is what registers the read: on Feliz/Flutter that registration is the
  // damage (a Model field / provider nothing emits), not the rendering.
  //
  // The notice is VISIBLE, not a comment.  The scaffolded History card renders
  // its frame and its "History" heading regardless, so a comment left the
  // reader an empty panel that reads as "this entity was never touched" —
  // exactly the lie the `QueryView` wrapper exists to prevent for an in-flight
  // read.  Say it on the page; the placeholder disappears when the target
  // joins `HISTORY_CAPABLE_FRAMEWORKS`.
  if (skipsEntityHistoryRead(ctx.target.framework, ofArg, ctx.aggregatesByName)) {
    const text = `History is not yet supported on ${ctx.target.framework}`;
    return giveUpNotice(ctx.target, "loom.page-primitive-target-gap", text);
  }
  // Render the query expression; this triggers `detectDataAccess`
  // so the page-shell registers the matching `use<X>List()` (or
  // similar) hook decl + import, and we get the local var name
  // back via emitExpr's hook-detection path.
  // A `DataGrid` over the view's rows reads the whole list, not its first page.
  const wholeList =
    !boolNamed(call, "paged") && !boolNamed(call, "single") && queryShape(ofArg, ctx).paged
      ? bindWholeList(ofArg, namedArgValue(call, "data"), ctx)
      : undefined;
  const queryExpr = wholeList ?? emitExpr(ofArg, ctx);

  const indent = "  ".repeat(depth + 1);
  const branchIndent = "  ".repeat(depth + 2);
  const closeIndent = "  ".repeat(depth);

  const loading = namedArgValue(call, "loading");
  const error = namedArgValue(call, "error");
  // What a refused read (403) shows in place of `error:`.  Only the live
  // targets render it (`arm:forbidden@QueryView`).
  const forbidden = namedArgValue(call, "forbidden");
  const empty = namedArgValue(call, "empty");
  const data = namedArgValue(call, "data");
  // `single: true` flips QueryView to single-record
  // semantics (byId queries return `T | undefined`, not `T[]`).
  // The `empty` branch fires when `data === undefined` after
  // loading completes; `data` branch fires when `data` is truthy.
  // Without the flag, the default collection semantics apply
  // (`data && data.length === 0` / `data && data.length > 0`).
  // DERIVED, with the flag as an opt-in on top.  Taking `single: true` as the
  // ONLY source makes a byId read written without it emit the collection arms
  // — `.length` of one record is `undefined`, so neither the empty branch nor
  // the data branch fires and the page renders blank (a raise on HEEx, where
  // `Enum.empty?` of a struct has no Enumerable).  The IR knows the read yields
  // one record; asking the author to restate it only creates a
  // way for the two to disagree.  Covers the singleton PROJECTION read too —
  // its response is one object, not a list — so both read kinds get their
  // answer from the same place (`_walker/paged-query.ts`).
  const explicitSingle = boolNamed(call, "single");
  // `paged: true` (scaffold, M-T2.6) flips QueryView to server-paged semantics:
  // the query's `.data` is the `Paged<T>` envelope `{items, page, pageSize,
  // total, totalPages}`, and the `data:` lambda binds to `.data` (the envelope)
  // so the scaffold body reads `rows.items` + the page metadata for its pager.
  //   AUTO-PAGED (no explicit flag): a hand-written `QueryView { of: X.all,
  // data: rows => Table { rows: rows } }` still sees a paged `.all` — but the
  // author wrote it for an array.  Derive paged-ness from the query's
  // returnType and, when it wasn't opted into explicitly, bind the lambda to
  // `.data.items` (the ARRAY) so the body keeps bare-array semantics (page 1,
  // no pager) — byte-identical to the pre-flip behaviour.  Either way the
  // empty/non-empty length checks read `.items` (`paged` drives the template).
  const explicitPaged = boolNamed(call, "paged");
  // Does the `of:` query return the `Paged<T>` envelope (the paged-by-default
  // auto-`findAll`, M-T2.6)?  Through the SHARED derivation, so the unwrap here
  // and each frontend's wire decode can't answer it differently — see
  // `_walker/paged-query.ts`.  Event-sourced `all` (an unpaged fold) and user
  // finds returning `T[]` are false, and keep bare-array semantics.
  const shape = queryShape(ofArg, ctx);
  const single = explicitSingle || shape.single;
  const autoPaged = !explicitPaged && !single && shape.paged && !wholeList;
  const paged = explicitPaged || autoPaged;

  // An ABSENT optional slot renders nothing — but "nothing" is not the same
  // string in every host language, and the pack template only interpolates.
  // JSX wants `null` (the branch is a `{ cond && ( … ) }` expression, where an
  // empty string would not parse); a target whose template puts the slot in a
  // markup BLOCK (`@if (…) { … }`, `<template v-if>`, `{#if}`) would render that
  // `null` as literal TEXT, so it supplies the empty string instead.  See
  // `WalkerTarget.emptyChild`.
  const nothing = ctx.target.emptyChild ?? "null";
  const loadingJsx = asBranchExpr(walkBranch(loading, ctx, depth, nothing), ctx);
  const errorJsx = asBranchExpr(walkBranch(error, ctx, depth, nothing), ctx);
  // `forbidden: null` shows nothing: the read's failure is only kept out of
  // the `error:` arm.
  const showsForbidden =
    forbidden !== undefined && !(forbidden.kind === "literal" && forbidden.lit === "null");
  const forbiddenJsx = showsForbidden
    ? asBranchExpr(walkBranch(forbidden, ctx, depth, nothing), ctx)
    : undefined;
  // A one-record read of a row that is not there answers 404, a failure to the
  // query library: `empty:` is what the author wrote for it.  A view with no
  // `empty:` arm keeps showing `error:`.
  const missingShowsEmpty = single && empty !== undefined && isReferencePair(ctx);
  if (forbidden || missingShowsEmpty) accessErrorType(ctx);
  const emptyJsx = asBranchExpr(walkBranch(empty, ctx, depth, nothing), ctx);

  // `data:` branch supports the lambda-binding form `rows => …`.
  // Lambda body walks with the lambda param rebound to the
  // unwrapped query data; non-lambda bodies render as-is.
  let dataJsx: string;
  if (data && data.kind === "lambda") {
    // When the query yields a single known aggregate record, type the
    // data-lambda binding so `OperationForm(data.<op>)` / `Action(data.<op>)`
    // inside it resolve the aggregate (the IR carries no receiverType
    // for page bodies).
    const recordAgg = single ? singleAggregateOfQuery(ofArg, ctx) : undefined;
    const childParamTypes = recordAgg
      ? new Map([...(ctx.paramTypes ?? []), [data.param, recordAgg]])
      : ctx.paramTypes;
    // Auto-paged: unwrap the envelope to its `.items` array so a hand-written
    // body (`Table { rows: rows }`) maps over records, not `{items, …}`.  The
    // explicit-paged (scaffold) binding stays the envelope — its Table reads
    // `rows.items` and the pager reads `rows.totalPages` off it.  The unwrap is
    // the target's call (the JSX fallback appends `.items`; Feliz already
    // decodes `all` to a `'T list`, so it ignores `autoPaged`).
    const handle = answer?.deferred ? `${queryExpr}.data!` : `${queryExpr}.data`;
    const dataAccess =
      ctx.target.renderQueryDataAccess?.(queryExpr, single, paged, autoPaged) ??
      (autoPaged ? `${handle}.items` : handle);
    const held = single ? heldRecord(ofArg, dataAccess, ctx) : undefined;
    // Both paged-binding maps below are keyed by the lambda's param NAME, so a
    // nested QueryView that reuses the name (`rows`) must SHADOW the outer
    // entry, not inherit it — otherwise an inner binding resolves its members
    // against the outer query's handle.  Rebind unconditionally: set when this
    // QueryView owns an entry for the param, delete when it doesn't.
    /** Drop `name` from an inherited SET, or keep the set untouched when it
     *  never held it — the set-shaped twin of `rebind` below. */
    const shadow = (
      inherited: ReadonlySet<string> | undefined,
      name: string,
    ): ReadonlySet<string> | undefined => {
      if (inherited === undefined || !inherited.has(name)) return inherited;
      const next = new Set(inherited);
      next.delete(name);
      return next;
    };
    const rebind = (
      inherited: ReadonlyMap<string, string> | undefined,
      own: string | undefined,
    ): ReadonlyMap<string, string> | undefined => {
      if (own === undefined && !inherited?.has(data.param)) return inherited;
      const next = new Map(inherited ?? []);
      if (own === undefined) next.delete(data.param);
      else next.set(data.param, own);
      return next;
    };
    // On a target whose Model doesn't hold the envelope (Feliz), record which
    // query handle this paged binding came from, so the member walk can resolve
    // the scaffold's `rows.items` / `rows.totalPages` against it.
    const childPagedListBindings = rebind(
      ctx.pagedListBindings,
      paged && ctx.target.renderPagedEnvelopeMember ? queryExpr : undefined,
    );
    // AUTO-paged only: the binding above is the envelope's row ARRAY, so the
    // envelope's page metadata (`rows.total`) has to be re-rooted one level up
    // — same access with the unwrap declined.  Explicit `paged: true` needs no
    // entry (the binding already IS the envelope), and a target owning the
    // resolution through `renderPagedEnvelopeMember` needs none either.
    const childPagedEnvelopeBindings = rebind(
      ctx.pagedEnvelopeBindings,
      autoPaged && !ctx.target.renderPagedEnvelopeMember
        ? (ctx.target.renderQueryDataAccess?.(queryExpr, single, paged, false) ??
            `${queryExpr}.data`)
        : undefined,
    );
    const childWholeListBindings = rebind(
      ctx.wholeListBindings,
      wholeList ? dataAccess : undefined,
    );
    // A LIST query records its row aggregate on a separate channel — see
    // `WalkContext.listRowAggregates`.  `DataGrid` reads it to type its columns,
    // which is the only way to know a `money` column from a text one (page
    // bodies carry no `receiverType`, so the accessor's `memberType` is
    // `string` for every field).
    // Resolved through `detectDataAccess`, NOT `singleAggregateOfQuery`: the
    // latter unwraps a METHOD-CALL receiver (`Sales.Invoice.byId(id)`), while a
    // list query is a bare member chain (`Sales.Invoice.all`) whose own
    // `.member` is the operation name, not the aggregate.
    const listDetected = single ? undefined : detectDataAccess(ofArg, ctx);
    const listAgg = listDetected?.kind === "aggregate" ? listDetected.aggregateName : undefined;
    // Whole-table projections answer ONE object: the same set the gate uses.
    const recordProjections = new Set(
      [...(ctx.projectionsByName ?? [])].filter((n) => !ctx.listShapedProjections?.has(n)),
    );
    const childCtx: WalkContext = enterScope(
      {
        ...ctx,
        lambdaParams: extendLambdaParams(ctx, data.param, dataAccess),
        paramTypes: childParamTypes,
        ...(held ? { heldRecords: new Map([...(ctx.heldRecords ?? []), [data.param, held]]) } : {}),
        historyRows: rebind(
          ctx.historyRows,
          isReferencePair(ctx) ? historyAggregate(ofArg, ctx.aggregatesByName) : undefined,
        ),
        pagedListBindings: childPagedListBindings,
        listRowAggregates: listAgg
          ? new Map([...(ctx.listRowAggregates ?? []), [data.param, listAgg]])
          : ctx.listRowAggregates,
        pagedEnvelopeBindings: childPagedEnvelopeBindings,
        wholeListBindings: childWholeListBindings,
        rowsWithoutId: readsRowsWithoutId(ofArg, listDetected, ctx)
          ? new Set([...(ctx.rowsWithoutId ?? []), data.param])
          : shadow(ctx.rowsWithoutId, data.param),
        // A non-`single` `data:` param IS a collection, however the target
        // spells the access — but it carries no array `TypeIR` (lowering leaves
        // UI-primitive lambda params at the `string` placeholder), so a
        // collection op read off it (`rows.count`) is recognisable only through
        // this set.  Grown by the SAME function the IR-validate gate uses
        // (`rowSetLambdaParam`), so gate and walker cannot disagree about which
        // nodes are collection-op sites — a disagreement in the "gate allows,
        // walker doesn't recognise" direction would re-open the verbatim
        // emission `loom.frontend-collection-op-unsupported` exists to prevent.
        rowSetBindings: rowSetLambdaParam(call, recordProjections)
          ? new Set([...(ctx.rowSetBindings ?? []), data.param])
          : // `single: true` binds ONE record — SHADOW an outer binding of the
            // same name rather than inheriting it (the same rebind discipline
            // the two paged maps above follow).
            shadow(ctx.rowSetBindings, data.param),
      },
      { kind: "query-data", query: call, param: data.param },
    );
    dataJsx = data.body ? walk(data.body, childCtx, depth + 2, "value") : nothing;
    propagateChildFlags(ctx, childCtx);
  } else if (data) {
    dataJsx = walk(data, ctx, depth + 2, "value");
  } else {
    dataJsx = nothing;
  }
  // The `data:` branch is the one that most often renders a brace block — a
  // `data: rows => For { … }` lambda is the canonical list body.
  dataJsx = asBranchExpr(dataJsx, ctx);
  if (answer) {
    if (answer.handle) noteWait(ctx, queryExpr, "failure");
    return asBranchExpr(
      `{ ${queryExpr}.data !== undefined && (\n${branchIndent}${dataJsx}\n${indent}) }`,
      ctx,
    );
  }

  // `paged` drives the pack template's empty / non-empty length checks to read
  // the envelope's `.items` (`<query>.data.items.length`, or the framework's
  // signal / `?? []` variant) instead of a bare `<query>.data.length`.  The
  // `data:` lambda binding stays `<query>.data` (the envelope) in both modes —
  // a paged body reads `rows.items` / `rows.totalPages` off it.
  // A target that keeps the read's state itself binds it now, after the
  // branches, and answers what the ladder tests.
  const bound = ctx.target.bindQueryView?.({ call, of: ofArg }, ctx);
  const page = paged && isReferencePair(ctx) ? pageStateOf(call) : undefined;
  const pastEnd =
    page !== undefined && ctx.stateNames.has(page)
      ? {
          setPage: stateSetter(ctx.target, page),
          text: localizedPageChromeText(ctx, "pastLastPage"),
          button: localizedPageChromeText(ctx, "showLastPage"),
        }
      : undefined;
  return renderPrimitive(ctx, "primitive-query-view", {
    pastEnd,
    queryExpr: bound?.readExpr ?? queryExpr,
    loadingJsx,
    errorJsx,
    hasForbidden: forbidden !== undefined,
    missingShowsEmpty,
    forbiddenJsx,
    emptyJsx,
    dataJsx,
    single: bound?.single ?? single,
    paged: bound?.paged ?? paged,
    indent,
    branchIndent,
    closeIndent,
    testidAttr: testidAttr(call, ctx),
    styleAttr: styleAttr(call, ctx),
  });
}

/** The read answers rows of a projection, by its own name or over a route. */
function readsRowsWithoutId(
  ofArg: ExprIR,
  detected: DataAccess | null | undefined,
  ctx: WalkContext,
): boolean {
  if (detected?.kind === "projection")
    return ctx.listShapedProjections?.has(detected.aggregateName) === true;
  if (ofArg.kind !== "call" || ofArg.callKind !== "page-api-op") return false;
  let row = ofArg.pageApiOp.responseType;
  if (row?.kind === "genericInstance") row = row.arg;
  else if (row?.kind === "array") row = row.element;
  return rowHasNoId(row, ctx);
}

/** A row of `type` carries no `id`: a plain value, a projection's row, a workflow's
 *  instance (keyed by its correlation field), a record that declares none. */
export function rowHasNoId(type: TypeIR | undefined, ctx: WalkContext): boolean {
  if (type === undefined) return false;
  if (type.kind !== "entity") return ["primitive", "valueobject", "enum", "id"].includes(type.kind);
  if (type.declKind === "projection" || type.declKind === "workflow") return true;
  if (!isPayloadDeclKind(type.declKind)) return false;
  const record = ctx.model.answeredRecord?.(type);
  return (
    record !== undefined &&
    record.aggregate === undefined &&
    !record.fields.some((f) => f.name === "id")
  );
}

export function emitUserComponent(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  // Invoke a user-defined component as a JSX element.
  // Positional args map to the component's declared param names by
  // position; named args use their `name:` prefix verbatim.  String
  // literals render as quoted attrs (`name="Alice"`); refs / binary
  // ops / non-string literals emit through emitExpr inside `{...}`.
  //
  // Positional args BEYOND the component's declared
  // param count are JSX children — wrapped between the open and
  // close tags so the component receives them via the `children`
  // prop.  Named args still go to props regardless of position.
  //
  // `slot`-typed params (PR B) take any walker expression as a
  // value and the arg renders as JSX in the caller's scope, brace-
  // wrapped into the prop position (`prop={<Heading … />}`) — see
  // attrValue's slot branch below.
  const params = ctx.userComponents.get(call.name) ?? [];
  ctx.usedUserComponents.add(call.name);
  const tag = ctx.target.componentTag?.(call.name) ?? call.name;
  const argNames = call.argNames ?? [];
  // Collect names already filled by named args so
  // positional args don't clobber them when looking up the next
  // free param slot.
  const filledByName = new Set<string>();
  for (let i = 0; i < argNames.length; i++) {
    const n = argNames[i];
    if (n !== undefined) filledByName.add(n);
  }
  const attrs: string[] = [];
  const childrenExprs: ExprIR[] = [];
  const records: string[] = [];
  const pass = (name: string, arg: ExprIR, type: TypeIR | undefined): void => {
    attrs.push(componentAttr(name, arg, ctx, depth, type));
    const record = recordOf(arg, type, ctx);
    if (record) records.push(record);
  };
  let nextParamCursor = 0;
  for (let i = 0; i < call.args.length; i++) {
    const arg = call.args[i]!;
    const namedTarget = argNames[i];
    if (namedTarget !== undefined) {
      const param = params.find((p) => p.name === namedTarget);
      pass(namedTarget, arg, param?.type);
      continue;
    }
    // Advance the cursor past any params that were already filled
    // via a named arg.
    while (nextParamCursor < params.length && filledByName.has(params[nextParamCursor]!.name)) {
      nextParamCursor += 1;
    }
    const param = params[nextParamCursor];
    if (param) {
      nextParamCursor += 1;
      pass(param.name, arg, param.type);
    } else {
      // No more declared params — extra positional arg becomes a
      // JSX child.
      childrenExprs.push(arg);
    }
  }
  // Another record is another instance: what was typed for one is not carried to
  // the next.
  if (records.length > 0 && isReferencePair(ctx))
    attrs.unshift(
      `key={${records.length === 1 ? records[0] : `[${records.join(", ")}].join("/")`}}`,
    );
  const open = attrs.length > 0 ? `<${tag} ${attrs.join(" ")}` : `<${tag}`;
  if (childrenExprs.length === 0) {
    return `${open} />`;
  }
  const indent = "  ".repeat(depth + 1);
  const closeIndent = "  ".repeat(depth);
  // Extra positionals became JSX CHILDREN of the user component — a real
  // children sequence, so a `For` among them splices.
  const childTsx = childrenExprs
    .map((c) => walk(c, ctx, depth + 1, "children"))
    .join(`\n${indent}`);
  return `${open}>\n${indent}${childTsx}\n${closeIndent}</${tag}>`;
}

/** The id of the record an argument hands to a component: an `X id`, or an
 *  aggregate's own.  A page starts anew for every parameter of its path, but a path
 *  does not change while the user types.  A text argument does, and would clear the
 *  component on every keystroke, so it names no record here: a component told its
 *  record by a text key keeps its state when that key changes. */
function recordOf(arg: ExprIR, type: TypeIR | undefined, ctx: WalkContext): string | undefined {
  const t = type?.kind === "optional" ? type.inner : type;
  if (t?.kind === "id") return emitArgument(arg, ctx);
  if (t?.kind === "entity" && ctx.aggregatesByName.has(t.name)) {
    const record = emitArgument(arg, ctx);
    return `${/^[\w.?!]+$/.test(record) ? record : `(${record})`}?.id`;
  }
  return undefined;
}

/** Render a single user-component attribute, name included
 *  (`name="text"` / `:name="expr"` / `name={expr}` per framework).
 *  String literals → a static quoted attr (`name="text"`, identical
 *  across frameworks); a slot-typed param walks its arg as JSX in the
 *  caller's scope, brace-wrapped into a `ReactNode` prop (react-only);
 *  an action-typed param emits a typed arrow (Tier 2, react-only);
 *  every other dynamic value routes through the target's
 *  `renderAttrBinding` so the JSX vs Vue-`v-bind` form is the seam's
 *  call, not hardcoded here. */
function componentAttr(
  name: string,
  expr: ExprIR,
  ctx: WalkContext,
  depth: number,
  paramType?: TypeIR,
): string {
  const isSlot =
    paramType?.kind === "slot" ||
    (paramType?.kind === "optional" && paramType.inner.kind === "slot");
  const action =
    paramType?.kind === "action"
      ? paramType
      : paramType?.kind === "optional" && paramType.inner.kind === "action"
        ? paramType.inner
        : undefined;
  if (action && expr.kind === "lambda") {
    return `${name}={${emitActionLambda(expr, action, ctx)}}`;
  }
  if (!isSlot && expr.kind === "literal" && expr.lit === "string") {
    return `${name}=${JSON.stringify(expr.value)}`;
  }
  if (isSlot) {
    // Slot args walk in the caller's env — `order.confirm` /
    // `navigate(Home)` / referenced state and route-params resolve
    // against the caller's scope, not the component's.  Any walker
    // flags raised inside (usesNavigate, usesRouterLink, …) propagate
    // through `ctx` directly since we walk against the same context.
    const jsx = asBranchExpr(walk(expr, ctx, depth + 1), ctx);
    return `${name}={${jsx}}`;
  }
  // Dynamic non-slot value — the target owns the cross-framework
  // dynamic-attr form (`name={expr}` JSX vs `:name="expr"` v-bind).
  // `renderAttrBinding` returns the attr with a leading separator
  // space; the open-tag assembly adds its own, so trim it here.
  const value = emitArgument(asPropValue(expr, paramType), ctx);
  // React's router types the record page's own `id` as possibly absent.
  const mayBeAbsent =
    ctx.target.framework === "react" &&
    expr.kind === "ref" &&
    expr.refKind === "param" &&
    expr.name === "id" &&
    paramType?.kind === "id";
  return ctx.target.renderAttrBinding(name, mayBeAbsent ? `${value} ?? ""` : value).trimStart();
}

/** An `int` given to a `long` prop is one, as it is in a field of that type. */
function asPropValue(expr: ExprIR, type: TypeIR | undefined): ExprIR {
  const declared = type?.kind === "optional" ? type.inner : type;
  return declared?.kind === "primitive" && declared.name === "long" ? asLongProp(expr) : expr;
}

function asLongProp(expr: ExprIR): ExprIR {
  const from = bodyTypeOf(expr);
  const value = from?.kind === "optional" ? from.inner : from;
  if (value?.kind !== "primitive" || value.name !== "int") return expr;
  const absent = from?.kind === "optional" ? { optional: true as const } : {};
  return { kind: "convert", target: "long", from: "int", value: expr, ...absent };
}

/** Render a lambda passed to an `action`-typed component param as a TS
 *  arrow function (extern-component-escape-hatch.md, Tier 2).  Unlike
 *  `emitLambdaBody` (event handlers, param dropped), the lambda's param
 *  stays bound — the component calls the prop with the declared arg —
 *  and the body statements walk in the *caller's* scope, exactly as
 *  `onSubmit` does: state writes hit the caller's `state {}` setters,
 *  `navigate(…)` / `toast(…)` resolve against the caller's imports.
 *  When the declared arg is an aggregate, the param is typed through
 *  `paramTypes` so `Action(p.<op>)`-style resolution sees it. */
function emitActionLambda(
  lam: ExprIR & { kind: "lambda" },
  action: TypeIR & { kind: "action" },
  ctx: WalkContext,
): string {
  const argName = lam.param;
  const childCtx: WalkContext = {
    ...ctx,
    lambdaParams: extendLambdaParams(ctx, argName, argName),
    paramTypes:
      action.arg?.kind === "entity"
        ? new Map([...(ctx.paramTypes ?? []), [argName, action.arg.name]])
        : ctx.paramTypes,
  };
  const head = action.arg ? `(${argName})` : "()";
  let body: string;
  if (lam.block && lam.block.length > 0) {
    body = `{ ${lam.block.map((s) => emitStmt(s, childCtx)).join(" ")} }`;
  } else if (lam.body) {
    body = emitExpr(lam.body, childCtx);
  } else {
    body = "{}";
  }
  propagateChildFlags(ctx, childCtx);
  return `${head} => ${body}`;
}
