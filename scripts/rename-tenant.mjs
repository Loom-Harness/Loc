#!/usr/bin/env node
// One word, "tenant": rewrites the old org / organizationContext vocabulary across the
// tree.  Re-runnable (idempotent) on any checkout: tenancy PRs landing with the old
// names are carried over by running it again on fresh main.
//
//   node scripts/rename-tenant.mjs            # apply
//   node scripts/rename-tenant.mjs --check    # exit 1 when a rewrite would change a file
//
// A line containing `rename-tenant:keep` is never touched (the removed-spelling
// pointer diagnostic and its tests name the old spelling on purpose).  The rule table
// is in two tiers: TOKEN rules (code names, applied to every text file) and PROSE
// rules (the concept's English word, applied only to docs, `.ddd` comments/strings and
// the diagnostic catalog, so a local variable named `org` in TypeScript is not renamed).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const KEEP = "rename-tenant:keep";

const SCOPE = [
  "src",
  "docs",
  "test",
  "examples",
  "web/src",
  "web/test",
  "journey",
  "packages",
  "designs",
  "scripts",
  ".claude/skills",
  "README.md",
  "CLAUDE.md",
  "experience_gathered.md",
];
const SKIP = [
  /^src\/language\/generated\//,
  /^scripts\/rename-tenant\.mjs$/,
  /node_modules\//,
  /\.(png|jpg|svg|ico|woff2?|zip|gz|lock)$/,
  /^test\/system\/frozen-output-lock-[^/]*\.snap$/,
];
const TEXT = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".mjs",
  ".js",
  ".json",
  ".md",
  ".ddd",
  ".hbs",
  ".txt",
  ".yml",
  ".yaml",
  ".langium",
  ".css",
  ".html",
]);

// ---- TOKEN rules: code and wire names, every text file --------------------------
// Order matters: the longer, more specific spellings first.
const TOKEN = [
  [/organizationContext\.org\b/g, "currentTenant"],
  [/\borganizationContext\b/g, "currentTenant"],
  [/#organizationcontext-/g, "#currenttenant-"],
  [/\bORG_CONTEXT_ACCESSOR\b/g, "CURRENT_TENANT_ACCESSOR"],
  [/\bORG_CONTEXT_ORG\b/g, "CURRENT_TENANT_MEMBER"],
  [/\bORG_CONTEXT_/g, "CURRENT_TENANT_"],
  [/\bPRINCIPAL_OPERATING_ORG\b/g, "PRINCIPAL_OPERATING_TENANT"],
  [/loom\.([a-z-]*)(?:org-less|orgless|tenant-less)-/g, "loom.$1tenantless-"],
  [/x-org-context/g, "x-tenant-context"],
  [/\bx-org\b/g, "x-tenant"],
  [/([?&])org=/g, "$1tenant="],
  [/X-Org-Context/g, "X-Tenant-Context"],
  [/loom\.org-context-/g, "loom.tenant-context-"],
  [/loom\.current-tenant-/g, "loom.tenant-context-"],
  [/loom\.with-org-/g, "loom.with-tenant-"],
  [/loom\.([a-z-]*)-org\b/g, "loom.$1-tenant"],
  [/org-context-header-census/g, "tenant-context-header-census"],
  [/org-context-gate/g, "current-tenant-gate"],
  [/util\/org-context\b/g, "util/current-tenant"],
  [/validation\/org-context\b/g, "validation/current-tenant"],
  [/with-org-checks/g, "with-tenant-checks"],
  [/\bwith-org\b/g, "with-tenant"],
  [/\bwithOrg\b/g, "withTenant"],
  [/\bWithOrg/g, "WithTenant"],
  [/operatingOrg/g, "operatingTenant"],
  [/OperatingOrg/g, "OperatingTenant"],
  [/operating_org/g, "operating_tenant"],
  [/\borg-override\b/g, "tenant-override"],
  [/org_context/g, "tenant_context"],
  [/orgContext/g, "tenantContext"],
  [/OrgContext/g, "TenantContext"],
  [/\bisOrgContextRead\b/g, "isCurrentTenantRead"],
  [/\bidColumnVsOperatingOrg\b/g, "idColumnVsOperatingTenant"],
  [/\bin \{ org:/g, "in { tenant:"],
  [/\bin \{ org \}/g, "in { tenant }"],
];

// ---- PROSE rules: the English word, docs / .ddd comments+strings / catalog -------
const PROSE = [
  [/\bcross-orgs?\b/g, "cross-tenant"],
  [/\bCross-org\b/g, "Cross-tenant"],
  [/\borg-less\b/g, "tenant-less"],
  [/\bOrg-less\b/g, "Tenant-less"],
  [/(?<![-\w.])orgless\b/g, "tenant-less"],
  [/\borg-(scoped|owned|wide|level|local|specific|admin)\b/g, "tenant-$1"],
  [/\borgs\b/g, "tenants"],
  [/\borg\b/g, "tenant"],
  [/\bOrgs\b/g, "Tenants"],
  [/\bAn org\b/g, "A tenant"],
  [/\ban org\b/g, "a tenant"],
  [/\b([Aa])n ([`'"*_[]*)tenant/g, "$1 $2tenant"],
  [/-an-tenant\b/g, "-a-tenant"],
  [/\bthe organization\b/g, "the tenant"],
  [/\borganizations\b(?!\.)/g, "tenants"],
];
// Words PROSE must not reach into (author-chosen names kept verbatim, and the
// `.org` of a web address or the `org.` of a Java package name).
const PROTECT = [
  /https?:\/\/[^\s)\]'"`]+/g,
  /\b(?:apache|fontsource|gradle|nodejs|npmjs|nuget|opensource|rfc-editor)\.org\b/g,
  /\borg\.(?:apache|flywaydb|jmolecules|jobrunr|objectweb|springframework)\b/g,
  /`?\borgs?(?:Link|Admin|Read|Write|Manage)\w*`?/g,
  /\bapi\.organizations\b/g,
  /\bdeployable orgs\b/g,
];

// Assertion and test-name lines of test files pin the catalog's English wording.
const ASSERT_LINE =
  /\b(toMatch|toContain|toThrow|toBe|toEqual|toHaveLength|it|test|describe)\(|\bmessage\b|\bwhy:/;
const isModel = (rel) => rel.endsWith(".ddd") || rel.endsWith(".ddd.txt");
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/;
const PROSE_FILE = (rel) =>
  rel.endsWith(".md") ||
  isModel(rel) ||
  /^src\/diagnostics\//.test(rel) ||
  /^src\/language\/ddd\.langium$/.test(rel) ||
  /\.corpus\.json$/.test(rel);

function applyRules(text, rules) {
  let out = text;
  for (const [re, to] of rules) out = out.replace(re, to);
  return out;
}

function prose(line, rel) {
  if (rel.endsWith(".corpus.json")) {
    // Only free text: route pins, client calls and ids derive from the author's names.
    return line.replace(/"(?:[^"\\]|\\.)*"/g, (seg) =>
      !seg.includes(" ") || /route:|\/api\/|\bapi\.|[A-Za-z]\w*\(/.test(seg)
        ? seg
        : proseSegment(seg),
    );
  }
  if (isModel(rel)) {
    // Only comments and string literals carry prose in a model; identifiers are the author's.
    // A string with no space is a path, name or label the author chose: left alone.
    return line.replace(/(\/\/.*$|"(?:[^"\\]|\\.)*")/g, (seg) =>
      seg.startsWith('"') && !seg.includes(" ") ? seg : proseSegment(seg),
    );
  }
  return proseSegment(line);
}
// A quoted string or regex literal of an assertion line that reads as English (it has a
// space and is no import, SQL or package path) is prose; identifiers around it are not.
function assertProse(line) {
  const lit =
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|(?<![\w)\]])\/(?:[^/\\\n]|\\.)+\/[gimsuy]*/g;
  return line.replace(lit, (seg) =>
    seg.includes(" ") && !/import |FROM |\borgs?\\?\.[a-z]|\bapi\.|_/.test(seg)
      ? proseSegment(seg)
      : seg,
  );
}
// English in the compiler's own string literals (OpenAPI descriptions, emitted comments,
// stdlib docs).  Only an org that follows a determiner or adjective is the word; a bare `org`
// is an identifier of emitted code (a parameter, a variable) and stays.
const EN_ORG =
  /\b(the|an?|this|that|other|home|operating|requested|its|own|any|another|each|every|no|top|which|whose|foreign|same|named|target|their|one|per|caller's|sender's|row's) (org)(s?)\b(?!\.[a-z])/g;
function srcProse(line) {
  const lit = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  return line.replace(lit, (seg) =>
    seg.includes(" ") && !/import /.test(seg)
      ? seg
          .replace(/\borg-less\b/g, "tenant-less")
          .replace(EN_ORG, (_m, d, _o, pl) => `${d} tenant${pl}`)
          .replace(/\b([Aa])n ([`'"*_[]*)tenant/g, "$1 $2tenant")
      : seg,
  );
}
function proseSegment(seg) {
  const stash = [];
  let s = seg;
  for (const re of PROTECT)
    s = s.replace(re, (m) => {
      stash.push(m);
      return `\uE000${stash.length - 1}\uE000`;
    });
  s = applyRules(s, PROSE);
  return s.replace(/\uE000(\d+)\uE000/g, (_, i) => stash[+i]);
}

// "an" at the end of a line whose next line starts with the renamed word.
const WRAPPED_ARTICLE = /(\b[Aa])n(\n[ \t]*(?:\/\/|\*)?[ \t]*)tenant\b/g;

function rewrite(text, rel) {
  const lines = text.split("\n");
  const proseOk = PROSE_FILE(rel);
  return lines
    .map((line) => {
      if (line.includes(KEEP)) return line;
      let l = applyRules(line, TOKEN);
      if (FILE_RULES[rel]) l = applyRules(l, FILE_RULES[rel]);
      if (proseOk) l = prose(l, rel);
      else if (/\.(ts|mts|mjs|tsx)$/.test(rel) && COMMENT_LINE.test(l)) l = proseSegment(l);
      else if (/^test\/.*\.(ts|mts)$/.test(rel) && ASSERT_LINE.test(l)) l = assertProse(l);
      else if (/^(src|web\/src)\/.*\.(ts|mts)$/.test(rel)) l = srcProse(l);
      return l;
    })
    .join("\n")
    .replace(WRAPPED_ARTICLE, "$1$2tenant");
}

const files = execFileSync(
  "git",
  [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
    "--",
    ...SCOPE.filter((p) => existsSync(join(root, p))),
  ],
  {
    cwd: root,
    maxBuffer: 1 << 28,
  },
)
  .toString()
  .split("\0")
  .filter(Boolean);

// Fields a macro writes (`org`, now `tenant`), as read by the fixtures, their wire goldens and
// the macro tests: the membership's derived field, the share's grantee, the founding event.
const FILE_RULES = {
  "src/generator/react/org-switch.ts": [
    [/\bm\.org\b/g, "m.tenant"],
    [/Your orgs/g, "Your tenants"],
  ],
  "src/ir/plan/org-switch.ts": [
    [/\["org", "name", "role"\]/, '["tenant", "name", "role"]'],
    [/rows with `org`/, "rows with `tenant`"],
  ],
  "src/generator/_walker/i18n-chrome.ts": [[/Your orgs/g, "Your tenants"]],
  "src/macros/stdlib/tenantMembership/tenantMembership.ts": [
    [/field\("org"/g, 'field("tenant"'],
    [/field: "org"/g, 'field: "tenant"'],
    [/\{ org, name, role \}/g, "{ tenant, name, role }"],
  ],
  "test/behavioral/org-switch-ui.mjs": [[/Your orgs/g, "Your tenants"]],
  "test/fixtures/corpus/tenant-membership.ddd": [[/\b(m|mine\.first\(\))\.org\b/g, "$1.tenant"]],
  "test/fixtures/corpus/registry-founded.ddd": [[/\be\.org\b/g, "e.tenant"]],
  "test/fixtures/corpus/tenant-links-sharing.ddd": [
    [/granteeKind: "Org", org:/g, 'granteeKind: "Org", tenant:'],
  ],
  "test/behavioral/wire-golden/tenant-membership.json": [
    [/"org":/g, '"tenant":'],
    [/"field": "org"/g, '"field": "tenant"'],
  ],
  "test/behavioral/wire-golden/effective-permissions.json": [[/"org":/g, '"tenant":']],
  "test/behavioral/wire-golden/tenant-links-sharing.json": [[/"org":/g, '"tenant":']],
  "test/macro/registry-founding.test.ts": [[/(OrgFounded \{(?:\\n)? *)org: /g, "$1tenant: "]],
};
const RENAMES = [
  [/org-context-header-census/, "tenant-context-header-census"],
  [/org-context-gate/, "current-tenant-gate"],
  [/with-org-checks/, "with-tenant-checks"],
  [/^src\/ir\/util\/org-context\.ts$/, "src/ir/util/current-tenant.ts"],
  [
    /^test\/language\/validation\/org-context\.test\.ts$/,
    "test/language/validation/current-tenant.test.ts",
  ],
];

let changed = 0;
for (const rel of files) {
  if (SKIP.some((re) => re.test(rel)) || !TEXT.has(extname(rel))) continue;
  const abs = join(root, rel);
  if (!existsSync(abs)) continue;
  const before = readFileSync(abs, "utf8");
  const after = rewrite(before, rel);
  let target = rel;
  for (const [re, to] of RENAMES) if (re.test(target)) target = target.replace(re, to);
  if (after === before && target === rel) continue;
  changed++;
  if (check) {
    console.log(`would change ${rel}${target !== rel ? ` -> ${target}` : ""}`);
    continue;
  }
  if (target !== rel) {
    mkdirSync(dirname(join(root, target)), { recursive: true });
    renameSync(abs, join(root, target));
  }
  if (after !== before) writeFileSync(join(root, target), after);
}
// A renamed code can move a firing fixture: the census keeps FIRING_FIXTURES sorted by its key.
function sortFiringFixtures() {
  const rel = "test/system/diagnostic-firing-census.test.ts";
  const abs = join(root, rel);
  if (!existsSync(abs)) return;
  const lines = readFileSync(abs, "utf8").split("\n");
  const start = lines.findIndex((l) =>
    l.startsWith("const FIRING_FIXTURES: Record<string, string> = {"),
  );
  if (start < 0) return;
  const end = lines.findIndex((l, i) => i > start && l === "};");
  const body = lines.slice(start + 1, end);
  const keyRe = /^ {2}"(loom\.[^"]+)":/;
  const starts = [];
  let prevEnd = 0;
  body.forEach((l, i) => {
    const m = keyRe.exec(l);
    if (!m) return;
    let b = i;
    while (b > prevEnd && body[b - 1].startsWith("  //")) b--;
    starts.push({ b, key: m[1] });
    prevEnd = i + 1;
  });
  if (!starts.length) return;
  const chunks = starts.map((x, n) => ({
    key: x.key,
    lines: body.slice(x.b, n + 1 < starts.length ? starts[n + 1].b : body.length),
  }));
  const sorted = [...chunks].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const next = [...body.slice(0, starts[0].b), ...sorted.flatMap((c) => c.lines)];
  if (next.join("\n") === body.join("\n")) return;
  changed++;
  if (check) return console.log(`would re-sort ${rel}`);
  lines.splice(start + 1, end - start - 1, ...next);
  writeFileSync(abs, lines.join("\n"));
}
sortFiringFixtures();
console.log(`${check ? "would change" : "changed"} ${changed} file(s)`);
if (check && changed) process.exit(1);
