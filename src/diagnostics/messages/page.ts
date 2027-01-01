// The `page` family of the diagnostic-message catalog: page bodies and their primitives: actions, forms, modals, toasts, tables, charts and design packs.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { snake } from "../../util/naming.js";
import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "page",
  "pages",
  "modal",
  "toast",
  "datagrid",
  "chart",
  "dropdown",
  "table",
  "file",
  "design",
  "theme",
  "op",
  "destroy",
  "model",
] as const;

export const messages = {
  // --- src/macros/page-macros.ts --------------------------------------------
  "loom.page-macro-name-taken": (p: { name: string }) =>
    `'${p.name}' is the name of a macro inside a page body, so a page would never reach this declaration. Rename it.`,
  "loom.page-macro-place": (p: { macro: unknown; elements: unknown }) =>
    `\`${p.macro}(…)\` writes entries of ${p.elements}, so it stands directly among them. Move it there.`,
  "loom.page-macro-place#no-ui":
    "`actions(…)` calls the apis of a ui, and this component is in none. Declare the component inside the ui that uses it.",
  "loom.page-macro-place#menu-no-ui":
    "`menu()` links the pages of a ui, and this component is in none. Declare the component inside the ui whose menu it shows.",
  "loom.page-macro-argument": (p: { macro: unknown; takes: unknown; name: unknown }) =>
    `\`${p.macro}(…)\` has no argument \`${p.name}:\`. It takes ${p.takes}.`,
  "loom.page-macro-argument#unnamed": (p: { macro: unknown; takes: unknown }) =>
    `\`${p.macro}(…)\` takes its arguments by name: ${p.takes}.`,
  "loom.page-macro-argument#twice": (p: { macro: unknown; name: unknown }) =>
    `\`${p.macro}(…)\` has \`${p.name}:\` twice.`,
  "loom.page-macro-argument#no-of": (p: { macro: unknown }) =>
    `\`${p.macro}(…)\` needs \`of:\`, the aggregate or entity part whose fields it shows: \`of: Order\`.`,
  "loom.page-macro-argument#stats-no-of":
    "`stats(…)` needs `of:`, the projection whose figures it shows: `stats(of: OrderTotals, from: totals)`.",
  "loom.page-macro-argument#no-from": (p: { macro: unknown }) =>
    `\`${p.macro}(…)\` needs \`from:\`, the record it reads: \`${p.macro}(of: Order, from: data)\`.`,
  "loom.page-macro-argument#from-unknown": (p: {
    macro: unknown;
    argument: string;
    name: unknown;
  }) => `\`${p.macro}(${p.argument}: ${p.name})\`: nothing here is called '${p.name}'.`,
  /** `type` is absent where the expression names nothing. */
  "loom.page-macro-argument#from-no-record": (p: {
    macro: unknown;
    from: string;
    type: string | undefined;
    of: unknown;
  }) =>
    `\`${p.macro}(from: ${p.from})\`: '${p.from}' ${p.type ? `is of type '${p.type}'` : "names nothing here"}, and \`from:\` takes the '${p.of}' the page shows, such as the \`data\` of a \`QueryView\`.`,
  "loom.page-macro-argument#actions-needs": (p: { name: string }) =>
    `\`actions(…)\` needs \`${p.name}:\`: \`actions(of: Order, via: [SalesApi], id: id, from: data)\`.`,
  "loom.page-macro-argument#id-of-record": (p: { id: string; from: string; own: string }) =>
    `\`actions(id: ${p.id}, from: ${p.from})\`: '${p.from}' is given here, so nothing says that '${p.id}' is its id, and its forms would open empty. Write \`id: ${p.own}\`.`,
  "loom.page-macro-argument#via": `\`via:\` of \`actions(…)\` is a list of apis: \`via: [SalesApi]\`.`,
  "loom.page-macro-argument#via-unknown": (p: { name: string; suggestion: string | undefined }) =>
    `\`actions(via: [${p.name}])\`: there is no api '${p.name}'.${didYouMean(p.suggestion)}`,
  "loom.page-macro-argument#except-actions": `\`except:\` of \`actions(…)\` is a list of operations, commands and \`destroy\`: \`except: [archive, destroy]\`.`,
  "loom.page-macro-argument#except-menu": `\`except:\` of \`menu(…)\` is a list of pages: \`except: [Orders.List, About]\`.`,
  "loom.page-macro-argument#except": (p: { macro: string }) =>
    `\`except:\` of \`${p.macro}(…)\` is a list of field names: \`except: [notes, source]\`.`,
  "loom.page-macro-of-unknown": (p: { macro: unknown; name: unknown }) =>
    `\`${p.macro}(of: ${p.name})\`: there is no aggregate or entity part '${p.name}'.`,
  "loom.page-macro-of-unknown#columns": (p: { name: string }) =>
    `\`columns(of: ${p.name})\`: there is no aggregate, workflow or entity part '${p.name}'.`,
  "loom.page-macro-of-unknown#stats": (p: { name: string }) =>
    `\`stats(of: ${p.name})\`: there is no projection '${p.name}'.`,
  "loom.page-macro-of-unknown#no-instances": (p: { name: string }) =>
    `\`columns(of: ${p.name})\` shows the instances of a workflow, and '${p.name}' keeps none: it needs exactly one state field that is an id, such as \`order: Order id\`.`,
  "loom.page-macro-of-unknown#no-name": (p: { macro: unknown }) =>
    `\`of:\` of \`${p.macro}(…)\` names an aggregate or an entity part: \`of: Order\`.`,
  "loom.page-macro-of-unknown#cards-of-part": (p: { name: string }) =>
    `\`cards\` shows the parts and lists of an aggregate, and '${p.name}' is an entity part. ` +
    `\`fields(of: ${p.name}, from: …)\` shows all of a part.`,
  "loom.page-macro-of-unknown#actions-of-part": (p: { name: string }) =>
    `\`actions\` offers what an api does with an aggregate, and '${p.name}' is an entity part. Name the aggregate that holds it.`,
  "loom.page-macro-no-list": (p: { of: string; name: string; path: string }) =>
    `\`actions(of: ${p.of})\` leaves for the list of ${p.of} after '${p.name}', and this ui has no page at \`${p.path}\`. ` +
    `Write one, or leave the action out: \`except: [${p.name}]\`.`,
  "loom.page-macro-except#unknown-action": (p: {
    of: string;
    name: string;
    suggestion: string | undefined;
  }) =>
    `\`actions(of: ${p.of})\`: '${p.of}' has no operation, command or delete '${p.name}'.${didYouMean(p.suggestion)}`,
  "loom.page-macro-except#never-offered": (p: { of: string; name: string; word: string }) =>
    `\`actions(of: ${p.of})\` never offers '${p.name}', which is ${p.word}. Delete it from \`except:\`.`,
  "loom.page-macro-except#no-action": (p: { of: string; name: string }) =>
    `\`actions(of: ${p.of})\` does not offer '${p.name}' anyway, so leaving it out changes nothing. Delete it from \`except:\`.`,
  "loom.page-macro-except#unknown-page": (p: { name: string; suggestion: string | undefined }) =>
    `\`menu(except: [${p.name}])\`: this ui has no page '${p.name}'.${didYouMean(p.suggestion)}`,
  "loom.page-macro-except#no-link": (p: { name: string }) =>
    `\`menu()\` does not link '${p.name}' anyway: it leaves out the landing page, a page that takes parameters or has no route of its own, the New and Detail pages of an aggregate, and a page whose name something else in the ui has. Delete it from \`except:\`.`,
  "loom.page-macro-except#unknown": (p: {
    macro: string;
    of: string;
    name: string;
    suggestion: string | undefined;
  }) =>
    `\`${p.macro}(of: ${p.of})\`: '${p.of}' has no field '${p.name}'.${didYouMean(p.suggestion)}`,
  "loom.page-macro-except#hidden": (p: { macro: string; of: string; name: string }) =>
    `\`${p.macro}(of: ${p.of})\` never shows '${p.name}': the api does not send it. Delete it from \`except:\`.`,
  "loom.page-macro-except#no-effect": (p: { macro: string; of: string; name: string }) =>
    `\`${p.macro}(of: ${p.of})\` does not show '${p.name}' anyway, so leaving it out changes nothing. Delete it from \`except:\`.`,
  "loom.pages-no-new-page": (p: { aggregate: string; path: string; reason: string }) =>
    `'${p.aggregate}' gets no New page and no create button: \`POST ${p.path}\` ${p.reason}, so no form can send it.  ` +
    `A form sends a command whose fields ride the path, the query string or a JSON body, and which answers JSON or nothing.`,
  "loom.page-primitive-arg-invalid#then": (p: { form: string }) =>
    `the \`then:\` of \`${p.form}\` is one effect that runs after the write: ` +
    `\`navigate(<Page>)\`, \`toast(<text>)\`, or the name of an action of the page.`,
  "loom.page-metadata-misplaced": (p: {
    ui: unknown;
    page: unknown;
    keys: unknown;
    landing: unknown;
  }) =>
    `ui '${p.ui}': ${p.page} sets ${p.keys}, but the app has one 'index.html', and it takes them from the landing page (${p.landing}). Write them there, or remove them.`,
  // src/ir/validate/checks/ui-unresolved-ref-checks.ts
  "loom.page-navigate-unknown": (p: { name: unknown; path: unknown; suggestion?: unknown }) =>
    `\`navigate(${p.name})\` names no page of this ui, and no page is served at \`${p.path}\`.` +
    `${didYouMean(p.suggestion)} Name a page, or write the path as a string.`,
  "loom.page-unlinked": (p: { page: unknown; route: unknown }) =>
    `Page '${p.page}' (${p.route}) is unlinked: no menu entry or link points to it. ` +
    'It still builds; link it from the frame\'s `nav:` (`NavLink { Page() }`, for a page without parameters) or from a page (`Anchor { "Open", to: Page(…) }`), or reach it by URL on purpose.',
  // ----------------------------------------------------------------------
  // src/language/validators/builder-call.ts — `Dropdown`'s shape
  // ----------------------------------------------------------------------
  "loom.dropdown-arg-missing#trigger":
    `'Dropdown' needs 'trigger:' — the markup the menu button shows ` +
    `(e.g. 'trigger: Avatar { decorative: true }').`,
  "loom.dropdown-arg-missing#label":
    `'Dropdown' needs 'label:' — the menu's accessible name, announced when it opens ` +
    `(e.g. 'label: "Account"').`,
  "loom.dropdown-no-items":
    `'Dropdown' has no items. List the menu's items as its children ` +
    `('NavLink', 'Anchor', 'Action', or one 'For').`,
  "loom.dropdown-empty-needs-for":
    `'Dropdown' 'empty:' shows when the menu has no items, which happens only when its ` +
    `items are one 'For' over an empty collection. Make the items a single 'For', ` +
    `or drop 'empty:'.`,

  // ----------------------------------------------------------------------
  // src/language/validators/builder-call.ts
  // ----------------------------------------------------------------------
  "loom.file-upload-not-file-field": (p: { name: unknown; t: unknown }) =>
    `'FileUpload' must bind a 'File'-typed state field, but '${p.name}' is ${p.t}. ` +
    `Declare 'state { ${p.name}: File }' (a FileRef the upload writes back).`,

  // ----------------------------------------------------------------------
  // src/language/validators/deployable.ts
  // ----------------------------------------------------------------------
  "loom.design-pack-ignored": (p: { design: unknown; name: unknown }) =>
    `Design '${p.design}' on Flutter deployable '${p.name}' has no effect: ` +
    `Flutter renders Material 3 widgets and takes no design pack. Remove the 'design:' line.`,
  // The theme is QUOTED: a bare `design: light` is a parse error.
  "loom.design-theme-unknown": (p: {
    design: unknown;
    name: unknown;
    example: unknown;
    themes: unknown;
  }) =>
    `Design '${p.design}' on Feliz deployable '${p.name}' is not a daisyUI theme. ` +
    `Feliz's 'design:' selects a daisyUI theme, written as a QUOTED string ` +
    `(\`design: "${p.example}"\`) — a bare theme name does not parse, ` +
    `because the unquoted form is reserved for the component-library pack ` +
    `families. Use one of: ${p.themes}.`,
  "loom.design-pack-custom-unchecked": (p: {
    design: unknown;
    name: unknown;
    framework: unknown;
    expectedFormat: unknown;
  }) =>
    `Custom design pack '${p.design}' on deployable '${p.name}' — the language validator cannot read it, so its format (framework '${p.framework}' needs '${p.expectedFormat}') and contents are checked only when the CLI loads the pack (\`ddd parse\` / \`ddd generate\`).`,
  "loom.design-pack-invalid": (p: { design: unknown; name: unknown; defects: unknown }) =>
    `Custom design pack '${p.design}' on deployable '${p.name}' cannot be rendered: ${p.defects}. ` +
    `See docs/design-packs.md for the pack.json manifest and the required templates.`,
  "loom.design-pack-invalid#load": (p: { pack: unknown; defects: unknown }) =>
    `Design pack '${p.pack}' cannot be rendered: ${p.defects}. ` +
    `See docs/design-packs.md for the pack.json manifest and the required templates.`,
  "loom.design-required": (p: {
    name: unknown;
    framework: unknown;
    kind: unknown;
    menu: unknown;
  }) =>
    `Deployable '${p.name}' renders a ui but declares no 'design:'. ` +
    `Name one — no default is chosen for you. Valid ${p.kind} for ${p.framework}: ${p.menu}. ` +
    `Example: \`deployable ${p.name} { …  design: <name> }\`.`,
  "loom.design-pack-unknown": (p: {
    design: unknown;
    name: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `Design pack '${p.design}' on deployable '${p.name}' is not a built-in pack.` +
    didYouMean(p.suggestion) +
    ` Built-in packs: ${p.known}. A custom pack is a quoted path to a directory with a pack.json (\`design: "./design/my-pack"\`).`,
  "loom.design-pack-version-unknown": (p: {
    design: unknown;
    name: unknown;
    version: unknown;
    family: unknown;
    available: unknown;
  }) =>
    `Design pack '${p.design}' on deployable '${p.name}' — no version '${p.version}' of pack family '${p.family}'. Available: ${p.available}.`,
  "loom.design-pack-format-mismatch": (p: {
    design: unknown;
    actualFormat: unknown;
    framework: unknown;
    expectedFormat: unknown;
    menu: unknown;
  }) =>
    `Design pack '${p.design}' is a ${p.actualFormat} pack but framework '${p.framework}' renders ${p.expectedFormat}. Use one of: ${p.menu}.`,

  // ----------------------------------------------------------------------
  // src/language/validators/model-text.ts
  // ----------------------------------------------------------------------
  "loom.model-text-unresolved": (p: { call: unknown; path: unknown }) =>
    `'${p.call}(${p.path})' does not name a model element. ` +
    "Write `[Context.]Type[.member]`, where Type is an aggregate, entity part, value object, enum, workflow or declared error, " +
    "and member is one of its fields, operations, inputs or enum values.",
  "loom.model-text-unresolved#ambiguous": (p: { call: unknown; path: unknown }) =>
    `'${p.call}(${p.path})' is ambiguous: the type is declared in more than one context. ` +
    "Qualify it with the context name, e.g. `label(Sales.Customer)`.",
  "loom.model-text-implicit-ambiguous": (p: { type: unknown; ctxName: unknown; owners: unknown }) =>
    `Context '${p.ctxName}' uses '${p.type}' without declaring it, and ${p.owners} each declare one, ` +
    "so the label of its form fields, options and buttons has no single owner. " +
    "Declare the type in this context, or move it to the top level of the file, outside the 'system' block, to share one.",
  "loom.model-text-plural-member": (p: { path: unknown }) =>
    `'plural(${p.path})' has no plural form: only an aggregate, entity part, value object or workflow has one. ` +
    "Use `label(…)` for a field, operation, enum value or error.",
  "loom.model-text-outside-ui": (p: { call: unknown }) =>
    `'${p.call}(…)' returns translated text for a user to read, so it is allowed only in a page or component body. ` +
    "Domain code, filters and criteria work with values, not display text.",
  "loom.model-text-in-template": (p: { call: unknown }) =>
    `'${p.call}(…)' cannot be spliced into a template or a '+' concatenation: a placeholder carries data, never words, ` +
    "because a translated noun cannot be dropped into a fixed sentence frame. " +
    'Write the whole sentence as one literal instead (e.g. "Delete this task?").',

  // ----------------------------------------------------------------------
  // src/language/validators/structural.ts
  // ----------------------------------------------------------------------
  // The `theme { … }` block: an unknown key, a repeated key, and the three
  // per-value menus (hex colour / radius / colorScheme).  Each menu is DERIVED
  // from the same set the check tests against, never re-typed here.
  "loom.theme-property-unknown": (p: { name: unknown; known: unknown }) =>
    `unknown theme property '${p.name}'. Known properties: ${p.known}.`,
  "loom.theme-property-duplicate": (p: { name: unknown }) =>
    `theme property '${p.name}' declared more than once.`,
  "loom.theme-color-invalid": (p: { name: unknown; value: unknown }) =>
    `theme '${p.name}' must be a CSS hex color (#RGB, #RRGGBB, or #RRGGBBAA); got '${p.value}'.`,
  "loom.theme-font-unbundleable": (p: { token: unknown; family: unknown; deployables: unknown }) =>
    `theme '${p.token}' names the font '${p.family}', which the generator cannot bundle for ${p.deployables}: it is not a Fontsource family.  Name a Fontsource family first, or start the stack with a generic family (system-ui, sans-serif, monospace, …) to use the platform's own font.`,
  "loom.theme-token-unsupported": (p: { name: unknown; design: unknown; tokens: unknown }) =>
    `deployable '${p.name}': its design '${p.design}' does not honour the theme token(s) ${p.tokens}, so they would not reach the generated app.  Remove them from theme {}, or choose a design that honours them.`,
  "loom.theme-radius-invalid": (p: { known: unknown; value: unknown }) =>
    `theme 'radius' must be one of ${p.known}; got '${p.value}'.`,
  "loom.theme-color-scheme-invalid": (p: { known: unknown; value: unknown }) =>
    `theme 'colorScheme' must be one of ${p.known}; got '${p.value}'.`,
  "loom.page-property-duplicate": (p: { name: unknown; prop: unknown }) =>
    `Page '${p.name}' declares more than one '${p.prop}' property; keep just the first.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-hoisting collisions.
  // ----------------------------------------------------------------------
  "loom.page-form-locals-unsupported": (p: {
    what: unknown;
    dName: unknown;
    fw: unknown;
    labels: unknown;
    hint: unknown;
  }) =>
    `${p.what} declares two forms that would emit the SAME page-local bindings on ` +
    `deployable '${p.dName}' (frontend '${p.fw}'): ${p.labels}. Every JS frontend splices a ` +
    `form's mutation hook and form handle in as page-scope consts ('const create = …', ` +
    `'const { register, handleSubmit, … } = useForm(…)'), and those names come from the design ` +
    `pack's form templates, so a second form redeclares them. ${p.hint} Split the forms across ` +
    `two pages, or move one into its own 'component'. (Angular emits this shape correctly — its ` +
    `locals are aggregate-scoped and a second same-aggregate form takes an ordinal suffix — so ` +
    `the fix here is that same per-form ordinal, threaded through the ~68 pack templates that ` +
    `hardcode 'create'/'register'/'handleSubmit'.)`,
  "loom.file-field-needs-object-storage": (p: {
    name: unknown;
    ctxName: unknown;
    aggName: unknown;
    fileField: unknown;
  }) =>
    `Deployable '${p.name}' hosts aggregate '${p.ctxName}.${p.aggName}' ` +
    `which has a \`File\` field ('${p.fileField}'), but binds no object-store ` +
    `dataSource.  A \`File\` stores its bytes in an object store — declare a ` +
    `\`storage <s> { type: localDisk }\` (or \`s3\`), a ` +
    // `resource` is the declaration; `resources:` is the deployable's clause.
    `\`resource <ds> { for: ${p.ctxName}, kind: objectStore, use: <s> }\`, and ` +
    `add '<ds>' to '${p.name}'\`s 'resources:' list.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/ui-gate-checks.ts
  // ----------------------------------------------------------------------
  "loom.page-gate-not-client-evaluable": (p: {
    uiName: unknown;
    pageName: unknown;
    offending: unknown;
    why: unknown;
    origin: unknown;
  }) =>
    `page '${p.pageName}' on ui '${p.uiName}': a page \`requires\` gate is re-evaluated ` +
    `IN THE BROWSER against the verified session claims (it is what renders \`<Forbidden/>\` ` +
    `instead of the body), so it may only touch \`currentUser\`, enum members, constants, ` +
    `\`.contains(…)\`, comparison / boolean operators and a ternary — \`${p.offending}\` is ` +
    `outside that set.${p.origin} ${p.why}.  Every frontend refuses to emit a gate it cannot ` +
    `evaluate rather than degrade it to "always allowed", so this stops generation for all six.`,

  // --------------------------------------------------------------------
  // The give-up codes: a construct the body walker does not render, named in the
  // `unrendered: [<code>] …` comment (`src/generator/_walker/give-up.ts`).
  // --------------------------------------------------------------------
  "loom.page-primitive-arg-missing": (p: { name: unknown; arg: unknown }) =>
    `\`${p.name}\` was written without ${p.arg}, and every frontend reads that ` +
    `argument to decide what to render — so the body walker cannot emit the primitive at ` +
    `all and leaves a \`unrendered:\` comment in its place.  The page still compiles; ` +
    `the region is simply empty on React, Vue, Svelte, Angular, Feliz, Flutter and Phoenix ` +
    `alike.  Supply the argument.`,
  "loom.page-primitive-arg-missing#needs": (p: { name: unknown; arg: unknown }) =>
    `\`${p.name}\` needs ${p.arg}.`,
  "loom.page-primitive-arg-invalid": (p: { name: unknown; expected: unknown }) =>
    `\`${p.name}\` has an argument the body walker cannot read: it expects ${p.expected}.  ` +
    `Any other shape is unreadable by every frontend emitter, so the primitive is replaced ` +
    `by a \`unrendered:\` comment and the region comes out empty on every target.`,
  "loom.page-primitive-arg-invalid#icon-name": (p: { icon: unknown }) =>
    `There is no icon \`${p.icon}\`. Pass your own with \`svg:\`.`,
  "loom.page-primitive-arg-invalid#single-list":
    "`single: true` shows one record, and this read answers a list. Read one record by id.",
  "loom.page-element-parentheses": (p: { braces: unknown }) =>
    `A page element is written with braces: \`${p.braces}\`.`,
  "loom.page-ref-unreachable": (p: { name: unknown; what: unknown }) =>
    `\`${p.name}\` names ${p.what}, so the body walker has no wire contract to generate ` +
    `against and the primitive degrades to a \`unrendered:\` comment on every frontend.  ` +
    `A page binds only aggregates, workflows and PUBLIC operations served by the backend its ` +
    `deployable \`targets:\` (or, for a self-hosting frontend, the contexts it owns).  Add ` +
    `the owning context to that backend deployable, declare the member the primitive needs, ` +
    `or bind something the ui already reaches.`,
  "loom.page-expr-unrenderable": (p: { kind: unknown }) =>
    `a \`${p.kind}\` expression appears in a MARKUP position (a primitive's child slot), ` +
    `and the body walker renders markup children from a closed set of expression kinds — ` +
    `everything else has no child-position lowering on any frontend and degrades to a ` +
    `\`unrendered:\` comment.  Bind the value to a \`derived\` (or page \`state\`) and ` +
    `render that, or wrap it in a text primitive.`,
  "loom.page-primitive-target-gap": (p: { name: unknown; framework: unknown }) =>
    `\`${p.name}\` has no renderer on '${p.framework}' yet, so this frontend emits a ` +
    `\`unrendered:\` comment where the other targets emit the primitive.  Unlike a ` +
    `refusal this is a PORTING gap, not a modelling error: the same \`.ddd\` renders it ` +
    `elsewhere.  Host this ui on a frontend that implements the primitive, or render the ` +
    `same information with one that is portable.`,
  "loom.page-primitive-extra-children": (p: {
    where: unknown;
    name: unknown;
    max: unknown;
    slots: unknown;
  }) =>
    p.max === 0
      ? `\`${p.name}\` renders NO positional arguments — it is configured entirely through its ` +
        `named arguments, so a positional child has no slot in any design pack and is silently ` +
        `DROPPED from the page (while still landing in the message catalog).  Move the content ` +
        `to a sibling inside the enclosing container.`
      : `\`${p.name}\` takes ${p.max} positional arguments (${p.slots}) — it is a fixed ` +
        `SLOT primitive, not a children container like \`Stack\` or \`Card\`, so every design pack ` +
        `renders exactly those ${p.max} and the extra ones are silently DROPPED from the page ` +
        `(while still landing in the message catalog).  Wrap the extra content in a \`Stack { … }\` ` +
        `and pass that as the last slot.` +
        (p.name === "Text"
          ? `  A sentence with inline emphasis is the exception: a \`Text\` whose children are all ` +
            `strings, \`{hole}\` templates and \`Bold\` / \`Italic\` / \`InlineCode\` spans renders as ` +
            `ONE translatable message.`
          : ""),
  "loom.table-filter-unsupported": (p: {
    where: unknown;
    filter: unknown;
    framework: unknown;
    deployable: unknown;
  }) =>
    `\`Table { filter: ${p.filter} }\` binds a client-side search box, and the '${p.framework}' ` +
    `walker has no filter seam — deployable '${p.deployable}' renders the table with the ` +
    `argument silently DROPPED: no search box, no narrowing, and the bound state field left ` +
    `unread.  Remove the \`filter:\` on this frontend, or render the ui through one of the ` +
    `frameworks that supports it (react / vue / svelte / angular / feliz / flutter).`,
  // src/language/validators/builder-call.ts
  "loom.table-paged-read": (p: { read: unknown; rows: unknown }) =>
    `\`${p.read}\` answers one page of rows, and this \`Table\` has no pager, so the rows after ` +
    `the first page cannot be reached.  Write the paged form: declare page state, pass it to the ` +
    `read, add \`paged: true\` to the \`QueryView\`, and give the table ` +
    `\`rows: ${p.rows}.items, page: pageNum, serverPaged: true, totalPages: ${p.rows}.totalPages\`.`,
  "loom.table-key-invalid": (p: { got: unknown }) =>
    `\`key:\` tells one row from another, so it is a lambda that reads a string, a whole number, ` +
    `an enum value or an id off the row (\`key: r => r.code\`); this one is ${p.got}.`,
  "loom.table-paged-read#direct": (p: { read: unknown }) =>
    `\`${p.read}\` answers one page of rows, and this \`Table\` has no pager, so the rows after ` +
    `the first page cannot be reached.  Read it in a \`QueryView\` and page the table there: ` +
    `\`QueryView { of: <the read>, data: rows => Table { rows: rows, … } }\`, whose quick fix ` +
    `writes the pager; or pass the read the page to show (\`page:\`, \`pageSize:\`).`,
  "loom.table-paged-read#filter": (p: { read: unknown }) =>
    `\`${p.read}\` answers one page of rows, so \`filter:\` would search that page only, and the ` +
    `rows after it cannot be reached.  Drop \`filter:\` and page the table (\`serverPaged: true\`), ` +
    `or read a query that takes the search text as a parameter.`,
  "loom.table-filter-server-paged": (p: { where: unknown; filter: unknown }) =>
    `\`Table { filter: ${p.filter} }\` is a CLIENT-side filter, but this table is server-paged ` +
    `(\`serverPaged: true\`): it would search one page, not the result set.  Drop \`filter:\`, or ` +
    `read a query that takes the search text as a parameter.`,
  "loom.modal-controlled-op-form-unsupported": (p: {
    where: unknown;
    framework: unknown;
    deployable: unknown;
  }) =>
    `a \`Modal\` cannot combine the state-controlled shape (\`open: <stateBool>\`) with an ` +
    `\`OperationForm\` child on '${p.framework}' — deployable '${p.deployable}' renders the ` +
    `WHOLE modal, operation form included, as a comment, so the enclosing section comes out ` +
    `empty.  Use the trigger shape (\`Modal { trigger: Button { … }, OperationForm { … } }\`), ` +
    `which drives the dialog itself, or drop the \`OperationForm\` and put plain markup in the ` +
    `controlled modal.`,
  "loom.page-primitive-extra-children#modal-op-form": (_p: { where: unknown }) =>
    `a \`Modal\` with an \`OperationForm\` child renders the TRIGGER button and the operation's generated field set — nothing else.  The other positional children have no slot in any design pack and are silently DROPPED.  Move the extra markup out of the modal.`,
  "loom.page-primitive-unknown-arg": (p: {
    where: unknown;
    name: unknown;
    arg: unknown;
    known: unknown;
    suggestion?: unknown;
  }) =>
    `\`${p.name}\` has no \`${p.arg}:\` argument.${didYouMean(p.suggestion)}  Every emitter reads a ` +
    `primitive's named arguments BY NAME, so an unrecognised one — and whatever content it ` +
    `carries — is silently DROPPED from every frontend (and never reaches the message ` +
    `catalog either, so translators cannot even see it went missing).  On a fixed-slot ` +
    `primitive it also DISPLACES the positional the content was meant to fill ` +
    `(\`Tab { title: "One", … }\` renders as "Tab 1").  ${p.known}`,
  "loom.page-route-invalid": (p: { route: unknown; wanted?: unknown }) =>
    `The page is never reached at \`"${p.route}"\`. ` +
    (p.wanted
      ? `Write \`route: "${p.wanted}"\`.`
      : "A page route starts with `/` and writes a parameter as a whole part, `/:id`."),
  "loom.page-missing-body": (p: { page: unknown }) =>
    `Page '${p.page}' has no 'body:', so there is nothing to show and no page is generated. Write one: \`body: Heading { "${p.page}" }\`.`,
  "loom.page-missing-route": (p: { page: unknown; params: unknown }) =>
    `Page '${p.page}' has no 'route:', so nothing can open it. Write one: \`route: "/${snake(String(p.page))}${p.params}"\`.`,
  "loom.page-route-params#unset": (p: { page: unknown; route: unknown; names: unknown }) =>
    `Page '${p.page}' takes ${p.names}, which its route "${p.route}" never sets. Put each in the route, written \`:name\`, or remove the parameter.`,
  "loom.page-route-params#undeclared": (
    p: Record<"page" | "route" | "names" | "params", unknown>,
  ) =>
    `The route "${p.route}" sets ${p.names}, which page '${p.page}' does not declare. Declare it: \`page ${p.page}(${p.params})\`.`,
  "loom.page-route-params#twice": (p: { route: unknown; name: unknown }) =>
    `The route "${p.route}" sets '${p.name}' twice. Rename one.`,
  "loom.page-primitive-arg-form": (p: { name: unknown; arg: unknown; form: unknown }) =>
    `\`${p.name}\` reads \`${p.arg}:\` as ${p.form}. Any other value is dropped.`,
  "loom.page-primitive-arg-form#icon": (p: { arg: unknown }) =>
    `\`Icon\` reads \`${p.arg}:\` as a string, written out. To let the caller choose the icon, ` +
    `take it as a \`slot\`: \`component Row(icon: slot)\`, \`Row { icon: Icon { name: "check" } }\`.`,
  "loom.page-primitive-unknown-arg-value#bare-word": (p: Record<string, unknown>) =>
    `\`${p.name} { ${p.arg}: ${p.value} }\` is a bare word, which renders as the default. ` +
    `Write it as a string: one of ${p.known}.`,
  "loom.page-primitive-unknown-arg-value": (p: {
    name: unknown;
    arg: unknown;
    value: unknown;
    known: unknown;
    fallback: unknown;
  }) =>
    `\`${p.name}\`'s \`${p.arg}: ${JSON.stringify(p.value)}\` is not one of the values that ` +
    `argument accepts (${p.known}).  This is a CLOSED vocabulary, and an unrecognised value is ` +
    `not dropped — every design pack renders its \`${p.fallback}\` default instead, on every ` +
    `frontend, with nothing to say so.  A primary action written this way ships looking like ` +
    `plain text.  On Phoenix the same value is a COMPILE error, because the pack's function ` +
    `component declares the identical list as an \`attr … values:\` constraint — so the value ` +
    `is wrong on every target; only the JSX packs kept quiet about it.`,
  "loom.page-primitive-unknown-arg#style-not-object": (p: { where: unknown; name: unknown }) =>
    `\`${p.name}\`'s \`style:\` takes an OBJECT LITERAL of CSS declarations ` +
    `(\`style: { padding: "1rem" }\`).  Any other expression is dropped during lowering, so ` +
    `the styling silently never reaches the rendered element on any frontend.`,
  "loom.op-form-needs-route-id#component": (p: { name: string }) =>
    `Component '${p.name}' reads \`id\`, and a component has no route of its own to take it from.  ` +
    `Take the record's id as a parameter: \`component ${p.name}(id: <Aggregate> id)\`.`,
  "loom.op-form-needs-route-id#page": (p: { name: string; route: string }) =>
    `Page '${p.name}' reads \`id\`, and its route "${p.route}" has no \`:id\`.  Give the route one ` +
    `(\`page ${p.name}(id: <Aggregate> id) { route: "/…/:id" … }\`), or name a record the page has ` +
    `read (\`row.id\`).`,
  "loom.page-record-optional": (p: {
    primitive: unknown;
    name: unknown;
    operation: unknown;
    type: unknown;
  }) =>
    `\`${p.primitive} { ${p.name}.${p.operation} }\` needs a record, and '${p.name}: ${p.type}?' may ` +
    `hold none. Put it in a component that takes the record (\`component C(${p.name}: ${p.type})\`) and ` +
    `ask for null where that one is used: \`x != null ? … : …\`, with \`C { ${p.name}: x }\` for the record.`,
  "loom.op-form-needs-route-id": (p: {
    name: unknown;
    route: unknown;
    agg: unknown;
    op: unknown;
  }) =>
    `\`OperationForm { of: ${p.agg}, op: ${p.op} }\` names the operation but no ` +
    `RECORD, so every frontend targets the record identified by the page's route \`:id\` — and ` +
    `this page (route "${p.route}") declares none.  The form still renders, and submitting it ` +
    `posts the operation against an EMPTY id on all six frontends: a request whose path has an ` +
    `empty segment (\`/…//${p.op}\`), which no backend route matches.  Host the form on a ` +
    `detail route (\`route: "/…/:id"\`), or bind an in-scope record and use the instance ` +
    `spelling (\`QueryView { of: …byId(id), single: true, data: row => OperationForm ` +
    `{ row.${p.op} } }\`).`,
  // `DestroyForm { of: … }` whose `of:` names no aggregate with a canonical
  // destroy.  Three arms, one code — the author's mistake is the same in each
  // (`of:` takes the aggregate TYPE), only the evidence differs.
  "loom.destroy-form-of-unresolved#not-a-ref": (p: { shape: unknown }) =>
    `\`DestroyForm\` takes \`of: <Aggregate>\` — the aggregate TYPE, not a record instance, a ` +
    `lambda binding (\`row\`), or a positional argument; it deletes the record the page's ` +
    `\`:id\` route param names, so no record is passed in.  Found ${p.shape}.  Spell it ` +
    `\`DestroyForm { of: <Aggregate> }\` over an aggregate that carries a canonical destroy — ` +
    `one declared \`has crud\`, or one with an explicit \`destroy { }\` member.`,
  "loom.destroy-form-of-unresolved#unresolved": (p: { name: unknown }) =>
    `\`DestroyForm { of: ${p.name} }\` names no declared aggregate.  \`of:\` takes the aggregate ` +
    `TYPE, not a record instance or a lambda binding — a \`QueryView\`/\`Table\` row binding ` +
    `spelled here resolves to nothing the frontends can delete, and every one of them drops ` +
    `the form for a comment.  Name a declared aggregate that carries a canonical destroy — ` +
    `one declared \`has crud\`, or one with an explicit \`destroy { }\` member.`,
  "loom.destroy-form-of-unresolved#no-canonical-destroy": (p: { name: unknown }) =>
    `\`DestroyForm { of: ${p.name} }\` submits the aggregate's CANONICAL destroy, and ` +
    `\`${p.name}\` declares none — so the form has nothing to call.  Two spellings give it ` +
    `one: \`aggregate ${p.name} has crud { … }\`, or an explicit \`destroy { }\` member on ` +
    `\`${p.name}\`.  (\`of:\` names the aggregate TYPE, never a record instance or a lambda ` +
    `binding — the record comes from the page's \`:id\` route param.)`,
  "loom.destroy-form-of-unresolved#internal": (p: { name: unknown; internal: unknown }) =>
    `\`DestroyForm { of: ${p.name} }\` submits the destroy, but '${p.internal}' is an internal operation: ` +
    `workflows, listeners and handlers call it, and no api serves it. Drop the form, or drop \`internal\`.`,
  "loom.datagrid-paged-read": (p: { read: unknown }) =>
    `\`${p.read}\` answers one page of rows and its route takes no \`page\` and \`pageSize\` query ` +
    `parameters, so this page could never load the rest: it would sort, filter, count or list the ` +
    `first page as if it were all.  Let the route take both, or show the rows in a paged \`Table\` ` +
    `(\`serverPaged: true\`, \`totalPages: rows.totalPages\`).`,
  "loom.datagrid-selection-not-state": (p: { where: unknown; where2: unknown; label: unknown }) =>
    `DataGrid 'selection:' must name a \`string[]\` field declared in this ` +
    `${p.where2}'s \`state { }\` block, but ${p.label} ` +
    `isn't one. Declare \`state { selectedIds: string[] }\` and bind \`selection: selectedIds\`.`,
  "loom.datagrid-selection-not-array": (p: { where: unknown; name: unknown; t: unknown }) =>
    `DataGrid 'selection: ${p.name}' needs a \`string[]\` state field — ` +
    `the grid reports the selected rows' ids — but '${p.name}' is declared ` +
    `\`${p.t}\`. Change it to \`${p.name}: string[]\`.`,
  "loom.chart-kind-invalid": (p: { where: unknown; kind: unknown }) =>
    `Chart 'kind:' must be the string literal "line" or "bar"` +
    `${p.kind}. v1 ships exactly those two kinds; ` +
    `anything richer (pie, area, scatter) is an \`extern component\`.`,
  "loom.chart-of-not-grouped": (p: { where: unknown; why: unknown }) => `Chart 'of:' — ${p.why}.`,
  "loom.chart-accessor-not-field#not-a-simple-accessor": (p: {
    where: unknown;
    slot: unknown;
    slot2: unknown;
  }) =>
    `Chart '${p.slot}:' must be a simple accessor lambda naming one row field ` +
    `(\`r => r.<field>\`) — the chart keys its ${p.slot2} ` +
    `on the field NAME, so a computed expression has nothing to key on.`,
  "loom.chart-accessor-not-field#not-a-row-field": (p: {
    where: unknown;
    slot: unknown;
    field: unknown;
    projName: unknown;
    wireShape: unknown;
  }) =>
    `Chart '${p.slot}: r => r.${p.field}' — '${p.field}' is not a declared row field ` +
    `of projection '${p.projName}' (declared: ${p.wireShape}).`,
  "loom.toast-message-unsupported": (p: { where: unknown; kind: unknown; detail: unknown }) =>
    `the \`toast(…)\` message ${p.detail}.  Every realtime renderer implements the ` +
    `same message subset — a literal, the handler's event binding, a member access CHAIN of ` +
    `any depth off that binding, parentheses, and binary operators between those — and THROWS ` +
    `on anything else (\`unsupported expression kind '${p.kind}'\`): ` +
    `src/generator/_frontend/realtime.ts (React/Vue/Svelte/Angular), ` +
    `src/generator/feliz/realtime.ts (Feliz), src/generator/elixir/realtime-liveview.ts ` +
    `(Phoenix LiveView), src/generator/flutter/realtime.ts (Flutter).  So this \`.ddd\` ` +
    `validates and then CRASHES codegen.  Build the message from a literal and ` +
    `\`<bind>.<field>…\` parts (\`toast("Order " + e.order.id + " placed")\`); compute anything ` +
    `richer — a conversion, a method call, a conditional — server-side and carry it on the ` +
    `event.`,
} satisfies Record<string, MessageEntry>;
