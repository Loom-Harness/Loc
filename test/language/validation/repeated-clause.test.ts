// A clause that may be written in any order may be written twice, and the parser
// then keeps the last value or joins the two.  `checkBlockKeys` refuses it for every
// node, reading the source.  The rows below are held to the grammar: a new clause of
// this kind needs one.

import { EmptyFileSystem, type GrammarAST } from "langium";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { parseString } from "../../_helpers/index.js";

const inSystem = (body: string) => `system S { ${body} }`;
const inContext = (body: string) =>
  inSystem(`subdomain D { context C has handlers { aggregate A { n: int }  ${body} } }`);
const twice =
  (head: string, a: string, b = a) =>
  (tail = "") =>
    `${head} { ${a}  ${b} ${tail} }`;

const deployable = (clause: string, second = clause) =>
  inSystem(twice("deployable d", clause, second)());
const resource = (clause: string) => inSystem(twice("resource r", clause)());
const storage = (clause: string) => inSystem(twice("storage s", clause)());

/** Rule → the clause's word → a model that writes it twice. */
const ROWS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  AuthBlock: {
    provider: inSystem("auth { provider: keycloak  provider: okta }"),
    oidc: inSystem(`auth { oidc { issuer: "a" }  oidc { issuer: "b" } }`),
    claims: inSystem(`auth { claims: { a: "x" }  claims: { b: "y" } }`),
    enforcement: inSystem("auth { enforcement: opt  enforcement: denyByDefault }"),
  },
  OidcConfig: {
    issuer: inSystem(`auth { oidc { issuer: "a"  issuer: "b" } }`),
    clientId: inSystem(`auth { oidc { clientId: "a"  clientId: "b" } }`),
    clientSecret: inSystem(`auth { oidc { clientSecret: "a"  clientSecret: "b" } }`),
    audience: inSystem(`auth { oidc { audience: "a"  audience: "b" } }`),
    audienceClaim: inSystem(`auth { oidc { audienceClaim: "client_id"  audienceClaim: "azp" } }`),
    scopes: inSystem(`auth { oidc { scopes: ["a"]  scopes: ["b"] } }`),
  },
  Deployable: {
    platform: deployable("platform: node", "platform: java"),
    contexts: deployable("contexts: [C]"),
    dataSources: deployable("dataSources: [r]"),
    adapters: deployable("adapters: [X]"),
    channels: deployable("channels: [c]"),
    origins: deployable(`origins: "https://a.example"`),
    gathers: deployable(`gathers: [w at "/"]`),
    apps: deployable(`apps { app w label "W" }`),
    targets: deployable("targets: a", "targets: b"),
    serves: deployable("serves: none"),
    ui: deployable("ui: W"),
    hosts: deployable("hosts: W"),
    port: deployable("port: 1", "port: 2"),
    auth: deployable("auth: ui", "auth: required"),
    tenant: deployable("tenant: user.org"),
    design: deployable("design: shadcn"),
    favicon: deployable(`favicon: "a"`),
  },
  Resource: {
    for: resource("for: C"),
    kind: resource("kind: state"),
    use: resource("use: s"),
    schema: resource(`schema: "a"`),
    tablePrefix: resource(`tablePrefix: "a"`),
    keyPrefix: resource(`keyPrefix: "a"`),
    ttl: resource("ttl: 5m"),
    isolationLevel: resource("isolationLevel: serializable"),
    readonly: resource("readonly: true"),
    shape: resource("shape: { A: document }"),
    inheritanceUsing: resource("inheritanceUsing: { A: ownTable }"),
    index: resource("index: [A.n]"),
    config: resource(`config: { a: "b" }`),
  },
  Storage: {
    type: storage("type: postgres"),
    instance: storage("instance: a"),
    connection: storage(`connection: env("A")`),
    config: storage(`config: { a: "b" }`),
  },
  Solution: {
    title: `requirement R { }  solution T for R { title: "a"  title: "b" }`,
    entitles: `requirement R { }  solution T for R { entitles: [A]  entitles: [B] }`,
  },
  TestCase: {
    title: `requirement R { }  testCase T verifies R { title: "a"  title: "b" }`,
    covers: `requirement R { }  testCase T verifies R { covers: [A]  covers: [B] }`,
  },
  Aggregate: {
    persistedAs: inContext("aggregate B persistedAs: eventLog persistedAs: state { n: int }"),
  },
  Workflow: {
    persistedAs: inContext("workflow W persistedAs: eventLog persistedAs: eventLog { }"),
    transactional: inContext("workflow W transactional: default transactional: serializable { }"),
  },
  PropertyTail: {
    sensitive: inContext("aggregate B { x: string sensitive(pii) sensitive(phi) }"),
  },
  Channel: {
    carries: inContext("channel L { carries: [E]  carries: [F] }"),
    delivery: inContext("channel L { delivery: queue  delivery: broadcast }"),
    retention: inContext("channel L { retention: log  retention: work }"),
    key: inContext("channel L { key: a  key: b }"),
  },
  ChannelSource: {
    for: inSystem("channelSource c { for: L  for: M }"),
    use: inSystem("channelSource c { use: s  use: t }"),
  },
  TimerSource: {
    for: inSystem("timerSource t { for: E  for: F }"),
    cron: inSystem(`timerSource t { cron: "* * * * *"  cron: "* * * * *" }`),
    every: inSystem("timerSource t { every: 7m  every: 8m }"),
  },
  Retrieval: {
    where: inContext("retrieval R of A { where n == 1  where n == 2 }"),
    sort: inContext("retrieval R of A { where n == 1  sort: [n]  sort: [n] }"),
    loads: inContext("retrieval R of A { where n == 1  loads: [n]  loads: [n] }"),
  },
};

const DUPLICATE = /more than once\. {2}Keep one\.|only one of them can hold/;
const duplicates = async (src: string) =>
  (await parseString(src, { validate: true })).errors.filter((e) => DUPLICATE.test(e));

/** The word a clause of its own rule opens with (`ui: W` in `UiSugarBinding`). */
function openingWord(e: GrammarAST.AbstractElement | undefined): string | undefined {
  if (e?.$type === "Keyword") return (e as GrammarAST.Keyword).value;
  if (e?.$type === "Group") return openingWord((e as GrammarAST.Group).elements[0]);
  return undefined;
}

/** `Rule.word` for every clause of a repeated group (`( ('a' ':' …) | ('b' …) )*`) that
 *  holds one value or one list; an element that joins a list of its own is no clause. */
function repeatableClauses(): string[] {
  const out = new Set<string>();
  const add = (rule: string, word: string | undefined) => {
    if (word && /^\w+$/.test(word)) out.add(`${rule}.${word}`);
  };
  const visit = (e: GrammarAST.AbstractElement, rule: string, repeated: boolean): void => {
    const again = repeated || e.cardinality === "*" || e.cardinality === "+";
    if (e.$type === "Assignment" && again) {
      const { operator, terminal } = e as GrammarAST.Assignment;
      const called = terminal.$type === "RuleCall" && (terminal as GrammarAST.RuleCall).rule.ref;
      if (operator === "=" && called && called.$type === "ParserRule" && !called.dataType)
        add(rule, openingWord(called.definition));
    }
    if (e.$type !== "Group" && e.$type !== "Alternatives") return;
    const { elements } = e as GrammarAST.Group;
    const next = elements[1];
    const joins = next?.$type === "Assignment" && (next as GrammarAST.Assignment).operator === "+=";
    if (e.$type === "Group" && again && next && !joins && openingWord(elements[0]))
      add(rule, openingWord(elements[0]));
    else for (const x of elements) visit(x, rule, again);
  };
  for (const rule of createDddServices(EmptyFileSystem).Ddd.Grammar.rules)
    if (rule.$type === "ParserRule") visit(rule.definition, rule.name, false);
  return [...out];
}

describe("a clause written twice", () => {
  it("has a row for every clause the grammar repeats", () => {
    const rows = Object.entries(ROWS).flatMap(([rule, r]) =>
      Object.keys(r).map((word) => `${rule}.${word}`),
    );
    expect(repeatableClauses().sort()).toEqual(rows.sort());
  });

  it.each(
    Object.entries(ROWS).flatMap(([rule, r]) =>
      Object.entries(r).map(([word, src]) => [`${rule}.${word}`, word, src] as const),
    ),
  )("%s is refused", async (_, word, src) => {
    const found = await duplicates(src);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`'${word}:?' more than once`));
  });
});

describe("a modifier or a header item written twice", () => {
  it.each([
    ["one modifier", "aggregate B { x: int provenanced provenanced }", "'provenanced' more than"],
    ["two modifiers for one thing", "aggregate B { x: int managed immutable }", "both 'managed'"],
    ["a capability", "aggregate B is softDeletable, softDeletable { x: int }", "'softDeletable'"],
    ["a macro", "aggregate B has crud, crud { x: int }", "'crud' more than once"],
  ])("%s is refused", async (_, body, text) => {
    const found = await duplicates(inContext(body));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(text);
  });

  it("the same macro over two things is not", async () => {
    const pages = "ui W has pages(of: [A]), pages(of: [B]) { }  api A  api B";
    expect(await duplicates(inSystem(pages))).toEqual([]);
  });
});
