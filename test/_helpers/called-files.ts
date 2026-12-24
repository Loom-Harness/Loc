/** The generated files whose text a request reaches, joined.  The gates modules
 *  are left out: no body calls their functions, so a gate or a refusal found
 *  only there protects nothing. */
export const calledText = (files: ReadonlyMap<string, string>): string =>
  [...files].flatMap(([path, text]) => (path.endsWith(".gates.ts") ? [] : [text])).join("\n\n");
