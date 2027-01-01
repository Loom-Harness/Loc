// Helpers shared by the diagnostic-message catalog's family files
// (`./<family>.ts`).  Import-free, like the catalog itself: it is consumed by
// the browser playground and every pipeline layer.

/** A catalog entry: a fixed string, or a builder over the values the message
 *  interpolates. */
export type MessageEntry = string | ((params: never) => string);

/** The three `*-deployable-missing-ui` codes (`web`/`feliz`/`flutter`) say
 *  the same thing about a different platform — but they stay three codes so
 *  the fix-hint registry can dispatch per platform (`src/language/fix-hints.ts`).
 *  One shared builder, three catalog entries: a key must resolve to exactly the
 *  code its call site attaches (`codeOfMessageKey`, gated by
 *  `test/system/diagnostic-catalog.test.ts`), so a single shared key would be a
 *  hole in that invariant — and a key is never computed at a call site. */
export const spaDeployableMissingUi =
  (label: string) =>
  (p: { name: unknown; callsApis?: boolean }): string =>
    `${label} deployable '${p.name}' must declare a 'ui:' binding — every page now flows through the page metamodel. Add 'ui: <UiName>'${
      p.callsApis
        ? " (use 'ui <UiName> has pages(of: [...]), home { }' for the bulk-CRUD case)"
        : ""
    }.`;

/** The " Did you mean 'x'?" tail an unknown-name diagnostic appends when the
 *  call site found a near miss (`nearestName`, `src/util/edit-distance.ts`).
 *  Empty when there is none, so a message reads the same as before it learned
 *  to suggest.  One builder so every site words the suggestion identically. */
export const didYouMean = (suggestion: unknown): string =>
  suggestion ? ` Did you mean '${suggestion}'?` : "";

/** What a type diagnostic is also given when it can be about one branch. */
export type Branched = { branch?: unknown };

/** The tail a type diagnostic appends when the value that does not fit is one
 *  branch of a `match`, `?:` or `??`: the branch, as written, and when a null test of it no
 *  longer holds where it is read.  Empty for any other value.  One builder so every site
 *  words it alike. */
export const misfitBranch = (tail: unknown): string => {
  const { branch, ended } = (tail ?? {}) as {
    branch?: string;
    ended?: { path: string; by: string };
  };
  return (
    (branch ? `  The branch that does not fit is '${branch}'.` : "") +
    endedNullTest(ended?.path, ended?.by)
  );
};

/** The tail of a message about a value that may be absent, where a test had found `path` and
 *  `by`, a call or a write after the test, may have changed it.  Empty without a `path`. */
export const endedNullTest = (path: unknown, by: unknown): string => {
  if (!path) return "";
  const member = String(path)
    .split(".")
    .filter((s) => s !== "this");
  const name = member.length > 1 ? member.at(-1) : "found";
  return (
    `  The null test of '${path}' no longer holds here: '${by}' runs after it and may change '${path}'. ` +
    `Take the value right after the test, \`let ${name} = ${path}\`, and use '${name}' from there on.`
  );
};

/** The same for a part that is written or called, which has to be the stored one. */
export const endedPartTest = (path: unknown, by: unknown): string => {
  if (!path) return "";
  return (
    `  The null test of '${path}' no longer holds here: '${by}' runs after it and may change '${path}'. ` +
    `Do this before '${by}', or test '${path}' again after it.`
  );
};

/** The tail of a mask refusal whose caller is asked for `currentUser.isSystem`: that gate
 *  holds nobody to the mask, and one the mask's own text answers would refuse the system. */
export const maskNamesSystem = (system: boolean | undefined): string =>
  system
    ? "  A `requires` that asks for `currentUser.isSystem` is not the mask: let the mask name the system too, " +
      "`mask unless … or currentUser.isSystem`, and write that whole condition in the `requires` " +
      "(`requires currentUser.isSystem and (…)` still admits the system alone)."
    : "";

/** What a branch on a mask must ask besides, where a caller can lack a claim the mask reads. */
export const unaskedOf = (claims: readonly string[] | undefined): string =>
  (Array.isArray(claims) ? (claims as readonly string[]) : [])
    .map((claim) =>
      claim === "role"
        ? "  A role outside `roles { }` passes no mask, but a branch means what it says: name the " +
          "roles it admits, `(currentUser.role == … or currentUser.role == …) and …`."
        : `  A caller without \`currentUser.${claim}\` passes no mask that compares it, but a branch means what it ` +
          `says: write \`currentUser.${claim} != null and …\` right beside that comparison.`,
    )
    .join("");

/** How to give a field its first value, as one sentence: `ways`, then `null`.  A `token`
 *  is never null, and a default that is no first value has to go before `T?` says what
 *  the field starts at. */
export const firstValueAdvice = (
  p: { field: unknown; decl?: string; perLoad?: boolean; token: boolean },
  ways: readonly string[],
): string => {
  const optional = `make it optional ('${p.decl ? `${p.decl} ` : ""}${p.field}: …?')`;
  const last = p.perLoad ? `remove the default and ${optional}` : optional;
  const all = [
    ...(p.perLoad
      ? []
      : [`give it a default ('${p.decl ? `${p.decl} ` : ""}${p.field}: … = <expr>')`]),
    ...ways,
    ...(p.token ? [] : [last]),
  ];
  const text =
    all.length > 2 ? `${all.slice(0, -1).join(", ")}, or ${all.at(-1)}` : all.join(" or ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
};

/** Why a default that reads the clock or the caller, or calls a service that may, is no
 *  first value in a stream. */
export const DIFFERS_PER_LOAD =
  "Its default reads the clock or the caller, or calls a service that may, so it would differ on every load of the stream. ";

/** The advice to let an event of the `create` give the value. */
export const assignInApply = (p: { field: unknown; create: unknown; events: unknown }): string =>
  `assign it in the 'apply' of an event that '${p.create}' always emits ` +
  `('apply(e: ${String(p.events || "Started").split(", ")[0]}) { ${p.field} := … }')`;

/** How a page offers the operation `op` of the record `record`. */
export const offerOnRecord = (p: { element: string; record: string; op: string }): string =>
  p.element === "CreateForm"
    ? "Make a new one with the api's create operation: `CreateForm { <Api>.<operation> }`."
    : p.element === "DestroyForm"
      ? `Delete it with the api's operation: \`DestroyForm { <Api>.<operation>(id: ${p.record}.id) }\`.`
      : `Offer it with \`${p.element} { ${p.record}.${p.op} }\`, or call the api's operation for '${p.op}' ` +
        `in an \`action\`: \`match await <Api>.<operation>(id: ${p.record}.id, …) { … }\`.`;
