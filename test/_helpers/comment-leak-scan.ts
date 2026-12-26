// Compiler-facing text in the comments of a generated project.
//
// A comment in a generated project is read by the people who run that project:
// it says what this app does and why.  A ticket or rule id, a path into the
// compiler's own tree, the browser playground or another backend means nothing
// to them.  `leaksInTree` returns the comment lines that carry one.
//
// Only the folders of the reference pair are read — a Hono backend and a React
// app on the `shadcn` pack — with the files the whole stack shares (`e2e/`,
// `monitoring/`, the root).  The other targets are frozen.
//
// A comment the model itself carries over (a `test e2e` body's own comments) is
// the user's: a line whose text appears in the `.ddd` source is skipped.

/** What a comment may not name.  `why` is the failure message's wording. */
const RULES: readonly { readonly pattern: RegExp; readonly why: string }[] = [
  { pattern: /\bM-T\d/, why: "a mission id" },
  { pattern: /\bRS-\d/, why: "a conformance-rule id" },
  { pattern: /(^|[\s(])#\d{4}\b/, why: "an issue number" },
  { pattern: /\bplayground\b/i, why: "the browser playground" },
  { pattern: /\b(four|five|every|other|cross)[ -]backends?\b/i, why: "the other backends" },
  { pattern: /\bthe (generator|walker|DSL)\b/, why: "the compiler" },
];

/** A path or a document name: `src/ir/util/x.ts`, `docs/channels.md`, `audit.md`. */
const FILE_REFERENCE = /(?:[\w.@-]+\/)+[\w.-]+\.(?:ts|tsx|mjs|hbs|md)\b|\b[\w-]+\.md\b/g;

const COMMENT = /^\s*(?:\/\/|\/\*|\*|#|--|<!--|\{\/\*)|\s\/\/\s|\s\/\*/;
const SCANNED = /(?:\.(?:ts|tsx|mjs|js|css|html|sql|ya?ml)|Dockerfile)$/;

/** The folders of the tree that hold a reference target's project. */
export interface ReferenceFolders {
  /** Hono backends. */
  readonly backends: readonly string[];
  /** React apps on the `shadcn` pack, the React pack that writes `globals.css`. */
  readonly apps: readonly string[];
}

export function referenceFolders(files: ReadonlyMap<string, string>): ReferenceFolders {
  const backends: string[] = [];
  const apps: string[] = [];
  for (const path of files.keys()) {
    const backend = /^([^/]+)\/host\/index\.ts$/.exec(path);
    if (backend) backends.push(backend[1]!);
    const app = /^([^/]+)\/src\/globals\.css$/.exec(path);
    if (app && files.has(`${app[1]}/src/main.tsx`)) apps.push(app[1]!);
  }
  return { backends, apps };
}

export interface CommentLeak {
  readonly line: string;
  readonly why: string;
  readonly path: string;
}

/** The comment lines of the reference projects in one generated tree that name
 *  something outside it, one entry per distinct line. */
export function leaksInTree(files: ReadonlyMap<string, string>, dddSource: string): CommentLeak[] {
  const { backends, apps } = referenceFolders(files);
  const folders = new Set(["", "e2e", "monitoring", ...backends, ...apps]);
  const names = new Set([...files.keys()].map((p) => p.slice(p.lastIndexOf("/") + 1)));
  const out = new Map<string, CommentLeak>();
  for (const [path, content] of files) {
    const folder = path.includes("/") ? path.slice(0, path.indexOf("/")) : "";
    if (!folders.has(folder) || !SCANNED.test(path)) continue;
    for (const raw of content.split("\n")) {
      if (!COMMENT.test(raw)) continue;
      const line = raw.trim();
      if (out.has(line)) continue;
      const why = leakIn(line, names);
      if (why && !dddSource.includes(line.replace(/^\W+/, ""))) out.set(line, { line, why, path });
    }
  }
  return [...out.values()];
}

/** Why one comment line leaks, or `undefined`. `names` is the tree's file names. */
export function leakIn(line: string, names: ReadonlySet<string>): string | undefined {
  const rule = RULES.find((r) => r.pattern.test(line));
  if (rule) return rule.why;
  for (const m of line.replace(/\bhttps?:\/\/\S+/g, "").matchAll(FILE_REFERENCE)) {
    if (!names.has(m[0].slice(m[0].lastIndexOf("/") + 1)))
      return `a file this project does not have (${m[0]})`;
  }
  return undefined;
}

/** One leak as a failure-message line. */
export function leakReport(l: CommentLeak, label: string): string {
  return `  ${l.path} names ${l.why}  (${label})\n      ${l.line.slice(0, 160)}`;
}

export const COMMENT_LEAK_MESSAGE =
  "a comment in a generated project names something its reader does not have.  Say what\n" +
  "this app does and why, in a sentence or two; the history and the compiler's own\n" +
  "reasons belong in the emitter's comments (test/_helpers/comment-leak-scan.ts)";
