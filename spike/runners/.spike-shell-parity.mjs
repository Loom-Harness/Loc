// The shell-parity gate's pure half: the landmark normaliser, the golden, the
// waiver table and the verdict.  The runner (`run-shell-parity.mjs`) boots each
// target and feeds this one Playwright ARIA snapshot per target.
//
// What counts is the owner-ruled set (#6401): the `banner`, `navigation` and
// `main` landmarks, nested as the page nests them, and the sign-in / sign-out
// control attached to the landmark holding it.  What does not count is
// framework noise — accessible names, generated ids, wrapper nodes (`generic`,
// `group`, …), links and text.  Locale and org switches are not in the
// vocabulary: the scaffolded shell places neither, so no golden names one.

export const LANDMARK_ROLES = ["banner", "navigation", "main"];
export const SHELL_TARGETS = ["react", "vue", "svelte", "angular", "feliz", "flutter", "heex"];

const SIGN_OUT = /^(sign|log)[\s_-]?out$/i;
const SIGN_IN = /^(sign|log)[\s_-]?in$/i;
// `- navigation "Primary" [level=1]:` / `- button "Sign out"` / `- text: foo`
const ROW = /^(\s*)- ([a-z]+)(?: "((?:[^"\\]|\\.)*)")?/;

function controlOf(role, name) {
  if (role !== "button" && role !== "link" && role !== "menuitem") return null;
  const n = name.trim();
  if (SIGN_OUT.test(n)) return "sign-out";
  if (SIGN_IN.test(n)) return "sign-in";
  return null;
}

/** A Playwright ARIA snapshot (YAML) → the normalised landmark tree: one line
 *  per landmark / control, two spaces per landmark level. */
export function normalizeAriaSnapshot(yaml) {
  const out = [];
  const open = []; // snapshot depth of each open landmark ancestor
  for (const line of yaml.split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    const depth = m[1].length / 2;
    const role = m[2];
    while (open.length > 0 && depth <= open[open.length - 1]) open.pop();
    if (LANDMARK_ROLES.includes(role)) {
      out.push(`${"  ".repeat(open.length)}${role}`);
      open.push(depth);
      continue;
    }
    const control = controlOf(role, m[3] ?? "");
    if (control) out.push(`${"  ".repeat(open.length)}control ${control}`);
  }
  return `${out.join("\n")}\n`;
}

/** Explicit, dated, typed waivers.  A waiver is not a skip: it names the target,
 *  the kind of gap, the exact tree the target produces today (a change in either
 *  direction fails the gate), the owning issue and the day it expires.
 *    { target, kind: "landmark-diff", observed, issue, expires, reason }
 *    { target, kind: "cannot-produce", issue, expires, reason } */
export const WAIVERS = [
  {
    target: "angular",
    kind: "landmark-diff",
    observed: "control sign-out\nnavigation\n  navigation\nmain\n",
    issue: "#6666",
    expires: "2027-01-31",
    reason: "mat-toolbar exposes no banner; mat-nav-list nests a second navigation; sign-out is outside every landmark",
  },
  {
    target: "feliz",
    kind: "landmark-diff",
    observed: "main\n",
    issue: "#6667",
    expires: "2027-01-31",
    reason: "the navbar is landmark-less divs and no sign-out control renders",
  },
  {
    target: "flutter",
    kind: "landmark-diff",
    observed: "banner\n",
    issue: "#6668",
    expires: "2027-01-31",
    reason: "only the page's own actions bar is a banner; no navigation, main or sign-out in the semantics tree",
  },
  {
    target: "heex",
    kind: "landmark-diff",
    observed: "navigation\n  navigation\nmain\n",
    issue: "#6669",
    expires: "2027-01-31",
    reason: "no banner, a nested second navigation, and no sign-out control",
  },
];

/** Judge one target's snapshot (null = the target produced none) against the
 *  golden and its waiver.  `today` is `YYYY-MM-DD`. */
export function judgeShell(target, actual, golden, today, waivers = WAIVERS) {
  const w = waivers.find((x) => x.target === target);
  if (w && w.expires < today) {
    return { ok: false, problem: `${target}: waiver (${w.issue}) expired ${w.expires} — fix the target or renew it with a reason` };
  }
  if (actual === null) {
    if (w?.kind === "cannot-produce") return { ok: true, note: `${target}: waived cannot-produce (${w.issue}, until ${w.expires})` };
    return { ok: false, problem: `${target}: produced no landmark snapshot and has no cannot-produce waiver` };
  }
  if (w?.kind === "cannot-produce") {
    return { ok: false, problem: `${target}: now produces a snapshot — delete its cannot-produce waiver (${w.issue})` };
  }
  if (actual === golden) {
    if (w) return { ok: false, problem: `${target}: matches the golden — delete its landmark-diff waiver (${w.issue})` };
    return { ok: true, note: `${target}: matches the golden` };
  }
  if (w?.kind === "landmark-diff") {
    if (w.observed === actual) return { ok: true, note: `${target}: waived landmark-diff (${w.issue}, until ${w.expires})` };
    return { ok: false, problem: `${target}: differs from its waived state (${w.issue}).\nwaived:\n${w.observed}\nactual:\n${actual}` };
  }
  return { ok: false, problem: `${target}: landmark tree differs from the golden.\ngolden:\n${golden}\nactual:\n${actual}` };
}

/** The showcase every target renders: the signed-in customer CRUD frontend of
 *  `oidc-login-ui.ddd` (a `__FRONTEND__` / `__FRAMEWORK__` fixture). */
export const SHOWCASE = process.env.LOOM_SPIKE_SHOWCASE ?? "oidc-login-ui.ddd";

/** The LiveView form of the showcase: `platform: elixir` is fullstack, so the ui
 *  rides the Phoenix deployable and authenticates through the dev stub (no OIDC
 *  provider, no test block). */
export function heexShowcase(source) {
  const noAuth = source.slice(source.indexOf("system ")).replace(/  auth \{[\s\S]*?\n  \}\n/, "");
  const noTest = noAuth.slice(0, noAuth.indexOf("  test e2e")).trimEnd();
  const ui = noTest
    .replace("{ __FRAMEWORK__ }", "{\n    api C: SalesApi\n  }")
    .replace(/  deployable api \{[\s\S]*$/, "");
  return `${ui}
  deployable phoenixApp {
    platform: elixir
    contexts: [Customers]
    dataSources: [customerState]
    serves: SalesApi
    ui: Shop { C: phoenixApp }
    port: 4000
    auth: required
  }
}
`;
}
