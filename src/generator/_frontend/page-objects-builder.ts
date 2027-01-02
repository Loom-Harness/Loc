import { variantTag } from "../../ir/stdlib/unions.js";
import type { TypeIR } from "../../ir/types/loom-ir.js";
import {
  type AnyTypeScope,
  findValueObjectInScope,
  unionVariantsOf,
  variantFields,
} from "../../ir/util/reachable-types.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import { routeSegmentFor } from "../../util/storage-names.js";
import { finalizeTsModule, refType, tsImportSlot, tsNamed } from "../_imports/ts.js";
import type { FrontendAggregate, FrontendOperation } from "./aggregate-model.js";
import { formStateDiffers } from "./api-module.js";
import { unwrapOpt } from "./form-helpers.js";
import { atRecord } from "./workflow-landing.js";
// ---------------------------------------------------------------------------
// Page-object builder — emits Playwright page-object classes per
// aggregate keyed off the data-testids sprinkled by pages-emitter.ts.
//
// Output shape (per aggregate):
//
//   class <Agg>ListPage    — visit /<plural>, click create, open detail by id
//   class <Agg>NewPage     — fill form (typed), submit
//   class <Agg>DetailPage  — read each field, run each public operation
//
// The classes use the same Zod-derived types as the api/<agg>.ts hooks,
// so the test layer is end-to-end type-safe — `await detail.field("status")`
// returns `OrderResponse["status"]`.
// ---------------------------------------------------------------------------

/** Where an aggregate's generated-by-name pages stand. */
export interface PageObjectRoutes {
  readonly list?: string;
  readonly new?: string;
  /** A route with one slot, the record's id. */
  readonly detail?: string;
}

/** The type of what a test hands the page object of form `base`: the text and values
 *  the form holds, which its schema then parses (`<base>FormState`), where the two
 *  differ, else the request. */
export function filledType(
  base: string,
  fields: readonly { readonly type: TypeIR }[],
  scope: AnyTypeScope,
): string {
  return fields.some((f) => formStateDiffers(f.type, scope, true))
    ? `${base}FormState`
    : `${base}Request`;
}

export function buildPageObjectModule(
  agg: FrontendAggregate,
  /** Project-relative root of the generated api modules, as seen
   *  from `e2e/pages/` — react projects keep them at `src/api`,
   *  SvelteKit projects at `src/lib/api`. */
  apiImportRoot = "../../src/api",
  selectStyle: SelectStyle = "combobox",
  /** How `open(id)` reaches the detail page.  `"href"` clicks the row's link
   *  to that page; the default clicks a `-row-<id>-link` test id. */
  rowLink: "test-id" | "href" = "test-id",
  /** `create` also fills the optional fields the test gives.  A frozen target's
   *  page object fills the required ones. */
  fillsOptional = false,
  /** The routes the ui's own List / New / Detail pages declare; a page left out
   *  stands at the generated route. */
  routes: PageObjectRoutes = {},
): string {
  const slug = routeSegmentFor(agg.name);
  const detailRoute = routes.detail ?? `/${slug}/:id`;
  /** The Detail page's path for the id the emitted expression `id` holds. */
  const detailPath = (id: string): string => atRecord(detailRoute, `\${${id}}`);
  const aggCap = upperFirst(agg.name);
  // The New page (and its list "New" button + create() navigation) exists
  // only when the aggregate exposes a REST create surface — the SAME
  // `emitsRestCreate` gate the scaffold uses to drop the `<Agg>New` page and
  // the `Create<Agg>Request` schema.  Without it, emit no NewPage page object
  // and no ListPage.create() (which would dangle on the dropped types/route).
  const restCreate = agg.restCreate;
  const ops = agg.operations;
  const required = agg.createFields.filter((f) => !f.optional);
  const ctx = agg.scope;

  // Collect the candidate api/* type imports, then narrow them once the
  // body is assembled — page-object classes rarely use every Request/Response,
  // and dead `import type {}` lines fail the generated-code Biome gate.
  const module = `${apiImportRoot}/${lowerFirst(agg.name)}`;
  const wire = (type: string): string => refType(tsNamed(module, type));
  const filled = (base: string, fields: readonly { type: TypeIR }[]): string =>
    fillsOptional ? filledType(base, fields, ctx) : `${base}Request`;
  const createType = filled(agg.authoredCreate ?? `Create${agg.name}`, agg.createFields);
  const createInput = agg.authoredCreate
    ? refType(tsNamed(`${apiImportRoot}/routes`, createType))
    : wire(createType);
  const opType = (op: FrontendOperation): string => filled(op.baseName, op.formParams);
  const wireOrder = [createType, ...ops.map(opType), `${agg.name}Response`];

  const lines: string[] = [];

  // ---------------------------------------------------------------------
  // List page
  // ---------------------------------------------------------------------
  lines.push(`export class ${aggCap}ListPage {`);
  lines.push(`  static readonly url = ${JSON.stringify(routes.list ?? `/${slug}`)};`);
  // Explicit field declaration + constructor assignment, not a
  // parameter property — see emit/value-objects.ts's renderValueObject.
  lines.push(`  readonly page: Page;`);
  lines.push(`  constructor(page: Page) {`);
  lines.push(`    this.page = page;`);
  lines.push(`  }`);
  lines.push("");
  lines.push(`  async goto(): Promise<this> {`);
  lines.push(`    await this.page.goto(${aggCap}ListPage.url);`);
  lines.push(`    await this.page.getByTestId("${slug}-list").waitFor();`);
  lines.push(`    return this;`);
  lines.push(`  }`);
  lines.push("");
  if (restCreate) {
    lines.push(`  async create(): Promise<${aggCap}NewPage> {`);
    lines.push(`    await this.page.getByTestId("${slug}-list-create").click();`);
    lines.push(`    return new ${aggCap}NewPage(this.page);`);
    lines.push(`  }`);
    lines.push("");
  }
  lines.push(`  row(id: string): Locator {`);
  lines.push(`    return this.page.getByTestId(\`${slug}-row-\${id}\`);`);
  lines.push(`  }`);
  lines.push("");
  lines.push(`  async open(id: string): Promise<${aggCap}DetailPage> {`);
  lines.push(
    rowLink === "href"
      ? `    await this.row(id).locator(\`a[href$="${detailPath("id")}"]\`).first().click();`
      : `    await this.page.getByTestId(\`${slug}-row-\${id}-link\`).click();`,
  );
  lines.push(`    await this.page.waitForURL(new RegExp(\`${detailPath("id")}$\`));`);
  lines.push(`    return new ${aggCap}DetailPage(this.page, id);`);
  lines.push(`  }`);
  lines.push("");
  lines.push(`  async expectRow(id: string): Promise<void> {`);
  lines.push(`    await expect(this.row(id)).toBeVisible();`);
  lines.push(`  }`);
  lines.push(`}`);
  lines.push("");

  // ---------------------------------------------------------------------
  // New page — only when the aggregate exposes a REST create surface.
  // ---------------------------------------------------------------------
  if (restCreate) {
    lines.push(`export class ${aggCap}NewPage {`);
    lines.push(`  static readonly url = ${JSON.stringify(routes.new ?? `/${slug}/new`)};`);
    // Explicit field declaration + constructor assignment, not a
    // parameter property — see emit/value-objects.ts's renderValueObject.
    lines.push(`  readonly page: Page;`);
    lines.push(`  constructor(page: Page) {`);
    lines.push(`    this.page = page;`);
    lines.push(`  }`);
    lines.push("");
    lines.push(`  async goto(): Promise<this> {`);
    lines.push(`    await this.page.goto(${aggCap}NewPage.url);`);
    lines.push(`    await this.page.getByTestId("${slug}-new").waitFor();`);
    lines.push(`    return this;`);
    lines.push(`  }`);
    lines.push("");
    lines.push(`  async fill(input: Partial<${createInput}>): Promise<this> {`);
    for (const f of required) {
      const testId = `${slug}-new-input-${f.name}`;
      const block = agg.createChoices?.has(f.name)
        ? choiceFill(`input`, f.name, testId)
        : fillBlock(`input`, f.name, f.type, ctx, testId, selectStyle, fillsOptional);
      lines.push(...block.map((l) => `    ${l}`));
    }
    for (const f of fillsOptional ? agg.createFields : []) {
      if (!f.optional) continue;
      const testId = `${slug}-new-input-${f.name}`;
      const block = agg.createChoices?.has(f.name)
        ? choiceFill(`input`, f.name, testId)
        : optionalFill(`input`, f.name, f.type, ctx, testId, selectStyle);
      lines.push(...block.map((l) => `    ${l}`));
    }
    lines.push(`    return this;`);
    lines.push(`  }`);
    lines.push("");
    lines.push(`  async submit(): Promise<${aggCap}DetailPage> {`);
    lines.push(`    await this.page.getByTestId("${slug}-new-submit").click();`);
    lines.push(`    // Wait for the detail page to render rather than matching`);
    lines.push(`    // the URL — \`/${slug}/new\` itself matches a naive regex.`);
    lines.push(`    await this.page.getByTestId("${slug}-detail").waitFor();`);
    lines.push(`    const id = this.page.url().split("/").pop()!;`);
    lines.push(`    return new ${aggCap}DetailPage(this.page, id);`);
    lines.push(`  }`);
    lines.push(`}`);
    lines.push("");
  }

  // ---------------------------------------------------------------------
  // Detail page
  // ---------------------------------------------------------------------
  lines.push(`export class ${aggCap}DetailPage {`);
  // Explicit field declarations + constructor assignments, not
  // parameter properties — see emit/value-objects.ts's renderValueObject.
  lines.push(`  readonly page: Page;`);
  lines.push(`  readonly id: string;`);
  lines.push(`  constructor(page: Page, id: string) {`);
  lines.push(`    this.page = page;`);
  lines.push(`    this.id = id;`);
  lines.push(`  }`);
  lines.push("");
  lines.push(`  async goto(): Promise<this> {`);
  lines.push(`    await this.page.goto(\`${detailPath("this.id")}\`);`);
  lines.push(`    await this.page.getByTestId("${slug}-detail").waitFor();`);
  lines.push(`    return this;`);
  lines.push(`  }`);
  lines.push("");
  // Per-field reader — returns the value element as a Locator so callers
  // assert with web-first matchers (`expect(field(...)).toHaveText(...)`),
  // which retry against the live DOM.
  lines.push(`  /** Locator for a primitive / enum field's value cell. */`);
  lines.push(`  field<K extends keyof ${wire(`${agg.name}Response`)}>(name: K): Locator {`);
  lines.push(`    return this.page.getByTestId(\`${slug}-detail-\${String(name)}\`);`);
  lines.push(`  }`);
  lines.push("");
  // Per-contained-collection locators.
  for (const name of agg.collections) {
    const c = { name };
    lines.push(`  /** Locator for the row of the contained \`${c.name}\` collection. */`);
    lines.push(`  ${c.name}Row(id: string): Locator {`);
    lines.push(`    return this.page.getByTestId(\`${slug}-detail-${c.name}-row-\${id}\`);`);
    lines.push(`  }`);
    lines.push("");
    lines.push(
      `  /** Locator for the rows of the contained \`${c.name}\` table — assert with toHaveCount. */`,
    );
    lines.push(`  ${c.name}Rows(): Locator {`);
    lines.push(`    return this.page.getByTestId("${slug}-detail-${c.name}").locator("tbody tr");`);
    lines.push(`  }`);
    lines.push("");
  }
  // Per-operation method.
  for (const op of ops) {
    if (op.paramCount === 0) {
      lines.push(`  /** ${op.name} (no parameters). */`);
      lines.push(`  async ${lowerFirst(op.name)}(): Promise<this> {`);
      lines.push(`    await this.page.getByTestId("${slug}-op-${op.name}").click();`);
      lines.push(`    await this.page.getByTestId("${slug}-op-${op.name}-submit").click();`);
      lines.push(
        `    await this.page.getByTestId("${slug}-op-${op.name}-form").waitFor({ state: "detached" });`,
      );
      lines.push(`    await this.page.waitForLoadState("networkidle");`);
      lines.push(`    return this;`);
      lines.push(`  }`);
      lines.push("");
    } else {
      lines.push(`  /** ${op.name} — opens the modal, fills the form, submits. */`);
      lines.push(`  async ${lowerFirst(op.name)}(input: ${wire(opType(op))}): Promise<this> {`);
      lines.push(`    await this.page.getByTestId("${slug}-op-${op.name}").click();`);
      lines.push(`    await this.page.getByTestId("${slug}-op-${op.name}-form").waitFor();`);
      // The form leaves the masked merge-patch keys out.
      for (const p of op.formParams) {
        const testId = `${slug}-op-${op.name}-input-${p.name}`;
        const block = op.choices?.has(p.name)
          ? choiceFill("input", p.name, testId)
          : fillBlock("input", p.name, p.type, ctx, testId, selectStyle, fillsOptional);
        lines.push(...block.map((l) => `    ${l}`));
      }
      lines.push(`    await this.page.getByTestId("${slug}-op-${op.name}-submit").click();`);
      lines.push(
        `    await this.page.getByTestId("${slug}-op-${op.name}-form").waitFor({ state: "detached" });`,
      );
      lines.push(`    await this.page.waitForLoadState("networkidle");`);
      lines.push(`    return this;`);
      lines.push(`  }`);
      lines.push("");
    }
  }
  lines.push(`}`);
  lines.push("");

  const body = lines.join("\n");
  const header: string[] = [
    "// Auto-generated.  Do not edit by hand.",
    `import type { Page, Locator } from "@playwright/test";`,
    `import { expect } from "@playwright/test";`,
    tsImportSlot(module, { order: wireOrder }),
    ...(agg.authoredCreate ? [tsImportSlot(`${apiImportRoot}/routes`)] : []),
    "",
  ];
  return finalizeTsModule([...header, body].join("\n"), { oneLineImports: true });
}

// ---------------------------------------------------------------------------
// fillBlock — emit the lines that fill one input from `input.<path>`,
// branching on type so dates, numbers, selects, switches each take the
// right Playwright action.  Exported so the workflow page
// objects drive their own forms with the same per-type interaction
// conventions instead of forking the logic.
// ---------------------------------------------------------------------------

/** How the generated form renders `enum` / `X id` choice fields.
 *  React packs render portal-combobox components (Mantine `<Select>`
 *  et al.) driven by click-to-open-then-click-option; svelte packs
 *  render native `<select>` elements, which Playwright drives via
 *  `selectOption()` — clicking a closed native select's options would
 *  time out. */
export type SelectStyle = "combobox" | "native";

/** A framework-robust text fill.  A design pack may put the field's `data-testid`
 *  on the actual `<input>` (Mantine) or on a wrapper that CONTAINS it (Vuetify's
 *  `v-text-field` forwards attrs to its root `<div>`, so `getByTestId(id).fill()`
 *  hits the div and Playwright errors "Element is not an <input>").  The target
 *  is one locator matching either a fillable descendant or the testid element
 *  when it is itself the input, so `fill` auto-waits until one has rendered —
 *  a `count()` probe does not wait, and before the pack renders its inner
 *  `<input>` it would pick the wrapper.  The SHARED page objects drive any pack
 *  this way; the nightly frontend-fullstack matrix's Vue round-trip is the leg
 *  that exercises the wrapper shape. */
function robustFill(testId: string, valueExpr: string): string[] {
  return [
    `  {`,
    `    const __f = this.page.getByTestId("${testId}");`,
    `    const __input = this.page.locator("input, textarea");`,
    `    await __f.locator(__input).or(__f.and(__input)).first().fill(${valueExpr});`,
    `  }`,
  ];
}

/** Fill an input that takes one word of a fixed list (`wordChoices`):
 *  the reference frontend renders a select, a frozen one a text input. */
function choiceFill(inputVar: string, path: string, testId: string): string[] {
  const accessor = `${inputVar}.${path}`;
  return [
    `if (${accessor} !== undefined) {`,
    `  const __f = this.page.getByTestId("${testId}");`,
    `  if ((await __f.getAttribute("role")) === "combobox") {`,
    `    await __f.click();`,
    `    await this.page.getByRole("option", { name: ${accessor}!, exact: true }).click();`,
    `  } else {`,
    `    await __f.fill(${accessor}!);`,
    `  }`,
    `}`,
  ];
}

/** Fill an optional field of a create form when the test gives it a value.  An
 *  optional value object is behind its presence box.  A file is picked, not
 *  typed, and rows are added, so neither is filled here. */
function optionalFill(
  inputVar: string,
  path: string,
  t: TypeIR,
  ctx: AnyTypeScope,
  testId: string,
  selectStyle: SelectStyle,
): string[] {
  const inner = unwrapOpt(t);
  if (inner.kind === "array" || (inner.kind === "primitive" && inner.name === "File")) return [];
  const [, ...rest] = fillBlock(inputVar, path, t, ctx, testId, selectStyle, true);
  return [
    `if (${inputVar}.${path} != null) {`,
    ...(inner.kind === "valueobject"
      ? [`  await this.page.getByTestId("${testId}-present").check();`]
      : []),
    ...rest,
  ];
}

export function fillBlock(
  inputVar: string,
  path: string,
  t: TypeIR,
  ctx: AnyTypeScope,
  testId: string,
  selectStyle: SelectStyle = "combobox",
  /** The live frontend: an optional flag is a choice of three, a file is picked, not
   *  typed, and a json input holds the text of its value. */
  live = false,
): string[] {
  const inner = unwrapOpt(t);
  const lines: string[] = [];
  const accessor = `${inputVar}.${path}`;
  const item = inner.kind === "array" ? unwrapOpt(inner.element) : inner;
  if (live && item.kind === "primitive" && item.name === "File") return [];

  if (inner.kind === "valueobject") {
    const vo = findValueObjectInScope(ctx, inner.name);
    if (vo) {
      lines.push(`if (${accessor} !== undefined) {`);
      for (const vf of vo.fields) {
        const sub = fillBlock(
          `${accessor}!`,
          vf.name,
          vf.type,
          ctx,
          `${testId}-${vf.name}`,
          selectStyle,
          live,
        );
        for (const l of sub) lines.push(`  ${l}`);
      }
      lines.push(`}`);
      return lines;
    }
  }

  const variants = live ? unionVariantsOf(inner, ctx) : undefined;
  if (variants) {
    lines.push(
      `if (${accessor}) {`,
      `  await this.page.getByTestId("${testId}-type").click();`,
      `  await this.page.getByTestId(\`${testId}-type-option-\${${accessor}.type}\`).click();`,
    );
    for (const v of variants) {
      const fields = variantFields(v, ctx).flatMap((vf) =>
        fillBlock(accessor, vf.name, vf.type, ctx, `${testId}-${vf.name}`, selectStyle, live),
      );
      if (fields.length === 0) continue;
      lines.push(`  if (${accessor}.type === ${JSON.stringify(variantTag(v))}) {`);
      for (const l of fields) lines.push(`    ${l}`);
      lines.push("  }");
    }
    lines.push("}");
    return lines;
  }

  lines.push(`if (${accessor} !== undefined) {`);
  if (inner.kind === "primitive") {
    if (live && inner.name === "bool" && t !== inner) {
      lines.push(`  await this.page.getByTestId("${testId}").click();`);
      lines.push(
        `  await this.page.getByTestId(\`${testId}-option-\${${accessor} ?? "none"}\`).click();`,
      );
    } else if (inner.name === "bool") {
      lines.push(`  const __cur = await this.page.getByTestId("${testId}").isChecked();`);
      lines.push(`  if (__cur !== ${accessor}) {`);
      lines.push(`    await this.page.getByTestId("${testId}").click();`);
      lines.push(`  }`);
    } else if (live && inner.name === "json") {
      lines.push(...robustFill(testId, `JSON.stringify(${accessor})`));
    } else if (inner.name === "datetime") {
      // The form renders a plain `<input type="datetime-local">` with no
      // `step`, so the control is minute-precision: the browser rejects a
      // value carrying seconds (`YYYY-MM-DDTHH:mm:ss`) as "Malformed
      // value".  Tests pass an ISO string (often with `Z`); slice to 16
      // chars (`YYYY-MM-DDTHH:mm`) — dropping seconds and the timezone
      // marker — so the fill matches the input's accepted format.  The
      // backend treats the unmarked value as UTC and accepts
      // minute-precision datetimes, so the round-trip stays correct as
      // long as the test source uses `Z` consistently.
      lines.push(...robustFill(testId, `${accessor}!.slice(0, 16)`));
    } else if (inner.name === "date") {
      // `<input type="date">` accepts exactly `YYYY-MM-DD` — the wire form.
      lines.push(...robustFill(testId, `${accessor}!.slice(0, 10)`));
    } else if (inner.name === "int" || inner.name === "long" || inner.name === "decimal") {
      lines.push(...robustFill(testId, `String(${accessor})`));
    } else if (inner.name === "money") {
      // Money form fields render as text inputs; the test passes a
      // Decimal instance (or string) and we fill its .toString()
      // value so the precise wire-shape is what hits the form.
      lines.push(...robustFill(testId, `String(${accessor})`));
    } else {
      lines.push(...robustFill(testId, `${accessor}!`));
    }
  } else if (inner.kind === "id") {
    if (selectStyle === "native") {
      // Native `<select>` populated by `use<X>List()` — option values
      // carry the id.  `selectOption` auto-waits for the matching
      // option to mount, covering the async options load.
      lines.push(`  await this.page.getByTestId("${testId}").selectOption(${accessor}!);`);
      lines.push(`}`);
      return lines;
    }
    // `X id` renders as a Mantine `<Select>` populated by
    // `use<X>List()`.  Each option carries a `data-testid` of the form
    // `<input-tid>-option-<id>`, set by the form's `renderOption`.
    // Click the input to open the listbox, wait for the options to
    // mount, then click the option whose testid matches the id we
    // were given.
    lines.push(`  {`);
    lines.push(`    await this.page.getByTestId("${testId}").click();`);
    lines.push(`    const __opt = this.page.getByTestId(\`${testId}-option-\${${accessor}!}\`);`);
    lines.push(`    await __opt.waitFor({ state: "visible" });`);
    lines.push(`    await __opt.click();`);
    lines.push(`  }`);
  } else if (inner.kind === "enum") {
    if (selectStyle === "native") {
      // Native `<select>` — option values are the enum values.
      lines.push(`  await this.page.getByTestId("${testId}").selectOption(${accessor}!);`);
      lines.push(`}`);
      return lines;
    }
    // Mantine <Select> opens a portal-mounted listbox on click.  Open
    // it, wait for the listbox role to attach, then click the option
    // by its accessible name (exact match, so "Draft" doesn't match
    // "DraftReview" if values ever share prefixes).
    lines.push(`  {`);
    lines.push(`    const __sel = this.page.getByTestId("${testId}");`);
    lines.push(`    await __sel.click();`);
    lines.push(
      `    const __listbox = this.page.locator('[role="listbox"]').filter({ has: this.page.getByRole("option", { name: ${accessor}!, exact: true }) });`,
    );
    lines.push(`    await __listbox.waitFor({ state: "visible" });`);
    lines.push(
      `    await __listbox.getByRole("option", { name: ${accessor}!, exact: true }).click();`,
    );
    lines.push(`  }`);
  } else {
    lines.push(`  await this.page.getByTestId("${testId}").fill(String(${accessor}));`);
  }
  lines.push(`}`);
  return lines;
}
