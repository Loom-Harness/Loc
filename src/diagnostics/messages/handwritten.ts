// The `handwritten` family of the diagnostic-message catalog: what a hand-written
// `extern` implementation of a node project may not do, and where `extern` may stand
// in the model (`docs/extern.md`).
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

/** The code first-segments this family owns. */
export const segments = ["handwritten", "extern"] as const;

export interface Taken {
  /** The name taken, `*` when the file takes the module whole. */
  readonly name: string;
  readonly from: string;
}
export interface Import extends Taken {
  /** The generated functions to call, each in backticks; empty when there are none. */
  readonly calls: string;
}
const imports = (p: Taken): string =>
  p.name === "*" ? `imports all of '${p.from}'` : `imports '${p.name}' from '${p.from}'`;
const listed = (before: string, calls: string): string => (calls === "" ? "" : before + calls);

export const messages = {
  // ----------------------------------------------------------------------
  // src/generator/typescript/hand-written.ts
  // ----------------------------------------------------------------------
  "loom.handwritten-import-refused#work": (p: Import) =>
    `${imports(p)}: it opens a \`work\`, or takes the whole one back, past the gates. Pass \`ctx.work\` to the generated functions as it is${listed(": ", p.calls)}.`,
  "loom.handwritten-import-refused#database": (p: Taken) =>
    `${imports(p)}: a query of its own runs past the row rules and the tenant. Read through \`ctx.repositories\`; for a query they don't have, declare a \`find\` in the model.`,
  "loom.handwritten-import-refused#store": (p: Import) =>
    `${imports(p)}: a store the file opens itself is not the handler's. Use \`ctx.repositories\`${p.calls === "" ? "" : `; as a type, ${p.calls} from \`./repository-ports\``}.`,
  "loom.handwritten-import-refused#caller": (p: Taken) =>
    `${imports(p)}: it says who the body runs for. \`ctx.work\` already carries the caller; to act for another tenant or principal, write a \`with\` block in a handler of the model.`,
  "loom.handwritten-import-refused#act": (p: Import) =>
    `${imports(p)}: only the generated code acts on a stored row. Call the aggregate's own functions${listed(": ", p.calls)}.`,
  "loom.handwritten-import-refused#answer": (p: Taken) =>
    `${imports(p)}: it marks a value as serialized, so nothing would mask it. Return the value itself; the generated route serializes and masks it.`,
  "loom.handwritten-import-refused#settled": (p: Taken) =>
    `${imports(p)}: its writes survive a rollback. Raise an event with \`ctx.emit(…)\`, or send a command from the model.`,
  "loom.handwritten-import-refused#class": (p: Import) =>
    `${imports(p)}, the class of an aggregate: its operations called on it run no gate. Call the generated functions instead${listed(": ", p.calls)}. As a type, take \`ReadOnly…\` from the aggregate's \`.gates\` module; to test a value, \`is…(value)\`.`,
  "loom.handwritten-import-refused#response": (p: { readonly from: unknown }) =>
    `imports '${p.from}': an answer written through it is not serialized or masked. Return the value; the generated route answers it. For a type alone, \`import type\` is allowed.`,
  "loom.handwritten-cast-refused": (p: { readonly type: string; readonly calls: string }) =>
    `casts a row to \`${p.type}\`: only a generated function makes one, after its gate. Save what the function returns${listed(": ", p.calls)}.`,

  // ----------------------------------------------------------------------
  // src/language/validators — `extern` in the model
  // ----------------------------------------------------------------------
  "loom.extern-handler-has-body": (p: { kind: unknown; name: unknown }) =>
    `extern ${p.kind} '${p.name}': it has no body — the implementation is a scaffold-once, user-owned file the generated wrapper calls after the header's 'requires' gates pass. Move this statement into that file (a gate into the header: 'extern requires <expr>;'), or drop 'extern' to write the handler in Loom.`,
  "loom.extern-on-private-operation": (p: { name: unknown; opName: unknown }) =>
    `aggregate '${p.name}' operation '${p.opName}': 'extern' isn't valid on a private operation. ` +
    `Private operations are callable only from inside the aggregate, so there's nowhere for an external handler to plug in. Make the operation public, or drop 'extern'.`,
  "loom.extern-body-not-precondition": (p: { name: unknown; opName: unknown; kind: unknown }) =>
    `aggregate '${p.name}' operation '${p.opName}': an 'extern' body may only contain 'precondition' statements (found '${p.kind}'). ` +
    `The user-supplied handler owns mutation, emit, and any other logic — leave the .ddd body to the checks that run before it, and write a 'requires' gate in the header.`,
  "loom.extern-component-has-body": (p: { name: unknown; externPath: unknown }) =>
    `Extern component '${p.name}' must not declare a 'body:' — its rendering is owned by the hand-written module at '${p.externPath}'. Remove the body, or drop 'extern from' to make it a normal component.`,
  "loom.extern-function-shadows-stdlib": (p: { name: unknown }) =>
    `extern function '${p.name}' shadows a walker-stdlib primitive.  Pick a different name.`,
};
