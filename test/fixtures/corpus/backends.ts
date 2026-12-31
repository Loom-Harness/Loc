// Canonical backend identifiers for the shared fixture corpus.
//
// Each corpus feature is authored ONCE as a platform-agnostic `.ddd` whose
// deployable spells `platform: __PLATFORM__`; the harness swaps the token for
// the value below to emit that feature on a given backend.  See
// `https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/global-test-coverage-plan.md` (Phase 0).

/** Stable backend keys used by the manifest + coverage gate.  `vanilla` is the
 *  sole elixir backend (plain Ecto/Phoenix — the Ash foundation was removed). */
export const BACKENDS = ["node", "dotnet", "java", "python", "vanilla"] as const;
export type Backend = (typeof BACKENDS)[number];

/** The `platform:` clause each backend key lowers to in a deployable block. */
export const PLATFORM_CLAUSE: Record<Backend, string> = {
  node: "node",
  dotnet: "dotnet",
  java: "java",
  python: "python",
  vanilla: "elixir",
};

/** Human label for diagnostics. */
export const BACKEND_LABEL: Record<Backend, string> = {
  node: "Hono/TS",
  dotnet: ".NET",
  java: "Java/Spring",
  python: "Python/FastAPI",
  vanilla: "Elixir (Phoenix/Ecto)",
};

/** A `platform:` value as source text.  Elixir renders its own LiveView ui, so
 *  its deployable names the design it renders (`design:` is required on a
 *  deployable that renders a ui); the other backends render none. */
export function platformSource(platform: string): string {
  return platform === "elixir" ? "elixir design: coreComponents" : platform;
}

/** A corpus template as the copy that runs on `platform` (a `platform:` clause).  A
 *  frozen backend refuses `settle` and has no hook for it; its runner waits for the
 *  listeners after every request instead, so its copy leaves the statement out. */
export function corpusCopy(template: string, platform: string, clause = platformSource(platform)): string {
  const source = template.replaceAll("__PLATFORM__", clause);
  return platform === "node" ? source : source.replace(/^[ \t]*(settle|expect\(settle\)\.toPark\(\))[ \t]*\r?\n/gm, "");
}

/** The ` design: …` clause a frontend deployable rendering `framework` names (`web` renders React unless its ui names another):
 *  the pack the framework's reference build uses (a theme on Feliz, nothing on
 *  Flutter, which renders no pack). */
export function designClauseFor(framework: string): string {
  const design: Record<string, string> = {
    web: "shadcn",
    react: "shadcn",
    vue: "vuetify",
    svelte: "shadcnSvelte",
    angular: "angularMaterial",
    feliz: "corporate",
    liveview: "coreComponents",
    phoenixLiveView: "coreComponents",
  };
  return design[framework] === undefined ? "" : ` design: ${design[framework]}`;
}
