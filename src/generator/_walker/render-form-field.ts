// Form-field template dispatch — shared by the walker's form
// primitives across frontends.  Moved here from
// react/templating/render.ts when the body walker became the shared
// core: the function is pack-driven (each design pack supplies the
// `field-input-*` templates), so it carries no framework specifics.

import type { ArrayInputRenderer } from "../_frontend/form-array-input.js";
import type { OptionalGroupRenderer } from "../_frontend/form-optional-group.js";
import { type RowBinder, rowInputVM } from "../_frontend/form-row-binding.js";
import type { FormFieldVM } from "../_frontend/view-models.js";
import type { LoadedPack } from "../_packs/loader.js";
import { rowErrorAccess } from "./form-fields-vm.js";
import { chromeMessage, sentenceChromeName } from "./i18n-chrome.js";

/** The control expression of a pack whose form declarations destructure
 *  `control` out of `useForm`. */
const DEFAULT_FORM_CONTROL = "control";

/** The template `vm` renders through: a pack without a json input shows the
 *  field as plain text, one without a choice of yes and no as a switch. */
export function fieldTemplate(vm: FormFieldVM, pack: LoadedPack): string {
  if (vm.template === "field-input-json" && !pack.templates.has("field-input-json"))
    return "field-input-string";
  if (vm.template === "field-input-bool-select" && !pack.templates.has("field-input-bool-select"))
    return "field-input-bool";
  return vm.template;
}

/** Render one form-field input through its per-pack
 *  `field-input-*` template.  Used by the walker's `CreateForm(of:)` /
 *  `WorkflowForm(runs:)` emission to produce one markup block per field.
 *  Value-object fields recursively render their children and pass
 *  the joined HTML as `innerHtml` (the template variable the
 *  `field-input-valueobject.hbs` Fieldset reads). */
export function renderFormField(
  vm: FormFieldVM,
  pack: LoadedPack,
  chrome: FormFieldChrome = {},
): string {
  const tokens = chrome.fieldTokens?.(vm) ?? {};
  if (vm.template === "field-input-valueobject") {
    const childrenHtml = (vm.children ?? [])
      .map((child) => renderFormField(child, pack, chrome))
      .join("\n");
    // An optional value object is an opt-in group: a presence box, and the
    // inputs only while the value is present.
    const innerHtml =
      vm.optionalGroup && chrome.optionalGroup
        ? chrome.optionalGroup(
            {
              path: vm.path,
              testId: vm.testId,
              label: vm.label,
              ...(tokens.labelExpr ? { labelExpr: tokens.labelExpr } : {}),
              zeroTs: vm.optionalGroup.zeroTs,
              control: chrome.formControl ?? DEFAULT_FORM_CONTROL,
              partName: chrome.partName ?? sameName,
            },
            childrenHtml,
          )
        : childrenHtml;
    return pack.render(vm.template, { ...vm, ...chrome, ...tokens, innerHtml });
  }
  if (vm.variants) {
    // The inputs of the variant that is chosen.
    const variants = vm.variants.map((v) => ({
      ...v,
      ...(chrome.fieldTokens?.({
        template: "field-input-string",
        path: vm.path,
        testId: vm.testId,
        errorExpr: vm.errorExpr,
        label: v.label,
        ...(v.labelKey !== undefined ? { labelKey: v.labelKey } : {}),
      }) ?? {}),
      innerHtml: v.children.map((child) => renderFormField(child, pack, chrome)).join("\n"),
    }));
    return pack.render(vm.template, { ...vm, ...chrome, ...tokens, variants });
  }
  if (vm.arrayInput && chrome.arrayInput) {
    const a = vm.arrayInput;
    const enumLabel = tokens.enumLabelFn;
    const optionsTs =
      a.kind === "enum"
        ? `(${a.valuesJson} as const).map((v) => ({ value: v, label: ${enumLabel ? `(${enumLabel})(v)` : "v"} }))`
        : a.kind === "ref"
          ? `(${a.optionsExpr}).map((o) => ({ value: o.id, label: ${a.hasDisplay ? "o.display" : "o.id"} }))`
          : undefined;
    const input = chrome.arrayInput({
      partName: chrome.partName ?? sameName,
      control: chrome.formControl ?? DEFAULT_FORM_CONTROL,
      path: vm.path,
      testId: vm.testId,
      label: vm.label,
      ...(tokens.labelExpr ? { labelExpr: tokens.labelExpr } : {}),
      input:
        optionsTs !== undefined
          ? { kind: "choice", optionsTs }
          : { kind: "scalar", element: a.kind === "scalar" ? a.element : "string" },
    });
    return a.kind === "ref" && chrome.optionsFailure
      ? `${input}\n${chrome.optionsFailure(a.hookVar, vm.testId)}`
      : input;
  }
  if (vm.elementName !== undefined) {
    const addItemLabel =
      chrome.addItemLabelFor?.(vm.elementName) ??
      chromeMessage(sentenceChromeName("addItem", vm.elementName));
    // Each row field renders through its own single-field template, bound to
    // the row by the framework's binder.
    const rowHtml =
      vm.rowFields && chrome.rowBinding
        ? chrome.rowBinding(
            { arrayPath: vm.path, testId: vm.testId },
            vm.rowFields
              .map((rf) =>
                renderFormField(
                  rowInputVM(rf, vm.testId, (sub) => rowErrorAccess(vm.path, sub)),
                  pack,
                  chrome,
                ),
              )
              .join("\n"),
          )
        : undefined;
    return pack.render(vm.template, {
      ...vm,
      ...chrome,
      ...tokens,
      ...(rowHtml !== undefined ? { rowHtml } : {}),
      addItemLabel,
    });
  }
  const optionsFailure =
    vm.hookVar !== undefined ? chrome.optionsFailure?.(vm.hookVar, vm.testId) : undefined;
  return pack.render(fieldTemplate(vm, pack), { ...vm, ...chrome, ...tokens, optionsFailure });
}

const sameName = (part: string): string => part;

/** Pack-chrome tokens the `field-input-*` templates share (M-T1.11).
 *
 *  Walker-built rather than VM data, because they carry the active frontend's
 *  binding syntax (`placeholder={t(…)}` vs `:placeholder='t(…)'`) — a
 *  `FormFieldVM` is pure framework-neutral data and deliberately cannot.
 *
 *  Threaded into a value-object's CHILDREN too: a nested `X id` or enum field
 *  renders the same picker a top-level one does, and dropping the token at the
 *  recursion boundary would leave those inputs with a Handlebars blank where
 *  their placeholder should be. */
export interface FormFieldChrome {
  /** `placeholder="Select…"`, or its bound `t(…)` form under i18n. */
  selectPlaceholderAttr?: string;
  /** The two answers of an optional flag, as markup text. */
  yesText?: string;
  noText?: string;
  /** The add-row button's text for a field-array of `element` (a value-object
   *  name): the per-element whole sentence, as a markup-text token. */
  addItemLabelFor?: (element: string) => string;
  /** The per-field identity-keyed text tokens (`labelExpr`, `enumLabelFn`) —
   *  `_walker/model-text-sites.ts`.  Empty for a field naming no model fact or
   *  when the implicit sites are off, so a template's literal branch renders. */
  fieldTokens?: (vm: FormFieldVM) => Record<string, string>;
  /** The pack's `formControl` — how its form declarations name the
   *  react-hook-form control at the field sites. */
  formControl?: string;
  /** What stands beside a reference picker while the read of its options is
   *  failed: the reason and a way to ask again. */
  optionsFailure?: (hookVar: string, testId: string) => string;
  /** How the file spells a form part the emitter writes (`Controller`, the
   *  pack's `FormField`): the part's own name where absent. */
  partName?: (part: string) => string;
  /** The active framework's opt-in group for an optional value object. */
  optionalGroup?: OptionalGroupRenderer;
  /** The active framework's collection input for a scalar / enum / reference
   *  collection. */
  arrayInput?: ArrayInputRenderer;
  /** The active framework's binder for a dynamic row's fields. */
  rowBinding?: RowBinder;
}
