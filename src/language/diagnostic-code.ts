import type { Diagnostic } from "vscode-languageserver-types";

/** The `loom.*` code of a phase ①–④ diagnostic.  Langium marks what its own phases
 *  report (lexing, parsing, linking) in `data` alone. */
export function diagnosticCode(d: Diagnostic): string {
  if (typeof d.code === "string" && d.code.startsWith("loom.")) return d.code;
  switch ((d.data as { code?: string } | undefined)?.code) {
    case "lexing-error":
      return "loom.lex-error";
    case "parsing-error":
      return "loom.parse-error";
    case "linking-error":
      return "loom.linking-error";
    default:
      return typeof d.code === "string" ? d.code : "loom.unknown";
  }
}
