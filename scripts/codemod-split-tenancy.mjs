#!/usr/bin/env node
// Splits a context that mixes the tenant registry or shared aggregates with
// tenant-owned ones, and marks a context that is all tenant data
// `has multitenancy`.
//
// `PLAN` is the whole decision: per model, which context is split and which
// declarations leave it.  Everything else follows from the plan:
//
//   - a moved declaration takes its comments along; the criteria, retrievals and
//     repositories of a moved aggregate, its seed rows and its policy rules follow it;
//   - the context that stays gains `multitenancy` in its header, and the
//     `tenantOwned` it now implies is dropped from its aggregates and events;
//   - a type that names a declaration across the split is qualified;
//   - each new context gets a `resource` on the storage the old one uses, and
//     joins `contexts:` / `dataSources:` wherever the old one is listed;
//   - `send <Ctx>.X`, `-> <Ctx>.X` and `api.<ctx>.x(…)` follow a moved handler.
//
// Usage:  node scripts/codemod-split-tenancy.mjs [--dry-run | --list] [<model>…]
//
// Run it from the repository root.  A model whose contexts are already split or
// marked is left alone.  Exit code 2 when a planned model, context or
// declaration is missing.
//
// After a merge, restore every planned model from the other side and run it
// again: a line merge can put a new declaration in the wrong context.
//
//   node scripts/codemod-split-tenancy.mjs --list | xargs git checkout origin/main --
//   node scripts/codemod-split-tenancy.mjs

import * as fs from "node:fs";
import * as path from "node:path";

const CORPUS = "test/fixtures/corpus/";

/** `Directory` with the registry alone: the shape most models take. */
const registry = (from, reg = "Org", extra = [], to = "Directory") => ({
  from,
  to: { [to]: [reg, ...extra] },
});
const mark = (...contexts) => contexts.map((from) => ({ from, to: {} }));

/** Model → the contexts to rewrite.  `to` maps each new context to the
 *  declarations it takes (an aggregate brings its criteria, seeds and rules). */
const PLAN = {
  "tenant-closed": [registry("Billing", "Org", ["OrgClosing", "Notice", "notify"])],
  "fold-operating-org": [
    { from: "People", to: { Directory: ["Org"], Plans: ["Plan", "PlanViewed", "PlanViews"] } },
  ],
  "journey/04-saas.ddd": [registry("Work", "Organization")],
  "test/language-corpus/surface/auth.ddd": [registry("Sales")],
  "web/src/examples/oidc-auth-system.ddd": [registry("Notes")],

  "access-record-ungated": [
    registry("Books", "Org", ["AccessRecord", "Peek", "AccessedViaService", "Accesses"]),
  ],
  "access-record": [registry("Books", "Org", ["AccessRecord", "Accesses"])],
  "cache-by-id-redis": [registry("Catalog")],
  "cache-by-id-scaffolded": [registry("Catalog")],
  "cache-by-id": [registry("Catalog")],
  "cross-tenant-write": [registry("Desk")],
  "effective-permissions": [registry("Sales")],
  "event-org": [
    { from: "Billing", to: { Directory: ["Org"], Plans: ["Plan", "PlanNoted", "Notes"] } },
  ],
  "exists-cross-context": [registry("Desk"), ...mark("Docs")],
  "foreign-id-check": [{ from: "Customers", to: { Regions: ["Region"] } }, ...mark("Orders")],
  "foreign-id-two-databases": [
    { from: "Customers", to: { Regions: ["Region"] } },
    ...mark("Orders"),
  ],
  "mask-rule-params": [registry("Shop")],
  "org-context": [registry("Books", "Org", ["AccessRecord"])],
  "policy-deny": [{ from: "Vault", to: { Directory: ["Org"], Notes: ["Note"] } }],
  "policy-read-before-write": [registry("Direct"), ...mark("Scaffolded")],
  "policy-row-rules-scaffolded": [registry("Catalog")],
  "policy-row-rules": [registry("Catalog")],
  "principal-copy": [{ from: "Notes", to: { Directory: ["Org"], Topics: ["Topic"] } }],
  "registry-founded": [
    registry("People", "Org", ["Founding", "InviteLog", "RecordInvite", "RecordFounding"]),
  ],
  "registry-rung": [registry("Sales", "Org", ["AccessRecord", "Accesses"])],
  "service-principal": [registry("Sales")],
  shareable: [registry("Catalog")],
  "support-cause": [registry("Sales", "Org", ["AccessRecord"])],
  "system-gate": [registry("Desk")],
  "tenancy-gated": [{ from: "Billing", to: { Plans: ["Plan"] } }],
  "tenancy-hierarchy": [registry("Books")],
  "tenancy-owned": [{ from: "Billing", to: { Plans: ["Plan"] } }],
  "tenancy-registry-document": [registry("Books", "Org", ["AccessRecord"])],
  "tenant-links-sharing": [registry("Directory", "Org", [], "Orgs")],
  "tenant-links": [registry("Directory", "Org", [], "Orgs")],
  "tenant-membership": [registry("People")],
  "tenant-named-gate-path": [registry("Books", "Org", ["AccessRecord"])],
  "tenant-named-gate": [registry("Books", "Org", ["AccessRecord"])],
  "tenant-source-path": [registry("People")],
  "tenant-source": [registry("People")],
  "tenant-with-role": [registry("People")],
  "tenant-with": [
    { from: "Billing", to: { Directory: ["Org"], Pricing: ["Plan", "PlanRepriced"] } },
  ],
  "unique-per-org": [registry("Stock")],
  "workflow-create-gate": [registry("Desk")],
  "workflow-instance-tenancy": [
    {
      from: "Sales",
      to: { Plans: ["Plan", "Published", "Listing", "Shelved", "Shelf", "Catalogue"] },
      // An api of its own: Elixir writes one instances controller per api, from one context.
      subdomain: "Pricing",
    },
  ],

  "es-tenant-bypass": mark("Orders"),
  "find-bypass": mark("Orders"),
  "inheritance-read-restrictions": mark("Fleet"),
  "policy-document": mark("Main"),
  "projection-abstract-base": mark("Estate"),
  "projection-agg-filters": mark("Orders"),
  "sibling-read-policy": mark("Customers", "Orders"),
  "sibling-read-two-databases": mark("Customers", "Orders"),
  "tenancy-claim-name": mark("Billing"),
};

/** What the general rules leave: exact text to replace after the split.  An
 *  entry whose text is gone is reported, so a rebase that rewords it shows. */
const EDITS = {
  "journey/04-saas.ddd": [
    [
      "// the built-in capabilities `tenantOwned` /",
      "// `has multitenancy` on the tenant context, the built-in capabilities",
    ],
    [
      "      // tenantOwned  → tenantId column + per-request read filter + create stamp\n",
      "      // The context's `has multitenancy` gives every aggregate and event the\n" +
        "      // tenantId column + per-request read filter + create stamp.\n",
    ],
    [
      "    context Directory has",
      "    // The registry is shared data, so it lives in a context without `multitenancy`.\n    context Directory has",
    ],
  ],
  "web/src/examples/oidc-auth-system.ddd": [
    [
      "    context Directory has",
      "    // The registry is shared data, so it lives in a context without `multitenancy`.\n    context Directory has",
    ],
  ],
  // The membership entry writes `MemberInvited` beside `Member`.
  "registry-founded": [["create(e: MemberInvited)", "create(e: People.MemberInvited)"]],
  "tenant-with": [["      event PlanRepriced ", "      published event PlanRepriced "]],
  "tenancy-registry-document": [
    [", shape: { Org: document } }", " }"],
    [
      "for: Directory, kind: state, use: primary }",
      "for: Directory, kind: state, use: primary, shape: { Org: document } }",
    ],
  ],
  "tenant-links-sharing": [
    [
      "// `Doc` and `Partner` live beside the registry (#7602).  The registry ids are\n" +
        "// fixed by the raw seed so a principal's tenant claim names a real tenant.  The\n" +
        "// deployable platform is substituted per leg.\n",
      "// `Doc` and `Partner` live in a multitenant context, the registry in one of its\n" +
        "// own, so a share's grantee and a partner row's `other` are references into\n" +
        "// another context.  The registry ids are fixed by the raw seed so a principal's\n" +
        "// tenant claim names a real tenant.  The deployable platform is substituted per leg.\n",
    ],
  ],
  "workflow-instance-tenancy": [
    [
      "    // A mixed context: the tenant data says `is tenantOwned`, `Plan` and its\n    // event are shared.\n",
      "",
    ],
    [
      "    context Plans has",
      "    // Shared data: `Plan`, its event and the workflows that event starts.\n    context Plans has",
    ],
    [
      "  api CoreApi has routes(of: Ops)\n",
      "  api CoreApi has routes(of: Ops)\n  api PricingApi has routes(of: Pricing)\n",
    ],
    ["    serves: CoreApi\n", "    serves: [CoreApi, PricingApi]\n"],
    [
      "workflow Listing requires currentUser.permissions.contains(permissions.",
      "workflow Listing requires currentUser.permissions.contains(Ops.permissions.",
    ],
    [
      "eventLog requires currentUser.permissions.contains(permissions.",
      "eventLog requires currentUser.permissions.contains(Ops.permissions.",
    ],
  ],
};

/** Handlers the tenancy block writes into the registry's context. */
const REGISTRY_HANDLERS = (reg) => [`Search${reg}s`];

const MEMBER =
  /^(?:abstract\s+aggregate|published\s+event|(?:enum|valueobject|aggregate|event|payload|command|query|response|error|repository|workflow|seed|criterion|retrieval|filter|stamp|observe|channel|domainService|port|projection|policy|commandHandler|queryHandler|test)\b)/;

const camel = (s) => s[0].toLowerCase() + s.slice(1);
const problems = [];

/** `src` with strings and comments blanked, offsets and newlines kept. */
function mask(src) {
  return src.replace(/\/\/[^\n]*|"(?:\\.|[^"\\\n])*"/g, (m) => " ".repeat(m.length));
}

/** The offset just past the brace that closes the one at `open`. */
function closeOf(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "{") depth++;
    else if (masked[i] === "}" && --depth === 0) return i + 1;
  }
  throw new Error("unbalanced braces");
}

/** The context `name`: its line start, header and the range of its body lines. */
function findContext(src, name) {
  const m = new RegExp(`^([ \\t]*)context\\s+${name}\\b([^{]*)\\{`, "m").exec(mask(src));
  if (!m) return undefined;
  const open = m.index + m[0].length - 1;
  const end = closeOf(mask(src), open);
  return { start: m.index, indent: m[1], header: m[2].trim(), open, end };
}

/** Splits `body` into chunks, one per item whose first line matches `isItem` at
 *  depth 0; the comments and blank lines before an item belong to it. */
function chunksOf(body, isItem) {
  const lines = body.split("\n");
  const masked = mask(body).split("\n");
  const chunks = [];
  let lead = [];
  let cur;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const code = masked[i].trim();
    if (depth === 0 && code !== "" && isItem(code)) {
      cur = { lead, lines: [], head: code };
      lead = [];
      chunks.push(cur);
    }
    if (depth === 0 && code === "") lead.push(lines[i]);
    else {
      if (!cur) throw new Error(`no declaration starts at: ${lines[i]}`);
      cur.lines.push(...lead, lines[i]);
      lead = [];
    }
    for (const c of masked[i])
      depth += c === "{" || c === "(" ? 1 : c === "}" || c === ")" ? -1 : 0;
  }
  return { chunks, tail: lead };
}

const textOf = (c) => [...c.lead, ...c.lines].join("\n");

/** The aggregate a policy rule or a seed row is about. */
const ruleTarget = (code) =>
  /^(?:allow|deny)\b.*?\bon\s+(\w+)/.exec(code)?.[1] ?? /^(?:read|write)\s+(\w+)/.exec(code)?.[1];
const rowTarget = (code) => /^(\w+)/.exec(code)?.[1];

/** A `policy { … }` or `seed … { … }` chunk, split by what each entry is about. */
function splitBlock(chunk, target, home) {
  const text = chunk.lines.join("\n");
  const open = mask(text).indexOf("{");
  const end = closeOf(mask(text), open);
  const inner = text.slice(open + 1, end - 1);
  if (!inner.includes("\n")) {
    return new Map([[home(target(mask(inner).trim())), textOf(chunk)]]);
  }
  const { chunks } = chunksOf(
    inner.replace(/^[^\n]*\n/, "").replace(/\n[ \t]*$/, ""),
    (code) => target(code) !== undefined,
  );
  const byHome = new Map();
  for (const c of chunks) {
    const h = home(target(c.head));
    byHome.set(h, [...(byHome.get(h) ?? []), c]);
  }
  if (byHome.size === 1) return new Map([[[...byHome.keys()][0], textOf(chunk)]]);
  const indent = /^[ \t]*/.exec(chunk.lines.find((l) => mask(l).trim() !== ""))[0];
  const head = chunk.head.slice(0, chunk.head.indexOf("{")).trim();
  const lead = [...chunk.lead];
  return new Map(
    [...byHome].map(([h, cs]) => [
      h,
      [
        ...(h === undefined ? lead : lead.filter((l) => l.trim() === "")),
        `${indent}${head} {`,
        ...cs.map(textOf),
        `${indent}}`,
      ].join("\n"),
    ]),
  );
}

/** `is a, tenantOwned, b` without the word, in the header of an aggregate or event. */
function dropWord(text) {
  const masked = mask(text);
  const m = /^[ \t]*(?:abstract\s+aggregate|aggregate|published\s+event|event)\b[^{]*\{/m.exec(
    masked,
  );
  if (!m) return text;
  const head = text
    .slice(0, m.index + m[0].length)
    .replace(/\btenantOwned,\s*/, "")
    .replace(/,\s*tenantOwned\b/, "")
    .replace(/\s+is\s+tenantOwned\b/, "")
    // `is has crud` cannot stand: the word was the only capability.
    .replace(/\bis\s+(?=has\b)/, "");
  return head + text.slice(m.index + m[0].length);
}

const withWord = (header) =>
  /\bhas\b/.test(header) ? `${header}, multitenancy` : `${header} has multitenancy`.trim();

function split(src, { from, to, subdomain }) {
  const ctx = findContext(src, from);
  if (!ctx) throw new Error(`no context ${from}`);
  if (/\bmultitenancy\b/.test(ctx.header)) return src;

  const homeOf = new Map(Object.entries(to).flatMap(([c, names]) => names.map((n) => [n, c])));
  const home = (name) => homeOf.get(name);
  const body = src
    .slice(ctx.open + 1, ctx.end - 1)
    .replace(/^[ \t]*\n/, "")
    .replace(/\n[ \t]*$/, "");
  const { chunks, tail } = chunksOf(body, (code) => MEMBER.test(code));
  if (tail.some((l) => l.trim() !== "")) problems.push(`${from}: a comment trails the last member`);

  const parts = new Map([[undefined, []], ...Object.keys(to).map((c) => [c, []])]);
  /** Every name a new context declares, for the qualification below. */
  const declared = new Map();
  const stays = new Set();
  for (const c of chunks) {
    const kind = c.head.split(/\s+/)[0];
    let placed;
    if (kind === "policy" && /^policy(\s+\w+)?\s*\{/.test(c.head)) {
      placed = splitBlock(c, ruleTarget, home);
    } else if (kind === "seed") {
      placed = splitBlock(c, rowTarget, home);
    } else {
      const name = /^(?:abstract\s+|published\s+)?\w+\s+(\w+)/.exec(c.head)?.[1];
      const about = /^(?:criterion|retrieval)\b.*?\bof\s+(\w+)/.exec(c.head)?.[1];
      const h = home(name) ?? home(about ?? "");
      if (h) declared.set(name, h);
      else stays.add(name);
      placed = new Map([[h, textOf(c)]]);
    }
    for (const [h, text] of placed) parts.get(h).push(text);
  }
  for (const n of homeOf.keys()) {
    if (n !== "AccessRecord" && !declared.has(n)) problems.push(`${from}: no declaration ${n}`);
  }

  // A declaration named across the split is written with its context.
  const qualify = (text, here) =>
    text
      .split("\n")
      .map((line) => {
        const m = mask(line);
        return line.replace(
          /(?<![\w.])([A-Z]\w*)(?=(?:\s+id\b)|\s*\)\s*(?:by|requires|\{))/g,
          (whole, name, at) => {
            if (m[at] !== name[0]) return whole;
            const there = declared.has(name) ? declared.get(name) : stays.has(name) ? from : here;
            return there === here ? whole : `${there}.${name}`;
          },
        );
      })
      .join("\n");

  const render = (name, header, texts) => {
    const inner = texts.join("\n").replace(/^(?:[ \t]*\n)+/, "");
    return `${ctx.indent}context ${name} ${header} {\n${inner}\n${ctx.indent}}`;
  };
  const kept = parts.get(undefined).map((t) => qualify(dropWord(t), from));
  const moved = Object.keys(to).map((c) =>
    render(
      c,
      ctx.header,
      parts.get(c).map((t) => qualify(t, c)),
    ),
  );
  const blocks = [...(subdomain ? [] : moved), render(from, withWord(ctx.header), kept)];
  let before = src.slice(0, ctx.start);
  let after = src.slice(ctx.end);

  // The rest of the subdomain and the system: types, handlers, wiring.
  const elsewhere = (text) => {
    for (const [name, c] of declared) {
      text = text.replace(new RegExp(`\\b${from}\\.${name}\\b`, "g"), `${c}.${name}`);
    }
    const handlers = [...declared].filter(([n]) => !/^(?:Org|Organization)$/.test(n));
    for (const reg of ["Org", "Organization"]) {
      if (declared.has(reg)) {
        for (const h of REGISTRY_HANDLERS(reg)) handlers.push([h, declared.get(reg)]);
      }
    }
    for (const [n, c] of handlers) {
      text = text.replace(
        new RegExp(`\\bapi\\.${camel(from)}\\.${camel(n)}\\b`, "g"),
        `api.${camel(c)}.${camel(n)}`,
      );
    }
    return text;
  };
  before = elsewhere(before);
  after = elsewhere(after);

  // The moved contexts in a subdomain of their own, after the one they leave.
  if (subdomain) {
    after = after.replace(
      /\n {2}\}\n/,
      () => `\n  }\n  subdomain ${subdomain} {\n${moved.join("\n")}\n  }\n`,
    );
  }

  const added = Object.keys(to);
  if (added.length > 0) {
    const line = new RegExp(
      `^([ \\t]*)resource\\s+(\\w+)\\s*\\{\\s*for:\\s*${from}\\b[^\\n]*$`,
      "m",
    );
    const res = [...after.matchAll(new RegExp(line, "gm"))];
    const state = res.find((r) => /kind:\s*state\b/.test(r[0]));
    if (!state) throw new Error(`${from}: no one-line state resource`);
    const storage = /use:\s*(\w+)/.exec(state[0])[1];
    const names = added.map((c) => `${camel(c)}State`);
    const lines = added.map(
      (c, i) => `${state[1]}resource ${names[i]} { for: ${c}, kind: state, use: ${storage} }`,
    );
    after = after.replace(state[0], [...lines, state[0]].join("\n"));
    const join = (key, old, more) => {
      after = after.replace(
        new RegExp(`(\\b${key}:\\s*\\[[^\\]]*?)\\b${old}\\b`, "g"),
        `$1${more.join(", ")}, ${old}`,
      );
    };
    join("contexts", from, added);
    join("dataSources", state[2], names);
  }
  return before + blocks.join("\n") + after;
}

const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const only = args.filter((a) => !a.startsWith("--"));
const fileOf = (key) => (key.endsWith(".ddd") ? key : path.join(CORPUS, `${key}.ddd`));
if (args.includes("--list")) {
  console.log(Object.keys(PLAN).map(fileOf).join("\n"));
  process.exit(0);
}
for (const [key, steps] of Object.entries(PLAN)) {
  if (only.length > 0 && !only.includes(key)) continue;
  const file = fileOf(key);
  if (!fs.existsSync(file)) {
    problems.push(`${file}: missing`);
    continue;
  }
  const src = fs.readFileSync(file, "utf8");
  try {
    let out = steps.reduce(split, src);
    if (out === src) continue;
    for (const [from, to] of EDITS[key] ?? []) {
      if (!out.includes(from)) problems.push(`${file}: no text ${JSON.stringify(from)}`);
      out = out.replace(from, () => to);
    }
    console.log(`${dry ? "would write" : "write"} ${file}`);
    if (!dry) fs.writeFileSync(file, out);
  } catch (e) {
    problems.push(`${file}: ${e.message}`);
  }
}
for (const p of problems) console.error(`left: ${p}`);
process.exitCode = problems.length > 0 ? 2 : 0;
