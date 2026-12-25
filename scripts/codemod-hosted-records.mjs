#!/usr/bin/env node
// Writes the response records of every hosted context that declares none
// (`loom.hosted-context-without-records`), in one of the two forms the
// diagnostic names:
//
//   - by default `has handlers` on the context, which is the diagnostic's own
//     quick fix (`src/language/fix-hints.ts`); a context that already uses a
//     name the scaffold would take gets the records instead;
//   - with `--records`, the records by hand at the end of the context: every
//     missing `response` record, and the `create` request record of each
//     aggregate a client can create.  Generated output stays what it was.
//
// Usage:  npm run build && node scripts/codemod-hosted-records.mjs [--dry-run] [--records] <file>…
//
// Files handled: `.ddd` and `.ddd.txt` (the whole file), `.ts` / `.mts` / `.mjs`
// (every template literal without `${…}`), and `.md` (every fenced block).

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CODE = "loom.hosted-context-without-records";
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "out");
const load = (file) => import(pathToFileURL(path.join(OUT, file)).href);
const { applyPatches, validate } = await load("api/index.js");
const { contractRecords } = await load("macros/stdlib/scaffold/_contracts-shared.js");
const { printStructural } = await load("language/print/index.js");
const { createDddServices } = await load("language/ddd-module.js");
const { EmptyFileSystem, URI, AstUtils } = await import("langium");

const { shared } = createDddServices(EmptyFileSystem);
let documents = 0;

/** The linked model of `source`. */
async function parse(source) {
  const uri = URI.parse(`memory:///hosted-records-${documents++}.ddd`);
  const doc = shared.workspace.LangiumDocumentFactory.fromString(source, uri);
  await shared.workspace.DocumentBuilder.build([doc], { validation: false });
  return doc.parseResult.value;
}

/** `source` with the missing records of context `name` written at its end. */
async function writeRecords(source, name) {
  const model = await parse(source);
  const ctx = AstUtils.streamAllContents(model).find(
    (n) => n.$type === "BoundedContext" && n.name === name,
  );
  const declared = new Set(ctx.members.map((m) => m.name));
  const wanted = contractRecords(ctx).filter(
    (r) => !declared.has(r.name) && (r.kind === "response" || /^Create/.test(r.name)),
  );
  const text = ctx.$cstNode.text;
  const close = ctx.$cstNode.offset + text.length - 1;
  const lineStart = source.lastIndexOf("\n", close - 1) + 1;
  const lead = source.slice(lineStart, close);
  // A principal's id field (`createdBy` of `is attributed`) is written as the
  // type the `user` block declares for `id`.
  const user = AstUtils.streamAllContents(model).find((n) => n.$type === "UserBlock");
  const userId = user?.fields.find((f) => f.name === "id")?.type.$cstNode?.text ?? "string";
  const printed = wanted.map((r) =>
    printStructural(r)
      .replace(/\s*\n\s*/g, " ")
      .replace(/: User id\b/g, (m) => (/\baggregate\s+User\b/.test(source) ? m : `: ${userId}`)),
  );
  if (lead.trim() !== "" || !text.includes("\n")) {
    return `${source.slice(0, close).trimEnd()} ${printed.join(" ")} ${source.slice(close)}`;
  }
  const lines = printed.map((p) => `${lead}  ${p}\n`).join("");
  return source.slice(0, lineStart) + lines + source.slice(lineStart);
}

/** `source` with every hosted context's records written. */
export async function rewrite(source, records) {
  if (!/\bcontexts\s*:/.test(source)) return source;
  for (;;) {
    const flagged = (await validate(source)).diagnostics.find((d) => d.code === CODE);
    if (!flagged) return source;
    if (records) {
      source = await writeRecords(source, /hosts context '(\w+)'/.exec(flagged.message)[1]);
      continue;
    }
    const name = /hosts context '(\w+)'/.exec(flagged.message)[1];
    const result = await applyPatches(source, [flagged.fixHint.patch]);
    if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("\n"));
    // The context writes a handler or record of its own under a scaffolded name.
    const clash = (await validate(result.text)).diagnostics.some(
      (d) => d.code === "loom.scaffold-name-taken",
    );
    source = clash ? await writeRecords(source, name) : result.text;
  }
}

const cook = (raw) => raw.replace(/\\([\\`$])/g, "$1");
const quote = (text) => text.replace(/[\\`]|\$(?=\{)/g, "\\$&");
const same = (text) => text;

async function rewriteAll(text, pattern, decode, encode, records) {
  let next = "";
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    const body = m[1];
    const start = m.index + m[0].indexOf(body, 1);
    if (/(?<!\\)\$\{/.test(body) || encode(decode(body)) !== body) continue;
    next += text.slice(at, start) + encode(await rewrite(decode(body), records));
    at = start + body.length;
  }
  return next + text.slice(at);
}

async function main(args) {
  const dryRun = args.includes("--dry-run");
  const records = args.includes("--records");
  for (const file of args.filter((a) => !a.startsWith("--"))) {
    const text = fs.readFileSync(file, "utf8");
    let next;
    if (/\.ddd(\.txt)?$/.test(file)) next = await rewrite(text, records);
    else if (file.endsWith(".md"))
      next = await rewriteAll(text, /```\w*\n([\s\S]*?)```/g, same, same, records);
    else next = await rewriteAll(text, /`((?:\\.|[^`\\])*)`/g, cook, quote, records);
    if (next === text) continue;
    console.log(`${dryRun ? "would write" : "wrote"}  ${file}`);
    if (!dryRun) fs.writeFileSync(file, next);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
