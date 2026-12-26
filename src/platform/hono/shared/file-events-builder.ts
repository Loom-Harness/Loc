// `host/files.events.ts`: the check of the files in an event a handler or a workflow
// raises itself (`bodyRaisedFilePaths`).  An event an aggregate raises is checked by
// that aggregate's save.

import { refType, tsImportSlot, tsNamed } from "../../../generator/_imports/ts.js";
import { memberNames } from "../../../generator/typescript/file-keys.js";
import { barrel, NODE_MODULES } from "../../../generator/typescript/layout.js";
import { T, TT } from "../../../generator/typescript/ts-symbols.js";
import { bodyRaisedFilePaths, type FilePath } from "../../../ir/plan/file-columns.js";
import type { EnrichedBoundedContextIR } from "../../../ir/types/loom-ir.js";
import { lines } from "../../../util/code-builder.js";

/** The module, or undefined when no body raises an event that holds a file.
 *  `served`: the deployable stores files.  One that does not has no file to have
 *  been uploaded or read, so an event that names one is refused. */
export function buildFileEvents(
  contexts: readonly EnrichedBoundedContextIR[],
  served: boolean,
): string | undefined {
  const paths = new Map<string, FilePath[]>();
  for (const ctx of contexts)
    for (const [event, own] of Object.entries(bodyRaisedFilePaths(ctx)))
      paths.set(event, [...(paths.get(event) ?? []), ...own]);
  if (paths.size === 0) return undefined;
  const sent = Object.fromEntries([...paths].map(([event, p]) => [event, memberNames(p)]));
  const doc = [
    "/** Refuse an event naming a file its caller neither uploaded nor may read, and",
    " *  write the file's address, type and size into it from the server's own record. */",
  ];
  const signature = (db: string): string =>
    `export async function admitEventFiles(event: ${refType(tsNamed(barrel("events"), "DomainEvent"))}, ${db}: ${TT.Db}): Promise<void> {`;
  return `${lines(
    "// Auto-generated.",
    tsImportSlot(NODE_MODULES.filesStore),
    tsImportSlot(NODE_MODULES.store, { inlineType: true }),
    tsImportSlot(barrel("events"), { inlineType: true }),
    tsImportSlot(NODE_MODULES.errors),
    "",
    "/** Where each event holds a file. */",
    `const sent: Readonly<Record<string, readonly (readonly string[])[]>> = ${JSON.stringify(sent)};`,
    "",
    ...(served
      ? [
          ...doc,
          signature("db"),
          `  await ${T.admitFiles}([], { _events: [event] }, async () => null, db, ${T.NoopDomainEventDispatcher}, sent);`,
          "}",
        ]
      : [
          "const holdsFile = (path: readonly string[], value: unknown): boolean => {",
          "  if (Array.isArray(value)) return value.some((item) => holdsFile(path, item));",
          '  if (typeof value !== "object" || value === null) return false;',
          "  const [head, ...tail] = path;",
          "  return head === undefined || holdsFile(tail, (value as Record<string, unknown>)[head]);",
          "};",
          "",
          "/** Refuse an event that names a file: this service stores none. */",
          signature("_db"),
          "  if ((sent[event.type] ?? []).some((path) => holdsFile(path, event)))",
          `    throw new ${T.DomainError}("a file must be one you uploaded, or one you may read");`,
          "}",
        ]),
  )}\n`;
}
