// Scalar route parameters — `page Done(seats: int) { route: "/done/:seats" }`.
//
// A route parameter arrives as text; the page reads it as its declared type.
// `routeParamPlan` answers the lines the page shell splices for that, and
// `routeParamsModule` is the `src/lib/route-params.tsx` they import from.  A
// value that does not parse renders the not-found region instead of the body.

import type { ParamIR, TypeIR } from "../../ir/types/loom-ir.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { ROUTER_PACKAGE } from "../_packs/stack-runtime.js";
import { R, routeParamRef, tSlot } from "./react-symbols.js";

export interface RouteParamPlan {
  /** The `useParams` destructure entry of each parameter. */
  readonly entries: ReadonlyMap<string, string>;
  /** The typed bindings, after the destructure. */
  readonly decls: string;
  /** The early return, after every hook. */
  readonly guard: string;
}

/** How the parameter `p` of an enum, number, boolean or time type is read:
 *  the reader call over its raw text, and the binding built from the result. */
function reading(
  type: TypeIR,
  raw: string,
  enumValues: (name: string) => readonly string[] | undefined,
): { call: string; bind: (read: string) => string } | undefined {
  if (type.kind === "optional") return reading(type.inner, raw, enumValues);
  const or = (fallback: string) => (read: string) => `${read} ?? ${fallback}`;
  const via = (reader: string, fallback: string, args = "") => ({
    call: `${routeParamRef(reader)}(${raw}${args})`,
    bind: or(fallback),
  });
  if (type.kind === "enum") {
    const values = enumValues(type.name);
    if (!values || values.length === 0) return undefined;
    const list = `, [${values.map((v) => JSON.stringify(v)).join(", ")}] as const`;
    return via("enumParam", JSON.stringify(values[0]), list);
  }
  if (type.kind !== "primitive") return undefined;
  switch (type.name) {
    case "int":
      return via("intParam", "0");
    case "long":
      return via("longParam", "0n");
    case "decimal":
      return via("decimalParam", "0");
    case "money":
      return {
        call: `${routeParamRef("amountParam")}(${raw})`,
        bind: (read) => `new ${R.Decimal}(${read} ?? "0")`,
      };
    case "bool":
      return via("boolParam", "false");
    case "date":
      return via("dateParam", '""');
    case "datetime":
      return via("instantParam", '""');
    default:
      return undefined;
  }
}

export function routeParamPlan(
  params: readonly ParamIR[],
  used: ReadonlySet<string>,
  enumValues: (name: string) => readonly string[] | undefined,
): RouteParamPlan {
  const entries = new Map<string, string>();
  const decls: string[] = [];
  const unread: string[] = [];
  for (const p of params) {
    if (!used.has(p.name)) continue;
    const raw = `__${p.name}Raw`;
    const read = `__${p.name}Read`;
    const r = reading(p.type, raw, enumValues);
    if (r) {
      entries.set(p.name, `${p.name}: ${raw}`);
      decls.push(`  const ${read} = ${r.call};`, `  const ${p.name} = ${r.bind(read)};`);
      unread.push(`${read} === undefined`);
    } else {
      // Text is its own value; a matched route always carries it.
      entries.set(p.name, `${p.name} = ""`);
    }
  }
  return {
    entries,
    decls: decls.length > 0 ? `${decls.join("\n")}\n` : "",
    guard:
      unread.length > 0
        ? `  if (${unread.join(" || ")}) return <${routeParamRef("RouteNotFound")} />;\n`
        : "",
  };
}

export function routeParamsModule(i18nEnabled: boolean): string {
  const text = (key: string, english: string) =>
    i18nEnabled ? `{${R.t}("chrome.${key}", "${english}")}` : english;
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
import { Link as RouterLink } from "${ROUTER_PACKAGE}";
${tSlot()}

/** A 32-bit integer, as the server takes one. */
export function intParam(raw: string | undefined): number | undefined {
  const value = Number(raw);
  return /^-?\\d+$/.test(raw ?? "") && (value | 0) === value ? value : undefined;
}

/** A 64-bit integer: a \`bigint\`, which keeps every digit. */
export function longParam(raw: string | undefined): bigint | undefined {
  if (!/^-?\\d+$/.test(raw ?? "")) return undefined;
  const value = BigInt(raw ?? "");
  return BigInt.asIntN(64, value) === value ? value : undefined;
}

export function amountParam(raw: string | undefined): string | undefined {
  return /^-?\\d+(\\.\\d+)?$/.test(raw ?? "") ? raw : undefined;
}

/** An amount with the digits its type holds: \`precision\` in all, \`scale\` of them
 *  after the point.  The server refuses one with more. */
export function sizedParam(
  raw: string | undefined,
  precision: number,
  scale: number,
): string | undefined {
  const [, whole = "", part = ""] = /^-?0*(\\d*)(?:\\.(\\d*?)0*)?$/.exec(amountParam(raw) ?? "") ?? [];
  return whole.length <= precision - scale && part.length <= scale ? amountParam(raw) : undefined;
}

export function decimalParam(raw: string | undefined): number | undefined {
  // A link spells a very small or large number with an exponent, as \`String\` does.
  const value = /^-?\\d+(\\.\\d+)?(e[+-]?\\d+)?$/.test(raw ?? "") ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? value : undefined;
}

export function boolParam(raw: string | undefined): boolean | undefined {
  return raw === "true" ? true : raw === "false" ? false : undefined;
}

export function instantParam(raw: string | undefined): string | undefined {
  if (!/^\\d{4}-\\d{2}-\\d{2}/.test(raw ?? "") || Number.isNaN(Date.parse(raw ?? ""))) return undefined;
  // \`Date\` reads the 30th of February as a day in March; the server refuses it.
  const day = (raw ?? "").slice(0, 10);
  return new Date(\`\${day}T00:00:00Z\`).getUTCDate() === Number(day.slice(8)) ? raw : undefined;
}

export function dateParam(raw: string | undefined): string | undefined {
  return raw?.length === 10 ? instantParam(raw) : undefined;
}

export function enumParam<T extends string>(
  raw: string | undefined,
  values: readonly T[],
): T | undefined {
  return values.find((v) => v === raw);
}

export function RouteNotFound() {
  return (
    <div data-testid="not-found" style={{ padding: 24 }}>
      <h2>${text("notFound", "Not found")}</h2>
      <RouterLink to="/">← ${text("backToHome", "Back to home")}</RouterLink>
    </div>
  );
}
`,
    "src/lib/route-params.tsx",
  );
}
