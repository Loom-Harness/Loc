// What a rename would break: the errors of the edited project that the project
// did not have before, matched by message with the new name read as the old.

import { EmptyFileSystem, URI } from "langium";
import { ResponseError } from "vscode-languageserver";

export interface SourceFile {
  uri: string;
  text: string;
}

export interface Problem {
  message: string;
  /** 1-based line of the edited source, when the error has a place. */
  line?: number;
  uri?: string;
}

/** JSON-RPC `RequestFailed`: the request was well-formed and cannot be done. */
const REQUEST_FAILED = -32803;

export class RenameRefused extends ResponseError<void> {
  constructor(
    oldName: string,
    newName: string,
    readonly problems: readonly Problem[],
  ) {
    super(
      REQUEST_FAILED,
      `renaming '${oldName}' to '${newName}' would leave the model invalid or change what it means — a site naming it ` +
        `cannot be rewritten, or the new name is taken:\n${problems.map(describe).join("\n")}`,
    );
    // `ResponseError` sets its own prototype, which would hide this class from
    // `instanceof`.
    Object.setPrototypeOf(this, RenameRefused.prototype);
  }
}

function describe(p: Problem): string {
  const where = p.line ? `${p.uri?.split("/").pop()}:${p.line}: ` : "";
  return `  ${where}${p.message}`;
}

/** The members of `after` that `before` does not have, with `newName` read as
 *  `oldName` when matching. */
export function introduced(
  before: readonly Problem[],
  after: readonly Problem[],
  oldName: string,
  newName: string,
): Problem[] {
  const spelled = (s: string): string => s.split(newName).join(oldName);
  const left = new Map<string, number>();
  for (const p of before) left.set(spelled(p.message), (left.get(spelled(p.message)) ?? 0) + 1);
  return after.filter((p) => {
    const key = spelled(p.message);
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    return n <= 0;
  });
}

async function errorsOf(files: readonly SourceFile[]): Promise<Problem[]> {
  // Loaded on demand: `ddd-module` wires the rename provider that calls this.
  const { createDddServices } = await import("../ddd-module.js");
  const { shared } = createDddServices(EmptyFileSystem);
  const docs = files.map((f) => {
    const doc = shared.workspace.LangiumDocumentFactory.fromString(f.text, URI.parse(f.uri));
    shared.workspace.LangiumDocuments.addDocument(doc);
    return doc;
  });
  await shared.workspace.DocumentBuilder.build(docs, { validation: true });
  return docs.flatMap((d) =>
    (d.diagnostics ?? [])
      .filter((x) => x.severity === 1)
      .map((x) => ({
        message: typeof x.message === "string" ? x.message : x.message.value,
        line: x.range.start.line + 1,
        uri: d.uri.toString(),
      })),
  );
}

/** The errors the edit introduces, as the language validators see it. */
export async function newErrors(
  before: readonly SourceFile[],
  after: readonly SourceFile[],
  oldName: string,
  newName: string,
): Promise<Problem[]> {
  // `before` is built last: a build installs its project's plurals process-wide,
  // and the editor's own project is the unedited one.
  const broken = await errorsOf(after);
  return introduced(await errorsOf(before), broken, oldName, newName);
}
