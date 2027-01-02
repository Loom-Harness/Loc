// Closed value menus.  The grammar takes any word after `kind:`, `framework:`,
// `isolationLevel:` and the like, so a value never becomes a keyword; the known
// values are the one table below, and anything else is refused here with the
// list and the closest match.

import type { AstNode, ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import { SEARCH_INDEX } from "../../util/word-search.js";
import type { Model } from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

const ISOLATION = ["readUncommitted", "readCommitted", "repeatableRead", "serializable"] as const;
const SHAPES = ["relational", "embedded", "document"] as const;
const LAYOUTS = ["sharedTable", "ownTable"] as const;

interface Menu {
  /** The keyword the author wrote before the value. */
  readonly label: string;
  readonly values: readonly string[];
}

/** `$type` of the node → AST property → the menu its value comes from. */
export const VALUE_MENUS: Readonly<Record<string, Readonly<Record<string, Menu>>>> = {
  AuthBlock: {
    enforcement: { label: "enforcement", values: ["denyByDefault", "opt"] },
  },
  Aggregate: {
    persistedAs: { label: "persistedAs", values: ["eventLog", "state"] },
  },
  Channel: {
    delivery: { label: "delivery", values: ["broadcast", "queue"] },
    retention: { label: "retention", values: ["ephemeral", "log", "work"] },
  },
  Deployable: { auth: { label: "auth", values: ["required", "ui"] } },
  IndexSpec: { method: { label: "index", values: [SEARCH_INDEX] } },
  LayoutEntry: { layout: { label: "inheritanceUsing", values: LAYOUTS } },
  Resource: {
    isolationLevel: { label: "isolationLevel", values: ISOLATION },
    // The removed `snapshot` / `replica` kinds are `checkRemovedForms`'s.
    kind: {
      label: "kind",
      values: ["state", "eventLog", "cache", "objectStore", "queue", "api", "mailer"],
    },
    rowSecurity: { label: "rowSecurity", values: ["on", "off"] },
  },
  ShapeEntry: { shape: { label: "shape", values: SHAPES } },
  Ui: {
    framework: {
      label: "framework",
      values: ["react", "svelte", "vue", "angular", "feliz", "flutter", "phoenixLiveView"],
    },
  },
  Workflow: { transactional: { label: "transactional", values: ["default", ...ISOLATION] } },
  CommandHandler: { isolationLevel: { label: "isolationLevel", values: ISOLATION } },
};

/** The `resource` kinds that once existed; refused with their own message. */
export const REMOVED_RESOURCE_KINDS: readonly string[] = ["snapshot", "replica"];

export function checkValueMenus(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const menus = VALUE_MENUS[node.$type];
    if (!menus) continue;
    for (const [property, menu] of Object.entries(menus)) {
      const value: unknown = Reflect.get(node, property);
      if (typeof value !== "string" || menu.values.includes(value)) continue;
      if (node.$type === "Resource" && property === "kind") {
        if (REMOVED_RESOURCE_KINDS.includes(value)) continue;
      }
      accept(
        "error",
        diagMessage("loom.value-unknown", {
          value,
          label: menu.label,
          known: menu.values.join(", "),
          suggestion: nearestName(value, menu.values),
        }),
        { node, property, code: "loom.value-unknown" },
      );
    }
  }
}

/** `node[property]` when it is one of that menu's values.  An unknown value is
 *  already an error (`checkValueMenus`); lowering and the checks that dispatch
 *  on the value read it as absent, so it cannot cascade. */
export function menuValue<T extends AstNode, K extends keyof T & string>(
  node: T,
  property: K,
): T[K] | undefined {
  const value = node[property];
  const menu = VALUE_MENUS[node.$type]?.[property];
  return typeof value === "string" && menu && !menu.values.includes(value) ? undefined : value;
}
