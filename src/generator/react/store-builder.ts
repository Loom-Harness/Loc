// ---------------------------------------------------------------------------
// React store module emitter — `store Cart { … }` → a Zustand store at
// `web/src/stores/<snake>.ts` (named-actions-and-stores.md §3, Stage 5).
//
// The store's actions reuse the SAME `:=`/`+=`/`-=` statement lowering a page
// action does (shared `emitStmt`), but against a Zustand `set(...)` sub-target
// instead of a `useState` setter — so a store action and a page action lower
// identically except for the write seam.  Output shape:
//
//   import { create } from "zustand";
//   interface CartState {
//     lines: OrderLine[];
//     add: (l: OrderLine) => void;
//     clear: () => void;
//   }
//   export const useCart = create<CartState>((set) => ({
//     lines: [],
//     add: (l) => set((s) => ({ lines: [...s.lines, l] })),
//     clear: () => set(() => ({ lines: [] })),
//   }));
//
// This module is React-only.  The other frontends (Vue/Svelte/Angular) wire
// their own store-module emitters with the same lifetime ladder; LiveView is
// memory-only (gated by `loom.store-lifetime-liveview-invalid`).
//
// The `lifetime` ladder (frontend-state-management.md §3.1): `memory` (default)
// is the plain `create(...)` below; `persistLocal`/`persistSession` wrap it in
// the Zustand `persist` middleware over `localStorage`/`sessionStorage`; `url`
// makes the query string the source of truth via a typed untrusted-input
// decoder + `history.replaceState` mirror + `popstate` re-decode.
// ---------------------------------------------------------------------------

import type {
  ActionIR,
  StateFieldIR,
  StoreIR,
  TypeIR,
  UiApiParamIR,
} from "../../ir/types/loom-ir.js";
import { walkStmtDeep, walkStmtExprsDeep } from "../../ir/util/walk.js";
import { lines } from "../../util/code-builder.js";
import { kebabFile, snake, upperFirst } from "../../util/naming.js";
import { storeStorageKey } from "../../util/system-namespace.js";
import { storeFieldInitJs } from "../_frontend/store-field-init.js";
import type { LoadedPack } from "../_packs/loader.js";
import {
  defaultInitForJs,
  storeActionHookName,
  storeHookName,
  storeMemberLocal,
} from "../_walker/js-target-helpers.js";
import { addImportToMap } from "../_walker/render-primitive.js";
import { innerNames } from "../_walker/shared/store-reads.js";
import type { LiveWalkerTarget, StateRef } from "../_walker/target.js";
import {
  awaitingActions,
  emitStmt,
  renderActionHandlers,
  stmtIsAwaited,
  type WalkContext,
} from "../_walker/walker-core.js";
import { emptyWalkerModel, type WalkerModel, walkerAggregatesOf } from "../_walker/walker-model.js";
import { type StateTypes, stateType } from "./state-type.js";
import { renderStoreWiring } from "./walker/page-shell.js";
import { unshadowShell } from "./walker/shadowing.js";
import { tsxTarget } from "./walker/tsx-target.js";

export { storeHookName };

/** Map a store-field `TypeIR` to its TS type annotation (the store-state
 *  interface).  Mirrors page-shell's `stateTypeAsTsString` (kept local so the
 *  store builder doesn't import upward into the page shell). */
function storeFieldTsType(type: TypeIR): string {
  return stateType(type, { opaque: "string", named: (name) => name, absent: " | undefined" });
}

/** Initial value for a store field — its declared `= init` literal, else the
 *  type's zero value.  Shared with every other JS-family store builder
 *  (`_frontend/store-field-init.ts`); the doc comment used to promise the
 *  declared init while the signature took only the TYPE, so `mode: string =
 *  "dark"` booted as `""` (F2-FFE-1). */
function storeFieldInit(field: StateFieldIR): string {
  return storeFieldInitJs(field);
}

/** True when the field declares no non-zero default — the URL codec then keeps
 *  its original type-zero shape byte-for-byte, and only a field that really
 *  carries a declared default takes the default-aware arms. */
function initIsTypeZero(field: StateFieldIR): boolean {
  return storeFieldInitJs(field) === defaultInitForJs(field.type);
}

/** A Zustand-flavoured `WalkerTarget` for rendering store-ACTION bodies.  Only
 *  the state seam diverges from `tsxTarget`: a write `lines := v` becomes
 *  `set(() => ({ lines: v }))` and a read inside a `+=`/`-=` rewrite reads
 *  `s.lines` (the `set` callback's draft).  Everything else throws — a store
 *  action body is restricted (state writes + store-action calls + lets), so
 *  the markup / api / match seams are unreachable. */
/** Stands for the object a store's own field is read off until the statement
 *  is placed: the `set` callback's draft `s` in a write, the store's current
 *  state (`get()`) everywhere else.  A NUL can appear in no rendered source
 *  text. */
const OWN_STATE = "\u0000state";

function zustandTarget(): LiveWalkerTarget {
  // Spread the real TSX target and override ONLY the state seam, so the store
  // action body lowers byte-for-byte like a page action everywhere else (lets,
  // store-action calls, expressions) and diverges solely at the write.
  return {
    ...tsxTarget,
    // A store module binds no selector locals: another action (of this store
    // or another) and a store field are read off that store's current state.
    renderStoreMember(storeName: string, member: string): string {
      return `${storeHookName(storeName)}.getState().${member}`;
    },
    renderSiblingAction(name: string): string {
      return `${OWN_STATE}.${name}`;
    },
    // Inside a `set((s) => ({ … }))` callback the current value reads off the
    // draft `s`; `emitStmt` only reads state in the `+=`/`-=` compound path.
    renderStateRead(ref: StateRef): string {
      return `${OWN_STATE}.${ref.name}`;
    },
    renderStateWrite(ref: StateRef, value: string): string {
      // Reference `s` only when the value does (a plain `:=` ignores the draft);
      // an unused arrow param would trip lint, so pick `() =>` vs `(s) =>`.
      const param = value.includes(OWN_STATE) ? "(s)" : "()";
      return `set(${param} => ({ ${ref.name}: ${value.replaceAll(OWN_STATE, "s")} }))`;
    },
  };
}

/** Build the minimal `WalkContext` an action-body `emitStmt` needs, with the
 *  store's own fields registered as `stateNames` (so a bare `lines := …`
 *  resolves to a store-field write), the action's params bound so a body ref
 *  to one (`lines += l`) resolves to the bare arg, and the Zustand sub-target
 *  wired in. */
function storeActionCtx(
  fieldNames: ReadonlySet<string>,
  paramNames: ReadonlySet<string>,
): WalkContext {
  return {
    target: zustandTarget(),
    imports: new Map(),
    pack: {} as LoadedPack,
    paramNames,
    usedParams: new Set(),
    usesNavigate: false,
    stateNames: fieldNames,
    derivedNames: new Set(),
    authUi: false,
    usesState: false,
    usesCurrentUser: false,
    usesRouterLink: false,
    usesRouteId: false,
    userComponents: new Map(),
    usedUserComponents: new Set(),
    usesChildren: false,
    apiParamNames: new Map(),
    dataBindings: new Map(),
    lambdaParams: new Map(),
    shellLocals: new Set(),
    aggregatesByName: new Map(),
    domainAggregates: new Map(),
    model: emptyWalkerModel(),
    workflowsByName: new Map(),
    formOfs: [],
    actionMutations: [],
    collectedTestids: new Set(),
    usesCodeBlock: false,
    usesFileUpload: false,
    usedStores: new Map(),
  };
}

/** What the hook of a store action that awaits is rendered with: the walk a page
 *  action of the ui has. */
export interface StoreHookScope {
  readonly pack: LoadedPack;
  readonly model: WalkerModel;
  readonly apiParams: readonly UiApiParamIR[];
  /** The store actions that await (`awaitingStoreActions`). */
  readonly awaiting: ReadonlySet<string>;
}

/** The target of such a hook: a page action's, which reads and writes the
 *  store's fields through the store itself, so a write after an answer sees the
 *  fields as they are then. */
function storeHookTarget(hook: string): LiveWalkerTarget {
  return {
    ...tsxTarget,
    renderStateRead: (ref) => `${hook}.getState().${ref.name}`,
    renderStateWrite: (ref, value) => `${hook}.setState({ ${ref.name}: ${value} })`,
    renderNestedStateWrite: (segments, value) => {
      let next = value;
      for (let i = segments.length - 1; i >= 1; i--) {
        next = `{ ...${hook}.getState().${segments.slice(0, i).join(".")}, ${segments[i]!}: ${next} }`;
      }
      return `${hook}.setState({ ${segments[0]!}: ${next} })`;
    },
  };
}

/** `use<Store><Action>()` for each action of `store` that awaits.  It runs from
 *  a component, where the api hooks it sends through live; the page binds it in
 *  place of the member an ordinary action is. */
function storeHooks(
  store: StoreIR,
  scope: StoreHookScope,
  cells: StateTypes,
  i18nPrefix: string | undefined,
): { imports: string[]; hooks: string[] } {
  const waiting = store.actions.filter((a) => scope.awaiting.has(`${store.name}.${a.name}`));
  if (waiting.length === 0) return { imports: [], hooks: [] };
  const fieldNames = new Set(store.state.map((f) => f.name));
  const imports = new Map<string, Set<string>>();
  const storeModules: string[] = [];
  const hooks: string[] = [];
  for (const action of waiting) {
    const reserved = new Set([action.name, ...action.params.map((p) => p.name)]);
    const ctx: WalkContext = {
      ...storeActionCtx(fieldNames, new Set()),
      target: storeHookTarget(storeHookName(store.name)),
      pack: scope.pack,
      model: scope.model,
      apiParamNames: new Map(scope.apiParams.map((p) => [p.name, p.apiName])),
      aggregatesByName: walkerAggregatesOf(scope.model),
      imports,
      payloadType: (t) => cells.value(t),
      storeReserved: reserved,
      ...(i18nPrefix === undefined ? {} : { i18nPrefix }),
    };
    const handler = renderActionHandlers([action], new Set([action.name]), ctx);
    const bindings = tsxTarget.renderDataBindings(
      [...ctx.dataBindings.values()].map((b) => ({
        apiHandle: "",
        aggregateName: "",
        operation: "",
        kind: "query" as const,
        args: [],
        varName: b.varName,
        hookName: b.hookName,
        argsRendered: b.argsRendered,
      })),
    );
    for (const b of ctx.dataBindings.values()) addImportToMap(imports, b.importFrom, b.hookName);
    const own = ctx.usedStores?.get(store.name);
    const stores = renderStoreWiring(ctx.usedStores, "../", reserved);
    const others = new Map([...(ctx.usedStores ?? [])].filter(([name]) => name !== store.name));
    if (own) storeModules.push(...renderStoreWiring(others, "../", reserved).imports.split("\n"));
    else storeModules.push(...stores.imports.split("\n"));
    const runs = awaitingActions([action], (s, a) => storeMemberLocal(s, a, reserved))
      .get(action.name)!
      .filter((n) => n !== action.name);
    // An action that only starts awaiting ones is busy while they are.
    const answer = action.body.some(stmtIsAwaited)
      ? action.name
      : `Object.assign(${action.name}, { busy: ${runs.map((r) => `${r}.busy`).join(" || ")} })`;
    hooks.push(
      lines(
        "",
        `/** \`${store.name}.${action.name}\`: it awaits, so a component runs it. */`,
        `export function ${storeActionHookName(store.name, action.name)}() {`,
        ...bindings.map((l) => `  ${l}`),
        stores.decls.trimEnd() || undefined,
        ...handler.split("\n").map((l) => `  ${l}`),
        `  return ${answer};`,
        `}`,
      ),
    );
  }
  return {
    imports: [
      ...[...imports].map(
        ([from, names]) => `import { ${[...names].sort().join(", ")} } from "${from}";`,
      ),
      ...new Set(storeModules.filter(Boolean)),
    ],
    hooks,
  };
}

/** Render one store action as a Zustand action property:
 *  `add: (l) => set((s) => ({ lines: [...s.lines, l] }))`.  A single-statement
 *  body renders inline; a multi-statement body uses a block + `set` per write. */
function renderStoreAction(
  action: ActionIR,
  fieldNames: ReadonlySet<string>,
  i18nPrefix: string | undefined,
): string {
  const paramNames = new Set(action.params.map((p) => p.name));
  const ctx = storeActionCtx(fieldNames, paramNames);
  if (i18nPrefix !== undefined) ctx.i18nPrefix = i18nPrefix;
  const param = action.params[0]?.name ?? "";
  // What is left outside a `set` callback: a `let`, a call and its arguments.
  const stmts = action.body.map((s) => emitStmt(s, ctx).replaceAll(OWN_STATE, "get()"));
  if (stmts.length === 1) {
    // Single write/call — drop the trailing `;` so it reads as an arrow value.
    const single = stmts[0]!.replace(/;\s*$/, "");
    return `${action.name}: (${param}) => ${single}`;
  }
  return `${action.name}: (${param}) => { ${stmts.join(" ")} }`;
}

/** Whether a store action writes or shows a translated text. */
function storeHoldsText(store: StoreIR): boolean {
  let found = false;
  for (const a of store.actions) {
    for (const s of a.body) {
      walkStmtExprsDeep(s, (e) => {
        if (e.kind === "modelText") found = true;
      });
    }
  }
  return found;
}

/** The set of money-typed **top-level** field names — the keys a persisted or
 *  URL-synced store must revive back into `Decimal` (JSON/query strings carry
 *  them as plain strings).  Nested money (inside an array/entity) is a
 *  documented v1 limitation of the persisted/URL tiers. */
function moneyFieldNames(store: StoreIR): string[] {
  return store.state
    .filter((f) => f.type.kind === "primitive" && f.type.name === "money")
    .map((f) => f.name);
}

/** A URL query param decodes as an untrusted string → the field's typed value,
 *  defaulting on anything unparseable (frontend-state-management.md §3.1).  One
 *  decode expression per field, read from a `URLSearchParams` named `p`. */
function decodeFieldFromParam(field: StateFieldIR): string {
  const key = JSON.stringify(field.name);
  const t = field.type;
  // The fallback is the field's DECLARED default, not the type zero — an
  // absent param and the declared default have to mean the same thing, or a
  // `store Prefs { state { mode: string = "dark" } }` boots as `""` the moment
  // it gains `persist: url`.
  const init = storeFieldInit(field);
  const zero = initIsTypeZero(field);
  if (t.kind === "optional") return decodeOptionalFromParam(field, t.inner, key, init);
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
      case "long":
      case "decimal":
        return `p.has(${key}) && Number.isFinite(Number(p.get(${key}))) ? Number(p.get(${key})) : ${init}`;
      case "money":
        return `p.has(${key}) && p.get(${key})!.match(/^-?\\d+(\\.\\d+)?$/) ? new Decimal(p.get(${key})!) : ${init}`;
      case "bool":
        // An absent param means the DECLARED default, which for a `= true`
        // field is not `false`.
        return zero
          ? `p.get(${key}) === "true"`
          : `p.has(${key}) ? p.get(${key}) === "true" : ${init}`;
      default:
        return `p.get(${key}) ?? ${init}`;
    }
  }
  // ids/enums decode as bare strings (enum membership is not re-checked here;
  // an off-set value is harmless client filter state, re-validated server-side).
  if (t.kind === "id" || t.kind === "enum") return `p.get(${key}) ?? ${init}`;
  // Arrays / entities / anything structural are not URL-encodable in v1 — the
  // validator (loom.store-url-field-invalid) blocks them, so this is a
  // defensive default only.
  return init;
}

/** True when an optional field's declared default is a value, so "absent" has
 *  to be written into the address (`?key=`) to differ from "not said". */
function defaultsToValue(init: string): boolean {
  return init !== "null" && init !== "undefined";
}

/** An optional field from its query param: an address without the key reads as
 *  the declared default (absent unless the field declares a value). */
function decodeOptionalFromParam(
  field: StateFieldIR,
  inner: TypeIR,
  key: string,
  init: string,
): string {
  const raw = `p.get(${key})`;
  let read: string;
  if (inner.kind === "primitive" && ["int", "long", "decimal"].includes(inner.name)) {
    read = `${raw} && Number.isFinite(Number(${raw})) ? Number(${raw}) : ${init}`;
  } else if (inner.kind === "primitive" && inner.name === "money") {
    read = `${raw}?.match(/^-?\\d+(\\.\\d+)?$/) ? new Decimal(${raw}!) : ${init}`;
  } else if (inner.kind === "primitive" && inner.name === "bool") {
    read = `p.has(${key}) ? ${raw} === "true" : ${init}`;
  } else if (
    inner.kind === "id" ||
    inner.kind === "enum" ||
    (inner.kind === "primitive" && !["json", "File"].includes(inner.name))
  ) {
    read = `${raw} ?? ${init}`;
  } else {
    return init;
  }
  return defaultsToValue(storeFieldInit(field)) ? `${raw} === "" ? null : (${read})` : read;
}

/** Write an optional field: an absent value is left out of the address, or
 *  written empty where leaving it out would read back as a declared default. */
function encodeOptionalToParam(field: StateFieldIR, key: string): string {
  const ref = `s.${field.name}`;
  const init = storeFieldInit(field);
  const write = `p.set(${key}, String(${ref}))`;
  if (!defaultsToValue(init)) {
    return `if (${ref} != null) ${write}; else p.delete(${key});`;
  }
  const t = field.type.kind === "optional" ? field.type.inner : field.type;
  const isDefault =
    t.kind === "primitive" && t.name === "money" ? `${ref}.eq(${init})` : `${ref} === ${init}`;
  return `if (${ref} == null) p.set(${key}, ""); else if (${isDefault}) p.delete(${key}); else ${write};`;
}

/** Serialise a field back into the query string (`p.set` / `p.delete`), keyed
 *  by the field name; empty/default values are dropped so the URL stays clean. */
function encodeFieldToParam(field: StateFieldIR): string {
  const key = JSON.stringify(field.name);
  const t = field.type;
  const ref = `s.${field.name}`;
  // A field carrying a declared default drops out of the URL when it EQUALS
  // that default (the decoder restores it), instead of when it is type-zero —
  // otherwise `mode: string = "dark"` writes `?mode=dark` on every load and
  // `?mode=` (cleared) decodes back to "dark".
  const init = storeFieldInit(field);
  if (t.kind === "optional") return encodeOptionalToParam(field, key);
  if (!initIsTypeZero(field) && t.kind === "primitive" && t.name !== "money") {
    return `if (${ref} !== ${init}) p.set(${key}, String(${ref})); else p.delete(${key});`;
  }
  if (t.kind === "primitive" && t.name === "money") {
    return `if (${ref} != null) p.set(${key}, ${ref}.toString()); else p.delete(${key});`;
  }
  if (t.kind === "primitive" && t.name === "bool") {
    return `if (${ref}) p.set(${key}, "true"); else p.delete(${key});`;
  }
  if (t.kind === "primitive" && (t.name === "int" || t.name === "long" || t.name === "decimal")) {
    // A number always serialises — `0` is a real value, not "empty".  (A
    // `!== ""` guard here would be a `number`-vs-`string` TS2367 comparison.)
    return `p.set(${key}, String(${ref}));`;
  }
  // string / id / enum — drop the param when empty so the URL stays clean.
  return `if (${ref} !== "") p.set(${key}, ${ref}); else p.delete(${key});`;
}

/** Render the full Zustand store module for a `StoreIR`, honouring its
 *  lifetime (frontend-state-management.md §3.1):
 *   - `memory`  → a plain `create(...)`.
 *   - `persistLocal` / `persistSession` → the Zustand `persist` middleware over
 *     `localStorage` / `sessionStorage` (money fields revived via a reviver).
 *   - `url` → a router-agnostic bidirectional sync: seed from the query string
 *     via a typed untrusted-input decoder, and mirror every change back with
 *     `history.replaceState`, re-decoding on `popstate`. */
export function renderZustandStoreModule(
  declared: StoreIR,
  namespace: string,
  /** The cell types of a live design pack; a frozen one spells its own. */
  cells?: StateTypes,
  scope?: StoreHookScope,
  /** The key prefix of the store's texts in an app with a translation runtime
   *  on a live design pack. */
  i18nPrefix?: string,
  /** The store is opened once the user is known (`src/auth/own-stores.ts`). */
  opensLater = false,
): string {
  const { imports, hooks } =
    scope && cells ? storeHooks(declared, scope, cells, i18nPrefix) : { imports: [], hooks: [] };
  // An action that awaits is a hook beside the store and no member of it.
  const store = scope
    ? {
        ...declared,
        actions: declared.actions.filter((a) => !scope.awaiting.has(`${declared.name}.${a.name}`)),
      }
    : declared;
  const module = renderStoreMembers(store, namespace, cells, i18nPrefix, opensLater);
  if (!cells) return module;
  const [first, ...rest] = module.split("\n");
  const decimal = hooks.some((h) => /\bDecimal\b/.test(h)) && !module.includes('from "decimal.js"');
  const file = [
    first,
    ...(decimal ? [`import Decimal from "decimal.js";`] : []),
    // The members may import the texts' `t` already.
    ...imports.filter((i) => !rest.includes(i)),
    ...rest,
    ...hooks.flatMap((h, i) => (i === 0 ? [h] : ["", h])),
  ].join("\n");
  return unshadowShell(file, "", {
    values: innerNames([], declared.actions),
    actions: new Set(declared.actions.map((a) => a.name)),
  });
}

function renderStoreMembers(
  store: StoreIR,
  namespace: string,
  cells: StateTypes | undefined,
  i18nPrefix: string | undefined,
  opensLater: boolean,
): string {
  const fieldNames = new Set(store.state.map((f) => f.name));
  const stateType = upperFirst(store.name) + "State";
  const hook = storeHookName(store.name);
  const moneyKeys = moneyFieldNames(store);

  const interfaceLines = [
    ...store.state.map((f) => `  ${f.name}: ${cells?.cell(f) ?? storeFieldTsType(f.type)};`),
    ...store.actions.map((a) => {
      const param = a.params[0];
      const paramSig = param
        ? `${param.name}: ${cells?.value(param.type) ?? storeFieldTsType(param.type)}`
        : "";
      return `  ${a.name}: (${paramSig}) => void;`;
    }),
  ];
  const revivesMoney = moneyKeys.length > 0;
  const needsDecimal = revivesMoney || cells?.decimal === true;
  const actionEntries = store.actions.map(
    (a) => `  ${renderStoreAction(a, fieldNames, i18nPrefix)},`,
  );
  const translates = i18nPrefix !== undefined && storeHoldsText(store);
  const recordImports =
    [cells?.imports("../").trimEnd(), translates ? 'import { t } from "../i18n";' : undefined]
      .filter(Boolean)
      .join("\n") || undefined;

  if (store.lifetime === "url") {
    return renderUrlStoreModule(
      store,
      stateType,
      hook,
      needsDecimal,
      recordImports,
      interfaceLines,
      actionEntries,
      otherStoreImports(store),
    );
  }

  const stateEntries = store.state.map((f) => `  ${f.name}: ${storeFieldInit(f)},`);
  const bodyEntries = [...stateEntries, ...actionEntries];

  if (store.lifetime === "persistLocal" || store.lifetime === "persistSession") {
    const backing = store.lifetime === "persistLocal" ? "localStorage" : "sessionStorage";
    // Money fields serialise to strings in JSON; a keyed reviver reconstructs
    // the `Decimal` on load (top-level money fields — nested money is a
    // documented v1 limitation of the persisted tier).
    const storageArg = revivesMoney
      ? [
          `      storage: createJSONStorage(() => ${backing}, {`,
          `        reviver: (key, value) =>`,
          `          ${JSON.stringify(moneyKeys)}.includes(key) && typeof value === "string"`,
          `            ? new Decimal(value)`,
          `            : value,`,
          `      }),`,
        ]
      : [`      storage: createJSONStorage(() => ${backing}),`];
    return lines(
      `import { create } from "zustand";`,
      `import { persist, createJSONStorage } from "zustand/middleware";`,
      needsDecimal ? `import Decimal from "decimal.js";` : undefined,
      recordImports,
      ...otherStoreImports(store),
      "",
      `// Shared client-side state container generated from \`store ${store.name}\`.`,
      `// Persisted to ${backing} (\`persist: ${store.lifetime === "persistLocal" ? "local" : "session"}\`) — survives ${store.lifetime === "persistLocal" ? "a browser restart" : "reload, cleared with the tab"}.`,
      `export interface ${stateType} {`,
      ...interfaceLines,
      `}`,
      "",
      `export const ${hook} = create<${stateType}>()(`,
      `  persist(`,
      `    ${accessorsOf(actionEntries)} => ({`,
      ...bodyEntries.map((l) => `    ${l}`),
      `    }),`,
      `    {`,
      `      name: ${JSON.stringify(storeStorageKey(namespace, store.name))},`,
      ...storageArg,
      opensLater
        ? "      // Each signed-in user has their own copy, opened by the auth gate."
        : undefined,
      opensLater ? "      skipHydration: true," : undefined,
      `    },`,
      `  ),`,
      `);`,
      "",
    );
  }

  return lines(
    `import { create } from "zustand";`,
    needsDecimal ? `import Decimal from "decimal.js";` : undefined,
    recordImports,
    ...otherStoreImports(store),
    "",
    `// Shared client-side state container generated from \`store ${store.name}\`.`,
    `// In-memory (\`persist: memory\`, the default) — survives navigation, dies on reload.`,
    `export interface ${stateType} {`,
    ...interfaceLines,
    `}`,
    "",
    `export const ${hook} = create<${stateType}>(${accessorsOf(actionEntries)} => ({`,
    ...bodyEntries,
    `}));`,
    "",
  );
}

/** The `url` lifetime: the query string is the source of truth, decoded through
 *  a typed untrusted-input decoder and mirrored back on every change. */
function renderUrlStoreModule(
  store: StoreIR,
  stateType: string,
  hook: string,
  needsDecimal: boolean,
  recordImports: string | undefined,
  interfaceLines: string[],
  actionEntries: string[],
  storeImports: readonly string[],
): string {
  const stateFieldNames = store.state.map((f) => f.name);
  const stateSlice = `Pick<${stateType}, ${stateFieldNames.map((n) => JSON.stringify(n)).join(" | ")}>`;
  return lines(
    `import { create } from "zustand";`,
    needsDecimal ? `import Decimal from "decimal.js";` : undefined,
    recordImports,
    ...storeImports,
    "",
    `// Shared client-side state container generated from \`store ${store.name}\`.`,
    `// Synced to the URL query string (\`persist: url\`) — shareable, deep-linkable,`,
    `// back/forward-navigable.  The URL is untrusted input: each field is decoded`,
    `// through its declared type and defaulted on anything unparseable.`,
    `export interface ${stateType} {`,
    ...interfaceLines,
    `}`,
    "",
    `function decodeFromUrl(): ${stateSlice} {`,
    `  const p = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);`,
    `  return {`,
    ...store.state.map((f) => `    ${f.name}: ${decodeFieldFromParam(f)},`),
    `  };`,
    `}`,
    "",
    `function encodeToUrl(s: ${stateSlice}): void {`,
    `  if (typeof window === "undefined") return;`,
    `  const p = new URLSearchParams(window.location.search);`,
    ...store.state.map((f) => `  ${encodeFieldToParam(f)}`),
    `  const qs = p.toString();`,
    `  window.history.replaceState(null, "", qs ? \`?\${qs}\` : window.location.pathname);`,
    `}`,
    "",
    `export const ${hook} = create<${stateType}>(${accessorsOf(actionEntries)} => ({`,
    `  ...decodeFromUrl(),`,
    ...actionEntries,
    `}));`,
    "",
    `// store → URL: mirror every change back (replaceState, no history spam).`,
    `${hook}.subscribe((s) => encodeToUrl(s));`,
    `// URL → store: re-decode on back/forward and manual address edits.`,
    `if (typeof window !== "undefined") {`,
    `  window.addEventListener("popstate", () => ${hook}.setState(decodeFromUrl()));`,
    `}`,
    "",
  );
}

/** The imports of the other stores an action calls or reads; this store's own
 *  state is in scope already. */
function otherStoreImports(store: StoreIR): string[] {
  const names = new Set<string>();
  for (const action of store.actions) {
    for (const stmt of action.body) {
      walkStmtDeep(stmt, (s) => {
        if (s.kind === "call" && s.target === "store-action" && s.store) names.add(s.store);
      });
      walkStmtExprsDeep(stmt, (e) => {
        if (e.kind === "ref" && e.refKind === "store-field" && e.storeName) names.add(e.storeName);
        if (e.kind === "call" && e.callKind === "store-action") names.add(e.storeAction.store);
      });
    }
  }
  names.delete(store.name);
  return [...names]
    .sort()
    .map((name) => `import { ${storeHookName(name)} } from "./${kebabFile(snake(name))}";`);
}

/** The parameters of the store's initializer: `get` is bound only where an
 *  action reads it (`noUnusedParameters`). */
function accessorsOf(actionEntries: readonly string[]): string {
  return actionEntries.some((e) => /(^|[^\w.])get\(\)\./.test(e)) ? "(set, get)" : "(set)";
}
