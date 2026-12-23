import { AstUtils, UriUtils } from "langium";
import type { Deployable, Ui } from "../../language/generated/ast.js";
import { menuValue } from "../../language/validators/value-menus.js";
import { defaultsFor } from "../../platform/adapter-metadata.js";
import { descriptorFor } from "../../platform/metadata.js";
import { frameworkFacts } from "../../platform/target-facts.js";
import { parseBuiltinDesignRef } from "../../util/builtin-formats.js";
import type { DeployableIR, Platform, TenantSourceIR, UiParamBindingIR } from "../types/loom-ir.js";
import { qualifyDesign, qualifyPlatform } from "./lower-platform.js";
import { originFor } from "./origin.js";

export function lowerDeployable(d: Deployable): DeployableIR {
  const { family: platform, ref: platformRef } = qualifyPlatform(d.platform);
  // `auth: required` opts a backend into token middleware; `auth: ui`
  // mounts the login redirect + guard on a frontend under the system
  // `auth { ... }` block.  Future modes (`optional` / `forbidden`)
  // would extend this branch.
  const auth =
    d.auth === "required"
      ? { required: true, ui: false }
      : d.auth === "ui"
        ? { required: false, ui: true }
        : undefined;
  // `design` defaults only on platforms that actually render UI in this
  // deployable — keeping the IR honest about which deployables mount a
  // frontend.  The platform's `facts` say which ones do (see below).
  // D-PHOENIX-SURFACE: `hosts:` declarations the deployable serves.
  // Resolve the first hosted `Ui` node so `uiName`/`uiFramework` can
  // fall back to it (and read its own declared framework) when the
  // legacy `ui:` binding is absent.
  const hostedUis = (d.hosts ?? []).map((r) => r.ref).filter((u): u is Ui => !!u);
  const hostedUiNames = hostedUis.map((u) => u.name);
  const firstHostedUi = hostedUis[0];
  const uiName =
    d.uiSugar?.ref?.ref?.name ?? d.uiCompose?.ref?.ref?.name ?? firstHostedUi?.name ?? undefined;
  // Page-metamodel UI binding.  The grammar accepts two surface forms —
  // `ui: WebApp` (sugar) and `ui: WebApp { Sales: salesApi }` (compose).
  // Both lower to the same `uiName` + optional `uiFramework` here.
  // `uiName` is computed above so the `design` default can branch on it
  // for a backend that embeds a ui only when bound.  Validator enforces that
  // the referenced ui exists, the platform supports a UI mount, and the
  // framework value is one of the v0-allowed alternatives.
  // Precedence: the framework declared on the bound `ui` itself — whether
  // bound via `ui:` sugar / `compose` or via `hosts:` (D-PHOENIX-SURFACE
  // — the ui owns its framework) — then the platform-derived
  // default.  The bound-ui hop matters: the validator's rules 13b/14 read
  // the ui's declared framework through every binding spelling, so lowering
  // must agree or a validation-clean `ui X { framework: svelte }` + `ui: X`
  // would silently lower as the platform default.  Computed before `design`
  // so the pack default can branch on it (a phoenix host embedding react
  // needs a tsx pack, not coreComponents).
  const boundUi = d.uiSugar?.ref?.ref ?? d.uiCompose?.ref?.ref;
  const facts = descriptorFor(platform).facts;
  const uiFramework =
    (boundUi && menuValue(boundUi, "framework")) ??
    (firstHostedUi && menuValue(firstHostedUi, "framework")) ??
    (uiName ? facts.defaultUiFramework : undefined);
  // `design:` is carried as written: a deployable that renders a ui states its
  // pack (`loom.design-required`), and a platform that renders none carries
  // none.  A backend that embeds a ui only when bound carries one only then.
  const design =
    !facts.carriesDesign || (facts.rendersUiOnlyWhenBound && !uiName)
      ? undefined
      : qualifyDesign(d.design);
  // Explicit api composition.
  const serves = (d.serves ?? []).map((r) => r.ref?.name ?? "").filter(Boolean);
  const uiBindings = (d.uiCompose?.bindings ?? []).map(
    (b): UiParamBindingIR => ({
      paramName: b.name,
      sourceDeployableName: b.source?.ref?.name ?? "",
    }),
  );
  // D-STORAGE-SPLIT: `contexts:` clause references bounded contexts
  // directly; `dataSources:` clause references the (context, kind)
  // bindings the deployable hosts.
  const contextNames = (d.contextRefs ?? []).map((r) => r.ref?.name ?? "").filter(Boolean);
  const dataSourceNames = (d.dataSourceRefs ?? []).map((r) => r.ref?.name ?? "").filter(Boolean);
  const channelSourceNames = (d.channelRefs ?? []).map((r) => r.ref?.name ?? "").filter(Boolean);
  const adapterNames = (d.adapters ?? []).map((r) => r.ref?.name ?? r.$refText).filter(Boolean);
  // D-REALIZATION-AXES: normalize the `persistence:` axis.  Backends get a
  // concrete value (an absent knob → the platform default from the live
  // adapter menu); frontends carry none — `defaultsFor` is undefined for
  // them, and the validator rejects the clause written on a frontend.
  const adapterDefaults = defaultsFor(platform);
  const persistence =
    adapterDefaults !== undefined
      ? (d.persistence ?? adapterDefaults.persistence.state)
      : undefined;
  return {
    name: d.name,
    platform,
    platformRef,
    contextNames,
    ...(adapterNames.length > 0 ? { adapterNames } : {}),
    dataSourceNames,
    channelSourceNames,
    origins: [...d.origins],
    port: d.port ?? defaultPortFor(platform, uiFramework),
    targetName: d.targets?.ref?.name,
    auth,
    tenant: lowerTenantSource(d),
    design,
    persistence,
    uiName,
    uiFramework,
    hostedUiNames,
    serves,
    uiBindings,
    favicon: d.favicon,
    ...(d.gathers.length > 0
      ? {
          gathers: d.gathers.map((g) => ({
            deployable: g.deployable.ref?.name ?? g.deployable.$refText,
            path: g.path,
          })),
        }
      : {}),
    ...(d.apps.length > 0
      ? {
          apps: d.apps.map((a) => ({
            part: a.part.ref?.name ?? a.part.$refText,
            label: a.label,
          })),
        }
      : {}),
    ...designBaseDirFor(d, design),
    origin: originFor(d),
  };
}

/** The directory a relative custom `design:` path resolves against — the
 *  directory of the `.ddd` file that declares the deployable, NOT the process
 *  working directory (so `ddd generate` finds `design: "./my-pack"` from any
 *  cwd, and a deployable in an imported file resolves against its own file).
 *  Only a `file:` document has one; an in-memory model (the playground, the
 *  `src/api/` toolkit) carries none and the loader falls back to its own
 *  default. */
function designBaseDirFor(d: Deployable, design: string | undefined): { designBaseDir?: string } {
  if (design === undefined || parseBuiltinDesignRef(design) !== null) return {};
  try {
    const uri = AstUtils.getDocument(d).uri;
    if (uri.scheme !== "file") return {};
    return { designBaseDir: UriUtils.dirname(uri).fsPath };
  } catch {
    return {};
  }
}

/** A deployable's port when it states none: a frontend rendering a
 *  static-bundle framework takes that framework's `webDefaultPort`, any other
 *  deployable its platform's `defaultPort`.  Falls back to 3000 for an unknown
 *  / undefined platform (lowering may still be running before validation
 *  surfaces the bad value). */
function defaultPortFor(platform: Platform | undefined, uiFramework: string | undefined): number {
  if (!platform) return 3000;
  try {
    const descriptor = descriptorFor(platform);
    const frameworkPort = descriptor.isFrontend
      ? frameworkFacts(uiFramework)?.webDefaultPort
      : undefined;
    return frameworkPort ?? descriptor.defaultPort;
  } catch {
    return 3000;
  }
}

function lowerTenantSource(d: Deployable): TenantSourceIR | undefined {
  const t = d.tenant;
  if (!t) return undefined;
  if (t.claim) return { kind: "claim", claim: t.claim.ref?.name ?? t.claim.$refText };
  // A word other than `header` / `path` is the validator's error; the IR keeps
  // the clause (as a header) so the deployable still counts as having one.
  return { kind: t.via === "path" ? "path" : "header", name: t.name ?? "" };
}
