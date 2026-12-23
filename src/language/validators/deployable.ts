// Deployable-composition checks: platform validity, design-pack
// compatibility, ui-compose bindings, serves list, per-module
// storage map.

import { GrammarUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { Platform } from "../../ir/types/loom-ir.js";
import {
  apiServingPlatformNames,
  backendPlatformNames,
  backendVersionsForFamily,
  contractPlatformNames,
  descriptorFor,
  factsFor,
  frontendPlatformNames,
  gatewayPlatformNames,
  isRegisteredBackendRef,
  parseBuiltinPlatformRef,
} from "../../platform/metadata.js";
import { frameworkFacts } from "../../platform/target-facts.js";
import {
  BUILTIN_PACK_LATEST,
  builtinVersionsForFamily,
  DAISYUI_THEMES,
  packFormatForBuiltin,
  parseBuiltinDesignRef,
} from "../../util/builtin-formats.js";
import { nearestName } from "../../util/edit-distance.js";
import type { Deployable, Ui, UiComposeBinding } from "../generated/ast.js";
import {
  builtinPackNamesForFormat,
  expectedFrameworkFor,
  expectedPackFormatFor,
  FRONTEND_KEYWORDS,
  hostableFrameworksFor,
  isReservedStub,
  platformMountsUi,
  platformServesApi,
  type RealizationAxis,
  realizationAxisMenu,
} from "./data/platform-rules.js";
import { checkGatewayDeployable, isGatewayPlatform } from "./gateway.js";
import { menuValue } from "./value-menus.js";

/** True iff this platform is a frontend-only deployable.  Consults the
 *  `PlatformDescriptor.isFrontend` flag via the client-safe metadata
 *  table.  Returns `false` for unknown / typo'd platforms —
 *  `checkDeployablePlatform` surfaces those as a separate
 *  unknown-platform diagnostic. */
function isFrontendPlatform(platform: string | undefined): boolean {
  if (platform == null) return false;
  try {
    return descriptorFor(platform as Platform).isFrontend;
  } catch {
    return false;
  }
}

/** The platforms whose descriptor says they mount a UI, in DSL spelling —
 *  the menu Rule 3's diagnostic lists.  DERIVED from the descriptor table
 *  (`mountsUi`), never hand-listed: the inline list this replaced had drifted
 *  to omit `angular`, `feliz` and `python`, all of which mount a UI.
 *
 *  The universe iterated is every platform keyword the validator already
 *  accepts — the frontend keywords plus the registered backend families — so a
 *  new platform shows up here the moment it is registered. */
function uiMountingPlatformMenu(): string {
  return [...FRONTEND_KEYWORDS, ...backendPlatformNames()]
    .filter((p) => platformMountsUi(p))
    .sort()
    .map((p) => `'${p}'`)
    .join(", ");
}

/** Rule 4 — one emitter per frontend platform, for the
 *  "frontend deployable declares no `ui:`" error.  The diagnostic code stays
 *  PER-PLATFORM (`loom.web-deployable-missing-ui` and its `feliz`/`flutter`
 *  siblings) so the fix-hint registry can dispatch on it
 *  (`src/language/fix-hints.ts` → `missingUiFix`); the wording differs only in
 *  the platform label and lives in the catalog under the matching key.
 *
 *  Why a table of emitters rather than one `accept` with a computed
 *  `` code: `loom.${d.platform}-deployable-missing-ui` ``: a computed code is
 *  invisible to the wording ratchet (`test/system/diagnostic-catalog.test.ts`
 *  only records a site whose `code:` is statically known).  Both the key and the code are spelled out here, once per platform. */
const SPA_MISSING_UI: Record<string, (d: Deployable, accept: ValidationAcceptor) => void> = {
  web: (d, accept) =>
    accept("error", diagMessage("loom.web-deployable-missing-ui", { name: d.name }), {
      node: d,
      property: "name",
      code: "loom.web-deployable-missing-ui",
    }),
  // Feliz and Flutter are frontends too, building through their own
  // toolchains; without a ui the Feliz generator has nothing to render and
  // Flutter would emit a placeholder app.
  feliz: (d, accept) =>
    accept("error", diagMessage("loom.feliz-deployable-missing-ui", { name: d.name }), {
      node: d,
      property: "name",
      code: "loom.feliz-deployable-missing-ui",
    }),
  flutter: (d, accept) =>
    accept("error", diagMessage("loom.flutter-deployable-missing-ui", { name: d.name }), {
      node: d,
      property: "name",
      code: "loom.flutter-deployable-missing-ui",
    }),
};

export function checkDeployable(
  d: Deployable,
  siblings: Deployable[],
  accept: ValidationAcceptor,
): void {
  // Page-metamodel UI binding rules (3, 4, 4b).
  // Rule 3:  only platforms whose descriptor says `mountsUi` admit `ui:` —
  //          every frontend plus the fullstack backends (`elixir`, `dotnet`,
  //          `java`, `python`).  The menu is derived, not listed here.
  // Rule 4:  every frontend deployable (`web`/`feliz`/`flutter`) must
  //          declare `ui:`.  There is no "no ui → fall back to
  //          per-aggregate scaffolded pages" path: every frontend's pages
  //          flow through `ui.pages`, which the `scaffold` stdlib macro
  //          populates for the bulk-CRUD case.
  checkDeployablePlatform(d, accept);
  checkTenantSourceWord(d, accept);
  checkDeployableRealizationAxes(d, accept);
  checkGatewayDeployable(d, accept);
  // D-PHOENIX-SURFACE: `hosts:` is a UI mount on equal footing with the
  // legacy `ui:` bindings — it satisfies the "must declare a UI" rule
  // (4) and is subject to the same platform-mounts-UI check (3).
  const hasHosts = (d.hosts ?? []).length > 0;
  const hasUiBinding = !!(d.uiSugar || d.uiCompose) || hasHosts;
  // A gateway's ui binding is refused by `checkGatewayDeployable`.
  if (hasUiBinding && !platformMountsUi(d.platform) && !isGatewayPlatform(d.platform)) {
    accept(
      "error",
      diagMessage("loom.ui-binding-unmountable-platform", {
        platform: d.platform,
        menu: uiMountingPlatformMenu(),
      }),
      {
        node: d,
        property: d.uiSugar ? "uiSugar" : d.uiCompose ? "uiCompose" : "hosts",
        code: "loom.ui-binding-unmountable-platform",
      },
    );
  }
  // Rules 4/4b: every frontend platform (`web`, `feliz`, `flutter`) — a
  // frontend deployable without a `ui:` has no pages to render.  Each keeps its own wording.
  if (!hasUiBinding) if (d.platform) SPA_MISSING_UI[d.platform]?.(d, accept);
  // Rule 13 (D-PHOENIX-SURFACE): when the referenced `ui { framework: … }`
  // declaration carries its own framework, the hosting deployable's
  // platform must be able to serve it — `framework ∈ host.hostableFrameworks`.
  // This is the host-capability direction: the `ui` owns its framework, the
  // host declares what it can host.  There is no per-deployable `framework:`
  // override — the `ui` declaration is the sole framework home.  The rule only
  // fires when the `ui` declaration opts in by declaring `framework:`, so a
  // source that omits it is unaffected.  The rule means LiveView is
  // rejected on every non-Phoenix host, while React is accepted on any
  // static-asset host.
  // Every `ui` the deployable mounts — the legacy single binding plus
  // each `hosts:` entry (phase 4) — checked uniformly.
  const mountedUis = [(d.uiSugar ?? d.uiCompose)?.ref?.ref, ...(d.hosts ?? []).map((r) => r.ref)];
  if (hasUiBinding && platformMountsUi(d.platform)) {
    const hostable = hostableFrameworksFor(d.platform);
    for (const ui of mountedUis) {
      const uiFramework = ui && menuValue(ui, "framework");
      if (!uiFramework || hostable.has(uiFramework)) continue;
      const menu = [...hostable].sort().join(", ") || "none";
      accept(
        "error",
        diagMessage("loom.ui-framework-unhostable", {
          name: d.name,
          platform: d.platform,
          uiName: ui?.name,
          uiFramework,
          menu,
        }),
        {
          node: d,
          property: d.hosts && d.hosts.length > 0 ? "hosts" : d.uiSugar ? "uiSugar" : "uiCompose",
          code: "loom.ui-framework-unhostable",
        },
      );
    }
  }

  // Rule 14: design-pack format must match the framework the deployable
  // renders against.  TSX packs (mantine/shadcn/mui/chakra) need a
  // `react` framework; HEEx packs (coreComponents) need `phoenixLiveView`.
  // Without this rule, a mismatched pair (e.g. `platform: web,
  // design: coreComponents`) lowers cleanly and explodes at generation
  // time with a confusing "template not registered" error.  Custom
  // packs (any name not in BUILTIN_PACK_FORMATS) get a warning
  // instead — the validator can't read their `pack.json` to know the
  // format, but a typo should still surface loudly.
  // The framework the design pack must match: the hosted/referenced
  // `ui` declaration's own `framework:` (D-PHOENIX-SURFACE — the ui owns
  // it; e.g. a phoenix host embedding `framework: react` needs a tsx
  // pack, not coreComponents).  Mirrors the lowering precedence in `lower.ts`.
  const uiDeclaredFramework = mountedUis.map((u) => u && menuValue(u, "framework")).find((f) => f);
  checkDeployableDesignPack(d, hasUiBinding, uiDeclaredFramework, accept);

  // Frontend platforms (`web`, `feliz`, `flutter`).
  if (isFrontendPlatform(d.platform)) {
    const target = d.targets?.ref;
    if (!target) {
      accept("error", diagMessage("loom.frontend-targets-missing", { name: d.name }), {
        node: d,
        property: "name",
        code: "loom.frontend-targets-missing",
      });
      return;
    }
    if (isFrontendPlatform(target.platform)) {
      accept(
        "error",
        diagMessage("loom.frontend-targets-invalid", {
          name: d.name,
          targetName: target.name,
          backends: apiServingPlatformNames()
            .map((n) => `'${n}'`)
            .join(", "),
        }),
        { node: d, property: "targets", code: "loom.frontend-targets-invalid" },
      );
    }
    // `auth: ui` mounts the login redirect + route guard; it needs its
    // target backend to enforce auth (so /auth/me exists and gates).
    if (d.auth === "ui" && target.auth !== "required") {
      accept(
        "error",
        diagMessage("loom.auth-ui-target-open", { name: d.name, targetName: target.name }),
        { node: d, property: "auth", code: "loom.auth-ui-target-open" },
      );
    }
    // Without the guard there is no sign-in at all, and nothing else says why
    // the app's calls are refused.
    if (d.auth !== "ui" && target.auth === "required") {
      accept(
        "warning",
        diagMessage("loom.auth-ui-missing", { name: d.name, targetName: target.name }),
        { node: d, property: "name", code: "loom.auth-ui-missing" },
      );
    }
    if ((d.contextRefs ?? []).length > 0) {
      accept(
        "warning",
        diagMessage("loom.frontend-contexts-ignored", {
          name: d.name,
          targetName: target.name,
        }),
        { node: d, property: "contextRefs", code: "loom.frontend-contexts-ignored" },
      );
    }
    void siblings;
  } else {
    if (d.targets) {
      accept(
        "error",
        diagMessage("loom.targets-misplaced", {
          frontends: frontendPlatformNames()
            .map((n) => `'${n}'`)
            .join(", "),
        }),
        { node: d, property: "targets", code: "loom.targets-misplaced" },
      );
    }
    // `auth: ui` is the frontend guard; a backend enforces auth via
    // `auth: required` instead.
    if (d.auth === "ui") {
      accept("error", diagMessage("loom.auth-ui-misplaced", { name: d.name }), {
        node: d,
        property: "auth",
        code: "loom.auth-ui-misplaced",
      });
    }
  }

  // Explicit api composition checks.  A gateway carries none of these
  // clauses (`loom.gateway-clause-invalid`).
  if (isGatewayPlatform(d.platform)) return;
  checkDeployableServes(d, accept);
  checkDeployableUiCompose(d, accept);
  checkDeployableDataSources(d, accept);
}

/** Validate the `platform:` value now that the grammar admits an
 *  arbitrary STRING (for `family@version` pins).  Mirrors
 *  `checkDeployableDesignPack`'s version error:
 *
 *    - backend bareword (`node`) / frontend keyword
 *      (`web`/`feliz`/`flutter`) → always fine.
 *    - backend pin (`"node@v5"`) → the version must be a
 *      registered surface, else error naming the successor of a
 *      retired version or listing the available pins.
 *    - anything else (`"frobnicator"`, a typo'd quoted platform)
 *      → unknown-platform error (the STRING alternative parses anything the
 *      grammar enum would have rejected). */
/** The `platform:` menu the unknown-platform diagnostic lists: the registered
 *  backend families, then the frontend keywords.  DERIVED from the registry,
 *  like the `ui:` menu above, so a platform added or removed there is offered
 *  or dropped here with no list to update. */
function knownPlatformMenu(): string {
  return [
    ...backendPlatformNames(),
    ...FRONTEND_KEYWORDS,
    ...gatewayPlatformNames(),
    ...contractPlatformNames(),
  ]
    .map((p) => `'${p}'`)
    .join(", ");
}

/** `tenant: <word> "…"` — the word is `header` or `path`; `user.<claim>` is the
 *  third spelling and has no word. */
function checkTenantSourceWord(d: Deployable, accept: ValidationAcceptor): void {
  const t = d.tenant;
  if (!t || t.claim || t.via === "header" || t.via === "path") return;
  accept("error", diagMessage("loom.tenancy-source-unknown", { deployable: d.name, word: t.via }), {
    node: t,
    code: "loom.tenancy-source-unknown",
  });
}

export function checkDeployablePlatform(d: Deployable, accept: ValidationAcceptor): void {
  const raw = d.platform;
  if (raw == null) return;
  const parsed = parseBuiltinPlatformRef(raw);
  if (parsed == null) {
    // Not a backend family — only the frontend, gateway and contract-class
    // keywords remain valid (`web`, `feliz`, `flutter`, `gateway`, `mock`,
    // bare or quoted).
    if (
      !FRONTEND_KEYWORDS.has(raw) &&
      !gatewayPlatformNames().includes(raw) &&
      !contractPlatformNames().includes(raw)
    ) {
      accept(
        "error",
        diagMessage("loom.platform-unknown", {
          raw,
          name: d.name,
          menu: knownPlatformMenu(),
        }),
        { node: d, property: "platform", code: "loom.platform-unknown" },
      );
    }
    return;
  }
  // Backend.  A pin (`@version` in the source) must resolve to a
  // registered surface; a bareword always resolves (latest).
  const isPinned = raw.includes("@");
  if (isPinned && !isRegisteredBackendRef(parsed.qualified)) {
    const available = backendVersionsForFamily(parsed.family);
    accept(
      "error",
      diagMessage("loom.platform-version-unknown", {
        raw,
        name: d.name,
        version: parsed.version,
        family: parsed.family,
        available: available.map((v) => `'${parsed.family}@${v}'`).join(", "),
      }),
      { node: d, property: "platform", code: "loom.platform-version-unknown" },
    );
  }
}

/** Resolve a `platform:` value to its canonical family (`node@v5` →
 *  `node`), falling back to the raw value for frontends
 *  (`web`/`feliz`/`flutter`).  Mirrors how lowering qualifies the platform;
 *  no platform has an alias. */
function resolveAxisFamily(platform: string): Platform {
  return (parseBuiltinPlatformRef(platform)?.family ?? platform) as Platform;
}

/** D-REALIZATION-AXES gating (**R1**): the `persistence:` value must be in
 *  the platform's menu of real adapters. */
export function checkDeployableRealizationAxes(d: Deployable, accept: ValidationAcceptor): void {
  if (d.platform == null) return;
  const family = resolveAxisFamily(d.platform);
  const name: RealizationAxis = "persistence";
  const value = d.persistence;
  if (value == null) return;
  const menu = realizationAxisMenu(family, name);
  if (menu.includes(value)) return;
  const reason = isReservedStub(family, name, value)
    ? `is reserved on platform '${family}' but not yet implemented`
    : `is not available on platform '${family}'`;
  const avail = menu.length
    ? `Available: ${menu.map((v) => `'${v}'`).join(", ")}.`
    : `Platform '${family}' exposes no '${name}:' choices (realization axes apply to backend deployables).`;
  accept(
    "error",
    diagMessage("loom.platform-knob-out-of-menu", { name, value, dName: d.name, reason, avail }),
    {
      node: d,
      property: name,
      code: "loom.platform-knob-out-of-menu",
    },
  );
}

function reportUnknownDesignPack(d: Deployable, design: string, accept: ValidationAcceptor): void {
  accept(
    "error",
    diagMessage("loom.design-pack-unknown", {
      design,
      name: d.name,
      known: Object.keys(BUILTIN_PACK_LATEST).sort().join(", "),
      suggestion: nearestName(design, Object.keys(BUILTIN_PACK_LATEST)),
    }),
    { node: d, property: "design", code: "loom.design-pack-unknown" },
  );
}

/** Rule 14 — design-pack format must match the deployable's
 *  framework.  Two frameworks short-circuit first, because they
 *  self-host and have no `.hbs` pack pipeline: **feliz** (`design:`
 *  selects a daisyUI theme → validated against `DAISYUI_THEMES`) and
 *  **flutter** (`design:` means nothing → warn that it is inert).
 *  For everything else, three cases:
 *    1. `design:` set to a built-in name (mantine/shadcn/mui/chakra/
 *       coreComponents) whose format doesn't match the deployable's
 *       framework → error.  Suggests the valid built-ins for the
 *       framework's format so the fix is one rename away.
 *    2. `design:` set to a custom path (anything not in the
 *       built-in map) → warning.  The validator is sync + IO-free,
 *       so it can't read the custom pack's `pack.json` to check the
 *       format; the warning surfaces the unchecked surface so a
 *       typo still gets attention.
 *    3. `design:` set on a deployable with no UI mount and on a
 *       platform that doesn't render UI either → warning that the
 *       value is dropped at lowering and has no effect. */
export function checkDeployableDesignPack(
  d: Deployable,
  hasUiBinding: boolean,
  explicitFramework: string | undefined,
  accept: ValidationAcceptor,
): void {
  if (d.design == null) {
    reportDesignRequired(d, hasUiBinding, explicitFramework, accept);
    return;
  }
  // Case 3 — design set on a non-UI deployable.  Lowering in
  // `src/ir/lower/lower.ts` (the `qualifyDesign` call ~line 762)
  // silently drops `design` for deployables that render no ui
  // (neither a frontend nor a Phoenix LiveView mount), so a hono+design or dotnet+design (no `ui:`)
  // combination silently does nothing today.  Warn before the
  // silent drop costs the user a debugging session.
  if (!hasUiBinding && !platformMountsUi(d.platform)) {
    // The value is inert here, but a bare name that is no built-in pack is
    // still a wrong name, not just an unused one.
    if (parseBuiltinDesignRef(d.design) == null && !designIsQuoted(d)) {
      reportUnknownDesignPack(d, d.design, accept);
      return;
    }
    accept(
      "warning",
      diagMessage("loom.design-pack-ignored", {
        design: d.design,
        name: d.name,
        platform: d.platform,
      }),
      { node: d, property: "design", code: "loom.design-pack-ignored" },
    );
    return;
  }
  const framework = explicitFramework ?? expectedFrameworkFor(d.platform, hasUiBinding);
  // Feliz has no component-library pack: its `design:` slot selects a daisyUI
  // THEME (`data-theme`), not a pack family.  Validate against the built-in
  // daisyUI theme set instead of the pack-format machinery (which would flag
  // any theme name as an unchecked "custom pack").
  const designSlot = designSlotOf(d, framework, hasUiBinding);
  if (designSlot === "daisyui-theme") {
    if (!DAISYUI_THEMES.includes(d.design)) {
      accept(
        "error",
        diagMessage("loom.design-theme-unknown", {
          design: d.design,
          name: d.name,
          example: DAISYUI_THEMES[0],
          themes: DAISYUI_THEMES.join(", "),
        }),
        { node: d, property: "design", code: "loom.design-theme-unknown" },
      );
    }
    return;
  }
  // Flutter, like Feliz, self-hosts: it has NO `.hbs` pack pipeline at all and
  // renders Material 3 widgets procedurally (`src/generator/flutter/pack.ts`).
  // Unlike Feliz its `design:` slot means nothing either — lowering
  // (`src/ir/lower/lower-deployment.ts`) drops `design` outright for
  // `platform: flutter`, and no Flutter emitter reads `deployable.design`, so
  // the generated project is identical with `design: mantine`, with
  // `design: shadcn`, and with no `design:` line.  Without this arm the value
  // was simply ACCEPTED: `expectedPackFormatFor("flutter")` is `undefined`
  // (Flutter has no PackFormat to compare against), so the Case-1a format
  // cross-check below never fires and the author believes they chose a design.
  // Warning, not error, on the Case-3 precedent above: the value is inert, not
  // wrong, and the `.ddd` still generates.
  if (designSlot === "inert") {
    accept(
      "warning",
      diagMessage("loom.design-pack-ignored#flutter", { design: d.design, name: d.name }),
      { node: d, property: "design", code: "loom.design-pack-ignored" },
    );
    return;
  }
  const expectedFormat = expectedPackFormatFor(framework);
  // Parse the slot value into {family, version, qualified}.
  // Bareword (`mantine`) and pinned
  // (`mantine@v9`) forms both produce a parsed ref pointing at a
  // built-in family; custom paths (`./design/foo`) parse to null and
  // fall through to Case 2.  Distinguishing "known family, unknown
  // version" from "custom path" lets us emit a distinctive error
  // listing available versions instead of a generic warning.
  const parsedRef = parseBuiltinDesignRef(d.design);
  if (parsedRef == null && !designIsQuoted(d)) {
    // A bare name is a built-in pack family, checked against pack discovery
    // (D-REGISTRY-NAMES); only the quoted form names a custom pack.
    reportUnknownDesignPack(d, d.design, accept);
    return;
  }
  if (parsedRef == null) {
    // Case 2 — custom pack path.  Skip the strict check but warn
    // loudly so a misspelt built-in name (or a custom pack that
    // ships the wrong format) doesn't slip through silently.
    accept(
      "warning",
      diagMessage("loom.design-pack-custom-unchecked", {
        design: d.design,
        name: d.name,
        framework: framework ?? "(none)",
        expectedFormat: expectedFormat ?? "tsx",
      }),
      { node: d, property: "design", code: "loom.design-pack-custom-unchecked" },
    );
    return;
  }
  const actualFormat = packFormatForBuiltin(d.design);
  if (actualFormat == null) {
    // Case 1b — built-in family known but the pinned version isn't
    // registered (e.g. user wrote `design: "mantine@v999"`).  List
    // the available versions so the fix is a one-character edit.
    const available = builtinVersionsForFamily(parsedRef.family);
    accept(
      "error",
      diagMessage("loom.design-pack-version-unknown", {
        design: d.design,
        name: d.name,
        version: parsedRef.version,
        family: parsedRef.family,
        available: available.map((v) => `'${parsedRef.family}@${v}'`).join(", "),
      }),
      { node: d, property: "design", code: "loom.design-pack-version-unknown" },
    );
    return;
  }
  // Case 1a — built-in pack version exists but its format doesn't
  // match the deployable's framework.
  if (expectedFormat && actualFormat !== expectedFormat) {
    accept(
      "error",
      diagMessage("loom.design-pack-format-mismatch", {
        design: d.design,
        actualFormat,
        framework,
        expectedFormat,
        menu: builtinPackNamesForFormat(expectedFormat),
      }),
      { node: d, property: "design", code: "loom.design-pack-format-mismatch" },
    );
  }
}

/** What a deployable's `design:` selects.  Normally the slot of the framework
 *  it renders; a platform that always renders its own ui through packs (a
 *  LiveView host) keeps selecting a pack when the ui it embeds is a
 *  self-hosting framework (Feliz, Flutter), whose own slot is a theme or
 *  inert. */
function designSlotOf(
  d: Deployable,
  framework: string | undefined,
  hasUiBinding: boolean,
): "pack" | "daisyui-theme" | "inert" | undefined {
  const slot = frameworkFacts(framework)?.designSlot;
  if (slot === "pack" || factsFor(d.platform)?.rendersUiOnlyWhenBound) return slot;
  const own = frameworkFacts(expectedFrameworkFor(d.platform, hasUiBinding))?.designSlot;
  return own === "pack" ? own : slot;
}

/** `design:` is required on every deployable that renders a ui; no pack is
 *  defaulted.  The valid values are the packs for the framework's format (a
 *  daisyUI theme on Feliz).  Flutter renders its widgets procedurally, so its
 *  `design:` slot is inert and is never required. */
function reportDesignRequired(
  d: Deployable,
  hasUiBinding: boolean,
  explicitFramework: string | undefined,
  accept: ValidationAcceptor,
): void {
  const facts = factsFor(d.platform);
  if (!facts?.carriesDesign) return;
  if (facts.rendersUiOnlyWhenBound && !hasUiBinding) return;
  const framework = explicitFramework ?? expectedFrameworkFor(d.platform, hasUiBinding);
  const slot = designSlotOf(d, framework, hasUiBinding);
  if (slot === "inert") return;
  const format = expectedPackFormatFor(
    slot === "pack" && frameworkFacts(framework)?.designSlot !== "pack"
      ? expectedFrameworkFor(d.platform, hasUiBinding)
      : framework,
  );
  const themes = slot === "daisyui-theme";
  accept(
    "error",
    diagMessage("loom.design-required", {
      name: d.name,
      framework: framework ?? d.platform,
      kind: themes ? "daisyUI themes" : "design packs",
      menu: themes
        ? DAISYUI_THEMES.join(", ")
        : format
          ? builtinPackNamesForFormat(format)
          : Object.keys(BUILTIN_PACK_LATEST).sort().join(", "),
    }),
    { node: d, property: "name", code: "loom.design-required" },
  );
}

/** Whether `design:` was written as a STRING (a pin or a custom pack path)
 *  rather than a bare name.  The value converter strips the quotes, so the
 *  source text is the only place the two forms differ. */
function designIsQuoted(d: Deployable): boolean {
  const text = GrammarUtils.findNodeForProperty(d.$cstNode, "design")?.text ?? "";
  return text.startsWith('"') || text.startsWith("'");
}

/** D-STORAGE-SPLIT: deployable `dataSources:` list validations.
 *    - Every listed dataSource's `for:` context must be in `contexts:`.
 *    - Per (`for:`, `kind:`) uniqueness within one deployable.
 *  Per-aggregate-strategy / kind coverage checks ("state-based
 *  aggregate's context needs `kind: state` listed") live in the
 *  IR-layer validator (`src/ir/validate/validate.ts`) — that pass
 *  sees the resolved aggregate persistenceStrategy. */
export function checkDeployableDataSources(d: Deployable, accept: ValidationAcceptor): void {
  const contextNames = new Set((d.contextRefs ?? []).map((r) => r.ref?.name ?? "").filter(Boolean));
  const seenKey = new Map<string, string>(); // "<ctx>:<kind>" → dataSource name
  for (const r of d.dataSourceRefs ?? []) {
    const ds = r.ref;
    if (!ds) continue;
    const ctxName = ds.context?.ref?.name;
    if (!ctxName) continue;
    if (!contextNames.has(ctxName)) {
      accept(
        "error",
        diagMessage("loom.datasource-context-unlisted", {
          name: d.name,
          dsName: ds.name,
          ctxName,
        }),
        { node: d, property: "dataSourceRefs", code: "loom.datasource-context-unlisted" },
      );
      continue;
    }
    const key = `${ctxName}:${ds.kind ?? "<unknown>"}`;
    const prior = seenKey.get(key);
    if (prior) {
      accept(
        "error",
        diagMessage("loom.datasource-duplicate", {
          name: d.name,
          ctxName,
          kind: ds.kind,
          prior,
          dsName: ds.name,
        }),
        { node: d, property: "dataSourceRefs", code: "loom.datasource-duplicate" },
      );
    } else {
      seenKey.set(key, ds.name);
    }
  }
}

/** `serves:` validations.
 *    - Only valid on platforms that serve an api surface: the backends
 *      (dotnet, node, java, elixir, python) and the contract-class mock.
 *      Frontend platforms (web, feliz, flutter) have no api surface to serve.
 *    - Each api ref must resolve.
 *    - No duplicate api names within one deployable's serves list. */
export function checkDeployableServes(d: Deployable, accept: ValidationAcceptor): void {
  const servesNone = d.servesNone === true;
  const listed = d.serves?.length ?? 0;
  if (listed === 0 && !servesNone) {
    if (platformServesApi(d.platform)) {
      accept("error", diagMessage("loom.serves-required", { name: d.name }), {
        node: d,
        property: "name",
        code: "loom.serves-required",
      });
    }
    return;
  }
  if (servesNone && listed > 0) {
    accept("error", diagMessage("loom.serves-none-with-apis", { name: d.name }), {
      node: d,
      property: "serves",
      code: "loom.serves-none-with-apis",
    });
  }
  if (!platformServesApi(d.platform)) {
    accept(
      "error",
      diagMessage("loom.serves-on-frontend", {
        backends: apiServingPlatformNames()
          .map((n) => `'${n}'`)
          .join(", "),
        platform: d.platform,
      }),
      { node: d, property: "serves", code: "loom.serves-on-frontend" },
    );
    return;
  }
  const seen = new Set<string>();
  for (const ref of d.serves) {
    const name = ref?.$refText ?? "";
    if (!ref?.ref) {
      accept("error", diagMessage("loom.serves-unknown-api", { name: d.name, apiName: name }), {
        node: d,
        property: "serves",
        code: "loom.serves-unknown-api",
      });
      continue;
    }
    if (seen.has(name)) {
      accept("error", diagMessage("loom.serves-duplicate-api", { name: d.name, apiName: name }), {
        node: d,
        property: "serves",
        code: "loom.serves-duplicate-api",
      });
    } else {
      seen.add(name);
    }
  }
}

/** `ui: WebApp { Sales: salesApi, ... }` compose-block
 *  validations.  Each binding maps a UI api parameter (declared as
 *  `api Sales: SalesApi` in the ui block) to a backend deployable
 *  that supplies its contract.  The rule applies to any deployable
 *  that mounts a UI (`platformMountsUi`) — split frontends (react /
 *  static) AND fullstack backends (elixir, fullstack dotnet);
 *  in the fullstack case the deployable can be both source and
 *  target of its own bindings (it serves the api it consumes).
 *    - Each binding's `name` must match a UiApiParam in the ui.
 *    - Each binding's `source` must resolve AND `serves:` the
 *      param's declared api.
 *    - No duplicate param bindings.
 *    - Every UI api param must have a matching binding (no
 *      param left unbound). */
export function checkDeployableUiCompose(d: Deployable, accept: ValidationAcceptor): void {
  // Single-ui mount (`ui:` sugar / `compose`) carries its
  // bindings in `d.uiCompose`.
  const legacyUi = d.uiSugar?.ref?.ref ?? d.uiCompose?.ref?.ref;
  if (legacyUi) checkUiApiBindings(d, legacyUi, d.uiCompose, accept);
  // `hosts:`-mounted uis (D-PHOENIX-SURFACE) get the SAME api-binding
  // validation (C7).  A `hosts:` mount
  // carries no compose bindings, so a hosted ui that declares `api X: <Api>`
  // params has nothing to fill them and is told to switch to the `ui: X {…}`
  // compose form; a hosted ui with no api params validates clean.
  for (const r of d.hosts ?? []) {
    const ui = r.ref;
    if (ui) checkUiApiBindings(d, ui, undefined, accept);
  }
}

function checkUiApiBindings(
  d: Deployable,
  ui: Ui,
  compose: UiComposeBinding | undefined,
  accept: ValidationAcceptor,
): void {
  // Collect declared UI api params (param name → required api name).
  const requiredParams = new Map<string, string>();
  for (const m of ui.members) {
    if (m.$type !== "UiApiParam") continue;
    const apiName = m.apiRef?.$refText ?? "";
    if (apiName) requiredParams.set(m.name, apiName);
  }

  if (requiredParams.size === 0) {
    // UI has no api params — extra ui-compose bindings are pointless.
    const bindings = compose?.bindings ?? [];
    for (const b of bindings) {
      accept(
        "error",
        diagMessage("loom.ui-binding-unknown-param", {
          name: d.name,
          param: b.name,
          uiName: ui.name,
        }),
        { node: b, property: "name", code: "loom.ui-binding-unknown-param" },
      );
    }
    return;
  }

  // UI has api params → must use the compose-block form.
  if (!compose) {
    const paramList = [...requiredParams.entries()]
      .map(([n, a]) => `${n}: <backend serving ${a}>`)
      .join(", ");
    accept(
      "error",
      diagMessage("loom.ui-binding-missing#no-compose", {
        name: d.name,
        uiName: ui.name,
        paramList,
      }),
      { node: d, property: "name", code: "loom.ui-binding-missing" },
    );
    return;
  }

  const bindings = compose.bindings ?? [];
  const seenNames = new Set<string>();
  const boundNames = new Set<string>();
  for (const b of bindings) {
    const paramName = b.name;
    const sourceName = b.source?.$refText ?? "";
    if (seenNames.has(paramName)) {
      accept(
        "error",
        diagMessage("loom.ui-binding-duplicate", { name: d.name, param: paramName }),
        {
          node: b,
          property: "name",
          code: "loom.ui-binding-duplicate",
        },
      );
      continue;
    }
    seenNames.add(paramName);

    const requiredApi = requiredParams.get(paramName);
    if (!requiredApi) {
      accept(
        "error",
        diagMessage("loom.ui-binding-unknown-param", {
          name: d.name,
          param: paramName,
          uiName: ui.name,
        }),
        { node: b, property: "name", code: "loom.ui-binding-unknown-param" },
      );
      continue;
    }
    boundNames.add(paramName);

    if (!b.source?.ref) {
      accept(
        "error",
        diagMessage("loom.ui-binding-unknown-source", {
          name: d.name,
          uiName: ui.name,
          param: paramName,
          sourceName,
        }),
        { node: b, property: "source", code: "loom.ui-binding-unknown-source" },
      );
      continue;
    }
    const source = b.source.ref;
    const sourceServes = (source.serves ?? []).some((r) => r?.$refText === requiredApi);
    if (!sourceServes) {
      accept(
        "error",
        diagMessage("loom.ui-binding-source-not-serving", {
          sourceName,
          requiredApi,
          param: paramName,
          uiName: ui.name,
        }),
        { node: b, property: "source", code: "loom.ui-binding-source-not-serving" },
      );
    }
  }

  // Every UI api param must be bound.
  for (const [name, apiName] of requiredParams) {
    if (!boundNames.has(name)) {
      accept(
        "error",
        diagMessage("loom.ui-binding-missing#param", {
          name: d.name,
          param: name,
          apiName,
          uiName: ui.name,
        }),
        { node: d, property: "name", code: "loom.ui-binding-missing" },
      );
    }
  }
}
