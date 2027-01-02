# 16. UI: the walker primitive library

Page bodies are written in a **closed primitive library** — 58 top-level primitives (`Stack`, `Heading`, `Field`, `Table`, `CreateForm`, `QueryView`, `Chart`, `For`, …) plus the two sub-elements `Tab` and `Column`, and the `match` expression. There is no escape hatch to raw markup; every primitive is dispatched by the body walker into the page's active **design pack**, so one `.ddd` body renders as Mantine, shadcn, Vuetify, Angular Material, daisyUI (Feliz), Material 3 (Flutter) or HEEx depending on the hosting frontend. Reach for this chapter to see what each primitive takes, what it emits, and where a target honestly declines.

> **Grammar:** primitives are `BuilderCall`s whose names come from the registry `src/generator/_walker/registry.ts` (`WALKER_PRIMITIVES`), mirrored for the validator by `src/util/walker-primitive-names.ts` (`WALKER_LAYOUT_PRIMITIVES`, `WALKER_SUB_PRIMITIVES`, `WALKER_PRIMITIVE_SLOTS`) and `src/util/walker-primitive-args.ts` (`WALKER_PRIMITIVE_NAMED_ARGS`) / `src/util/walker-primitive-arg-values.ts` (`WALKER_PRIMITIVE_ARG_VALUES`) · **Validators:** `loom.unknown-page-element` · `loom.unresolved-page-ref` · `loom.page-primitive-unknown-arg` · `loom.page-primitive-unknown-arg-value` · `loom.page-primitive-extra-children` · `loom.sub-primitive-misplaced` · `loom.slot-outside-component` · `loom.component-prop-type` · `loom.a11y-missing-alt` · `loom.a11y-icon-only-no-name` · `loom.file-upload-not-file-field` · `loom.frontend-collection-op-unsupported` · `loom.user-visible-concat` · `loom.chart-kind-invalid` · `loom.chart-of-not-grouped` · `loom.chart-accessor-not-field` · `loom.datagrid-selection-not-state` · `loom.datagrid-selection-not-array` · `loom.table-filter-server-paged` · `loom.op-form-needs-route-id` · `loom.destroy-form-of-unresolved` · `loom.create-unknown-field` · `loom.create-server-field` · `loom.create-field-type` · per-target: `loom.target-unsupported#datagrid` · `loom.target-unsupported#chart` · `loom.target-unsupported#money-locale-format` · `loom.table-filter-unsupported` · `loom.modal-controlled-op-form-unsupported` · `loom.flutter-primitive-unsupported` · **Docs:** [`../page-metamodel.md`](../page-metamodel.md) §9, [`../design-packs.md`](../design-packs.md), [`../actions.md`](../actions.md)

Every output block below is **real generated output** from one fixture — the pages shown, rendered on seven targets: `web` deployables whose ui is `react` (Mantine v9, the default pack), `vue` (Vuetify), `svelte` (shadcnSvelte) and `angular` (Angular Material), `feliz`, `flutter`, and a self-hosting `elixir` deployable (Phoenix LiveView, `coreComponents`). The `frontend` tab group carries the four static-bundle frontends; Feliz, Flutter and HEEx output follows as plain blocks where it diverges. A second `web` deployable (React ui) pinned `design: shadcn` drives the `pack` tabs.

## The dispatch model

A page `body:` is one primitive call whose children are nested primitive calls. The shared walker (`walkBody`, `src/generator/_walker/walker-core.ts`) recurses the body `ExprIR`; for each `call` it looks the name up in `WALKER_PRIMITIVES` and invokes the renderer through the active `WalkerTarget`. All **seven** targets ride that one core — `react`, `vue`, `svelte`, `angular` (`src/generator/<fw>/walker/*-target.ts`), `feliz` (`feliz-target.ts`, emits F#), `flutter` (`flutter-target.ts`, emits Dart) and Phoenix LiveView (`src/generator/elixir/heex-target.ts`, emits HEEx). LiveView's differences are seams, not a second walker: its expressions render as Elixir (`@x` in a template, `socket.assigns.x` in a handler), its handlers hoist to `handle_event/3` clauses, and the primitives that bind a changeset or load an assign (the forms, `Table`, `FileUpload`, `Modal`, `Chart`, `IdLink`, …) render whole through the target's overrides.

A primitive may use the app's own infrastructure routes (`FileUpload` uploads through the files route). A call you write in a page on React with the shadcn pack resolves only against declared api operations (`loom.api-call-unknown-operation`).

- **Layout / display / formatter / input** primitives render the same *tree* everywhere; only the host markup and pack vocabulary differ.
- **`match`, `For`, `QueryView`** are control flow, and here the frameworks genuinely diverge — React renders markup-valued expressions (`cond ? <A/> : <B/>`, `.map`), Vue/Svelte/Angular/HEEx emit block control flow (`<template v-if>`, `{#if}`, `@if`, `<%= cond do %>`), Flutter a Dart `switch` / spread.

Every registry entry also declares its **a11y contract** (`role`, `needsName`, `needsAlt`, `landmark`, …) — that is what emits the `role="toolbar"`, `aria-label`, `role="img"` and `aria-hidden` attributes you will see below, and what the `loom.a11y-*` gates read.

## The inventory

Positional **slots** are what a primitive renders positionally (`WALKER_PRIMITIVE_SLOTS`); a *container* renders every positional as a child. **Named args** are the only ones any emitter reads (`WALKER_PRIMITIVE_NAMED_ARGS`); `testid:` and `style: { … }` (an object literal of CSS declarations) are accepted by every primitive.

| Group | Primitive | Positional slots | Named args | Notes |
|---|---|---|---|---|
| Layout | `Stack`, `Group`, `Empty`, `Tabs`, `Breadcrumbs`, `KeyValueRow` | container (`Empty`: 1 — message; `KeyValueRow`: 2 — label, value) | — | `Tabs` owns `Tab { <label>, …children }` |
| Layout | `Grid` | container | `cols` | on React with `shadcn`: without `cols` one column on a phone, two on a tablet, three on a desktop; the items of a `For` are cells of the grid. A `cols: n` holds on a phone too; `cols: [n]` goes down to one column there, and `cols: [3, 2, 1]` names desktop, tablet and phone |
| Layout | `Container` | container | `size` | |
| Layout | `Card` | container | `variant`, `shadow` | |
| Layout | `Paper` | container | `padding` | |
| Layout | `Toolbar` | container | `label` | `role="toolbar"` + accessible name; on React with `shadcn` it wraps, and one of controls alone keeps them together instead of spreading them |
| Layout | `Section` | container | `id` | `<section id>` — anchor target, `region` landmark |
| Layout | `Sticky` | container | `top` | `position: sticky` wrapper |
| Layout | `Divider` | 0 | `label` | `role="separator"` |
| Layout | `Dropdown` | container — the menu items | `trigger`, `label`, `empty` | menu button: `trigger:` and `label:` required; see below |
| Inputs | `Field`, `NumberField`, `PasswordField`, `MultilineField`, `Toggle` | 1 — label | `bind`, `error` | controlled against a `state` field |
| Inputs | `SelectField` | 1 — label | `bind`, `options`, `multiple`, `error` | `options:` is a string-array expression; without it, and for several values, see [`FilterBar`](#filterbar--the-filters-of-a-list) |
| Inputs | `DateField` | 1 — label | `bind`, `error` | a `date` state field; React with `shadcn` only |
| Inputs | `DateRangeField` | 1 — label | `from`, `to`, `before` | two days; React with `shadcn` only |
| Inputs | `FilterBar` | container — the controls | `page` | `role="search"`; React with `shadcn` only |
| Inputs | `FileUpload` | 1 — label | `bind`, `error` | `bind:` must be a `File` state field |
| Display | `Heading` | 1 — text | `level`, `size`, `weight`, `gradient` | |
| Display | `Text`, `Bold`, `Italic`, `InlineCode` | 1 — text | — | |
| Display | `Badge` | 1 — label | — | |
| Display | `Anchor` | 1 — label | `to` | an **in-app route**, wired through the router link |
| Display | `Image` | 1 — src | `src`, `alt`, `decorative` | `alt:` or `decorative: true` required |
| Display | `Avatar` | 0 | `src`, `alt`, `decorative` | |
| Display | `Icon` | 0 | `name`, `svg`, `size`, `label`, `decorative` | builtin name (`src/generator/_walker/icons.ts`) or `svg:` literal; decorative unless `label:` |
| Display | `Alert` | 1 — message | `title`, `color` | `role="alert"` |
| Display | `Skeleton` | 0 | `count`, `height` | |
| Display | `Loader` | 0 | `size` | `role="status"` |
| Display | `Stat` | 2 — label, value | — | |
| Display | `CodeBlock` | 1 — source | `source`, `language`, `title` | vendored highlight.js (`lib/common`, 36 languages) bundled into the app — no CDN — as a lazily-loaded chunk fetched only once a code block appears; an unknown `language:` renders as plain text; the source is never translated |
| Display | `Slot` | 0 | — | the caller's children, `component` bodies only |
| Display | `LocaleSwitcher` | 0 | — | the language picker over the system's shipped locales; the app shell already mounts one in its header when two or more locales ship, so place it only where that header is absent (a `frame: none` area, a custom frame banner). Every target renders it (HEEx: a `<select>` writing the `<namespace>_locale` cookie) |
| Display | `OrgSwitch` | 0 | `mine`, `others` | the tenant switcher over the two routes its arguments name (see [The tenant switcher](15-ui-pages-structure.md#the-tenant-switcher)); React with `shadcn` only, every other target refuses it |
| Display | `Apps` | 0 | — | After version 1, with the gateway; refused until then (`loom.gateway-after-v1`): the apps the gateway in front of this ui serves: a `<nav>` of same-tab links, fetched at run time from the gateway's hand-written `apps { … }` list (`/_gateway/apps`), each label in the page's language, so no ui names another and changing the list regenerates only the gateway. Renders nothing outside a gateway or behind one that lists no apps. Every frontend renders it; on LiveView, which no gateway gathers, it renders nothing |
| Formatters | `Money` | 1 — value | `value`, `currency`, `decimals` | verbatim digits, see below |
| Formatters | `DateDisplay` | 1 — value | `value` | a `datetime` in the reader's time zone; on React with `shadcn` a `date` is its calendar day, without a time |
| Formatters | `EnumBadge` | 1 — value | `value`, `color` | |
| Formatters | `IdLink` | 1 — id | `of`, `id` | link to the aggregate's detail route |
| Formatters | `FileLink` | 1 — value | `value` | `<a href download>` over a `File` value |
| Formatters | `ProvenanceInfo` | 1 — record | `of`, `field` | "?" disclosure over a `provenanced` field |
| Formatters | `Timeline` | 1 — entries | `of` | the `history(id)` audit trail |
| Data | `QueryView` | 0 | `of`, `loading`, `error`, `forbidden`, `empty`, `data`, `single`, `paged` | reads an api/projection query |
| Data | `InstanceView` | 0 | `of` | the state fields of one workflow instance; React with `shadcn` only |
| Data | `Table` | container (`Column` children) | `rows`, `key`, `onRowClick`, `rowTestid`, `pageSize`, `striped`, `highlight`, `sticky`, `serverPaged`, `totalPages`, `sortKey`, `sortDir`, `page`, `filter` | |
| Data | `DataGrid` | container (`Column` children) | `rows`, `multiSort`, `columnVisibility`, `pageSize`, `selection` | TanStack Table; not on HEEx / Flutter |
| Data | `Column` (sub) | 2 — header, cell accessor | `field`, `sortable`, `filterable` | only inside `Table` / `DataGrid` |
| Data | `Chart` | 0 | `of`, `kind`, `x`, `y`, `label` | grouped projection → `"line"` / `"bar"`; `label:` names it for screen readers |
| Data | `For` | 2 — collection, item lambda | `each`, `empty`, `render` | |
| Control | `Button` | 1 — label | `label`, `onClick`, `to`, `disabled`, `loading`, `variant`, `icon`, `iconSvg`, `iconPosition`, `emphasis`, `type` | |
| Control | `Action` | 1 — the operation ref | `then` | one-button operation invocation |
| Control | `Modal` | container (state-controlled) / trigger + `OperationForm` | `trigger`, `title`, `open` | |
| Forms | `CreateForm` | 1 — the aggregate | `of`, `onSubmit` | |
| Forms | `OperationForm` | 1 — `<Api>.<write>(<given>)` or `record.op` | `of`, `op`, `onResult`, `then` | |
| Forms | `WorkflowForm` | 1 — the workflow | `runs`, `onSubmit` | |
| Forms | `DestroyForm` | 1 — the aggregate | `of`, `then` | deletes the record at the route `:id` |

`Tab` and `Column` have no renderer of their own — their parent consumes them inline.

## Arity, argument and placement gates

A page element is written with braces, `Button { "Go", onClick: go }`. The spelling with parentheses, `Button("Go", onClick: go)`, is refused (`loom.page-element-parentheses`), and the error shows the braces form. Parentheses call what you declare or link to: a function, an api operation, a page (`to: Orders.Detail(o.id)`).

On React with the `shadcn` pack, a page the generator cannot render completely is an error in `ddd generate system`, which writes nothing: it names the file, the line and the `loom.*` code of the missing piece. A page whose `body:` is no page element at all (`body: "hi"`) is reported the same way. On a frozen ui the same piece becomes a `unrendered:` comment in the page and a warning.

A primitive without a part it cannot render without (`Column { "A" }`, `For` without an item), an icon name that is not in the set, and `single: true` over a list read are refused by `ddd parse` already. `Icon { name: … }` takes a string, written out; a component that lets its caller choose the icon takes it as a `slot`: `component Row(icon: slot)`, `Row { icon: Icon { name: "check" } }`.

Because every emitter reads args by name and by slot index, anything outside the vocabulary above used to vanish silently (while its string still landed in the i18n catalog). Each of these is now an error, proven with `ddd parse`:

```ddd
Stat { "a", 1, Text { "x" } }        // loom.page-primitive-extra-children — Stat takes 2 (label and value)
Card { title: "x", Text { "y" } }    // loom.page-primitive-unknown-arg — Card has no `title:`
Button { "Save", variant: "filled" } // loom.page-primitive-unknown-arg-value — primary | secondary | ghost
Text { "x", style: "red" }           // loom.page-primitive-unknown-arg#style-not-object — style: takes { … }
Stack { Tab { "x", Text { "y" } } }  // loom.sub-primitive-misplaced — Tab only inside Tabs
Stack { Heding { "x" } }             // loom.unknown-page-element (+ loom.unknown-builder-type)
Text { nosuchthing }                 // loom.unresolved-page-ref — no param / state / derived / lambda / store field
Stack { Slot { } }                   // loom.slot-outside-component — in a page body
Image { "/a.png" }                   // loom.a11y-missing-alt — add alt: or decorative: true
Button { icon: "trash" }             // loom.a11y-icon-only-no-name (warning) — add text or label:
Heading { "Order " + n }             // loom.user-visible-concat — use `Order {n}` (translatable ICU)
Stat { "n", rows.sum(r => r.qty) }   // loom.frontend-collection-op-unsupported — compute it server-side
Box { title: 3 }                     // loom.component-prop-type — the component's `title: string` prop got an int
```

### Closed-vocabulary argument values

Some arguments are read in one written form only: a literal (`Heading { level: 2 }`, `Table { striped: true }`) or the bare name of a `state` field (`Field { bind: note }`, `Table { page: pageNum }`). `onClick:` and `onRowClick:` take an action or a lambda. Anything else there, a computed value included, is `loom.page-primitive-arg-form`. They are listed in `src/util/walker-primitive-arg-forms.ts`.

A handful of named arguments take a fixed set of strings rather than free text. They are listed in `src/util/walker-primitive-arg-values.ts` and enforced by `loom.page-primitive-unknown-arg-value`:

| Argument | Accepted | What an unrecognised value used to render |
| --- | --- | --- |
| `Button { variant: }` | `primary` · `secondary` · `ghost` | `ghost` — a borderless text button |
| `Button { iconPosition: }` | `left` · `right` | `right` |
| `Card { variant: }` | `raised` · `flat` · `outline` | `flat` |

The gate matters more than the vocabulary. Every pack template is an `{{#if (eq variant "primary")}}…{{else}}ghost{{/if}}` chain, so an unrecognised value was not dropped — it fell to the last arm and rendered as a deliberate-looking ghost button, on every frontend, with no diagnostic. This page itself carried `Button { "Save", variant: "filled" }` with `<Button variant="subtle">` printed underneath as the expected output.

The vocabularies are pinned against both rendering families by `test/language/type-system/walker-primitive-arg-values.test.ts`: each row must equal the HEEx packs' `attr :<arg>, :string, values: [...]` declaration (a compile-time constraint on that target) and must cover every value the JSX/SFC packs branch on. Arguments with no single agreed vocabulary — `Card { shadow: }`, `size:` — are deliberately left open; the table says why.

Only a string LITERAL is checked. A value computed at runtime (`variant: rank`) is not refused, since this layer cannot evaluate it.

`Form { … }`, `scaffoldList { … }`, `Dashboard`, `Review`, `Select`, `Fieldset` are **not** primitives (`loom.unknown-page-element`) — the form family is the four named leaves below, and list/detail pages come from `scaffold` ([15](15-ui-pages-structure.md)).

## Layout & surfaces

```ddd
page LayoutDemo {
  route: "/layout"
  state { editing: bool = false  draftName: string = "" }
  body: Container {
    Grid {
      Group { Avatar { alt: "Product" }, Heading { "Product detail", level: 2 } },
      Card { Stack {
        Field { "Name", bind: draftName },
        Toggle { "Editing", bind: editing },
        Stat { "Price", 1999 },
        Divider {},
        Money { 1999, currency: "USD" },
        KeyValueRow { "Owner", Text { "platform-team" } }
      } }
    },
    testid: "layout-demo"
  }
}
```

Every user-visible literal is wrapped in the generated `t(key, default)` shim (the i18n catalog, `contracts/messages.en.json`); the keys are content hashes.

::: tabs frontend
== react
```tsx
// src/pages/layout-demo.tsx — Mantine
const [editing, setEditing] = useState<boolean>(false);
const [draftName, setDraftName] = useState<string>("");
return (
  <Container data-testid="layout-demo">
    <Grid>
      <Grid.Col span="auto">
        <Group>
          <Avatar alt="Product" />
          <Title order={2}>{t("page.LayoutDemo.heading.8ba34l", "Product detail")}</Title>
        </Group>
      </Grid.Col>
      <Grid.Col span="auto">
        <Card withBorder padding="md">
          <Stack>
            <TextInput label={t("page.LayoutDemo.inputLabel.4el6o6", "Name")} value={draftName} onChange={(e) => setDraftName(e.currentTarget.value)} />
            <Switch label={t("page.LayoutDemo.inputLabel.vkb7an", "Editing")} checked={editing} onChange={(e) => setEditing(e.currentTarget.checked)} />
            <Stack gap={2}>
              <Text size="sm" c="dimmed">{t("page.LayoutDemo.statLabel.pdyg96", "Price")}</Text>
              <Text fw={700} size="xl">{1999}</Text>
            </Stack>
            <Divider />
            <MoneyValue value={ 1999 } currency="USD" />
            <KeyValueRow label={t("page.LayoutDemo.keyValue.71lv90", "Owner")}><Text>{t("page.LayoutDemo.text.uprclg", "platform-team")}</Text></KeyValueRow>
          </Stack>
        </Card>
      </Grid.Col>
    </Grid>
  </Container>
);
```
== vue
```vue
<!-- src/pages/layout_demo.vue — Vuetify; state is `const draftName = ref("")` -->
<v-container data-testid="layout-demo">
  <v-row>
    <v-col>
      <div class="d-flex align-center flex-wrap ga-3"><v-avatar alt="Product"></v-avatar><h2>{{ t("page.LayoutDemo.heading.8ba34l", "Product detail") }}</h2></div>
    </v-col>
    <v-col>
      <v-card variant="outlined" class="pa-4">
        <div class="d-flex flex-column ga-3">
          <v-text-field :label='t("page.LayoutDemo.inputLabel.4el6o6", "Name")' :model-value="draftName" @update:model-value="setDraftName" />
          <v-switch :label='t("page.LayoutDemo.inputLabel.vkb7an", "Editing")' :model-value="editing" @update:model-value="(v) => setEditing(!!v)" />
          <!-- Stat / Divider / Money / KeyValueRow … -->
        </div>
      </v-card>
    </v-col>
  </v-row>
</v-container>
```
== svelte
```svelte
<!-- src/routes/(app)/layout/+page.svelte — shadcnSvelte; state is `let draftName = $state<string>("")` -->
<div class="container mx-auto px-4" data-testid="layout-demo">
  <div class="grid gap-4 grid-cols-3">
    <div class="flex flex-row items-center gap-4"><!-- Avatar --><h2 class="text-2xl font-semibold tracking-tight">{t("page.LayoutDemo.heading.8ba34l", "Product detail")}</h2></div>
    <div class="rounded-xl border bg-card p-6">
      <label class="flex flex-col gap-2"><span class="app-label">{t("page.LayoutDemo.inputLabel.4el6o6", "Name")}</span><input class="app-input" value={draftName} oninput={(e) => { draftName = e.currentTarget.value; }} /></label>
      <!-- Toggle / Stat / Divider / Money / KeyValueRow … -->
    </div>
  </div>
</div>
```
== angular
```ts
// src/app/pages/layout-demo.component.ts — Angular Material; state is `readonly draftName = signal("")`
<div class="app-stack" data-testid="layout-demo">
  <div class="app-grid">
    <div><div class="app-group"><!-- Avatar --><h2>{{ t("page.LayoutDemo.heading.8ba34l", "Product detail") }}</h2></div></div>
    <div>
      <mat-card>
        <mat-form-field><mat-label>{{ t("page.LayoutDemo.inputLabel.4el6o6", "Name") }}</mat-label><input matInput [value]="draftName()" (input)="draftName.set($any($event.target).value)" /></mat-form-field>
        <mat-slide-toggle [checked]="editing()" (change)="editing.set($event.checked)">{{ t("page.LayoutDemo.inputLabel.vkb7an", "Editing") }}</mat-slide-toggle>
        <!-- Stat / Divider / Money / KeyValueRow … -->
      </mat-card>
    </div>
  </div>
</div>
```
::: end

The remaining surfaces — `Section`, `Paper`, `Sticky`, `Toolbar`, `Breadcrumbs`, `Tabs`/`Tab`, `Divider { label: }` — from one `Display` page:

```ddd
body: Stack {
  Section { Heading { "Typography", level: 2 }, Text { "Plain text" }, id: "typography" },
  Paper { Alert { "Saved.", title: "Done", color: "green" }, padding: "md" },
  Sticky { Toolbar { Button { "Save", variant: "primary" }, label: "Actions" }, top: 0 },
  Breadcrumbs { Anchor { "Home", to: Home() }, Text { "Display" } },
  Tabs {
    Tab { "Overview", Text { "Overview body" } },
    Tab { "Details", Text { "Details body" } }
  },
  Divider { label: "Formatters" }
}
```

::: tabs frontend
== react
```tsx
<section id="typography">
  <Title order={2}>{t("page.Display.heading.hpgbak", "Typography")}</Title>
  <Text>{t("page.Display.text.f1rqam", "Plain text")}</Text>
</section>
<Paper p="md">
  <Alert color="green" variant="light" title={t("page.Display.alertTitle.3cn9g1", "Done")}>{t("page.Display.alert.cageta", "Saved.")}</Alert>
</Paper>
<Box pos="sticky" top="0" style={{ zIndex: 100 }}>
  <Group justify="space-between" role="toolbar" aria-label={t("page.Display.toolbarAria.rx51qc", "Actions")}>
    <Button variant="filled">{t("page.Display.button.lewgh4", "Save")}</Button>
  </Group>
</Box>
<Breadcrumbs>
  <Anchor component={RouterLink} to="/">{t("page.Display.anchor.n0mxf2", "Home")}</Anchor>
  <Text>{t("page.Display.text.oz7oad", "Display")}</Text>
</Breadcrumbs>
<Tabs defaultValue="overview">
  <Tabs.List>
    <Tabs.Tab value="overview">{t("page.Display.tabLabel.thnxru", "Overview")}</Tabs.Tab>
    <Tabs.Tab value="details">{t("page.Display.tabLabel.43f6md", "Details")}</Tabs.Tab>
  </Tabs.List>
  <Tabs.Panel value="overview"><Text>{t("page.Display.text.iuvnky", "Overview body")}</Text></Tabs.Panel>
  <Tabs.Panel value="details"><Text>{t("page.Display.text.sbdi7r", "Details body")}</Text></Tabs.Panel>
</Tabs>
<Divider label={t("page.Display.dividerLabel.zfocqq", "Formatters")} labelPosition="center" />
```
== vue
```vue
<section id="typography">
  <h2>{{ t("page.Display.heading.hpgbak", "Typography") }}</h2>
  <div>{{ t("page.Display.text.f1rqam", "Plain text") }}</div>
</section>
<v-card variant="outlined" class="pa-4">
  <v-alert color="green" variant="tonal" :title='t("page.Display.alertTitle.3cn9g1", "Done")'>{{ t("page.Display.alert.cageta", "Saved.") }}</v-alert>
</v-card>
<div style="position: sticky; top: 0; z-index: 100">
  <div class="d-flex align-center justify-space-between ga-3" role="toolbar" :aria-label='t("page.Display.toolbarAria.rx51qc", "Actions")'>
    <v-btn color="primary" variant="flat">{{ t("page.Display.button.lewgh4", "Save") }}</v-btn>
  </div>
</div>
<nav :aria-label='t("pack.vuetify.breadcrumbsLandmark.dfc3fw", "Breadcrumb")' class="app-breadcrumbs d-flex align-center ga-2 text-body-2 mb-2">
  <router-link to="/">{{ t("page.Display.anchor.n0mxf2", "Home") }}</router-link>
  <div>{{ t("page.Display.text.oz7oad", "Display") }}</div>
</nav>
<div>
  <v-tabs v-model="activeTab">
    <v-tab value="overview">{{ t("page.Display.tabLabel.thnxru", "Overview") }}</v-tab>
    <v-tab value="details">{{ t("page.Display.tabLabel.43f6md", "Details") }}</v-tab>
  </v-tabs>
  <v-tabs-window v-model="activeTab">
    <v-tabs-window-item value="overview"><div>{{ t("page.Display.text.iuvnky", "Overview body") }}</div></v-tabs-window-item>
    <v-tabs-window-item value="details"><div>{{ t("page.Display.text.sbdi7r", "Details body") }}</div></v-tabs-window-item>
  </v-tabs-window>
</div>
<v-divider>{{ t("page.Display.dividerLabel.zfocqq", "Formatters") }}</v-divider>
```
== svelte
```svelte
<section id="typography">
  <h2 class="text-2xl font-semibold tracking-tight">{t("page.Display.heading.hpgbak", "Typography")}</h2>
  <p class="text-sm leading-relaxed">{t("page.Display.text.f1rqam", "Plain text")}</p>
</section>
<div class="rounded-lg border bg-card p-4 shadow-sm">
  <div role="alert" class="relative w-full rounded-lg border px-4 py-3 text-sm border-border bg-background"><p class="mb-1 font-medium leading-none tracking-tight">{t("page.Display.alertTitle.3cn9g1", "Done")}</p><div class="text-sm [&_p]:leading-relaxed">{t("page.Display.alert.cageta", "Saved.")}</div></div>
</div>
<div style="position: sticky; top: 0; z-index: 100">
  <div class="flex flex-row items-center justify-between gap-4" role="toolbar" aria-label={t("page.Display.toolbarAria.rx51qc", "Actions")}>
    <button type="button" class="app-btn app-btn-primary">{t("page.Display.button.lewgh4", "Save")}</button>
  </div>
</div>
<nav class="flex items-center gap-2 text-sm text-muted-foreground">
  <a href="/" class="text-primary hover:underline">{t("page.Display.anchor.n0mxf2", "Home")}</a>
  <p class="text-sm leading-relaxed">{t("page.Display.text.oz7oad", "Display")}</p>
</nav>
<Tabs tabs={[{ value: "overview", label: t("page.Display.tabLabel.thnxru", "Overview") }, { value: "details", label: t("page.Display.tabLabel.43f6md", "Details") }]} defaultValue="overview">
  {#snippet body(active)}
  {#if active === "overview" }<p class="text-sm leading-relaxed">{t("page.Display.text.iuvnky", "Overview body")}</p>{/if}
  {#if active === "details" }<p class="text-sm leading-relaxed">{t("page.Display.text.sbdi7r", "Details body")}</p>{/if}
  {/snippet}
</Tabs>
<div class="relative flex items-center py-4"><div class="flex-grow border-t border-border"></div><span class="mx-4 text-sm text-muted-foreground">{t("page.Display.dividerLabel.zfocqq", "Formatters")}</span><div class="flex-grow border-t border-border"></div></div>
```
== angular
```ts
<section id="typography">
  <h2>{{ t("page.Display.heading.hpgbak", "Typography") }}</h2>
  <div>{{ t("page.Display.text.f1rqam", "Plain text") }}</div>
</section>
<div class="app-paper">
  <div class="app-alert app-alert-green" role="alert"><div class="app-alert-title">{{ t("page.Display.alertTitle.3cn9g1", "Done") }}</div><div class="app-alert-message">{{ t("page.Display.alert.cageta", "Saved.") }}</div></div>
</div>
<div style="position: sticky; top: 0; z-index: 100">
  <div class="app-toolbar" role="toolbar" [attr.aria-label]='t("page.Display.toolbarAria.rx51qc", "Actions")'>
    <button mat-raised-button>{{ t("page.Display.button.lewgh4", "Save") }}</button>
  </div>
</div>
<nav class="app-breadcrumbs">
  <a class="app-anchor" [routerLink]='"/"'>{{ t("page.Display.anchor.n0mxf2", "Home") }}</a>
  <div>{{ t("page.Display.text.oz7oad", "Display") }}</div>
</nav>
<mat-tab-group>
  <mat-tab [label]='t("page.Display.tabLabel.thnxru", "Overview")'><div>{{ t("page.Display.text.iuvnky", "Overview body") }}</div></mat-tab>
  <mat-tab [label]='t("page.Display.tabLabel.43f6md", "Details")'><div>{{ t("page.Display.text.sbdi7r", "Details body") }}</div></mat-tab>
</mat-tab-group>
<div class="app-divider-labelled"><mat-divider class="app-divider-rule"></mat-divider><span class="app-divider-label">{{ t("page.Display.dividerLabel.zfocqq", "Formatters") }}</span><mat-divider class="app-divider-rule"></mat-divider></div>
```
::: end

Phoenix renders the same page through the app's function components (`<.card>`, `<.button>`, `<.badge>`, `<.empty>`) and a JS-command tab bar:

```heex
<%!-- lib/lv_web/live/display_live.ex --%>
<section id="typography">
  <h2 class="text-lg font-semibold leading-8 text-zinc-800"><%= pgettext("page.Display.heading.hpgbak", "Typography") %></h2>
  <p><%= pgettext("page.Display.text.f1rqam", "Plain text") %></p>
</section>
<.card>
  <div class="alert alert-success" role="alert"><p class="font-medium"><%= pgettext("page.Display.alertTitle.3cn9g1", "Done") %></p><%= pgettext("page.Display.alert.cageta", "Saved.") %></div>
</.card>
<div style="position: sticky; top: 0; z-index: 100">
  <div class="flex flex-row items-center justify-between gap-4" aria-label={pgettext("page.Display.toolbarAria.rx51qc", "Actions")} role="toolbar">
    <.button variant="primary"><%= pgettext("page.Display.button.lewgh4", "Save") %></.button>
  </div>
</div>
<div class="tabs">
  <div role="tablist" class="tab-bar">
    <button type="button" role="tab" id="tabs-1-tab-overview" class="tab tab-active" phx-click={JS.hide(to: "[data-tabs='tabs-1']") |> JS.show(to: "#tabs-1-panel-overview") |> …}><%= pgettext("page.Display.tabLabel.thnxru", "Overview") %></button>
    …
  </div>
  <div role="tabpanel" id="tabs-1-panel-overview" data-tabs="tabs-1" class="tab-panel">…</div>
</div>
```

Flutter has no HTML — the same tree is a widget tree (`Column` / `Row` / `Card` / `DefaultTabController` + `TabBar`), and Feliz an `Html.div [ prop.className "…"; prop.children [ … ] ]` list against daisyUI classes.

## Text & display

```ddd
Stack {
  Heading { "Typography", level: 2 },
  Text { "Plain text" }, Bold { "Bold text" }, Italic { "Italic text" }, InlineCode { "ddd generate system" },
  Badge { "Beta" },
  Anchor { "Loom docs", to: "https://loom.example/docs" },
  Empty { "Nothing here yet." },
  Skeleton { count: 3 },
  Loader { size: "sm" },
  Icon { name: "check", label: "Verified" },
  Image { "/logo.png", alt: "Acme logo" },
  CodeBlock { "let x = 1", language: "ts", title: "Sample" }
}
```

::: tabs frontend
== react
```tsx
<Title order={2}>{t("page.Display.heading.hpgbak", "Typography")}</Title>
<Text>{t("page.Display.text.f1rqam", "Plain text")}</Text>
<strong>{t("page.Display.bold.cl1gdl", "Bold text")}</strong>
<em>{t("page.Display.italic.f5ts34", "Italic text")}</em>
<code>{t("page.Display.code.wndwjf", "ddd generate system")}</code>
<Badge>{t("page.Display.badge.67jzzb", "Beta")}</Badge>
<Anchor component={RouterLink} to="/docs">{t("page.Display.anchor.dzcdln", "Loom docs")}</Anchor>
<Center mih={200}><Text c="dimmed">{t("page.Display.empty.jije2k", "Nothing here yet.")}</Text></Center>
<Stack gap="xs" aria-hidden="true">
  { Array.from({ length: 3 }).map((_, i) => (<Skeleton key={i} height={ 28 } radius="sm" />)) }
</Stack>
<Loader size="sm" />
<span className="app-icon" role="img" aria-label={t("page.Display.iconLabel.jnn2zp", "Verified")} dangerouslySetInnerHTML={{ __html: "<svg viewBox=\"0 0 24 24\" …><path d=\"M5 12l4 4L19 7\"/></svg>" }} />
<Image src="/logo.png" alt="Acme logo" />
<div className="app-code-block">
  <div className="app-code-block-title">{t("page.Display.codeBlockTitle.pb7tfr", "Sample")}</div>
  <pre><code className="language-ts">let x = 1</code></pre>
</div>
```
== vue
```vue
<h2>{{ t("page.Display.heading.hpgbak", "Typography") }}</h2>
<div>{{ t("page.Display.text.f1rqam", "Plain text") }}</div>
<strong>{{ t("page.Display.bold.cl1gdl", "Bold text") }}</strong>
<em>{{ t("page.Display.italic.f5ts34", "Italic text") }}</em>
<code>{{ t("page.Display.code.wndwjf", "ddd generate system") }}</code>
<v-chip size="small">{{ t("page.Display.badge.67jzzb", "Beta") }}</v-chip>
<router-link to="/docs">{{ t("page.Display.anchor.dzcdln", "Loom docs") }}</router-link>
<div class="d-flex align-center justify-center text-medium-emphasis" style="min-height: 200px">{{ t("page.Display.empty.jije2k", "Nothing here yet.") }}</div>
<div class="d-flex flex-column ga-2" aria-hidden="true"><v-skeleton-loader v-for="__i in 3" :key="__i" type="text" height="28" /></div>
<v-progress-circular indeterminate size="24" />
<span class="app-icon" role="img" :aria-label='t("page.Display.iconLabel.jnn2zp", "Verified")' v-html='"<svg …>"'></span>
<v-img src="/logo.png" alt="Acme logo" />
```
== svelte
```svelte
<h2 class="text-2xl font-semibold tracking-tight">{t("page.Display.heading.hpgbak", "Typography")}</h2>
<p class="text-sm leading-relaxed">{t("page.Display.text.f1rqam", "Plain text")}</p>
<strong>{t("page.Display.bold.cl1gdl", "Bold text")}</strong>
<em>{t("page.Display.italic.f5ts34", "Italic text")}</em>
<code>{t("page.Display.code.wndwjf", "ddd generate system")}</code>
<span class="inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold">{t("page.Display.badge.67jzzb", "Beta")}</span>
<a href="/docs" class="text-primary hover:underline">{t("page.Display.anchor.dzcdln", "Loom docs")}</a>
<div class="flex min-h-[200px] items-center justify-center"><p class="text-sm text-muted-foreground">{t("page.Display.empty.jije2k", "Nothing here yet.")}</p></div>
<div class="flex flex-col gap-2" aria-hidden="true">{#each Array.from({ length: 3 }) as _unused, i (i)}<div class="h-7 animate-pulse rounded-sm bg-muted"></div>{/each}</div>
<span class="app-spinner inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" role="status" aria-label={t("chrome.loading", "Loading")}></span>
<span class="app-icon inline-flex items-center" role="img" aria-label={t("page.Display.iconLabel.jnn2zp", "Verified")}>{@html "<svg …>" }</span>
<img class="rounded-md" src="/logo.png" alt="Acme logo" />
```
== angular
```ts
<h2>{{ t("page.Display.heading.hpgbak", "Typography") }}</h2>
<div>{{ t("page.Display.text.f1rqam", "Plain text") }}</div>
<strong>{{ t("page.Display.bold.cl1gdl", "Bold text") }}</strong>
<em>{{ t("page.Display.italic.f5ts34", "Italic text") }}</em>
<code class="app-inline-code">{{ t("page.Display.code.wndwjf", "ddd generate system") }}</code>
<span class="app-badge">{{ t("page.Display.badge.67jzzb", "Beta") }}</span>
<a class="app-anchor" [routerLink]='"/docs"'>{{ t("page.Display.anchor.dzcdln", "Loom docs") }}</a>
<div class="app-empty">{{ t("page.Display.empty.jije2k", "Nothing here yet.") }}</div>
<div class="app-skeleton-group" aria-hidden="true"><div class="app-skeleton" style="height: 28px"></div>…</div>
<mat-progress-spinner mode="indeterminate" diameter="24"></mat-progress-spinner>
<span class="app-icon" role="img" [attr.aria-label]='t("page.Display.iconLabel.jnn2zp", "Verified")'><svg …><path d="M5 12l4 4L19 7"/></svg></span>
<img class="app-image" src="/logo.png" alt="Acme logo" />
```
::: end

```dart
// Flutter — lib/pages/display_page.dart (Material 3 widgets, `t()` from lib/i18n.dart)
Semantics(header: true, child: DefaultTextStyle.merge(style: Theme.of(context).textTheme.titleLarge, child: Text(t('page.Display.heading.hpgbak', 'Typography')))),
Text(t('page.Display.text.f1rqam', 'Plain text')),
DefaultTextStyle.merge(style: const TextStyle(fontWeight: FontWeight.bold), child: Text(t('page.Display.bold.cl1gdl', 'Bold text'))),
Chip(label: Text(t('page.Display.badge.67jzzb', 'Beta')), visualDensity: VisualDensity.compact),
TextButton(onPressed: () => Navigator.of(context).pushNamed('/docs'), child: Text(t('page.Display.anchor.dzcdln', 'Loom docs'))),
Icon(Icons.circle, size: 20.0, semanticLabel: t('page.Display.iconLabel.jnn2zp', 'Verified')),
Image.network("/logo.png", semanticLabel: "Acme logo"),
```

`Anchor { to: }` is a **router link** on every frontend (`RouterLink` / `router-link` / `[routerLink]` / `pushNamed`). It takes a page reference (`Orders.List()`), an in-page anchor (`"#top"`) or an absolute URL (`"https://…"`); an in-app path string is refused, so name the page. `Icon` is decorative (`aria-hidden`) unless `label:` names it, which turns it into a `role="img"` and makes the label a translated slot. On React a computed `to:` stays inside the app: where the value names another site or a script, the text shows without a link, and `navigate` does not go there. An outside address is written as text in the model (`to: "https://…"`).

### A text slot renders a scalar, not a value object

`Text` / `Bold` / `Heading` / `Badge` / `Button` (and the value half of `Stat` / `KeyValueRow`) render their slot as a text child. A **value object** crosses the wire as a JSON object, which no frontend renders there, so a value-object field read into such a slot is **`loom.valueobject-in-text-slot`** — render one of its fields instead (`money` has its own gate, `loom.money-in-text-slot`, whose fix is the `Money` formatter below):

```ddd
For { each: rows, s => Text { s.address } }        // error: loom.valueobject-in-text-slot
For { each: rows, s => Text { s.address.city } }   // fine
```

```tsx
// what the refused form would have emitted — TS2322: Type 'Address' is not assignable to type 'ReactNode'
<Text>{s.address}</Text>
```

## `InstanceView` — a workflow instance's state

A page that follows a workflow shows the state fields of its instance. `of:` names the api read that answers one instance, which `has handlers` and `has routes(of: …)` write (`get<Workflow>Instance`):

```ddd
page ShipDetail(id: Order id) {
  route: "/ships/:id"
  body: InstanceView { of: SalesApi.getShipInstance(id: id) }
}
```

::: tabs frontend
== react
```tsx
const getShipInstance = useGetShipInstance(id);
// …
{ getShipInstance.isError && (
  <Alert variant="destructive"><AlertDescription>{t("chrome.instanceLoadFailed", "Couldn't load this record.")}</AlertDescription></Alert>
) }
{ getShipInstance.data && (
  <Card data-testid="ship-instance">
    <CardContent>
      <KeyValueRow label={t("Orders.Ship.field.fee", "Fee")} data-testid="ship-instance-fee"><MoneyValue value={ getShipInstance.data.fee } /></KeyValueRow>
      …
```
::: end

- One row per state field, labelled by the field and shown as a scaffolded detail page shows its type: an id as a link labelled by the row's `display`, an enum by its label, `Money` with its currency, a date formatted, a value object as its own fields. A list field is not shown.
- A field with no value shows `—`.
- The instance is read once; there is no polling. While it loads the view shows a skeleton. A read that fails (not found and forbidden included) shows one message, as a `QueryView` `error:` arm does.
- `testid:` replaces the default `<workflow>-instance`; each row's is that id plus `-<field>`.
- `of:` naming anything but a read of one workflow instance is `loom.ui-instance-view-of`.
- The scaffolded instance page is this view on a ui that reads through an api.
- It renders on React with the `shadcn` pack. Every other frontend and design pack refuses it (`loom.target-frozen-unsupported`).

## Formatters — `Money`, `DateDisplay`, `EnumBadge`, `IdLink`, `FileLink`, `ProvenanceInfo`, `Timeline`

```ddd
Money { "12.3456" }
Money { "12.3456", currency: "EUR", decimals: 2 }
DateDisplay { "2026-01-02T03:04:05Z" }
EnumBadge { "Public" }
```

`Money` renders the wire's **own digits**, verbatim and locale-neutral — no `Number()` hop, no grouping, no invented currency symbol, no 2-dp truncation (a `NUMERIC(19,4)` value shows its 4th decimal). React on `shadcn` leaves out the zeros after the second decimal (`12.5000` shows as `12.50`). `decimals: n` re-scales the digit string (half-even, never through a float); `currency: "EUR"` prefixes exactly the code you passed. One implementation, `moneyText` in `src/generator/_frontend/money-format.ts`, is spliced into every JS pack's `lib/format` helper.

::: tabs frontend
== react
```tsx
<MoneyValue value={ "12.3456" } />                              // → 12.3456
<MoneyValue value={ "12.3456" } currency="EUR" decimals={ 2 } /> // → EUR 12.35
<DateTimeValue iso={ "2026-01-02T03:04:05Z" } />
<Badge tt="none">{ "Public" }</Badge>
// lib/format.tsx: MoneyValue → moneyText(value, currency, decimals)
```
== vue
```vue
<span>{{ formatMoney("12.3456") }}</span>
<span>{{ formatMoney("12.3456", "EUR", 2) }}</span>
<span>{{ formatDateTime("2026-01-02T03:04:05Z") }}</span>
<v-chip size="small">{{ "Public" }}</v-chip>
```
== svelte
```svelte
<span class="tabular-nums">{formatMoney("12.3456")}</span>
<span class="tabular-nums">{formatMoney("12.3456", "EUR", 2)}</span>
<span title={ "2026-01-02T03:04:05Z" }>{formatDateTime("2026-01-02T03:04:05Z")}</span>
<span class="inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold">{ "Public" }</span>
```
== angular
```ts
<span>{{ formatMoney("12.3456") }}</span>
<span>{{ formatMoney("12.3456", "EUR", 2) }}</span>
<span>{{ formatDateTime("2026-01-02T03:04:05Z") }}</span>
<span class="app-badge">{{ "Public" }}</span>
```
::: end

```fsharp
// Feliz — the raw string, prefixed only by a declared currency; `decimals:` is ignored
Html.span [ prop.className "tabular-nums"; prop.text (string ("12.3456")) ]
Html.span [ prop.className "tabular-nums"; prop.text ("EUR" + " " + string ("12.3456")) ]
```

```heex
<%!-- Phoenix — verbatim + currency prefix; `decimals:` is ignored --%>
<span class="money"><%= to_string("12.3456") %></span>
<span class="money">EUR <%= to_string("12.3456") %></span>
<time datetime={to_string(@row.created_at)}><%= Calendar.strftime(@row.created_at, "%Y-%m-%d") %></time>
<span class="badge badge-enum">Public</span>
```

`EnumBadge { x, color: "green" }` passes the color to the pack.  The `shadcn` Badge has variants, not colors: `red` is its `destructive` variant, the other common color names are classes on an outlined badge, and a name the pack does not know is a plain outlined badge.

Flutter follows the same verbatim contract (`Money.display` in the generated `lib/money.dart`, on the wire string — no float hop). `Money { x, currency: "EUR", format: "locale" }` (or the bare word `format: locale`) opts into the active locale's spelling of the same digits — `1 234,50 €` in fr — on React / Vue / Svelte / Angular (`Intl.NumberFormat` fed the decimal string), Feliz (the same call through `emitJsExpr`) and Flutter (the digits spliced into `intl`'s pattern). A Phoenix LiveView ui using it is refused: `loom.target-unsupported#money-locale-format`.

`Money { m }` over a `Money` value shows `m.amount` prefixed with the code `m.currency` (`format: "locale"` uses `m.currency` too), and a dash when the value is absent. Frozen targets refuse it (`loom.target-frozen-unsupported`).

`IdLink { o.id, of: Product }` renders the short id as a link to the aggregate's detail route (`<RouterLink to={`/products/${row.id}`}><IdValue id={row.id} /></RouterLink>` on React, `shortId(row.id)` in a `router-link` on Vue, `[routerLink]='"/products/" + row.id'` on Angular).

On React with `shadcn` an `Anchor` whose text is a reference (`Anchor { i.order, to: … }`) reads as the record's `display` too, while it links where `to:` says. A `Text` shows the id.

When the linked aggregate ships a `display` (a `derived display` or a plain `display` field) and the id is a **reference** rather than the row's own `id`, the link text is that record's `display` instead of the short id. The label is read by a small per-cell child — `RefLabel` (`src/lib/ref-label.tsx` on React, `RefLabel.vue` / `.svelte`, the `app-ref-label` standalone component on Angular, a `RefLabel` module in `App.fs` on Feliz, `lib/ref_label.dart` on Flutter) — so the hook runs inside the child, never once per row in the page, and the framework's query cache issues **one** `GET /<plural>/{id}` per distinct id. The short id stays as the fallback while loading, on error, and when `display` is empty; the link target is unchanged.

```ddd
aggregate Project has crud { name: string  derived display: string = name }
aggregate Task has crud { title: string  project: Project id }
api CoreApi has routes(of: Core)
ui WebApp has pages(of: [CoreApi]), home { }
```

```tsx
// web/src/pages/task/list.tsx (React, shadcn)
<RouterLink to={`/project/${ row.project }`}><RefLabel path="/project/" id={ row.project }><IdValue id={ row.project } /></RefLabel></RouterLink>
```

`FileLink { a.attachment }` is a native download anchor over a `File` value (`{ url, key, contentType, size, name? }`), null-guarded for `File?`. Its text is `label:` when there is one, else the file's own name, else "Download"; the browser saves the file under its own name. `label:` renders on the reference pair and is refused elsewhere (`loom.target-frozen-unsupported`); a frozen target shows the key:

```ddd
page Doc(id: Attachment id) {
  route: "/docs/:id"
  body: QueryView { of: DocsApi.getAttachmentById(id: id), single: true,
    data: a => Stack { Heading { a.title, level: 2 }, FileLink { a.attachment }, FileLink { a.attachment, label: "Signed copy" } } }
}
```

```tsx
// react
{attachment.data.attachment ? (
  <a href={attachment.data.attachment.url} download={attachment.data.attachment.name ?? true}>{attachment.data.attachment.name ?? t("chrome.download", "Download")}</a>
) : <span>—</span>}
{attachment.data.attachment ? (
  <a href={attachment.data.attachment.url} download={attachment.data.attachment.name ?? true}>{t("Web.Doc.fileLinkLabel.…", "Signed copy")}</a>
) : <span>—</span>}
```

```heex
<%!-- phoenix --%>
<%= if @a.attachment do %><a href={@a.attachment["url"]} download><%= @a.attachment["key"] %></a><% else %><span>—</span><% end %>
```

`ProvenanceInfo { of: p, field: "stock" }` is the "?" disclosure over a `provenanced` field's lineage ([provenance.md](../provenance.md)); it reads the `{ value, lineage }` wire carrier and renders a native `<details>` on the JS frontends and HEEx, an `ExpansionTile` on Flutter, `Html.details` on Feliz:

```ddd
Group { Text { p.stock }, ProvenanceInfo { of: p, field: "stock" } }
```

```tsx
// react — pages/product-detail.tsx
<Text>{product.data.stock.value}</Text>
{product.data.stock.lineage != null ? (
  <details className="app-provenance">
    <summary aria-label="How this value was computed">?</summary>
    <dl className="app-provenance-tree">
      <div><dt>Rule</dt><dd><code>{product.data.stock.lineage.snapshotId}</code></dd></div>
      <div><dt>Value</dt><dd>{String(product.data.stock.lineage.computedValue)}</dd></div>
      {product.data.stock.lineage.inputs.map((inp) => (
        <div key={inp.path}><dt>{inp.path}</dt><dd>{String(inp.value)}</dd></div>
      ))}
    </dl>
  </details>
) : null}
```

```heex
<%!-- phoenix — reads the co-located jsonb column off the Ecto struct --%>
<%= @p.stock %>
<%= if @p.stock_provenance do %>
  <details class="app-provenance">
    <dl class="app-provenance-tree">
      <div><dt>Rule</dt><dd><code><%= @p.stock_provenance["snapshotId"] %></code></dd></div>
      …
```

`Timeline { of: entries }` renders a change-audited aggregate's history — the `AuditEntry` records a backend serves at `GET /<agg>/{id}/history` — as an ordered list of action / time / actor / field changes. The read is the derived `history(id)` (spelled bare, `Product.history(id)`), which the scaffolded Detail page also emits as its History section. On React with the shadcn pack the page reads the route that serves it (`SalesApi.getProductHistory(id: id)`), and naming the aggregate is refused:

```ddd
page ProductHistory(id: Product id) {
  route: "/products/:id/history"
  body: QueryView {
    of: Product.history(id),
    data: entries => Timeline { of: entries, testid: "product-history" }
  }
}
```

::: tabs frontend
== react
```tsx
const productHistory = useHistoryProduct(id);
// …
<ol className="app-timeline" data-testid="product-history">
  {(productHistory.data ?? []).map((item) => (
    <li key={item.auditId} className="app-timeline-entry">
      <span className="app-timeline-action">{item.action}</span>
      <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>
      {item.actor != null ? <span className="app-timeline-actor">{String(item.actor)}</span> : null}
      {item.changes.length > 0 ? (
        <dl className="app-timeline-changes">
          {item.changes.map((c) => (
            <div key={c.field}><dt>{c.field}</dt><dd>{String(c.before ?? "—")} → {String(c.after ?? "—")}</dd></div>
          ))}
        </dl>
      ) : null}
    </li>
  ))}
</ol>
```
== vue
```vue
<ol class="app-timeline" data-testid="product-history">
  <li v-for="__e in (productHistory.data ?? [])" :key="__e.auditId" class="app-timeline-entry">
    <span class="app-timeline-action">{{ __e.action }}</span>
    <time :datetime="__e.at">{{ new Date(__e.at).toLocaleString() }}</time>
    <span v-if="__e.actor != null" class="app-timeline-actor">{{ String(__e.actor) }}</span>
    <dl v-if="__e.changes.length > 0" class="app-timeline-changes">
      <div v-for="__c in __e.changes" :key="__c.field"><dt>{{ __c.field }}</dt><dd>{{ String(__c.before ?? "—") }} → {{ String(__c.after ?? "—") }}</dd></div>
    </dl>
  </li>
</ol>
```
== svelte
```svelte
<ol class="app-timeline" data-testid="product-history">
  {#each (productHistory.data ?? []) as __e (__e.auditId)}
    <li class="app-timeline-entry">
      <span class="app-timeline-action">{__e.action}</span>
      <time datetime={__e.at}>{new Date(__e.at).toLocaleString()}</time>
      {#if __e.actor != null}<span class="app-timeline-actor">{String(__e.actor)}</span>{/if}
      {#if __e.changes.length > 0}<dl class="app-timeline-changes">…</dl>{/if}
    </li>
  {/each}
</ol>
```
== angular
```ts
<ol class="app-timeline" data-testid="product-history">
  @for (__e of (productHistory.data() ?? []); track __e.auditId) {
    <li class="app-timeline-entry">
      <span class="app-timeline-action">{{ __e.action }}</span>
      <time [attr.datetime]="__e.at">{{ __e.at }}</time>
      @if (__e.actor != null) { <span class="app-timeline-actor">{{ $any(__e.actor) }}</span> }
      @if (__e.changes.length > 0) { <dl class="app-timeline-changes">…</dl> }
    </li>
  }
</ol>
```
::: end

```heex
<%!-- phoenix — the page loads the trail itself in handle_params/3 --%>
defp load_product_history(_socket, id) do
  case Lv.Shop.get_product(id) do
    {:ok, _record} -> Lv.Audit.History.for_target(Lv.Repo, "Product", id) |> Enum.map(&product_audit_entry/1)
    _ -> :error
  end
end
…
<ol class="app-timeline" data-testid="product-history">
  <%= for e <- @product_history || [] do %>
    <li class="app-timeline-entry">
      <span class="app-timeline-action"><%= e["action"] %></span>
      <time datetime={to_string(e["at"])}><%= e["at"] %></time>
```

Feliz (`Html.orderedList … (productHistory |> List.map (fun (__e: AuditEntry) -> …))`) and Flutter (`...productHistory.map((e) => Padding(… Text(e.action) …))`) render the same list from their decoded `AuditEntry` records.

## Inputs — `Field`, `NumberField`, `PasswordField`, `MultilineField`, `SelectField`, `Toggle`, `FileUpload`

Each is a **controlled** input bound to a `state` field through `bind:`; `error:` is any expression rendered in the pack's inline error slot (an empty string means no error), and because it is walked in page scope it can read `derived` values — the idiom for client-only validation ([page-metamodel.md §8.2](../page-metamodel.md)). `FileUpload` must bind a `File` state field (`loom.file-upload-not-file-field`); it uploads to the api's `/files` endpoint and writes the returned `FileRef` back.

On React with `shadcn` a `SelectField` shows each option under a label and stores the option itself. An option written as text (`options: ["Small", "Large"]`) is its own label, translated through the catalog; enum values (`options: [Size.Small, Size.Large]`) show the enum's labels. Options read from data are shown as they are.

```ddd
page Inputs {
  route: "/inputs"
  state { name: string = ""  qty: int = 0  pw: string = ""  bio: string = ""  vis: string = ""  notify: bool = false  doc: File }
  derived pwOk: bool = pw.length >= 8
  body: Stack {
    Field { "Name", bind: name },
    NumberField { "Quantity", bind: qty },
    PasswordField { "Password", bind: pw, error: pwOk ? "" : "At least 8 characters" },
    MultilineField { "Bio", bind: bio },
    SelectField { "Visibility", bind: vis, options: ["Private", "Internal", "Public"] },
    Toggle { "Notifications", bind: notify },
    FileUpload { "Attachment", bind: doc }
  }
}
```

::: tabs frontend
== react
```tsx
const [name, setName] = useState<string>("");
const [qty, setQty] = useState<number>(0);
const [pw, setPw] = useState<string>("");
// …
const pwOk = useMemo(() => (pw.length >= 8), [pw]);
return (
  <Stack>
    <TextInput label={t("page.Inputs.inputLabel.4el6o6", "Name")} value={name} onChange={(e) => setName(e.currentTarget.value)} />
    <NumberInput label={t("page.Inputs.inputLabel.c75rso", "Quantity")} value={qty} onChange={(v) => setQty(typeof v === "number" ? v : 0)} />
    <PasswordInput label={t("page.Inputs.inputLabel.cf437c", "Password")} value={pw} onChange={(e) => setPw(e.currentTarget.value)} error={ (pwOk ? "" : "At least 8 characters") } />
    <Textarea label={t("page.Inputs.inputLabel.hi07w1", "Bio")} value={bio} onChange={(e) => setBio(e.currentTarget.value)} />
    <Select label={t("page.Inputs.inputLabel.la143p", "Visibility")} data={ ["Private", "Internal", "Public"] } value={vis} onChange={(v) => setVis(v ?? "")} />
    <Switch label={t("page.Inputs.inputLabel.fki4un", "Notifications")} checked={notify} onChange={(e) => setNotify(e.currentTarget.checked)} />
    <FileInput label={t("page.Inputs.inputLabel.417wqw", "Attachment")} clearable placeholder={ doc?.key ?? t("pack.mantine.chooseFile.ymjjdi", "Choose file") } onChange={async (f) => { if (!f) { setDoc(null); return; } const fd = new FormData(); fd.append("file", f); setDoc(await api.upload("/files", fd)); }} />
  </Stack>
);
```
== angular
```ts
readonly doc = signal<FileRef | null>(null);
// …
<label class="app-field"><span class="app-label">{{ t("page.Inputs.inputLabel.417wqw", "Attachment") }}</span><input type="file" (change)="onFileUploadTo($event, doc)" /></label>
// onFileUploadTo: sig.set(await api.uploadFile(file));
```
::: end

```heex
<%!-- phoenix — each input writes its state field back through a hoisted handle_event;
      FileUpload becomes allow_upload/3 + a progress callback --%>
<.input type="text" name="name" value={@name} label={pgettext("page.Inputs.inputLabel.4el6o6", "Name")} phx-change="update_name" />
<.input type="number" name="qty" value={@qty} label={pgettext("page.Inputs.inputLabel.c75rso", "Quantity")} phx-change="update_qty" />
<.input type="password" name="pw" value={@pw} label={pgettext("page.Inputs.inputLabel.cf437c", "Password")} phx-change="update_pw" />
<.input type="textarea" name="bio" value={@bio} label={pgettext("page.Inputs.inputLabel.hi07w1", "Bio")} phx-change="update_bio" />
```

```dart
// flutter — FileUpload picks with file_picker and POSTs a multipart request to /files
OutlinedButton.icon(icon: const Icon(Icons.upload_file), label: Text(t('page.Inputs.inputLabel.417wqw', 'Attachment')),
  onPressed: () async { final picked = await FilePicker.platform.pickFiles(withData: true); … setDoc(FileRef.fromJson(jsonDecode(resp.body) as Map<String, dynamic>)); }),
```

The inputs carry the `labelled: "associate"` a11y contract — every pack renders a real `<label>` association (Mantine's `label=`, a `<label>` wrapper on shadcn/Svelte, `<mat-label>` on Angular Material).

On React with `shadcn` an input may bind a state that can hold no value (`size: int?`): emptying it sets `null`, and `SelectField` offers "—" for it.

## `FilterBar` — the filters of a list

A `FilterBar` holds the controls that narrow a list. React with `shadcn` renders it; a frozen frontend or pack refuses it, and the parts that came with it, as `loom.target-frozen-unsupported`.

```ddd
page Board {
  route: "/board"
  state persist: url {
    q: string?  status: Status[]?  done: bool?  assignee: Person id?
    dueFrom: datetime?  dueBefore: datetime?  costTo: money?  pageNum: int = 1
  }
  body: Stack {
    FilterBar { page: pageNum,
      Field { "Search", bind: q },
      SelectField { label(Task.status), bind: status, multiple: true },
      SelectField { label(Task.done), bind: done },
      SelectField { label(Task.assignee), bind: assignee },
      DateRangeField { label(Task.due), from: dueFrom, before: dueBefore },
      NumberField { "Cost to", bind: costTo } },
    QueryView {
      of: CoreApi.findTask(q: q, status: status, done: done, assignee: assignee, dueFrom: dueFrom,
        dueBefore: dueBefore, costTo: costTo, page: pageNum, pageSize: 20),
      data: rows => For { each: rows, row => Text { row.title } } }
  }
}
```

```tsx
<FilterBar label={ t("chrome.filters", "Filters") } clearLabel={<>{t("chrome.clearFilters", "Clear")}</>}
  changed={ differs(q, undefined) || differs(status, undefined) || … }
  onClear={ () => { setQ(undefined); setStatus(undefined); …; setPageNum(1); } }>
  <div …><Label …>{t("page.Board.inputLabel.j0itop", "Search")}<DraftInput value={ q } none={ null } read={ (text) => text } onChange={ (v) => { setQ(v); setPageNum(1); } } /></Label></div>
  <div …><Label …>{t("Tasks.Task.field.status", "Status")}<ChoiceList value={ status } options={ ["Open","Done"].map((v) => ({ value: v, label: statusLabel(v) })) } none={ t("chrome.anyOption", "Any") } empty={ null } onChange={ (v) => { setStatus(v); setPageNum(1); } } /></Label></div>
  …
```

- **A change** puts the list back on its first page: `page:` names the state field of the page number, and both are set in one step. Where the page's [address holds its state](15-ui-pages-structure.md#state-in-the-address), that is one step Back undoes.
- **Typing**: `Field`, `NumberField` and the day inputs keep the text while it is typed and set the state after a pause of 300 ms, on Enter, or when the input is left. A text that is no value of the field is marked and not set; leaving the input puts the last value back.
- **Clear** sets every state the bar's controls bind to the value it starts with. The button shows while one of them differs.
- A `FilterBar` takes `Field`, `SelectField`, `NumberField`, `DateField`, `DateRangeField` and `Toggle`. Its words are chrome entries of the catalog (`chrome.filters`, `chrome.clearFilters`, `chrome.anyOption`).

These controls stand anywhere on a page, with or without a bar:

| Control | Binds | Shows |
|---|---|---|
| `SelectField` without `options:` | an enum, a `bool`, a reference (`Person id`) | the enum's values, Yes and No, or the records of the aggregate, as a form's picker does |
| `SelectField { …, multiple: true }` | a list (`Status[]`, `Status[]?`) | a menu with a tick per value |
| `DateField` | `date`, `date?` | a day input |
| `DateRangeField { from:, to: }` | two `date?` | two days, both included |
| `DateRangeField { from:, before: }` | two `datetime?` | two days in the user's time zone: `from:` is the start of the first day, `before:` the start of the day after the last one |

A select over a state that may hold no value has an option for that: "Any" in a `FilterBar`, "—" elsewhere. A binding of another type is `loom.ui-control-binding`.

## Design-pack divergence (`pack`)

The same React page under two packs. Mantine ships named components from `@mantine/core`; shadcn ships `<Input>` + `<Label>` from `@/components/ui/*` with Tailwind utility classes. The walker tree is identical — only the leaf rendering differs.

::: tabs pack
== mantine
```tsx
<Card withBorder padding="md">
  <Stack>
    <TextInput label={t("page.LayoutDemo.inputLabel.4el6o6", "Name")} value={draftName} onChange={(e) => setDraftName(e.currentTarget.value)} />
    <Switch label={t("page.LayoutDemo.inputLabel.vkb7an", "Editing")} checked={editing} onChange={(e) => setEditing(e.currentTarget.checked)} />
    <Divider />
  </Stack>
</Card>
// import { Card, Divider, Stack, Switch, TextInput } from "@mantine/core";
```
== shadcn
```tsx
<Card>
  <CardContent><div className="flex flex-col gap-4">
    <div className="flex flex-col gap-2"><Label>{t("page.LayoutDemo.inputLabel.4el6o6", "Name")}</Label><Input value={draftName} onChange={(e) => setDraftName(e.currentTarget.value)} /></div>
    <div className="flex items-center gap-2"><Switch checked={editing} onCheckedChange={(v) => setEditing(v)} /><Label>{t("page.LayoutDemo.inputLabel.vkb7an", "Editing")}</Label></div>
    <hr className="border-border" />
  </div></CardContent>
</Card>
// import { Card, CardContent } from "@/components/ui/card";
// import { Input } from "@/components/ui/input"; import { Label } from "@/components/ui/label";
```
::: end

Pack inventory: `ls designs/` — React `mantine` (v7/v9), `shadcn` (v3/v4), `mui` (v5/v7), `chakra` (v2/v3); Vue `vuetify`, `shadcnVue`; Svelte `shadcnSvelte`, `flowbite`; Angular `angularMaterial`, `primeng`, `spartanNg`; HEEx `coreComponents`, `daisyui`. Feliz (daisyUI) and Flutter (Material 3) are procedural packs with no `.hbs` layer ([design-packs.md](../design-packs.md)).

## `Chart` — grouped-projection series (every frontend)

A `Chart` plots a **grouped** query-time projection (`group by`) as a line or bar series. `kind:` is `"line"` or `"bar"` (kind-discriminated — there is no `LineChart`; `loom.chart-kind-invalid` otherwise), `of:` names the projection through an api handle, `x:`/`y:` are plain accessor lambdas over the declared row (`loom.chart-accessor-not-field`); a singleton projection has one row and nothing to chart (`loom.chart-of-not-grouped`).

On React with `shadcn` a chart's name for screen readers is `label:` (`Chart { …, label: "Revenue by region" }`), or "Bar chart, Revenue, Visibility", its kind and the labels of its two fields; the tooltip names the series by its field's label. All of them are catalog texts. A frozen target refuses `label:` (`loom.target-frozen-unsupported`) and keeps the name shown below.

```ddd
projection SalesByVisibility {
  visibility: Visibility
  productCount: int
  revenue: money
  from Product as p
  group by p.visibility
  select visibility = p.visibility, productCount = count(), revenue = sum(p.price)
}
// …
page Dash { route: "/dash"
  body: Chart { kind: "bar", of: Shop.SalesByVisibility, x: r => r.visibility, y: r => r.revenue } }
```

```tsx
// react (mantine) — the projection hook is hoisted like any read; the series is
// coerced with Number(): a money field parses into a Decimal, which no chart library plots
const salesByVisibility = useSalesByVisibility();
// …
<div role="img" aria-label="Bar chart of SalesByVisibility: revenue by visibility">
  <BarChart data={ (salesByVisibility.data ?? []).map((r) => ({ visibility: r.visibility, revenue: Number(r.revenue) })) } dataKey="visibility" series={[{ name: "revenue" }]} h={300} withLegend />
</div>
```

```heex
<%!-- phoenix — rows are already a server assign; Chart draws inline SVG, no JS --%>
defp load_sales_by_visibility(socket) do
  Lv.Shop.QueryProjections.SalesByVisibility.run(current_user)
  |> Enum.map(fn row -> %{visibility: row.visibility, product_count: row.productCount, revenue: row.revenue} end)
end
…
<LvWeb.Components.Chart.chart kind="bar" rows={@sales_by_visibility} x={:visibility} y={:revenue} label="Bar chart of SalesByVisibility: revenue by visibility" />
```

```fsharp
// feliz — View.chart draws inline SVG from the decoded list
(View.chart true "Bar chart of SalesByVisibility: revenue by visibility" model.SalesByVisibility (fun r -> string r.visibility) (fun r -> float r.revenue))
```

```dart
// flutter — AppChart is a CustomPainter in lib/chart.dart
AppChart(isBar: true, label: "Bar chart of SalesByVisibility: revenue by visibility",
  points: (salesByVisibilityRead.asData?.value ?? const []).map((r) => AppChartPoint(r.visibility.toString(), (r.revenue as num).toDouble())).toList()),
```

All targets carry the same a11y contract — `role="img"` (`Semantics(image: true)` on Flutter) with the derived accessible name. The eight React packs each ship a `primitive-chart` template binding their own library (`@mantine/charts`, `@mui/x-charts`, recharts for shadcn/chakra), pulled into `package.json` only when a page charts; Vue, Svelte and Angular render a generated dependency-free `LoomChart` component from one `primitive-chart.hbs` in the framework's shared template layer (`vue/`, `sveltekit/`, `angular/`). `loom.target-unsupported#chart` names no shipping frontend today — it is the seam a new frontend gates on.

## The form family — `CreateForm`, `OperationForm`, `WorkflowForm`, `DestroyForm`

`CreateForm { <Api>.create<Aggregate> }` introspects the aggregate's create input and emits one input per field, dispatched by type: `string` → text, `enum` → select, `bool` → switch (`bool?` → a select with "—", yes and no), `int` → integer input, `money` → a decimal text input holding a `Decimal`, `datetime` → `datetime-local`, `File` → file input, `X id` → a picker over the target's `derived display`. The shell wires the submit to the `create` mutation with zod validation, a success toast, a redirect to the new record, and RFC-7807 field-error mapping. Extra arguments are gated: `fields:` is not a knob (`loom.page-primitive-unknown-arg`), and a hand-written create request is checked field by field (`loom.create-unknown-field`, `loom.create-server-field`, `loom.create-field-type`). The aggregate must serve a create (a `create` member, or `has crud`); a `CreateForm` over one that does not is `loom.create-form-no-create`. A field whose default the server would fill (`now()`, or an expression over `currentUser`) opens pre-filled with that value, stays editable, and is sent as shown: `placedAt: datetime = now()` is stored as the time the form showed. With no signed-in user a `currentUser` default is left blank and the server fills it.

```ddd
page ProductNew {
  route: "/products/new"
  body: Stack {
    Heading { "Create product", level: 2 },
    Card { CreateForm { SalesApi.createProduct, testid: "products-new" } }
  }
}
```

A pre-filled `now()` on a `date` or `datetime` field is the browser's local date or time.

On React with the shadcn pack:

- A number or money input is parsed by one rule: text that does not parse is refused in its own field (surrounding spaces are trimmed).
- A blank required number is a value, `0` (`"0"` for money), and the server decides whether it is valid; an operation form refuses it at the field. A required reference picker with nothing selected blocks the submit. Client-side rule checks run on blank fields too.
- A `File[]` field (React on `shadcn`) uploads each picked file and lists them, each with "Remove"; a submit waits for the uploads.
- A blank optional field is sent as `null`, never `0` or `""`, on create and update alike, so clearing it on an update form clears the stored value.
- A refusal that names no field (403, 409, 5xx) shows one message on the form, never an app-wide banner.

On the web frontends a refused `DestroyForm` or action button shows a toast with the server's message, and the page stays as it was.

For `aggregate Product { name: string  visibility: Visibility  active: bool  price: money  createdAt: datetime  stock: int }`:

::: tabs frontend
== react
```tsx
// React, shadcn
const create = useCreateProduct();
const form = useForm<CreateProductFormState, unknown, CreateProductRequest>({
  resolver: zodResolver(CreateProductRequest),
  defaultValues: { name: "", visibility: undefined!, active: false, price: "0", createdAt: "", stock: 0 },
});
// …
<form onSubmit={form.handleSubmit(async (values) => {
        try {
          const created = await create.mutateAsync(values);
          sonnerToast.success(t("chrome.created.Product", "Product created"));
          navigate(`/product/${created.id}`);
        } catch (e) {
          applyServerErrors({ error: e, setError: form.setError, fieldMap: {} as const, fields: Object.keys(form.getValues()) });
        }
      })} data-testid="products-new">
  <div className="flex flex-col gap-4">
    <FormField control={form.control} name="name" render={({ field }) => (
      <FormItem>
        <FormLabel>{ t("Sales.Product.field.name", "Name") }</FormLabel>
        <FormControl><Input data-testid="products-new-input-name" {...field} value={(field.value as string) ?? ""} /></FormControl>
        <FormMessage />
      </FormItem>
    )} />
    {/* … one FormField per input … */}
    <FormFailure error={form.formState.errors.root?.submit} testid="products-new-error" />
    <Button type="submit" disabled={ create.isPending } data-testid="products-new-submit">{t("Sales.Product.op.create", "Create")}</Button>
  </div>
</form>
```

A refusal that names a field shows under that input; any other shows in the form's own `FormFailure`, with no notification.
== vue
```vue
<!-- a useAppForm composable drives the same field set -->
const form = useAppForm(CreateProductRequest, { name: "", visibility: "Private", active: false, price: new Decimal("0"), createdAt: "", stock: 0 });
// …
<v-form @submit.prevent='form.handleSubmit(async (vals) => { const out = await create.mutateAsync(vals); pushToast("Product created"); navigate(`/products/${out.id}`); })($event)' data-testid="products-new">
  <v-text-field label="Name" v-model="form.values.name" :error-messages='form.errors["name"]' />
  <v-select label="Visibility" :items='["Private","Internal","Public"]' v-model="form.values.visibility" :error-messages='form.errors["visibility"]' />
  <v-switch label="Active" v-model="form.values.active" :error-messages='form.errors["active"]' />
  <v-text-field label="Price" inputmode="decimal" :model-value="String(form.values.price ?? '0')" @update:model-value="(v) => form.values.price = String(v || '0')" :error-messages='form.errors["price"]' />
  <v-text-field label="Created At" v-model="form.values.createdAt" type="datetime-local" :error-messages='form.errors["createdAt"]' />
  <v-text-field label="Stock" type="number" step="1" :model-value="form.values.stock" @update:model-value="(v) => form.values.stock = Math.trunc(Number(v)) || 0" :error-messages='form.errors["stock"]' />
  <v-btn type="submit" color="primary" variant="flat" :loading="create.isPending">Create</v-btn>
</v-form>
```
::: end

```heex
<%!-- phoenix — a changeset-backed <.simple_form> --%>
socket |> assign(:form, Lv.Shop.change_product(%Lv.Shop.Product{}) |> to_form())
…
<.simple_form for={@form} phx-submit="save_product" data-testid="products-new">
```

`OperationForm { p.archive }` (the instance spelling — `p` is a loaded record) renders the operation's parameter set as a form; it is usually hosted in a `Modal` behind a trigger button, which is exactly what the scaffold's Detail page emits per public operation:

```ddd
data: p => Modal { trigger: Button { "Archive…" }, title: "Archive product", OperationForm { p.archive } }
```

```tsx
// react — the form is hoisted to module scope and opened through @mantine/modals
function openArchiveModal(mut: ReturnType<typeof useArchiveProduct>): void {
  modals.open({ title: t("page.ProductDetail.modalTitle.umy5vy", "Archive product"),
    children: <ArchiveForm mut={mut} onClose={() => modals.closeAll()} /> });
}
// …
<Button variant="filled" onClick={() => openArchiveModal(archive)}>{t("page.ProductDetail.button.v0v5o9", "Archive…")}</Button>
```

```heex
<.button phx-click={show_modal("product-op-archive-modal")}><%= pgettext("page.ProductDetail.button.v0v5o9", "Archive…") %></.button>
<.modal id="product-op-archive-modal">
  <:title><%= pgettext("page.ProductDetail.modalTitle.umy5vy", "Archive product") %></:title>
  <.simple_form for={@archive_form} phx-change="validate_archive" phx-submit="submit_archive">
```

```dart
// flutter — showDialog around the generated ArchiveProductForm
ElevatedButton(onPressed: () => showDialog(context: context, builder: (dialogContext) => AlertDialog(title: Text(t('page.ProductDetail.modalTitle.umy5vy', 'Archive product')), content: SizedBox(width: double.maxFinite, child: SingleChildScrollView(child: ArchiveProductForm(id: id))))), child: Text(t('page.ProductDetail.button.v0v5o9', 'Archive…'))),
```

The dialog's submit button names the operation, and no other control in the dialog shares its accessible name. Where the target renders a dismiss button beside it (the React, Svelte and Angular packs), that button says **Cancel**, or **Go back** when the operation is itself named `cancel`. Where the pack's dialog has a corner close icon (mantine, shadcn, shadcnVue, chakra v2, and the HEEx `.modal`), the icon is named **Close**, or **Close dialog** when the operation is itself named `close`. All four labels are catalogued chrome (`chrome.cancel`, `chrome.goBack`, `chrome.close`, `chrome.closeDialog`), derived by one rule (`opDialogChrome`).

```ddd
aggregate Appointment { … operation cancel(reason: string) when status == Requested { status := Cancelled } }
```

```tsx
// react/mantine — the scaffolded Detail page's cancel dialog footer
<Button variant="default" onClick={onClose}>{t("chrome.goBack", "Go back")}</Button>
<Button type="submit" loading={mut.isPending} data-testid="appointments-op-cancel-submit">Cancel</Button>
// … and an `operation close()` dialog's corner icon
modals.open({ title: t("page.Detail.modalTitle.l0xxoj", "Close"),
  closeButtonProps: { "aria-label": t("chrome.closeDialog", "Close dialog") }, … });
```

```heex
<.modal id="order-op-close-modal" close_label={pgettext("chrome.closeDialog", "Close dialog")}>
```

On React with the shadcn pack the form names a write of an api: any route but a `GET`, whatever its handler's body does. **It shows the fields of the record the route sends, and a value given in the call is sent and not asked** ([D-FORM-BINDS-ACTION](../decisions/D-FORM-BINDS-ACTION.md)):

```ddd
command AddOrderLine { id: Order id, product: Product id, qty: int }
route POST "/orders/{id}/add_line" send Orders.AddOrderLine

OperationForm { SalesApi.addOrderLine(id: id) }                    // asks for product and qty
OperationForm { SalesApi.addOrderLine(id: id, product: row.id) }   // asks for qty
OperationForm { SalesApi.importOrder }                             // nothing given: asks for every field
```

```tsx
// the second one, inside a `For` over products
<AddOrderLineDialog mutation={ addOrderLine } given={ { id: id ?? "", product: row.id } } />
```

A field opens on the value of the same name and type in the record the page holds, when the call gives that record's id: `id: id` in the `QueryView` that read it, whatever route or handler answered it, or `id: o.id`. The record is the one the request's `id` names; without an `id`, the one every id in the route's path names.

A required field that changes a stored value the form cannot show opens blank, and a blank submit is refused at that field ("Required"), so no `0` and no `""` replaces a value nobody saw. That is a field the record answers `null` for (empty, or masked from this caller), one the response leaves out or the page holds no record of, and a `secret` one. An optional field of the last three kinds says beside it that a value may be stored, and only its "Clear the stored value" button sends `null`. The aggregate's own `update` is a merge patch, so such a field left blank stays out of the request and the stored value stays. A cleared number, in a list's row too, is refused in the same way; a text the user saw and cleared is sent as `""`.

A given value must fit its field: `null` or a value that may be absent for a required field (a masked one included), a decimal for an `int` and a text for an id are refused (`loom.api-call-argument`), and so is a generated operation named without its `id`. A refusal shows at its field, and one about a given value at the foot of the form. Two forms of one write on a page each take a `testid:`, or the second is numbered (`orders-op-decide-2`). A write with no aggregate operation behind it is labelled by its own name (`Add Order Line`); a `Modal`'s trigger and title replace that.

A workflow's named start is such a write: `OperationForm { StockApi.fillRestock, onResult: … }` asks for the parameters of `create fill(…)` and sends them to `POST /workflows/restock/fill`. `WorkflowForm` takes the workflow's own start alone (`StockApi.startRestock`).

The form never takes its record from the page by itself: `OperationForm { ShopApi.archiveProduct(id: id) }` names the page's `:id` route param, and a hand-written command named with nothing given asks for its `id` as for any other field, so the user picks the record. `id` on a page whose route has none, or in a component without an `id` parameter, is refused (`loom.op-form-needs-route-id`). `then:` says what the page does once the write has succeeded and the dialog has closed, as on `DestroyForm`: `OperationForm { SalesApi.scrapOrder(id: id), then: navigate(Orders.List()) }`. On every form and on `Action` it is one effect, `navigate(<Page>)`, `toast(<text>)` or the name of an action of the page (`loom.page-primitive-arg-invalid`), and it replaces what the form does by itself: the success toast, and a create's jump to the new record. A `Modal` has two shapes that do not combine everywhere: the **trigger** shape above, and the **state-controlled** shape `Modal { …children, open: <stateBool> }` (a children container, dialog title via `title:`). Putting an `OperationForm` inside the controlled shape is an error on React, Vue, Svelte and Flutter (`loom.modal-controlled-op-form-unsupported`); an extra positional next to the op form is `loom.page-primitive-extra-children#modal-op-form`. `WorkflowForm { <Api>.start<Wf> }` and `DestroyForm { <Api>.destroy<Aggregate>(id: id), then: navigate(Page) }` follow the create shape over a workflow start / the aggregate's canonical destroy ([page-metamodel.md §9](../page-metamodel.md), [13-workflows](13-workflows.md)). A start parameter typed as a union (`payload Pay = Card or Cash`) is a select of its variants and the inputs of the chosen one. `DestroyForm` names the api's delete and the record it deletes, as `OperationForm` does (`id: id` is the page's `:id`, `id: row.id` a row's); it confirms through the pack's dialog, and navigates to `then:` (default: the aggregate's list route). It takes the write at the aggregate's destroy route (`DELETE /products/{id}`), the canonical `destroy { }` (`has crud` gives one) or a command of yours that asks for nothing but the `id`; `CreateForm` takes the write at its create route (`POST /products`) in the same way. Over any other write use `OperationForm`; without its `id` the form is refused (`loom.api-call-argument`).

```ddd
workflow registerProduct {
  create(name: string) { send CreateProduct { name: name, price: 0.0 } }
}
// …
page ProductNew { route: "/products/register" body: WorkflowForm { ShopApi.startRegisterProduct, testid: "register" } }
page ProductDetail(id: Product id) {
  route: "/products/:id"
  body: QueryView { of: ShopApi.getProductById(id: id), single: true,
    data: p => Stack { Heading { p.name, level: 2 }, DestroyForm { ShopApi.destroyProduct(id: id), then: navigate(Home) } } }
}
```

```tsx
// react — pages/product-new.tsx: the workflow's create(…) params are the field set
const run = useRegisterProductWorkflow();
<form onSubmit={handleSubmit(async (vals) => {
  await run.mutateAsync(vals);
  notifications.show({ color: "green", message: "Register Product completed" });
  navigate("/workflows");
})} data-testid="register">
  <TextInput label="Name" {...register("name")} data-testid="register-input-name" error={errors.name?.message} />
  <Button type="submit" loading={ run.isPending } data-testid="register-submit">Run</Button>

// react — pages/product-detail.tsx: DestroyForm is one confirm-then-delete button
const deleteProduct = useDeleteProduct();
<Button onClick={() => { if (window.confirm(t("chrome.deleteConfirm.Product", "Delete this product?"))) void deleteProduct.mutateAsync(id ?? "").then(() => { navigate("/"); }); }}
  loading={deleteProduct.isPending} data-testid="products-destroy">{t("chrome.deleteEntity.Product", "Delete Product")}</Button>
```

```heex
<%!-- phoenix — product_new_live.ex.  The HEEx workflow form ships a single
      `_placeholder` input instead of the create(…) params (`heex-form.ts`) --%>
<.simple_form for={@form} phx-submit="run_register_product" data-testid="register">
  <.input field={@form[:_placeholder]} label="Field" />
  <:actions><.button type="submit" data-testid="register-submit">Submit</.button></:actions>
</.simple_form>

<%!-- product_detail_live.ex --%>
def handle_event("destroy_product", %{"id" => id}, socket) do
  Lv.Shop.destroy_product!(id)
  {:noreply, socket |> put_flash(:info, "Delete succeeded") |> push_navigate(to: ~p"/products")}
end
…
<.button phx-click="destroy_product" phx-value-id={@id} data-confirm="Delete this product? This cannot be undone." class="btn-danger">Delete Product</.button>
```

### What a page's write is about

On React with the `shadcn` pack, every write of a page goes out through a *draft*: a form's from when it opens, a button's from when it is pressed. A draft fixes the record, the version its values come from and the `Idempotency-Key`, and none of them follows the page when it loads a newer record. The version belongs to `update`, the one operation a page sends with `If-Match`.

```tsx
// src/pages/invoices/detail.tsx — an operation dialog
const [draft, setDraft] = useState<ReturnType<typeof mutation.begin>>();
const setOpen = (opening: boolean) => {
  if (opening) form.reset({ to: "" });
  setDraft(opening ? mutation.begin({ id }) : undefined);
};
// … onSubmit
await draft.send(values);

// an Action button, and an awaited operation
<Button onClick={() => bumpInvoice.click({ id: invoice.data?.id ?? "" }, {})} …>
await payInvoice.press({ id: inv }).send({ amount: due });
```

- A double click sends one write.
- `then:` and `navigate(…)` after a write run only while the user is still on the page.
- When the answer is lost, the form or toast says "Could not reach the server. Try again.", and the next press decides by its values:

| The next press | What happens |
| --- | --- |
| the same values | the same request again, under its key: the server answers what it stored, or runs it if it never arrived |
| other values, and the old request succeeds when it is repeated | "Your first save went through. What you changed since then is not saved yet." The new values are not sent; the form keeps them, and a create form links to the record |
| other values, and the server refuses the old request | nothing was saved, so the new values go out |
| still no answer, or the first request still runs | the message stays, and nothing else is sent |
| nobody can tell: the user signed in again as someone else, 12 hours have passed, the refusal names no reason, or other values were given and the old request fails with a 5xx once more | "This may already have been saved. Check before you save it again." Nothing is sent; the next press is a new write |

The server keeps a key for 24 hours ([request dedupe](14-apis-storage-resources-channels.md#request-dedupe-idempotency-key)). A server that keeps no keys (a frozen backend) would run a repeat again, so there the last row holds for every press after a lost answer. Closing a dialog or leaving the page ends its draft, so an equal write made on purpose afterwards is a write of its own.

## `QueryView` — async data branching

`QueryView { of:, loading:, error:, forbidden:, empty:, data: rows => … }` reads a query — `<api>.<Agg>.all`, `.byId(id)`, `.history(id)` on a change-audited aggregate, a declared `find` (including the paged find `pagedHandler` synthesizes — `findAllBy<Criterion>` / `page<Retrieval>` — which a JSX frontend can read only when an api its backend serves routes it, e.g. via `pagedRoute`; otherwise `loom.ui-read-unresolved#unrouted`), or a projection — and renders one of four arms by state. That list is CLOSED: an `of:` naming anything else is refused with `loom.ui-read-unresolved`, which names what the aggregate does expose. (It is an error on every target because the failure was not: the JSX clients imported a hook that was never emitted, while Phoenix LiveView substituted the unfiltered `list_<agg>s()` and rendered every row silently.) `single: true` marks a one-record read (derived anyway from `byId` / a `T?` find); `paged: true` binds the **envelope** instead of the rows (§9.2 of [page-metamodel.md](../page-metamodel.md)). A list read answers one page, so a `Table` over it declares its pager: page state, the state passed to the read, and the page count the server returned. A `Table` that binds the rows and declares no pager is refused (`loom.table-paged-read`), because the rows after the first page could not be reached; the quick fix writes the form below, and `node scripts/codemod-paged-table.mjs <files…>` applies it to whole files:

```ddd
page Products {
  route: "/products"
  state { pageNum: int = 1, sortKey: string = "", sortDir: string = "asc" }
  body: QueryView {
    of: ShopApi.listProducts(page: pageNum, pageSize: 20, sortKey: sortKey, sortDir: sortDir),
    paged: true,
    loading: Skeleton { count: 5 },
    error: Alert { "Couldn't load products" },
    empty: Empty { "No products yet." },
    data: rows => Paper { Table {
      rows: rows.items, striped: true,
      page: pageNum, sortKey: sortKey, sortDir: sortDir, serverPaged: true, totalPages: rows.totalPages,
      Column { "ID", o => IdLink { o.id, of: Product }, sortable: true, field: "id" },
      Column { "Name", o => Text { o.name }, sortable: true, field: "name" },
      Column { "Visibility", o => EnumBadge { o.visibility }, sortable: true, field: "visibility" },
      Column { "Price", o => Money { o.price, currency: "USD" }, sortable: true, field: "price" },
      Column { "Created", o => DateDisplay { o.createdAt }, sortable: true, field: "createdAt" }
    } }
  }
}
```

::: tabs frontend
== react
```tsx
const [pageNum, setPageNum] = useState<number>(1);
const [sortKey, setSortKey] = useState<string>("");
const [sortDir, setSortDir] = useState<string>("asc");
const products = useProductList({ page: pageNum, pageSize: 20, sort: sortKey, dir: sortDir });
return (
  <>
    { products.isLoading && (<Stack gap="xs" aria-hidden="true">{ /* 5 × <Skeleton/> */ }</Stack>) }
    { products.isError && (<Alert color="red" variant="light">{t("page.Products.alert.qx0ntz", "Couldn't load products")}</Alert>) }
    { products.data && products.data.items.length === 0 && (
      <Center mih={200}><Text c="dimmed">{t("page.Products.empty.nnvlb2", "No products yet.")}</Text></Center>
    ) }
    { products.data && products.data.items.length > 0 && (
      <Paper p="md">
        <><Table striped>
          <Table.Thead><Table.Tr>
            <Table.Th><button type="button" onClick={() => { /* toggle sortKey/sortDir for "id" */ }}>{t("page.Products.columnHeader.o4495s", "ID")}{sortKey === "id" ? (sortDir === "asc" ? " ↑" : " ↓") : ""}</button></Table.Th>
            {/* … one sortable header per column */}
          </Table.Tr></Table.Thead>
          <Table.Tbody>
            { products.data.items.map((row) => (
              <Table.Tr key={ row.id }>
                <Table.Td><RouterLink to={`/products/${ row.id }`}><IdValue id={ row.id } /></RouterLink></Table.Td>
                <Table.Td><Text>{row.name}</Text></Table.Td>
                <Table.Td><Badge tt="none">{ row.visibility }</Badge></Table.Td>
                <Table.Td><MoneyValue value={ row.price } currency="USD" /></Table.Td>
                <Table.Td><DateTimeValue iso={ row.createdAt } /></Table.Td>
              </Table.Tr>
            )) }
          </Table.Tbody>
        </Table>
        <div data-testid="pager"><button type="button" disabled={pageNum <= 1} onClick={() => setPageNum(pageNum - 1)}>{t("chrome.prev", "Prev")}</button><span>{t("chrome.pageOf", "Page {page} of {pages}", { page: pageNum, pages: Math.max(1, products.data.totalPages) })}</span><button type="button" disabled={pageNum >= Math.max(1, products.data.totalPages)} onClick={() => setPageNum(pageNum + 1)}>{t("chrome.next", "Next")}</button></div></>
      </Paper>
    ) }
  </>
);
```
== vue
```vue
const productList = reactive(useProductList(() => ({ page: pageNum.value, pageSize: 20, sort: sortKey.value, dir: sortDir.value })));
// …
<div>
  <template v-if="productList.isLoading">…skeleton…</template>
  <template v-if="productList.isError"><v-alert color="red" variant="tonal">{{ t("page.Products.alert.qx0ntz", "Couldn't load products") }}</v-alert></template>
  <template v-if="productList.data && productList.data.items.length === 0">
    <div class="d-flex align-center justify-center text-medium-emphasis" style="min-height: 200px">{{ t("page.Products.empty.nnvlb2", "No products yet.") }}</div>
  </template>
  <template v-if="productList.data && productList.data.items.length > 0">
    <v-card variant="outlined" class="pa-4"><v-table striped="even">
      <thead><tr><th><button type="button" @click="sortKey === 'id' ? (sortDir = sortDir === 'asc' ? 'desc' : 'asc') : (sortKey = 'id', sortDir = 'asc')">{{ t("page.Products.columnHeader.o4495s", "ID") }}…</button></th><!-- … --></tr></thead>
      <tbody>
        <tr v-for="(row) in productList.data.items" :key="row.id">
          <td><router-link :to="`/products/${ row.id }`" :title="row.id">{{ shortId(row.id) }}</router-link></td>
          <td><div>{{ row.name }}</div></td>
          <td><v-chip size="small">{{ row.visibility }}</v-chip></td>
          <td><span>{{ formatMoney(row.price, "USD") }}</span></td>
          <td><span>{{ formatDateTime(row.createdAt) }}</span></td>
        </tr>
      </tbody>
    </v-table><!-- pager --></v-card>
  </template>
</div>
```
== svelte
```svelte
const productList = useProductList(() => ({ page: pageNum, pageSize: 20, sort: sortKey, dir: sortDir }));
// …
{#if productList.isLoading}
    …skeleton…
  {:else if productList.isError}
    <div role="alert" class="…">{t("page.Products.alert.qx0ntz", "Couldn't load products")}</div>
  {:else if (productList.data?.items ?? []).length === 0}
    <div class="flex min-h-[200px] items-center justify-center"><p class="text-sm text-muted-foreground">{t("page.Products.empty.nnvlb2", "No products yet.")}</p></div>
  {:else if productList.data}
    <div class="rounded-lg border bg-card p-4 shadow-sm">
      <div class="w-full overflow-auto"><table class="w-full caption-bottom text-sm">
        <tbody>
          {#each (productList.data.items ?? []) as row (row.id)}
            <tr class="border-b transition-colors hover:bg-muted/50">
              <td class="p-2 align-middle"><a href={`/products/${ row.id }`} class="text-primary hover:underline"><code title={ row.id }>{formatId(row.id)}</code></a></td>
              <td class="p-2 align-middle"><p class="text-sm leading-relaxed">{row.name}</p></td>
              <td class="p-2 align-middle"><span class="…">{ row.visibility }</span></td>
              <td class="p-2 align-middle"><span class="tabular-nums">{formatMoney(row.price, "USD")}</span></td>
              <td class="p-2 align-middle"><span title={ row.createdAt }>{formatDateTime(row.createdAt)}</span></td>
            </tr>
          {/each}
        </tbody>
      </table></div>
      <!-- pager -->
    </div>
{/if}
```
== angular
```ts
readonly productList = useProductList(() => ({ page: this.pageNum(), pageSize: 20, sort: this.sortKey(), dir: this.sortDir() }));
// …
@if (productList.isLoading()) { …skeleton… }
@if (productList.isError()) { <div class="app-alert app-alert-red" role="alert"><div class="app-alert-message">{{ t("page.Products.alert.qx0ntz", "Couldn't load products") }}</div></div> }
@if (!productList.isLoading() && !productList.isError() && (productList.data()?.items ?? []).length === 0) {
  <div class="app-empty">{{ t("page.Products.empty.nnvlb2", "No products yet.") }}</div>
}
@if ((productList.data()?.items ?? []).length > 0) {
  <div class="app-paper">
    <table class="app-table app-table-striped">
      <tbody>
        @for (row of productList.data()!.items; track row.id) {
          <tr><td><a class="app-anchor" [routerLink]='"/products/" + row.id'>{{ shortId(row.id) }}</a></td>
              <td><div>{{ row.name }}</div></td><td><span class="app-badge">{{ row.visibility }}</span></td>
              <td><span>{{ formatMoney(row.price, "USD") }}</span></td><td><span>{{ formatDateTime(row.createdAt) }}</span></td></tr>
        }
      </tbody>
    </table>
    <!-- pager -->
  </div>
}
```
::: end

React renders four short-circuit expressions; Vue sibling `<template v-if>`s; Svelte one `{#if}/{:else if}` chain; Angular `@if` blocks over signals. Phoenix loads the page in `handle_params/3` (`Lv.Shop.list_products(page_num, 20, sort_key, sort_dir)`) and re-queries on `"__sort"` / `"__page"` events; Flutter wraps a Riverpod `FutureProvider` in `AsyncValue.when(loading/error/data)`; Feliz decodes into a `Remote<'T list>` Model field. A `QueryView` over a projection is only admitted for an unkeyed query-time projection (`loom.ui-projection-read-unsupported`).

### `forbidden:` — a read the server refuses

The optional `forbidden:` arm shows in place of `error:` when the read answers 403. Without it a refused read shows `error:`, as any failure does. `forbidden: null` shows nothing, which leaves a section out for a caller who may not read it; the scaffolded History section over a paged history is written this way.

```ddd
QueryView {
  of: SalesApi.getOrderHistory(id: id, page: 1, pageSize: 20), paged: true,
  error: Alert { "Couldn't load history" },
  forbidden: Text { "Ask an owner for access." },
  data: entries => Timeline { of: entries.items }
}
```

```tsx
{ getOrderHistory.error instanceof ApiError && getOrderHistory.error.status === 403 && (
  <p>{t("…", "Ask an owner for access.")}</p>
) }
{ getOrderHistory.isError && !(getOrderHistory.error instanceof ApiError && getOrderHistory.error.status === 403) && (
  <Alert variant="destructive">…</Alert>
) }
```

It renders on React with the `shadcn` pack; any other ui framework or design pack refuses it (`loom.target-frozen-unsupported`).

## `Table`, `Column` and `DataGrid`

On React with `shadcn`, `striped: true` shades every other row, and `sticky: true` keeps the header in view: from tablet width up, a table taller than the window scrolls inside its own box, 80% of the window's height, which the keyboard scrolls too. A shorter table, a phone and a printed page show no box. A row always lights up under the pointer, with or without `highlight:`.

`Table { rows:, …Column }` is the portable grid: single-column sort (`Column { …, sortable: true, field: "name" }`), server or client paging (`page:` / `pageSize:` / `serverPaged:` / `totalPages:`), and one client-side substring `filter: <stateField>`. The filter renders on the six `walkBody` frontends only (`loom.table-filter-unsupported` on Phoenix) and only on a client-paged table — on a server-paged one it would narrow the current page rather than the result set (`loom.table-filter-server-paged`); a `Table { rows: rows, filter: q }` over a list read has no pager and is `loom.table-paged-read`.

On React, `rows:` (and the `each:` of a `For`) also takes a read itself: `Table { rows: SalesApi.listOrders(page: p, pageSize: 10), … }` is that table inside `QueryView { of: SalesApi.listOrders(page: p, pageSize: 10), data: rows => … }`. Write the `QueryView` to say what shows while the read loads, fails or finds nothing. A list read that passes no page is `loom.table-paged-read` here too.

`key: r => r.item` names what tells one row from another: a string, a whole number, an enum value or an id read off the row (`loom.table-key-invalid` otherwise). Without it a row keys on its `id`, and a row that has none (a projection's, a value object's) on its position:

```ddd
Table { rows: rows, key: r => r.code, Column { "Code", r => Text { r.code } } }
```

```tsx
<TableRow key={ row.code }>
```

The older `keyExpr: "row.code"` is refused with `loom.removed-table-key-expr`.

The search box of a client-side `Table` matches every field of the row on React, Vue, Svelte and Angular, with no override; Feliz and Flutter search the displayed columns. For a server-paged table, declare a query with a text parameter.

`DataGrid` swaps the hand-rolled controls for a TanStack Table row model — multi-column sort, per-column filters, column visibility, client pagination, optional row selection — and is emitted as a hoisted child component (`<CustomersGrid rows={…} />`):

```ddd
state { picked: string[] }
// …
QueryView { of: SalesApi.listCustomers(), data: rows => DataGrid {
  Column { "Name", o => o.name, sortable: true, filterable: true },
  Column { "Tier", o => o.tier, sortable: true },
  rows: rows, selection: picked, multiSort: true, columnVisibility: true, pageSize: 25, testid: "customers-grid" } }
```

The view around a grid reads every page of the list on React, so sorting and filtering cover all rows. So does a view whose `data:` body uses `rows` as the list: counts it (`rows.count`), filters it or repeats it with `For`. Such a view loads every row the caller may read, and a large list belongs in a paged `Table`. A body that reads the page itself (`rows.total`), or a call that passes `page:`, keeps its one page.

`selection:` must name a `string[]` field of the page's `state` (`loom.datagrid-selection-not-state`, `loom.datagrid-selection-not-array`). It ships on react, vue, svelte, angular and feliz; Phoenix (no client row model) and Flutter (no JS runtime) reject it with `loom.target-unsupported#datagrid` — use `Table`, whose sort and paging are server-driven there. The 15 JS packs each ship a `primitive-data-grid.hbs` for the chrome. Full design notes: [page-metamodel.md §9.1](../page-metamodel.md).

## `For` — list comprehension

`For { each: <coll>, empty?: <markup>, <item> => <markup> }` emits the item lambda once per element; it is a child primitive (nest it in a container). The optional `empty:` arm renders when the collection is empty. The item can be used bare (`Badge { tag }`) or through member access.

```ddd
Stack {
  For { each: ["alpha", "beta"], empty: Empty { "No tags" }, tag => Badge { tag } }
}
```

::: tabs frontend
== react
```tsx
<>{["alpha", "beta"].length === 0 ? (
  <Center mih={200}><Text c="dimmed">{t("page.Lists.empty.8e7r1j", "No tags")}</Text></Center>
) : (
  ["alpha", "beta"].map((tag, tagIdx) => (
  <Fragment key={tagIdx}>
    <Badge>{tag}</Badge>
  </Fragment>
))
)}</>
```
== vue
```vue
<template v-for='(tag, tagIdx) in ["alpha", "beta"]' :key="tagIdx">
  <v-chip size="small">{{ tag }}</v-chip>
</template>
<template v-if='!["alpha", "beta"].length'>
  <div class="d-flex align-center justify-center text-medium-emphasis" style="min-height: 200px">{{ t("page.Lists.empty.8e7r1j", "No tags") }}</div>
</template>
```
== svelte
```svelte
{#each ["alpha", "beta"] as tag, tagIdx (tagIdx)}
  <span class="inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold">{tag}</span>
{:else}
  <div class="flex min-h-[200px] items-center justify-center"><p class="text-sm text-muted-foreground">{t("page.Lists.empty.8e7r1j", "No tags")}</p></div>
{/each}
```
== angular
```ts
@for (tag of ["alpha", "beta"]; track $index) {
  <span class="app-badge">{{ tag }}</span>
} @empty {
  <div class="app-empty">{{ t("page.Lists.empty.8e7r1j", "No tags") }}</div>
}
```
::: end

```heex
<%= if Enum.empty?(["alpha", "beta"]) do %>
  <.empty><%= pgettext("page.Lists.empty.8e7r1j", "No tags") %></.empty>
<% else %>
  <%= for tag <- ["alpha", "beta"] do %>
    <.badge><%= tag %></.badge>
  <% end %>
<% end %>
```

```dart
if (['alpha', 'beta'].isEmpty) Center(child: Padding(padding: const EdgeInsets.all(32), child: Text(t('page.Lists.empty.8e7r1j', 'No tags')))) else ...['alpha', 'beta'].map((tag) => Chip(label: Text('${tag}'), visualDensity: VisualDensity.compact)),
```

The list key is the loop index (`tagIdx` / `$index`). Inline stdlib collection ops on the collection render through each frontend's own seam (`orders.where(o => …)`, `.map(…)`, `.sortBy(…)`, …; the full list is in [`page-metamodel.md` §8.1](../page-metamodel.md#81-inline-collection-ops)); the backend-only ops are rejected (`loom.frontend-collection-op-unsupported`), and a host-language method such as `.filter(…)` is an unknown member (`loom.unknown-member`).

## `match` in markup — the ternary/block split

`match { pred => value, … else => value }` is the predicate-arm conditional; without `else` it shows nothing when no arm holds. In body position it is where React and everyone else part ways: React renders a markup-valued ternary, the rest emit block control flow. A bare identifier before `=>` parses as a **lambda** (`submitted => …` is `param => body`), so write the comparison out (`submitted == true =>`).

`match status { Draft => Badge { … }, Done => Text { … } }` branches markup on an enum value. Every value needs an arm, or the `match` ends in `else` (`loom.match-non-exhaustive`).

```ddd
match {
  showArchived == true => Badge { "showing archived" },
  else => Text { "active only" }
}
```

::: tabs frontend
== react
```tsx
{((showArchived === true)) ? (<Badge>{t("page.Lists.badge.nr1x3e", "showing archived")}</Badge>) : <Text>{t("page.Lists.text.2ovjgv", "active only")}</Text>}
```
== vue
```vue
<template v-if="(showArchived === true)">
  <v-chip size="small">{{ t("page.Lists.badge.nr1x3e", "showing archived") }}</v-chip>
</template>
<template v-else>
  <div>{{ t("page.Lists.text.2ovjgv", "active only") }}</div>
</template>
```
== svelte
```svelte
{#if (showArchived === true)}
  <span class="…">{t("page.Lists.badge.nr1x3e", "showing archived")}</span>
{:else}
  <p class="text-sm leading-relaxed">{t("page.Lists.text.2ovjgv", "active only")}</p>
{/if}
```
== angular
```ts
@if ((showArchived() === true)) {
  <span class="app-badge">{{ t("page.Lists.badge.nr1x3e", "showing archived") }}</span>
} @else {
  <div>{{ t("page.Lists.text.2ovjgv", "active only") }}</div>
}
```
::: end

```heex
<%= cond do %>
  <% @show_archived == true -> %>
    <.badge><%= pgettext("page.Lists.badge.nr1x3e", "showing archived") %></.badge>
  <% true -> %>
    <p><%= pgettext("page.Lists.text.2ovjgv", "active only") %></p>
<% end %>
```

```dart
switch (0) { _ when (state.showArchived == true) => Chip(label: Text(t('page.Lists.badge.nr1x3e', 'showing archived')), visualDensity: VisualDensity.compact), _ => Text(t('page.Lists.text.2ovjgv', 'active only')) },
```

Feliz renders `if … then … else …` over the Model. A page whose `body:` is a bare `match` renders its arms like any other body.

## `Button` and `Action`

`Button { "label", onClick: <action> | to: <route>, disabled:, loading:, variant:, icon:, iconPosition: }` — `onClick:` names a page/component/store action (never an inline effect: `loom.effect-in-lambda`), `to:` navigates. `Action { record.op, then: navigate(Page) }` is one button that invokes an aggregate operation through its mutation hook and runs `then:` after it resolves.

```ddd
component ProductActions(product: Product) {
  body: Toolbar { Action { product.archive, then: navigate(Home) } }
}
// …
Button { "Increment", onClick: bump }
```

::: tabs frontend
== react
```tsx
const archiveProduct = useArchiveProduct(product?.id);
<Group justify="space-between" role="toolbar" aria-label="Actions">
  <Button onClick={() => void archiveProduct.mutateAsync({}).then(() => { navigate("/"); })} loading={archiveProduct.isPending}>Archive</Button>
</Group>
// …
<Button onClick={bump}>{t("page.Counter.button.132vha", "Increment")}</Button>
```
== vue
```vue
<v-btn @click='() => void archiveProduct.mutateAsync({}).then(() => { router.push("/"); })' :loading='archiveProduct.isPending'>Archive</v-btn>
<v-btn @click='bump'>{{ t("page.Counter.button.132vha", "Increment") }}</v-btn>
```
== svelte
```svelte
<button type="button" class="app-btn app-btn-primary" onclick={() => void archiveProduct.mutateAsync({}).then(() => { navigate("/"); })}>Archive</button>
<button type="button" class="app-btn app-btn-primary" onclick={bump}>{t("page.Counter.button.132vha", "Increment")}</button>
```
== angular
```ts
<button mat-button (click)='onArchiveProduct()' [disabled]='archiveProduct.isPending()'>Archive</button>
// async onArchiveProduct() { await this.archiveProduct.mutateAsync({ id, input: {} }); this.router.navigateByUrl("/"); }
<button mat-button (click)='bump()'>{{ t("page.Counter.button.132vha", "Increment") }}</button>
```
::: end

```heex
<.button phx-click="archive_product" phx-value-id={@product.id}>Archive</.button>
<%!-- handle_event("archive_product", …) runs Lv.Shop.archive_product!/1 and push_navigate --%>
```

An icon-only button needs a name — visible text or `label:` (`loom.a11y-icon-only-no-name`, a warning).

### Button icons

`icon:` names a **builtin** icon — the same registry `Icon { name: }` reads (`src/util/builtin-icons.ts`: `arrow-right`, `check`, `chevron-down`, `code`, `cube`, `document`, `external`, `github`, `grid`, `list`, `settings`, `x`). An unknown name renders the button with no glyph at all, so it is **`loom.button-icon-unknown`** (a warning); `iconSvg: "<svg …/>"` passes your own SVG through and wins over `icon:`.

```ddd
Button { "Delete", onClick: remove, icon: "trash" }   // warning: loom.button-icon-unknown
Button { "Done", onClick: finish, icon: "check" }     // fine
```

```tsx
// react — the resolved SVG is inlined; a miss used to emit the button with no icon
<Button onClick={finish} rightSection={<span className="app-icon" …><svg width="1em" height="1em" …/></span>}>…</Button>
```

An `Action` over an operation with parameters is rejected (`loom.action-op-has-params`) — use `OperationForm`.

A record on a page is an api answer and has no operations of its own, so a call `t.close()`, and `t.close` as a value (`onClick: t.close`), is refused (`loom.missing-effect-marker`): write `Action { t.close }` (`OperationForm { t.rename }` where it takes arguments), or `match await` the api's operation in an `action`. It has no `function` either, nor does a part or a value object in it, so `t.shout()` is refused (`loom.unknown-member`): declare `derived shouted: string = shout()` on the aggregate and read `t.shouted`. `Action { t.close }` and `OperationForm { t.rename }` run on the record `t`, so a component parameter that may hold none (`t: Task?`) is rejected (`loom.page-record-optional`), also inside a `t != null ? … : …`. Take the record itself and ask where the component is used:

```ddd
component Bar(t: Task) { body: Action { t.close } }
component Side(t: Task?) { body: Stack { t != null ? Bar { t: t } : Text { "-" } } }
```

## `Slot`

`Slot { }` renders the positional children a caller passed to a `component`; the component shell declares the matching children parameter. It means nothing in a page (`loom.slot-outside-component`).

```ddd
component PageBox(title: string) {
  body: Card { Heading { title, level: 3 }, Slot { } }
}
page Boxed { route: "/boxed" body: PageBox { title: "Welcome", Text { "hi" } } }
```

::: tabs frontend
== react
```tsx
// src/components/PageBox.tsx
export default function PageBox({ title, children }: PageBoxProps) {
  return (
    <Card withBorder padding="md">
      <Title order={3}>{title}</Title>
      {children}
    </Card>
  );
}
// src/pages/boxed.tsx
<PageBox title="Welcome"><Text>{t("page.Boxed.text.sx4lga", "hi")}</Text></PageBox>
```
== vue
```vue
<!-- src/components/PageBox.vue -->
<v-card variant="outlined" class="pa-4">
  <h3>{{ title }}</h3>
  <slot />
</v-card>
```
== svelte
```svelte
<!-- src/lib/components/PageBox.svelte -->
let { title, children }: { title: string; children?: Snippet } = $props();
…
<h3 class="text-xl font-semibold">{title}</h3>
{@render children?.()}
```
== angular
```ts
// src/app/components/PageBox.ts
template: `<mat-card><mat-card-content><h3>{{ title }}</h3><ng-content></ng-content></mat-card-content></mat-card>`
```
::: end

Feliz emits `let PageBox (props: {| title: string; children: ReactElement |}) = …` in the nested `Components` module, Flutter a `PageBox extends StatelessWidget` with a `Widget? child`, Phoenix a `page_box(assigns)` function component with `slot :inner_block`.

## `Dropdown` — a menu button

```
Dropdown { trigger: Avatar { decorative: true }, label: "Account",
  Anchor { "Profile", to: Profile() }, Anchor { "Billing", to: Billing() } }
```

`trigger:` is the markup the menu button shows; the positionals are the menu's items; `label:` is the menu's accessible name. The button carries `aria-haspopup="menu"` and `aria-expanded`; the open menu is `role="menu"`. Enter, Space or ArrowDown on the button opens the menu and moves focus into it; Escape closes it and returns focus to the button; a click outside closes it. Every design pack renders that contract with its own menu component.

`empty:` is shown inside the open menu when it has no item, which happens only when the items are one `For` over an empty collection — so `empty:` requires exactly that (`loom.dropdown-empty-needs-for`). A missing `trigger:` or `label:` is `loom.dropdown-arg-missing`; a dropdown with no items is `loom.dropdown-no-items`.

## Per-target honest gates

Where a target cannot render a primitive the compiler says so — a `loom.*` error, never a blank spot. The `loom.target-unsupported#<reason>` rows are read off the per-target capability table (`src/util/target-capabilities.ts`, each platform's `capabilities`), which gives every target a verdict per construct — supported, or refused with a reason:

| Gate | Fires when |
|---|---|
| `loom.target-unsupported#datagrid` | `DataGrid` on `phoenixLiveView` or `flutter` |
| `loom.table-filter-unsupported` | `Table { filter: }` on `phoenixLiveView` |
| `loom.table-paged-read` | a `Table` over a read that answers one page, with no pager (any target) |
| `loom.table-filter-server-paged` | `filter:` on a `serverPaged: true` table (any target) |
| `loom.modal-controlled-op-form-unsupported` | `Modal { open: …, OperationForm { … } }` on react / vue / svelte / flutter |
| `loom.target-unsupported#chart` | `Chart` on a frontend with no chart renderer — none of the seven today |
| `loom.target-unsupported#dropdown` | `Dropdown` on a frontend with no menu-button renderer |
| `loom.target-unsupported#money-locale-format` | `Money { …, format: "locale" }` on Phoenix LiveView, whose `Money` has no locale-aware number formatter |
| `loom.target-unsupported#payload-array-workflow-param` | a `WorkflowForm` whose workflow takes a list of `payload` records, on Phoenix LiveView, whose form has no row editor |
| `loom.target-unsupported#entity-history-read` | `QueryView { of: <Agg>.history(id) }` on a frontend whose read layer does not collect the history read — none of the seven today |
| `loom.flutter-primitive-unsupported` | a primitive the Flutter pack has no renderer for — none in the current registry (the message still names `FileUpload`, which now renders) |
| `loom.user-component-deferred-target` | a `component` shape the Angular / Feliz emitter filters out — `slot` / `action` params, a Feliz body with `Action { … }`, a `byId` or store read, an Angular read fed by an `@Input()` ([15](15-ui-pages-structure.md)) |
| `loom.feliz-async-effect-unsupported` · `loom.flutter-async-effect-unsupported` | `match await` in a component action ([actions.md](../actions.md)) |
| `loom.ui-read-unresolved` | a `QueryView` / `Chart` `of:` naming a read the aggregate does not expose — not `all`, `byId`, `history` or a paged `queryHandler` read (any target) |
| `loom.ui-projection-read-unsupported` | a keyed or folded projection read from a page, or a frontend without a projection client |
| `loom.toast-message-unsupported` | a realtime `toast(…)` message outside the literal / `e.field` / binary-op subset |

On Phoenix LiveView every primitive renders except **`DataGrid`**, which the capability table refuses (`loom.target-unsupported#datagrid`). The HEEx showcase gate (`test/generator/elixir/heex-coverage.test.ts`) reaches every primitive the table admits, so a new primitive fails CI until the showcase renders it on HEEx.

## Where to go next

- The registry and the derived name/slot/arg tables: `src/generator/_walker/registry.ts`, `src/util/walker-primitive-names.ts`, `src/util/walker-primitive-args.ts` — pinned by `walker-stdlib-completeness.test.ts` and `walker-primitive-args-completeness.test.ts`.
- Page structure, `state {}`, `store`, `component`, scaffolding: [15. UI: pages & structure](15-ui-pages-structure.md) and [`../page-metamodel.md`](../page-metamodel.md).
- Named actions and `match await`: [`../actions.md`](../actions.md).
- Authoring a design pack: [`../design-packs.md`](../design-packs.md).
- The framework seams each target implements (`renderMatchChild`, `renderForEach`, state read/write, navigation, the `renderTimeline` / `renderFileLink` / `renderProvenanceInfo` forks): `src/generator/_walker/target.ts`.
