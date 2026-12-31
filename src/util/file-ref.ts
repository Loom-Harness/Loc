// The `FileRef` wire record a `File` value travels as (docs/language-reference
// 04-type-system.md, `File`): what a frontend or `test e2e` body reads off one.

/** The record as a TypeScript type: with the uploaded file's own `name` as the
 *  live targets carry it (a file uploaded without one has none), and as the
 *  frozen ones do. */
export const FILE_REF_TS =
  "{ url: string; key: string; contentType: string; size: number; name?: string | undefined }";
export const FROZEN_FILE_REF_TS = "{ url: string; key: string; contentType: string; size: number }";

/** The record's zod schema, the same two ways. */
const FILE_REF_ZOD_MEMBERS =
  "url: z.string(), key: z.string(), contentType: z.string(), size: z.number().int()";
export const FILE_REF_ZOD = `z.object({ ${FILE_REF_ZOD_MEMBERS}, name: z.string().optional() })`;
/** The live record as a client sends it: `isFileKey` names the check of a key's shape. */
export const requestFileRefZod = (isFileKey: string): string =>
  FILE_REF_ZOD.replace("key: z.string()", `key: z.string().refine(${isFileKey})`);
export const FROZEN_FILE_REF_ZOD = `z.object({ ${FILE_REF_ZOD_MEMBERS} })`;

/** `source` with every spelling of the frozen record replaced by the live one:
 *  the frontends share the emitters that write them, and only a live one knows
 *  the name. */
export function withFileNames(source: string): string {
  return source
    .replaceAll(FROZEN_FILE_REF_ZOD, FILE_REF_ZOD)
    .replaceAll(FROZEN_FILE_REF_TS, FILE_REF_TS)
    .replace(
      "export type FileRef = {\n  url: string;\n  key: string;\n  contentType: string;\n  size: number;\n};",
      `export type FileRef = ${FILE_REF_TS};`,
    );
}

/** Each `FileRef` member and its JSON scalar. */
export const FILE_REF_MEMBERS: ReadonlyMap<string, "string" | "int"> = new Map([
  ["url", "string"],
  ["key", "string"],
  ["contentType", "string"],
  ["size", "int"],
]);
