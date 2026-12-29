// ---------------------------------------------------------------------------
// Collection inputs — `scalarArray`, `enumArray` and `refArray` form fields
// (`tags: string[]`, `perils: Peril[]`, `alternates: Provider id[]`) on the
// JSX-family frontends.
//
//  - a CHOICE collection (enum values, references) is a checkbox group: one box
//    per option (`<testId>-option-<value>`), the field holding the checked
//    values in option order;
//  - a SCALAR collection is one comma-separated text input (`<testId>`), split
//    on change into trimmed, non-empty items — numbers parsed, unparseable ones
//    dropped.
//
// The binding syntax is the framework's, not the design pack's, so the inputs
// are rendered here per framework, inside the pack's label.
// ---------------------------------------------------------------------------

import type { FormScalarKind } from "./form-spec.js";

export interface ArrayInputField {
  /** Form-state path (`tags`). */
  path: string;
  testId: string;
  /** The field's label: humanized text, or the framework expression that reads
   *  its identity-keyed translation. */
  label: string;
  labelExpr?: string;
  /** `choice`: a checkbox group over `optionsTs` (a JS expression evaluating to
   *  `{ value: string; label: string }[]`).  `scalar`: a list input whose items
   *  are of `element`. */
  input: { kind: "choice"; optionsTs: string } | { kind: "scalar"; element: FormScalarKind };
  /** The JS expression naming the form's react-hook-form control where the
   *  input renders (the React renderer's `<${f.partName("Controller")} control={…}>`). */
  control: string;
  /** How the file spells a form part (`Controller`, the pack's `FormField`). */
  partName: (part: string) => string;
}

export type ArrayInputRenderer = (f: ArrayInputField) => string;

/** JS that turns the typed text `src` into the field's items.  A number item
 *  stays the text the user typed: the request schema parses each item by the
 *  form text rule and refuses the list at its field when one does not parse. */
function splitItems(src: string, element: FormScalarKind): string {
  const items = `${src}.split(",").map((s) => s.trim()).filter((s) => s !== "")`;
  if (element === "bool") return `${items}.map((s) => s === "true")`;
  return items;
}

const label = (f: ArrayInputField, open: string, close: string): string =>
  f.labelExpr ? `${open}${f.labelExpr}${close}` : f.label;

const react: ArrayInputRenderer = (f) => {
  if (f.input.kind === "choice") {
    return [
      `<${f.partName("Controller")} control={${f.control}} name="${f.path}" render={({ field: __list }) => (`,
      `            <fieldset data-testid="${f.testId}"><legend>${label(f, "{", "}")}</legend>`,
      `              {(${f.input.optionsTs}).map((__o) => (`,
      `                <label key={__o.value}><input type="checkbox" data-testid={\`${f.testId}-option-\${__o.value}\`} checked={((__list.value ?? []) as string[]).includes(__o.value)} onChange={(e) => __list.onChange(e.currentTarget.checked ? [...((__list.value ?? []) as string[]), __o.value] : ((__list.value ?? []) as string[]).filter((__v) => __v !== __o.value))} /> {__o.label}</label>`,
      "              ))}",
      "            </fieldset>",
      "          )} />",
    ].join("\n");
  }
  return [
    `<${f.partName("Controller")} control={${f.control}} name="${f.path}" render={({ field: __list }) => (`,
    `            <label>${label(f, "{", "}")} <input data-testid="${f.testId}" defaultValue={((__list.value ?? []) as unknown[]).join(", ")} onChange={(e) => __list.onChange(${splitItems("e.currentTarget.value", f.input.element)})} /></label>`,
    "          )} />",
  ].join("\n");
};

/** React on the live pack: the pack's own field parts, so a list looks like the
 *  inputs around it and says why it was refused. */
const reactField: ArrayInputRenderer = (f) => {
  const part = f.partName;
  const labelled = label(f, "{", "}");
  const field = (inner: readonly string[]): string =>
    [
      `<${part("FormField")} control={${f.control}} name="${f.path}" render={({ field: __list }) => (`,
      `            <${part("FormItem")}>`,
      ...inner,
      `              <${part("FormMessage")} />`,
      `            </${part("FormItem")}>`,
      "          )} />",
    ].join("\n");
  if (f.input.kind === "choice")
    return field([
      `              <fieldset data-testid="${f.testId}" className="space-y-2"><legend className="text-sm font-medium leading-none">${labelled}</legend>`,
      `                <div className="flex flex-wrap gap-x-4 gap-y-2">{(${f.input.optionsTs}).map((__o) => (`,
      `                  <label key={__o.value} className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-primary" data-testid={\`${f.testId}-option-\${__o.value}\`} checked={((__list.value ?? []) as string[]).includes(__o.value)} onChange={(e) => __list.onChange(e.currentTarget.checked ? [...((__list.value ?? []) as string[]), __o.value] : ((__list.value ?? []) as string[]).filter((__v) => __v !== __o.value))} />{__o.label}</label>`,
      "                ))}</div>",
      "              </fieldset>",
    ]);
  return field([
    `              <${part("FormLabel")}>${labelled}</${part("FormLabel")}>`,
    `              <${part("FormControl")}>`,
    `                <${part("Input")} data-testid="${f.testId}" defaultValue={((__list.value ?? []) as unknown[]).join(", ")} onChange={(e) => __list.onChange(${splitItems("e.currentTarget.value", f.input.element)})} />`,
    `              </${part("FormControl")}>`,
  ]);
};

/** Vue and Svelte read the value through the form's reactive `values`. */
const valuesRead = (path: string): string => `form.values.${path}`;

const vue: ArrayInputRenderer = (f) => {
  const read = valuesRead(f.path);
  if (f.input.kind === "choice") {
    return [
      `<fieldset data-testid="${f.testId}"><legend>${label(f, "{{ ", " }}")}</legend>`,
      `  <label v-for="__o in ${f.input.optionsTs.replaceAll('"', "'")}" :key="__o.value"><input type="checkbox" :data-testid="'${f.testId}-option-' + __o.value" :checked="(${read} ?? []).includes(__o.value)" @change="${read} = ($event.target as HTMLInputElement).checked ? [...(${read} ?? []), __o.value] : (${read} ?? []).filter((__v) => __v !== __o.value)" /> {{ __o.label }}</label>`,
      "</fieldset>",
    ].join("\n");
  }
  return `<label>${label(f, "{{ ", " }}")} <input data-testid="${f.testId}" :value="(${read} ?? []).join(', ')" @change="${read} = ${splitItems("($event.target as HTMLInputElement).value", f.input.element).replaceAll('"', "'")}" /></label>`;
};

const svelte: ArrayInputRenderer = (f) => {
  const read = valuesRead(f.path);
  if (f.input.kind === "choice") {
    return [
      `<fieldset data-testid="${f.testId}"><legend>${label(f, "{", "}")}</legend>`,
      `  {#each ${f.input.optionsTs} as __o (__o.value)}`,
      `    <label><input type="checkbox" data-testid={\`${f.testId}-option-\${__o.value}\`} checked={(${read} ?? []).includes(__o.value)} onchange={(e) => { ${read} = e.currentTarget.checked ? [...(${read} ?? []), __o.value] : (${read} ?? []).filter((__v) => __v !== __o.value); }} /> {__o.label}</label>`,
      "  {/each}",
      "</fieldset>",
    ].join("\n");
  }
  return `<label>${label(f, "{", "}")} <input data-testid="${f.testId}" value={(${read} ?? []).join(", ")} onchange={(e) => { ${read} = ${splitItems("e.currentTarget.value", f.input.element)}; }} /></label>`;
};

/** The renderer per JSX-family framework. */
const ARRAY_INPUT_RENDERERS: Record<"react" | "vue" | "svelte", ArrayInputRenderer> = {
  react,
  vue,
  svelte,
};

/** `livePack`: React on a pack that takes new rendering, whose field parts the
 *  input uses. */
export function arrayInputRendererFor(
  framework: string,
  livePack = false,
): ArrayInputRenderer | undefined {
  if (livePack) return reactField;
  return (ARRAY_INPUT_RENDERERS as Record<string, ArrayInputRenderer>)[framework];
}
