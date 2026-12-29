// ---------------------------------------------------------------------------
// The texts that reach the screen some other way than as the literal of a slot
// of their own (`USER_VISIBLE_SLOTS`, which `i18n-extract.ts` catalogs as they
// stand):
//
//   - the arms of a conditional in such a slot (`Text { open ? "Open" : … }`),
//     and a bare literal among a container's children;
//   - a form input's `error:`, and the message of a `toast(…)`, in a page, a
//     store action or an `on <Event>` handler;
//   - the options a `SelectField` writes out (`options: ["Small", "Large"]`),
//     each under a label of its own beside the value it stores;
//   - a literal that a page `state` field, a `derived` value, a `let` or a
//     component parameter carries to one of these (`m := "Saved"`, `Text { m }`).
//
// `withScreenTexts` rewrites each of them to the `modelText` node a `label(…)`
// lowers to, with its catalog key.  The catalog builder and the page emitter
// both read the rewritten ui, so neither decides on its own which literal is a
// text: what one ships the other looks up.
//
// A literal carried by a name is a text only when every reader of that name
// shows it.  One that is also compared, bound to an input or sent to a server is
// a value, and translating it would change what the app does; it is returned in
// `untranslated`, which `ddd i18n check` prints.
//
// A frozen target keeps rendering the ui as declared.
// ---------------------------------------------------------------------------

import type { ActionIR, ComponentIR, ExprIR, StmtIR, UiIR } from "../../ir/types/loom-ir.js";
import type { OriginRef } from "../../ir/types/origin.js";
import { icuFromConcat, literalString, richTextMessage } from "../../ir/util/icu-message.js";
import {
  mapExprChildren,
  mapStmtChildExprs,
  walkExprChildren,
  walkStmtChildren,
} from "../../ir/util/walk.js";
import { USER_VISIBLE_SLOTS, type UserVisibleSlot } from "../../util/user-visible-slots.js";
import { isWalkerPrimitive, WALKER_PRIMITIVE_SLOTS } from "../../util/walker-primitive-names.js";
import { frameKeyPrefix, subframeKeyPrefix } from "../_frontend/frame-key.js";
import { componentKeyPrefix, handlerKeyPrefix, messageKey, pageKeyPrefix } from "./i18n-extract.js";
import { OPTION_LABELS_ARG } from "./model-text-sites.js";
import { namedArgValue } from "./shared/args.js";

/** A literal the screen shows that has no catalog entry. */
export interface UntranslatedText {
  readonly text: string;
  /** Where it is written: `page Home`, `component Row`, `store Cart`. */
  readonly where: string;
  /** The name that carries it to the screen. */
  readonly name: string;
  readonly origin?: OriginRef;
}

type Call = Extract<ExprIR, { kind: "call" }>;

/** Something that can carry a text from where it is written to where it is
 *  shown: a state field, a derived value, a `let`, a component parameter. */
interface Carrier {
  readonly name: string;
  readonly where: string;
  /** Read in a position that shows it. */
  shown: boolean;
  /** Read in a position that uses its value. */
  used: boolean;
  /** The expressions that flow into it. */
  readonly sources: { readonly expr: ExprIR; readonly site: Site; readonly fixed: boolean }[];
}

/** The names in scope at an expression: a carrier, or `null` for a name that
 *  carries no text (a lambda parameter) and hides an outer one. */
type Scope = ReadonlyMap<string, Carrier | null>;

interface Site {
  readonly scope: Scope;
  readonly prefix: string;
  readonly where: string;
}

/** A text's catalog entry, and its placeholders' values. */
interface FoundText {
  readonly key: string;
  readonly text: string;
  readonly holes: readonly { readonly name: string; readonly expr: ExprIR }[];
}

/** The key role of a `SelectField`'s written option. */
const OPTION_ROLE = "option";
/** The key roles of the texts no user-visible slot names. */
const INPUT_ERROR_ROLE = "inputError";
const TOAST_ROLE = "toast";
const CHILD_ROLE = "text";

const hasLetters = (text: string): boolean => /\p{L}/u.test(text);
const isEmptyText = (e: ExprIR): boolean => literalString(e) === "";

export function withScreenTexts(ui: UiIR): {
  readonly ui: UiIR;
  readonly untranslated: readonly UntranslatedText[];
} {
  /** Literal / concatenation node → its catalog entry. */
  let found = new Map<ExprIR, FoundText>();
  /** `SelectField` → the catalog entry of each option it writes out.  The
   *  option itself stays as it is: it is the value the field stores. */
  const optionTexts = new Map<ExprIR, { value: string; text: FoundText }[]>();
  const untranslated: UntranslatedText[] = [];
  const carriers: Carrier[] = [];

  const carrier = (name: string, where: string): Carrier => {
    const c: Carrier = { name, where, shown: false, used: false, sources: [] };
    carriers.push(c);
    return c;
  };
  const flowsInto = (c: Carrier, expr: ExprIR, site: Site, fixed = false): void => {
    c.sources.push({ expr, site, fixed });
  };

  // --- Component parameters and stores are reachable from every body. -------
  const components = new Map<string, { ir: ComponentIR; params: Map<string, Carrier> }>();
  for (const ir of ui.components) {
    if (ir.extern) continue;
    const where = `component ${ir.name}`;
    components.set(ir.name, {
      ir,
      params: new Map(ir.params.map((p) => [p.name, carrier(p.name, where)])),
    });
  }
  const stores = new Map<string, Map<string, Carrier>>();
  for (const store of ui.stores) {
    const fields = new Map(
      store.state.map((f) => [f.name, carrier(f.name, `store ${store.name}`)] as const),
    );
    // A stored value outlives the visit, and the language it was written in.
    if (store.lifetime !== "memory") for (const c of fields.values()) c.used = true;
    stores.set(store.name, fields);
  }

  const read = (e: Extract<ExprIR, { kind: "ref" }>, site: Site): Carrier | undefined =>
    e.refKind === "store-field"
      ? stores.get(e.storeName)?.get(e.name)
      : (site.scope.get(e.name) ?? undefined);

  // --- A value position: whatever is read here is used. ---------------------
  const value = (e: ExprIR, site: Site): void => {
    switch (e.kind) {
      case "ref": {
        const c = read(e, site);
        if (c) c.used = true;
        return;
      }
      case "call":
        effect(e, site);
        return;
      case "lambda":
        lambda(e, site, value);
        return;
      case "binary":
        // Whether a text is there at all is the same question in every language.
        if (e.op === "==" || e.op === "!=") {
          if (e.left.kind === "ref" && isEmptyText(e.right)) return;
          if (e.right.kind === "ref" && isEmptyText(e.left)) return;
        }
        walkExprChildren(e, { expr: (c) => value(c, site) });
        return;
      case "literal":
      case "this":
      case "id":
      case "action-ref":
      case "modelText":
      case "member":
      case "method-call":
      case "new":
      case "object":
      case "list":
      case "authz-filter":
      case "exists":
      case "paren":
      case "unary":
      case "ternary":
      case "coalesce":
      case "convert":
      case "duration":
      case "i18nFormat":
      case "match":
        walkExprChildren(e, { expr: (c) => value(c, site) });
        return;
      default: {
        const _exhaustive: never = e;
        void _exhaustive;
      }
    }
  };

  const lambda = (
    e: Extract<ExprIR, { kind: "lambda" }>,
    site: Site,
    body: (e: ExprIR, site: Site) => void,
  ): void => {
    const scope = e.param ? new Map([...site.scope, [e.param, null] as const]) : site.scope;
    const inner = { ...site, scope };
    if (e.body) body(e.body, inner);
    if (e.block) statements(e.block, inner);
  };

  /** A call that renders nothing: an effect, an api call, a function. */
  const effect = (e: Call, site: Site): void => {
    if (e.name === "toast" && e.callKind === "free" && e.args[0]) {
      shown(e.args[0], site, TOAST_ROLE);
      return;
    }
    if (isWalkerPrimitive(e.name) || components.has(e.name)) element(e, site);
    else walkExprChildren(e, { expr: (c) => value(c, site) });
  };

  // --- A shown position. ----------------------------------------------------
  const shown = (e: ExprIR, site: Site, role: string): void => {
    const literal = literalString(e);
    if (literal !== undefined) {
      if (hasLetters(literal)) {
        found.set(e, { key: messageKey(site.prefix, role, literal), text: literal, holes: [] });
      }
      return;
    }
    const icu = icuFromConcat(e);
    if (icu) {
      for (const hole of icu.holes) shown(hole.expr, site, role);
      if (hasLetters(icu.display.replace(/\{\w+\}/g, ""))) {
        found.set(e, {
          key: messageKey(site.prefix, role, icu.positional),
          text: icu.display,
          holes: icu.holes,
        });
      }
      return;
    }
    switch (e.kind) {
      case "ref": {
        const c = read(e, site);
        if (c) c.shown = true;
        return;
      }
      case "paren":
        shown(e.inner, site, role);
        return;
      case "convert":
        shown(e.value, site, role);
        return;
      case "ternary":
        value(e.cond, site);
        shown(e.then, site, role);
        shown(e.otherwise, site, role);
        return;
      case "coalesce":
        shown(e.left, site, role);
        shown(e.fallback, site, role);
        return;
      case "match": {
        if (e.subject) value(e.subject, site);
        for (const a of e.arms) {
          value(a.cond, site);
          shown(a.value, site, role);
        }
        for (const a of e.variantArms) {
          const scope = a.binding
            ? new Map([...site.scope, [a.binding, null] as const])
            : site.scope;
          shown(a.value, { ...site, scope }, role);
        }
        if (e.otherwise) shown(e.otherwise, site, role);
        return;
      }
      case "lambda":
        lambda(e, site, (body, inner) => shown(body, inner, role));
        return;
      // An element, or a value whose text is data.
      case "call":
      case "literal":
      case "this":
      case "id":
      case "action-ref":
      case "modelText":
      case "member":
      case "method-call":
      case "new":
      case "object":
      case "list":
      case "authz-filter":
      case "exists":
      case "unary":
      case "binary":
      case "duration":
      case "i18nFormat":
        value(e, site);
        return;
      default: {
        const _exhaustive: never = e;
        void _exhaustive;
      }
    }
  };

  /** A primitive or component call: its text slots, children and values. */
  const element = (e: Call, site: Site): void => {
    const component = components.get(e.name);
    const slots = USER_VISIBLE_SLOTS[e.name] ?? [];
    const container = !WALKER_PRIMITIVE_SLOTS.has(e.name);
    const rich = richTextMessage(e);
    for (const hole of rich?.holes ?? []) shown(hole.expr, site, CHILD_ROLE);
    if (rich) return;
    const options = e.name === "SelectField" ? namedArgValue(e, "options") : undefined;
    if (options?.kind === "list") {
      const written = options.elements.flatMap((o) => {
        const text = literalString(o);
        return text !== undefined && hasLetters(text) ? [text] : [];
      });
      if (written.length > 0)
        optionTexts.set(
          e,
          [...new Set(written)].map((value) => ({
            value,
            text: { key: messageKey(site.prefix, OPTION_ROLE, value), text: value, holes: [] },
          })),
        );
    }
    let position = 0;
    e.args.forEach((arg, i) => {
      const name = e.argNames?.[i];
      const at = name === undefined ? position++ : -1;
      if (component) {
        const param = component.ir.params[at]?.name ?? name;
        const c = param === undefined ? undefined : component.params.get(param);
        if (c && arg.kind !== "call" && arg.kind !== "lambda") flowsInto(c, arg, site);
        else shown(arg, site, CHILD_ROLE);
        return;
      }
      const slot = slots.find((s: UserVisibleSlot) =>
        s.kind === "positional" ? s.index === at : s.name === name,
      );
      if (slot) {
        // The slot's own literal is catalogued as it stands.
        const icu = icuFromConcat(arg);
        if (icu) for (const hole of icu.holes) shown(hole.expr, site, slot.role);
        else if (literalString(arg) === undefined) shown(arg, site, slot.role);
        return;
      }
      if (name === "error" && slots.some((s) => s.role === "inputLabel")) {
        shown(arg, site, INPUT_ERROR_ROLE);
        return;
      }
      const child =
        (name === undefined && container) ||
        (e.name === "Column" && at === 1) ||
        e.name === "QueryView" ||
        e.name === "For";
      // A nested element or handler renders or runs wherever it is written.
      if (child || arg.kind === "call" || (arg.kind === "lambda" && arg.body?.kind === "call")) {
        shown(arg, site, CHILD_ROLE);
      } else {
        value(arg, site);
      }
    });
    for (const s of e.style?.entries ?? []) value(s.value, site);
  };

  const statements = (body: readonly StmtIR[], outer: Site): void => {
    let site = outer;
    for (const s of body) {
      switch (s.kind) {
        case "let": {
          const c = carrier(s.name, site.where);
          flowsInto(c, s.expr, site);
          site = { ...site, scope: new Map([...site.scope, [s.name, c] as const]) };
          break;
        }
        case "assign": {
          const [name, ...rest] = s.target.segments;
          const c = rest.length === 0 && name !== undefined ? site.scope.get(name) : undefined;
          if (c) flowsInto(c, s.value, site);
          else value(s.value, site);
          break;
        }
        case "call":
          if (s.name === "toast" && s.args[0]) shown(s.args[0], site, TOAST_ROLE);
          else for (const arg of s.args) value(arg, site);
          break;
        case "variant-match":
          value(s.subject, site);
          for (const arm of s.arms) {
            const scope = arm.binding
              ? new Map([...site.scope, [arm.binding, null] as const])
              : site.scope;
            statements(arm.body, { ...site, scope });
          }
          statements(s.elseBody ?? [], site);
          break;
        case "if":
          value(s.cond, site);
          statements(s.thenBody, site);
          statements(s.elseBody ?? [], site);
          break;
        case "for-each": {
          value(s.iterable, site);
          const scope = new Map([...site.scope, [s.var, null] as const]);
          statements(s.body, { ...site, scope });
          break;
        }
        case "precondition":
        case "requires":
        case "expression":
        case "add":
        case "remove":
        case "return":
        case "emit":
        case "append":
          walkStmtChildren(s, (e) => value(e, site));
          break;
        default: {
          const _exhaustive: never = s;
          void _exhaustive;
        }
      }
    }
  };

  const actions = (list: readonly ActionIR[], site: Site): void => {
    for (const a of list) {
      const hidden = a.params.map((p) => [p.name, null] as const);
      statements(a.body, { ...site, scope: new Map([...site.scope, ...hidden]) });
    }
  };

  // --- Walk the ui. ---------------------------------------------------------
  for (const [owner, prefix, where, params] of [
    ...ui.pages.map((p) => [p, pageKeyPrefix(ui, p), `page ${p.name}`, undefined] as const),
    ...[...components.values()].map(
      (c) => [c.ir, componentKeyPrefix(ui, c.ir), `component ${c.ir.name}`, c.params] as const,
    ),
  ]) {
    const scope = new Map<string, Carrier | null>(params ?? []);
    const site: Site = { scope, prefix, where };
    for (const f of owner.state) scope.set(f.name, carrier(f.name, where));
    for (const d of owner.derived) scope.set(d.name, carrier(d.name, where));
    for (const f of owner.state) if (f.init) flowsInto(scope.get(f.name)!, f.init, site);
    for (const d of owner.derived) flowsInto(scope.get(d.name)!, d.expr, site);
    actions(owner.actions, site);
    if (owner.body) shown(owner.body, site, CHILD_ROLE);
    if ("title" in owner && owner.title && literalString(owner.title) === undefined) {
      const icu = icuFromConcat(owner.title);
      if (icu) for (const hole of icu.holes) shown(hole.expr, site, "title");
      else shown(owner.title, site, "title");
    }
  }
  for (const store of ui.stores) {
    const scope = new Map<string, Carrier | null>(stores.get(store.name));
    const site: Site = {
      scope,
      prefix: `${ui.name}.store.${store.name}`,
      where: `store ${store.name}`,
    };
    // A store's initial value is a constant of its module.
    for (const f of store.state) if (f.init) flowsInto(scope.get(f.name)!, f.init, site, true);
    actions(store.actions, site);
  }
  const nothingInScope: Scope = new Map();
  for (const f of ui.frames ?? []) {
    if (!f.markup) continue;
    shown(
      f.markup,
      { scope: nothingInScope, prefix: frameKeyPrefix(ui, f), where: "frame" },
      CHILD_ROLE,
    );
  }
  for (const s of ui.subframes ?? []) {
    shown(
      s.markup,
      { scope: nothingInScope, prefix: subframeKeyPrefix(ui, s), where: "subframe" },
      CHILD_ROLE,
    );
  }
  for (const n of [...(ui.notifications ?? []), ...(ui.readModelListeners ?? [])]) {
    const event = "eventType" in n ? n.eventType : n.source;
    const site = {
      scope: nothingInScope,
      prefix: handlerKeyPrefix(ui, event),
      where: `on ${event}`,
    };
    for (const message of n.toasts) shown(message, site, TOAST_ROLE);
  }

  // --- Follow the carriers to a fixpoint. -----------------------------------
  // What a shown or a used carrier holds is itself shown or used, and so is each
  // carrier it reads.  Only once no flag moves is it known which one is a text.
  const written = found;
  const scratch = (): void => {
    found = new Map();
  };
  scratch();
  const followed = new Set<string>();
  for (let moved = true; moved; ) {
    moved = false;
    carriers.forEach((c, i) => {
      for (const flag of ["used", "shown"] as const) {
        if (!c[flag] || followed.has(`${flag} ${i}`)) continue;
        followed.add(`${flag} ${i}`);
        moved = true;
        for (const s of c.sources) {
          if (flag === "used") value(s.expr, s.site);
          else shown(s.expr, s.site, CHILD_ROLE);
        }
      }
    });
  }
  for (const c of carriers) {
    if (!c.shown) continue;
    for (const s of c.sources) {
      scratch();
      shown(s.expr, s.site, CHILD_ROLE);
      for (const [node, text] of found) {
        if (!c.used && !s.fixed) {
          written.set(node, text);
          continue;
        }
        const origin = (node as { origin?: OriginRef }).origin;
        untranslated.push({
          text: text.text,
          where: c.where,
          name: c.name,
          ...(origin ? { origin } : {}),
        });
      }
    }
  }
  found = written;

  if (found.size === 0 && optionTexts.size === 0) return { ui, untranslated };

  const rewrite = (e: ExprIR): ExprIR => {
    const options = optionTexts.get(e);
    if (options && e.kind === "call") {
      const labels: ExprIR = {
        kind: "object",
        fields: options.map(({ value, text }) => ({
          name: value,
          value: { kind: "modelText", key: text.key, defaultText: text.text },
        })),
      };
      const names = e.argNames ?? e.args.map(() => undefined);
      return {
        ...e,
        args: [...e.args.map(rewrite), labels],
        argNames: [...names, OPTION_LABELS_ARG],
      };
    }
    const text = found.get(e);
    if (text) {
      const origin = (e as { origin?: OriginRef }).origin;
      return {
        kind: "modelText",
        key: text.key,
        defaultText: text.text,
        ...(text.holes.length > 0
          ? { values: text.holes.map((h) => ({ name: h.name, expr: rewrite(h.expr) })) }
          : {}),
        ...(origin ? { origin } : {}),
      };
    }
    let changed = false;
    const mapped = mapExprChildren(e, (child) => {
      const next = rewrite(child);
      if (next !== child) changed = true;
      return next;
    });
    return changed ? mapped : e;
  };
  const inActions = (list: ActionIR[]): ActionIR[] =>
    list.map((a) => ({ ...a, body: a.body.map((s) => mapStmtChildExprs(s, rewrite)) }));
  const inState = <T extends { init?: ExprIR }>(fields: T[]): T[] =>
    fields.map((f) => (f.init ? { ...f, init: rewrite(f.init) } : f));
  const inOwner = <T extends Pick<ComponentIR, "state" | "derived" | "actions" | "body">>(
    owner: T,
  ): T => ({
    ...owner,
    state: inState(owner.state),
    derived: owner.derived.map((d) => ({ ...d, expr: rewrite(d.expr) })),
    actions: inActions(owner.actions),
    ...(owner.body ? { body: rewrite(owner.body) } : {}),
  });
  const inToasts = <T extends { toasts: ExprIR[] }>(list: T[]): T[] =>
    list.map((n) => ({ ...n, toasts: n.toasts.map(rewrite) }));

  return {
    untranslated,
    ui: {
      ...ui,
      pages: ui.pages.map((p) => ({
        ...inOwner(p),
        ...(p.title ? { title: rewrite(p.title) } : {}),
      })),
      components: ui.components.map(inOwner),
      stores: ui.stores.map((s) => ({ ...s, actions: inActions(s.actions) })),
      ...(ui.frames
        ? { frames: ui.frames.map((f) => (f.markup ? { ...f, markup: rewrite(f.markup) } : f)) }
        : {}),
      ...(ui.subframes
        ? { subframes: ui.subframes.map((s) => ({ ...s, markup: rewrite(s.markup) })) }
        : {}),
      notifications: inToasts(ui.notifications ?? []),
      ...(ui.readModelListeners ? { readModelListeners: inToasts(ui.readModelListeners) } : {}),
    },
  };
}
