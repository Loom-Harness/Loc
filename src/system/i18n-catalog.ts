import { navPageNameFallbacksFor } from "../generator/_frontend/menu-emitter.js";
import {
  RULE_NOT_MET,
  RULE_NOT_MET_KEY,
  ruleNotMet,
  withLiveRuleTexts,
} from "../generator/_i18n/rule-text.js";
import { sourceOverrideKeys, sourceText } from "../generator/_i18n/source-text.js";
import { collectWireValidationMessages } from "../generator/_i18n/validation-catalog.js";
import { loadPack, resolvePackDir } from "../generator/_packs/loader-fs.js";
import { packChromeCatalog } from "../generator/_packs/pack-chrome.js";
import {
  chromeMergedWhenEnabled,
  HAND_BUILT_FORM_SENTENCES,
  HEEX_SENTENCES,
} from "../generator/_walker/i18n-chrome.js";
import { collectUiMessages } from "../generator/_walker/i18n-extract.js";
import { type UntranslatedText, withScreenTexts } from "../generator/_walker/screen-texts.js";
import { walkerModelOf } from "../generator/_walker/walker-model-enriched.js";
import { replacesShell } from "../ir/plan/page-frame.js";
import type { BoundedContextIR, EnrichedDeclaredSystemIR, UiIR } from "../ir/types/loom-ir.js";
import { isMacroEmitted, type OriginRef, type SourceRef } from "../ir/types/origin.js";
import { gatewayAppMessages } from "../ir/util/gateway.js";
import { factsFor } from "../platform/metadata.js";
import { frameworkFacts, frameworkFactsForPackFormat } from "../platform/target-facts.js";
import {
  PACK_FAMILY_FACTS,
  packFormatForBuiltin,
  parseBuiltinDesignRef,
} from "../util/builtin-formats.js";
import { isModelTextKey, modelTextDefaultOfKey, SYSTEM_TEXT_NS } from "../util/model-text-key.js";

// ---------------------------------------------------------------------------
// `<system>/contracts/messages.<source>.json` artifact (M-T1.11, i18n.md).
//
// The source-language message catalog: every user-visible string
// extracted from the system's UIs, keyed by its stable content-hash key
// (D-I18N-KEY).  One flat `{ key: message }` object, keys sorted, one per line
// — the translator-friendly shape from i18n.md open-question #3, and the diff
// surface `ddd i18n sync` merges each locale against.
//
// Derived at emit time from the enriched IR (mirrors `traceability.ts`); nothing
// is stamped on the model.  Emitted for every system, even an empty one — a
// stable `{}` is a valid, mergeable catalog and keeps the artifact's presence
// unconditional (no "sometimes there, sometimes not" for downstream tooling).
// ---------------------------------------------------------------------------

/** Every DESIGN PACK a UI is rendered through, as declared-chrome catalogs
 *  (`pack.<family>.<role>.<hash>` → English).
 *
 *  A pack bakes user-visible English into its own `.hbs` templates ("Remove",
 *  "This operation has no parameters."), which no IR walk can see — so the
 *  translator-facing catalog has to read it off the pack itself.  Resolved from
 *  the model (`deployable.design`), like every other derivation here: nothing
 *  is stamped, and `ddd i18n extract` reaches the same strings without running
 *  codegen.
 *
 *  Scoped to BUILT-IN packs, decided by pure data (`packFormatForBuiltin`) so
 *  no unresolvable `design:` can throw here.  An out-of-tree custom pack's
 *  chrome still reaches the generated app's own `locales/en.json` (that path
 *  has the loaded pack in hand); it does not reach `contracts/messages.en.json`. */
function packChromeForUi(sys: EnrichedDeclaredSystemIR, ui: UiIR): Record<string, string> {
  const out: Record<string, string> = {};
  for (const dep of sys.deployables) {
    const design = dep.design;
    if (!design) continue;
    if (dep.uiName !== ui.name && !(dep.hostedUiNames ?? []).includes(ui.name)) continue;
    // A self-rendered frontend renders no `.hbs` pack (its widgets are emitted
    // procedurally), so a `design` it carries — a daisyUI theme, or the
    // frontend default — names chrome no view of its can read.
    if (factsFor(dep.platform)?.selfRenderedUiFormat !== undefined) continue;
    if (packFormatForBuiltin(design) === undefined) continue;
    Object.assign(
      out,
      packChromeCatalog(loadPack(resolvePackDir(design, dep.designBaseDir)).manifest, {
        ownFrame: replacesShell(ui),
      }),
    );
  }
  return out;
}

/** The sentence bases (`PackManifest.sentenceChrome`) the packs rendering a UI
 *  read — the per-operation / per-item-type sentences those packs consume. */
function packSentencesForUi(sys: EnrichedDeclaredSystemIR, ui: UiIR): string[] {
  const out = new Set<string>();
  for (const dep of sys.deployables) {
    const design = dep.design;
    if (dep.uiName !== ui.name && !(dep.hostedUiNames ?? []).includes(ui.name)) continue;
    // Some frameworks (Feliz, Flutter, Angular) build their dynamic-row and
    // form sentences by hand, not from a pack's `sentenceChrome`.  A
    // self-rendered frontend needs no `design:` to do so.
    const facts = factsFor(dep.platform);
    const selfRendered = facts?.selfRenderedUiFormat;
    if (!design && selfRendered === undefined) continue;
    const framework =
      selfRendered !== undefined
        ? frameworkFacts(facts?.defaultUiFramework)
        : frameworkFactsForPackFormat(packFormatForBuiltin(design!));
    if (framework?.handBuiltFormSentences !== undefined) {
      for (const base of HAND_BUILT_FORM_SENTENCES[framework.handBuiltFormSentences]) out.add(base);
      continue;
    }
    if (selfRendered !== undefined || !design) continue;
    if (packFormatForBuiltin(design) === undefined) continue;
    const manifest = loadPack(resolvePackDir(design, dep.designBaseDir)).manifest;
    for (const base of manifest.sentenceChrome ?? []) out.add(base);
    if (packFormatForBuiltin(design) === "heex") for (const base of HEEX_SENTENCES) out.add(base);
  }
  return [...out].sort();
}

/** The frontend formats that key their implicit model-text sites (form
 *  labels, enum options, submit buttons) by identity — the formats whose walker
 *  target sets `WalkerTarget.modelTextImplicitSites`, plus the HEEx packs
 *  (`src/generator/elixir/heex-model-text.ts`).  A pack-rendered UI is named by
 *  its design pack's format; the pack-less Feliz and Flutter frontends by their
 *  platform. */
export const IMPLICIT_MODEL_TEXT_FORMATS: ReadonlySet<string> = new Set([
  "tsx",
  "vue",
  "svelte",
  "angular",
  "feliz",
  "flutter",
  "heex",
]);

/** The pack-rendered SPA formats whose nav links read a page's `name` key. */
const SPA_NAV_FORMATS = ["tsx", "vue", "svelte", "angular"] as const;

/** The frontend format a deployable renders its UI in: its platform's
 *  `selfRenderedUiFormat` for a pack-less frontend, else its design pack's format (a
 *  pack that names none is React), else none. */
function deployableUiFormat(
  dep: EnrichedDeclaredSystemIR["deployables"][number],
): string | undefined {
  const selfRendered = factsFor(dep.platform)?.selfRenderedUiFormat;
  if (selfRendered !== undefined) return selfRendered;
  if (dep.design === undefined) return undefined;
  return packFormatForBuiltin(dep.design) ?? "tsx";
}

/** The formats, among {@link IMPLICIT_MODEL_TEXT_FORMATS}, of the frontends
 *  that render `ui` — empty when none keys its implicit model text. */
function implicitModelTextFormats(sys: EnrichedDeclaredSystemIR, ui: UiIR): Set<string> {
  const out = new Set<string>();
  for (const dep of sys.deployables) {
    if (dep.uiName !== ui.name && !(dep.hostedUiNames ?? []).includes(ui.name)) continue;
    const format = deployableUiFormat(dep);
    if (format !== undefined && IMPLICIT_MODEL_TEXT_FORMATS.has(format)) out.add(format);
  }
  return out;
}

/** Which of the frontends rendering `ui` label a picker without the "Id": a
 *  React app on a live design pack does, a frozen target keeps the field's own
 *  text. */
function pickerLabelsFor(sys: EnrichedDeclaredSystemIR, ui: UiIR): "all" | "some" | undefined {
  const live = sys.deployables
    .filter((dep) => dep.uiName === ui.name || (dep.hostedUiNames ?? []).includes(ui.name))
    .filter((dep) => deployableUiFormat(dep) !== undefined)
    .map((dep) => {
      const family = dep.design && parseBuiltinDesignRef(dep.design)?.family;
      return deployableUiFormat(dep) === "tsx" && !(family && PACK_FAMILY_FACTS[family].frozen);
    });
  if (!live.includes(true)) return undefined;
  return live.includes(false) ? "some" : "all";
}

/** The deployables rendering `ui` that draw a generated session gate: each
 *  opts in with `auth: ui`, its target backend enforces auth, and the system
 *  declares a `user { }` claim shape — the conjunction every frontend
 *  generator calls `authUi`. */
function authUiDeployables(
  sys: EnrichedDeclaredSystemIR,
  ui: UiIR,
): EnrichedDeclaredSystemIR["deployables"] {
  return sys.deployables.filter((dep) => {
    if (dep.uiName !== ui.name && !(dep.hostedUiNames ?? []).includes(ui.name)) return false;
    const target = sys.deployables.find((d) => d.name === dep.targetName);
    return !!(dep.auth?.ui && target?.auth?.required && sys.user);
  });
}

/** Whether a self-rendered (Feliz or Flutter) deployable rendering `ui` draws
 *  the session gate, forbidden view included. */
function uiDrawsAuthGate(sys: EnrichedDeclaredSystemIR, ui: UiIR): boolean {
  return authUiDeployables(sys, ui).some(
    (dep) => factsFor(dep.platform)?.selfRenderedUiFormat !== undefined,
  );
}

/** Whether a frontend rendering `ui` draws the crash panel: a pack whose
 *  manifest says so (`crashPanel`, the reference pack's shell). */
function uiDrawsCrashPanel(sys: EnrichedDeclaredSystemIR, ui: UiIR): boolean {
  return sys.deployables.some((dep) => {
    const design = dep.design;
    if (dep.uiName !== ui.name && !(dep.hostedUiNames ?? []).includes(ui.name)) return false;
    if (design === undefined || packFormatForBuiltin(design) === undefined) return false;
    return loadPack(resolvePackDir(design, dep.designBaseDir)).manifest.crashPanel === true;
  });
}

/** The frontend formats whose generated `AuthGate` is the shared session view
 *  (`_frontend/auth-ui.ts`). */
const SESSION_VIEW_FORMATS: ReadonlySet<string> = new Set(["tsx", "vue", "svelte", "angular"]);

/** Whether a pack-rendered frontend rendering `ui` ships the session view. */
function uiDrawsSessionView(sys: EnrichedDeclaredSystemIR, ui: UiIR): boolean {
  return authUiDeployables(sys, ui).some((dep) =>
    SESSION_VIEW_FORMATS.has(deployableUiFormat(dep) ?? ""),
  );
}

/** `ui` as its frontends read their texts from it: with every text that
 *  reaches the screen keyed when a live React app renders it, as declared
 *  otherwise. */
function renderedUi(sys: EnrichedDeclaredSystemIR, ui: UiIR): UiIR {
  return pickerLabelsFor(sys, ui) === undefined ? ui : withScreenTexts(ui).ui;
}

/** The literals a system's live React apps show without a catalog entry
 *  (`screen-texts.ts`), for `ddd i18n check`. */
export function untranslatedTexts(
  sys: EnrichedDeclaredSystemIR,
): (UntranslatedText & { readonly source?: SourceRef })[] {
  return sys.uis
    .filter((ui) => pickerLabelsFor(sys, ui) !== undefined)
    .flatMap((ui) =>
      withScreenTexts(ui).untranslated.map((text) => {
        const source = sourceRefOf(text.origin);
        return source ? { ...text, source } : text;
      }),
    );
}

/** Whether a live target serves or shows the system's rule texts. */
function hasLiveRuleTexts(sys: EnrichedDeclaredSystemIR): boolean {
  return (
    sys.deployables.some((d) => {
      const facts = factsFor(d.platform);
      return !!facts && !facts.frozen && facts.defaultUiFramework === undefined;
    }) || sys.uis.some((ui) => pickerLabelsFor(sys, ui) !== undefined)
  );
}

/** The rules without a message of their own: key → the rule's name. */
function rulesByName(sys: EnrichedDeclaredSystemIR): Map<string, string> {
  const reworded = new Set(sourceOverrideKeys());
  return new Map(
    sys.subdomains
      .flatMap((sub) => collectWireValidationMessages(sub.contexts))
      .filter(({ code }) => !reworded.has(code))
      .map(({ code }) => [code, modelTextDefaultOfKey(code)]),
  );
}

/** `translations`, with the text of every rule that has no message of its own and
 *  no translation: the locale's `chrome.ruleNotMet` over the rule's name. */
export function withRuleTranslations(
  sys: EnrichedDeclaredSystemIR,
  translations: ReadonlyMap<string, Record<string, string>> | undefined,
): ReadonlyMap<string, Record<string, string>> | undefined {
  if (!translations || !hasLiveRuleTexts(sys)) return translations;
  const rules = rulesByName(sys);
  return new Map(
    [...translations].map(([locale, texts]) => {
      const sentence = texts[RULE_NOT_MET_KEY];
      if (sentence === undefined) return [locale, texts];
      const out = { ...texts };
      for (const [key, name] of rules) out[key] ??= ruleNotMet(sentence, name);
      return [locale, out];
    }),
  );
}

/** Build the flat, key-sorted `{ key: message }` catalog for a system. */
export function buildMessageCatalog(sys: EnrichedDeclaredSystemIR): Record<string, string> {
  return withLiveRuleTexts(hasLiveRuleTexts(sys), () => messageCatalog(sys));
}

function messageCatalog(sys: EnrichedDeclaredSystemIR): Record<string, string> {
  const byKey = new Map<string, string>();
  for (const ui of sys.uis) {
    for (const { key, message } of collectUiMessages(renderedUi(sys, ui))) {
      // Same key ⇒ same content hash ⇒ same message; last-writer-wins is a
      // no-op that also collapses the same string used at many call sites.
      byKey.set(key, message);
    }
  }
  // Always-rendered app-shell chrome (404 text, skip link) plus each UI's
  // design-pack DECLARED chrome — merged only when the system is already
  // i18n-enabled by its authored strings (the shell emitters' gate), so a
  // string-less system stays `{}` and its generated projects stay
  // byte-identical.
  if (byKey.size > 0) {
    for (const [key, message] of Object.entries(chromeMergedWhenEnabled())) byKey.set(key, message);
    // Per-aggregate / per-operation / per-item-type whole sentences.
    const contexts = sys.subdomains.flatMap((sub) => sub.contexts);
    for (const ui of sys.uis) {
      const formats = implicitModelTextFormats(sys, ui);
      const scope = {
        model: walkerModelOf({ contexts }),
        sentences: packSentencesForUi(sys, ui),
        implicitModelText: formats.size > 0,
        // The HEEx create form renders optional inputs too (it has no update
        // flow to defer them to), so their labels are catalogued.
        optionalCreateInputs: formats.has("heex"),
        pickerLabels: pickerLabelsFor(sys, ui),
        flashOnCustomSubmit: formats.has("heex"),
        authGate: uiDrawsAuthGate(sys, ui),
        sessionView: uiDrawsSessionView(sys, ui),
        signInNotice: authUiDeployables(sys, ui).some((d) => deployableUiFormat(d) === "tsx"),
        signInPage: uiDrawsSessionView(sys, ui) && pickerLabelsFor(sys, ui) !== undefined,
        crashPanel: uiDrawsCrashPanel(sys, ui),
        readFailures: pickerLabelsFor(sys, ui) !== undefined,
        liveProblems: formats.has("tsx"),
        errorTexts: pickerLabelsFor(sys, ui) !== undefined,
        // The frontends that label a picker are the ones on a live design pack.
        drafts: pickerLabelsFor(sys, ui) !== undefined,
        fallbackLabels: formats.has("heex"),
        // Feliz's navbar and Flutter's app bar label an untitled page by name.
        pageNames: formats.has("flutter")
          ? ("all" as const)
          : formats.has("feliz")
            ? ("navbar" as const)
            : undefined,
        // The pack-rendered SPA frontends label a menu link to an untitled page
        // by its name.
        menuPageNames: SPA_NAV_FORMATS.some((f) => formats.has(f))
          ? navPageNameFallbacksFor(ui, contexts)
          : undefined,
      };
      for (const [key, message] of Object.entries(chromeMergedWhenEnabled(ui, scope)))
        byKey.set(key, message);
      for (const [key, message] of Object.entries(packChromeForUi(sys, ui)))
        byKey.set(key, message);
    }
  }
  // BACKEND validation messages — a NAMED `invariant` / `check` /
  // `precondition`, keyed by its identity key `<Ctx>.<Owner>.rule.<name>`, the
  // code the wire validators put on `errors[].code` and every backend's own
  // catalog is keyed by.  Merged in AFTER the chrome gate deliberately: these are server-side
  // strings, so a UI-less system with named rules has a real catalog
  // to translate without pulling in app-shell chrome no frontend renders.
  for (const sub of sys.subdomains) {
    for (const { code, text } of collectWireValidationMessages(sub.contexts)) byKey.set(code, text);
  }
  if (hasLiveRuleTexts(sys) && rulesByName(sys).size > 0) byKey.set(RULE_NOT_MET_KEY, RULE_NOT_MET);
  // A gateway's app labels: authored text the gateway serves, translated like
  // the validation messages whether or not any ui carries a string.
  for (const { key, message } of gatewayAppMessages(sys)) byKey.set(key, message);
  const out: Record<string, string> = {};
  for (const key of [...byKey.keys()].sort()) out[key] = sourceText(key, byKey.get(key)!);
  return out;
}

/** Render the `contracts/messages.en.json` artifact for a system. */
export function renderMessageCatalog(sys: EnrichedDeclaredSystemIR): string {
  return JSON.stringify(buildMessageCatalog(sys), null, 2) + "\n";
}

/** The `.ddd` span a catalog entry points at: a written span as is, a macro
 *  expansion at its `with <macro>(…)` call. */
function sourceRefOf(origin: OriginRef | undefined): SourceRef | undefined {
  if (origin?.kind === "source") return origin;
  if (origin?.kind === "macro" && isMacroEmitted(origin)) return origin.call;
  return undefined;
}

/** The declaration of the type a model-identity key names, and the member
 *  within it when the facet names one — the most specific origin the IR holds. */
function modelTextDeclaration(
  contexts: readonly BoundedContextIR[],
  key: string,
): OriginRef | undefined {
  const ns = key.split(".")[0]!;
  // A system-level type is folded into every context, so any of them carries it.
  const homes = ns === SYSTEM_TEXT_NS ? contexts : contexts.filter((c) => c.name === ns);
  for (const bc of homes) {
    const origin = declarationIn(bc, key);
    if (origin) return origin;
  }
  return undefined;
}

function declarationIn(bc: BoundedContextIR, key: string): OriginRef | undefined {
  const [, type, facet, member] = key.split(".") as [string, string, string, string | undefined];
  const agg = bc.aggregates.find((a) => a.name === type || a.parts?.some((p) => p.name === type));
  if (agg) {
    if (type === agg.name && member !== undefined) {
      if (facet === "field") return agg.fields.find((f) => f.name === member)?.origin ?? agg.origin;
      if (facet === "op") {
        return [...agg.operations, ...agg.creates].find((o) => o.name === member)?.origin;
      }
    }
    return agg.origin;
  }
  const vo = bc.valueObjects.find((v) => v.name === type);
  if (vo) {
    if (facet === "field" && member !== undefined) {
      return vo.fields.find((f) => f.name === member)?.origin ?? vo.origin;
    }
    return vo.origin;
  }
  const en = bc.enums.find((e) => e.name === type);
  if (en) return en.origin;
  return bc.workflows.find((w) => w.name === type)?.origin;
}

/** Where each catalog key was written in the `.ddd` source: `key → spans`.
 *
 *  A page literal sits where it is written.  A model-identity key
 *  (`<Ctx>.<Type>.field.<f>`) is the fact's declaration when the IR holds one —
 *  the translator reads the model element, not a page that happens to show it —
 *  and otherwise the `label(…)` call that names it.  Text no source wrote
 *  (design-pack chrome, app-shell chrome) has no entry. */
export function buildMessageSites(sys: EnrichedDeclaredSystemIR): Map<string, SourceRef[]> {
  const contexts = sys.subdomains.flatMap((sub) => sub.contexts);
  const sites = new Map<string, SourceRef[]>();
  const add = (key: string, ref: SourceRef | undefined): void => {
    if (!ref) return;
    const list = sites.get(key) ?? [];
    if (!list.some((r) => r.path === ref.path && r.span.start === ref.span.start)) list.push(ref);
    sites.set(key, list);
  };
  for (const ui of sys.uis) {
    for (const entry of collectUiMessages(renderedUi(sys, ui))) {
      if (isModelTextKey(entry.key)) {
        add(entry.key, sourceRefOf(modelTextDeclaration(contexts, entry.key)));
      }
      add(entry.key, sourceRefOf(entry.origin));
    }
  }
  for (const { code } of sys.subdomains.flatMap((sub) =>
    collectWireValidationMessages(sub.contexts),
  )) {
    add(code, sourceRefOf(modelTextDeclaration(contexts, code)));
  }
  return sites;
}
