// A model with one more context that declares the model's own names again, each in
// another shape, for a test that compares the two.  Nothing of the model names
// that context, so nothing about the model may change: neither what the validator
// says of it nor, where no deployable hosts the context, its code.

const blank = (s: string): string =>
  s.replace(/\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"/g, (m) => " ".repeat(m.length));

/** Where the context stands: a search by the bare name may take the first
 *  namesake or the last one. */
export type NamesakesAt = "first" | "last";

/** Where the block that opens after `from` ends. */
function blockEnd(text: string, from: number): number {
  let at = text.indexOf("{", from);
  for (let depth = 0; at >= 0 && at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return text.length;
}

/** The types a ui or a component names: every `X id`, those of a parameter
 *  list, and the arms of a `match`. */
function uiTypes(text: string): { at: number; name: string }[] {
  const typed = (from: number, part: string, pattern: RegExp) =>
    [...part.matchAll(pattern)].map((m) => ({ at: from + m.index + m[0].length, name: m[1]! }));
  return [...text.matchAll(/\b(?:ui|component)\s+[A-Z]\w*/g)].flatMap((block) => {
    const body = text.slice(block.index, blockEnd(text, block.index));
    return [
      ...typed(block.index, body, /:\s*(?=([A-Z]\w*)\s+id\b)/g),
      ...typed(block.index, body, /\baction\(\s*(?=([A-Z]\w*)\))/g),
      // An arm of a `match` over an answer.
      ...typed(block.index, body, /(?<![\w.])(?=([A-Z]\w*)\s+[a-z]\w*\s*=>\s*\{)/g),
      ...[...body.matchAll(/\b(?:page|component|action|function)\s+\w+\s*\(([^)]*)\)/g)].flatMap(
        (head) => typed(block.index + head.index, head[0], /:\s*(?=([A-Z]\w*))/g),
      ),
    ];
  });
}

/** `source` with the names that stand outside every context written with theirs, which
 *  a namesake asks for (`loom.ambiguous-name`): the types of the claims, the
 *  aggregates `membership using` and `partnership using` bind, those of another
 *  context an `exists` quantifies, the event a timer fires, the read a route of an api
 *  answers, the owner of a migration's column step, and the types of a ui.  The registry
 *  of `tenancy using` is found in its own subdomain, and stays bare. */
function qualified(source: string): string {
  const text = blank(source);
  const contextAt = (at: number): string | undefined =>
    [...text.slice(0, at).matchAll(/\bcontext\s+(\w+)/g)].at(-1)?.[1];
  const homeOf = (name: string): string | undefined =>
    contextAt(
      new RegExp(`\\b(?:aggregate|enum|event|valueObject)\\s+${name}\\b`).exec(text)?.index ?? 0,
    );
  const user = /\buser\s*\{/.exec(text);
  const claims: [number, number] = user ? [user.index, text.indexOf("}", user.index)] : [0, 0];
  const cuts = [
    ...[...text.matchAll(/\b(?:membership|partnership) using (?=([A-Z]\w*)\s*(?:\(|\}))/g)].map(
      (m) => ({ at: m.index + m[0].length, name: m[1]! }),
    ),
    ...[...text.matchAll(/\btimerSource\s+\w+\s*\{[^}]*?\bfor:\s*(?=([A-Z]\w*)\b(?!\.))/g)].map(
      (m) => ({
        at: m.index + m[0].length,
        name: m[1]!,
      }),
    ),
    ...[...text.matchAll(/\bapi\s+\w+\s[^{]*/g)].flatMap((header) =>
      [...header[0].matchAll(/\bof:\s*(?=([A-Z]\w*)\b)/g)].map((m) => ({
        at: header.index + m.index + m[0].length,
        name: m[1]!,
      })),
    ),
    ...[...text.matchAll(/^[ \t]*migration\s*\{/gm)].flatMap(({ index }) =>
      [
        ...text
          .slice(index, blockEnd(text, index))
          .matchAll(/(?<![\w.])(?=([A-Z]\w*)\.\w+\s*(?:->|:=))/g),
      ].map((m) => ({ at: index + m.index, name: m[1]! })),
    ),
    ...uiTypes(text),
    ...[...text.matchAll(/\bexists (?=([A-Z]\w*)\s+as\b)/g)]
      .filter((m) => contextAt(m.index) !== homeOf(m[1]!))
      .map((m) => ({ at: m.index + m[0].length, name: m[1]! })),
    ...[...text.matchAll(/:\s*(?=([A-Z]\w*))/g)]
      .filter((m) => m.index > claims[0] && m.index < claims[1])
      .map((m) => ({ at: m.index + m[0].length, name: m[1]! })),
  ]
    .filter((c, i, all) => all.findIndex((o) => o.at === c.at) === i)
    .sort((a, b) => b.at - a.at);
  return cuts.reduce((out, { at, name }) => {
    const home = homeOf(name);
    return home ? `${out.slice(0, at)}${home}.${out.slice(at)}` : out;
  }, source);
}

/** The declarations of `text` a second context may repeat, once each. */
function repeated(text: string) {
  const declared = new Set<string>();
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
  const cut = at === "last" ? blockEnd(text, subdomains.at(-1)!.index) + 1 : subdomains[0]!.index;
  return `${source.slice(0, cut)}\n  ${subdomain}\n${source.slice(cut)}`;
}

/** `source` with a context no deployable hosts, declaring its events, aggregates,
 *  folds, workflows, enums and value objects again. */
export function withNamesakeContext(plain: string, at: NamesakesAt): string {
  const source = qualified(plain);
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
export function withHostedNamesakes(plain: string, at: NamesakesAt): string | undefined {
  const source = qualified(plain);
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
    .replace(/\bresources:\s*(\[[^\]]*\]|\w+)/, listed("resources", "zaaState, zaaLog"));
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
