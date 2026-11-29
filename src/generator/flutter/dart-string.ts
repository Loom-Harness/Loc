// The Dart string-literal funnel: every text the Flutter generator splices into
// a single-quoted Dart string goes through here.  Dart interpolates `$name` and
// `${…}` inside a plain string, so an unescaped `$` is a compile error or, worse,
// a silent read of a variable in scope; an unescaped quote, backslash or line
// break ends or corrupts the literal.  `test/generator/flutter/dart-string-
// funnel.test.ts` refuses a hand-written copy of this escaping anywhere else
// under `src/generator/flutter/`.

/** The BODY of a Dart single-quoted string literal (no surrounding quotes).
 *  Escapes the backslash first (so the escapes added after it stay single),
 *  then the quote, `$`, and the three control characters a literal cannot
 *  hold raw. */
export function dartStringBody(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\$/g, "\\$")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

/** A Dart single-quoted string literal carrying `value` verbatim. */
export function dartStringLit(value: string): string {
  return `'${dartStringBody(value)}'`;
}
