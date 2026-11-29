// ---------------------------------------------------------------------------
// `Dropdown { trigger: <markup>, label: "Account", <items…>, empty?: <markup> }`
// — a menu button: the trigger opens a menu of the positional items.
//
// The behaviour is the point of the primitive, and markup cannot carry it:
// the trigger is a button with `aria-haspopup="menu"` and `aria-expanded`
// tracking the open state; the open menu is `role="menu"` named by `label:`;
// Enter/Space/ArrowDown on the trigger open it and move focus into it, Escape
// closes it and returns focus to the trigger, and a click outside closes it.
// Each design pack renders that contract with its own menu component (or the
// pack's small runtime helper where the library ships none); this renderer
// decides everything the packs share.
//
// `empty:` is shown inside the open menu when there is no item to list.  The
// items are static markup except for a `For`, so the only way a menu has no
// items is an empty `For` collection: `empty:` is therefore forwarded as that
// `For`'s own `empty:` arm, and the validator requires the items to be exactly
// one `For` when `empty:` is written (`loom.dropdown-empty-needs-for`).
// ---------------------------------------------------------------------------

import type { ExprIR } from "../../../ir/types/loom-ir.js";
import { giveUp } from "../give-up.js";
import { localizedAriaLabelAttr, localizedNamedValue } from "../i18n-emit.js";
import { renderPrimitive } from "../render-primitive.js";
import { namedArgValue, positionalArgs } from "../shared/args.js";
import type { WalkContext } from "../walker-core.js";
import { testidAttr, walk } from "../walker-core.js";

/** The items to render: the positionals, with the dropdown's `empty:` moved
 *  onto the single `For` item (see the header). */
export function dropdownItems(call: ExprIR & { kind: "call" }): ExprIR[] {
  const items = positionalArgs(call);
  const empty = namedArgValue(call, "empty");
  const only = items.length === 1 ? items[0] : undefined;
  if (empty === undefined || only?.kind !== "call" || only.name !== "For") return items;
  if (namedArgValue(only, "empty") !== undefined) return items;
  const argNames = only.args.map((_, i) => only.argNames?.[i]);
  return [{ ...only, args: [...only.args, empty], argNames: [...argNames, "empty"] }];
}

export function emitDropdown(
  call: ExprIR & { kind: "call" },
  ctx: WalkContext,
  depth: number,
): string {
  const override = ctx.target.renderDropdown?.(call, ctx, depth);
  if (override != null) return override;
  // Unreachable from valid input — `loom.target-unsupported#dropdown` refuses a
  // Dropdown on any frontend whose packs ship no menu button.  Kept so the
  // walker is total, as a give-up the output scan names.
  if (!ctx.pack.templates.has("primitive-dropdown")) {
    return giveUp(
      ctx.target,
      "loom.target-unsupported#dropdown",
      `Dropdown: not supported on ${ctx.target.framework}`,
    );
  }
  const indent = "  ".repeat(depth + 1);
  const closeIndent = "  ".repeat(depth);
  const triggerArg = namedArgValue(call, "trigger");
  const trigger = triggerArg ? walk(triggerArg, ctx, depth + 1, "value") : "";
  const items = dropdownItems(call).map((c) => walk(c, ctx, depth + 1, "children"));
  const childrenBlock = items.join(`${ctx.target.interChildSeparator ?? ""}\n${indent}`);
  return renderPrimitive(ctx, "primitive-dropdown", {
    // The trigger's own markup (an `Avatar`, a `Badge`, text) — the pack wraps
    // it in the menu button, which carries the aria state.
    triggerBlock: trigger,
    // `childrenBlock`/`hasChildren` for the procedural packs, `childrenJsx` for
    // the `.hbs` templates — the same items, both spellings.
    childrenBlock,
    childrenJsx: childrenBlock,
    hasChildren: items.length > 0,
    // The menu's accessible name: ` aria-label="…"` (translated under i18n) for
    // the HTML packs, `ariaLabelExpr` — the same name as a target-native
    // expression — for the frontends whose markup is not HTML.
    ariaLabelAttr: localizedAriaLabelAttr(call, ctx, "dropdownAria", "label"),
    ariaLabelExpr: localizedNamedValue(call, ctx, "dropdownAria", "label"),
    indent,
    closeIndent,
    testidAttr: testidAttr(call, ctx),
  });
}
