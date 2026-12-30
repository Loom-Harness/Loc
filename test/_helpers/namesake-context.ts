// A model with one more context that declares the model's own names again, each in
// another shape, for a test that compares the two.  Nothing of the model names
// that context, so nothing about the model may change: neither what the validator
// says of it nor, where no deployable hosts the context, its code.

const blank = (s: string): string =>
  s.replace(/\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/g, (m) => " ".repeat(m.length));

/** Where the context stands: a search by the bare name may take the first
 *  namesake or the last one. */
export type NamesakesAt = "first" | "last";

/** The declarations of `text` a second context may repeat, once each. */
function repeated(text: string) {
  // The aggregates a `using` clause names are declared once in a system.
  const bound = [...text.matchAll(/(?:tenancy|membership|partnership) using (?:\w+\.)?(\w+)/g)];
  const declared = new Set(bound.map((m) => m[1]!));
  return (pattern: RegExp, write: (name: string) => string): string[] =>
    [...text.matchAll(pattern)].flatMap(([, name]) => {
      if (declared.has(name!)) return [];
      declared.add(name!);
      return [write(name!)];
    });
}

const EVENT = /\bevent\s+([A-Z]\w*)[^{\n]*\{/g;
const ENUM = /\benum\s+([A-Z]\w*)/g;
const VALUE_OBJECT = /\bvalueObject\s+([A-Z]\w*)/g;

const valueTypes = (again: ReturnType<typeof repeated>): string[] => [
  ...again(ENUM, (n) => `published enum ${n} { zq, zw }`),
  ...again(VALUE_OBJECT, (n) => `published valueObject ${n} { zz: int }`),
];

/** `source` with `subdomain` as its first or its last one. */
function withSubdomain(source: string, subdomain: string, at: NamesakesAt): string {
  const text = blank(source);
  const subdomains = [...text.matchAll(/^ *subdomain \w+ *\{/gm)];
  if (subdomains.length === 0) throw new Error("the model has no subdomain");
  let cut = subdomains[0]!.index;
  if (at === "last") {
    cut = text.indexOf("{", subdomains.at(-1)!.index);
    for (let depth = 0; ; cut++) {
      if (text[cut] === "{") depth++;
      else if (text[cut] === "}" && --depth === 0) break;
    }
    cut++;
  }
  return `${source.slice(0, cut)}\n  ${subdomain}\n${source.slice(cut)}`;
}

/** `source` with a context no deployable hosts, declaring its events, aggregates,
 *  folds, workflows, enums and value objects again. */
export function withNamesakeContext(source: string, at: NamesakesAt): string {
  const again = repeated(blank(source));
  const members = [
    ...again(EVENT, (n) => `published event ${n} { zz: string }`),
    ...again(
      /\baggregate\s+([A-Z]\w*)/g,
      (n) => `aggregate ${n} is optimisticallyConcurrent { zz: string }`,
    ),
    // A fold or a workflow of the context, over an event of its own.
    "aggregate ZqRow is optimisticallyConcurrent { zz: string }",
    "event ZqMoved { row: ZqRow id, zz: string }",
    ...again(
      /\bprojection\s+([A-Z]\w*)[^{]*\bkey:/g,
      (n) =>
        `projection ${n} key: ref { ref: ZqRow id  zz: string?  on(e: ZqMoved) by e.row { zz := e.zz } }`,
    ),
    ...again(
      /\bworkflow\s+([A-Z]\w*)/g,
      (n) =>
        `workflow ${n} { ref: ZqRow id  zz: string?  create(e: ZqMoved) by e.row { zz := e.zz } }`,
    ),
    ...valueTypes(again),
  ];
  return withSubdomain(source, `subdomain Zsub { context Zaa { ${members.join(" ")} } }`, at);
}

/** `source` with a context its first backend hosts, listed first or last, declaring its
 *  events, enums and value objects again; an event-sourced workflow and a
 *  projection of the context fold each of the events.  Undefined where the model
 *  has none, or no storage to keep the context in. */
export function withHostedNamesakes(source: string, at: NamesakesAt): string | undefined {
  const text = blank(source);
  const again = repeated(text);
  const events = again(EVENT, (n) => n);
  const types = valueTypes(again);
  const storage = /\bstorage\s+(\w+)\s*\{\s*type:\s*postgres/.exec(text)?.[1];
  if (events.length + types.length === 0 || !storage) return undefined;
  const members = [
    "aggregate ZqRow is optimisticallyConcurrent { zz: string  operation move() { emit ZqMoved { row: id, zz: zz } } }",
    "event ZqMoved { row: ZqRow id, zz: string }",
    ...events.map((n) => `published event ${n} { row: ZqRow id, zz: string }`),
    ...types,
    `workflow ZqKept persistedAs: eventLog { row: ZqRow id  zz: string
      create(e: ZqMoved) by e.row { ${events.map((n) => `emit ${n} { row: e.row, zz: e.zz }`).join("  ")} }
      ${events.map((n) => `apply(e: ${n}) { zz := e.zz }`).join("  ")}
    }`,
    `projection ZqSeen key: row { row: ZqRow id  zz: string?
      ${["ZqMoved", ...events].map((n) => `on(e: ${n}) by e.row { zz := e.zz }`).join("  ")} }`,
  ];
  const listed = (key: string, names: string) => (_: string, list: string) => {
    const rest = list.replace(/^\[|\]$/g, "").trim();
    const all = rest === "" ? [names] : at === "first" ? [names, rest] : [rest, names];
    return `${key}: [${all.join(", ")}]`;
  };
  const hosted = withSubdomain(
    source,
    `subdomain Zsub { context Zaa has handlers { ${members.join("\n")} } }`,
    at,
  )
    .replace(/\bcontexts:\s*(\[[^\]]*\]|\w+)/, listed("contexts", "Zaa"))
    .replace(/\bdataSources:\s*(\[[^\]]*\]|\w+)/, listed("dataSources", "zaaState, zaaLog"));
  const first = /^ *deployable\s+\w+\s*\{/m.exec(blank(hosted));
  if (!first) return undefined;
  const resources = `  resource zaaState { for: Zaa, kind: state, use: ${storage} }\n  resource zaaLog { for: Zaa, kind: eventLog, use: ${storage} }\n`;
  return `${hosted.slice(0, first.index)}${resources}${hosted.slice(first.index)}`;
}

/** What a diagnostic says, whether or not it names a declaration with its context,
 *  which it does beside a namesake; and without its place in the source. */
export const plainDiagnostic = (
  d: { readonly code?: string; readonly message: string; readonly severity?: unknown },
  contexts: readonly string[],
): string =>
  `${d.severity} ${d.code}: ${d.message.replace(
    new RegExp(`\\b(?:${contexts.join("|")})\\.(?=[A-Z])`, "g"),
    "",
  )}`;

/** The names of the contexts `source` declares. */
export const contextNames = (source: string): string[] =>
  [...blank(source).matchAll(/\bcontext\s+(\w+)/g)].map((m) => m[1]!);
