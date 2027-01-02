// `matches(q, title, note)`: every word of `q` starts a word in one of the
// fields, upper and lower case being equal.
//
// What a word is is decided here, once, and not left to Postgres's text-search
// parser: that one reads `INV-4711` as `inv` and `-4711`, and cuts e-mail and
// web addresses its own way.  The rule: lower case, then runs of whatever is
// not a separator; a word counts by its first `WORD_LENGTH` characters.
//
// Two engines apply it: Postgres to the stored text (`wordVectorSql`, also the
// expression of the `search(…)` index, so both must spell it alike), and the
// generated app to the query and to rows it holds in memory (the kit's
// `kernel/words.ts`, held to this file by `test/kit/node-words.test.ts`).  The
// separators are therefore code points, not a character class: `[[:alnum:]]`
// follows the database's locale.

/** The free function of the surface. */
export const MATCHES_FN = "matches";

/** The method of an `index:` entry that serves it: `Task.search(title)`. */
export const SEARCH_INDEX = "search";

/** The characters of a word that count.  A text-search lexeme holds 2046 bytes
 *  at most, and a longer one fails the write of an indexed row. */
export const WORD_LENGTH = 255;

/** The characters of the fields together that are searched.  A text-search
 *  vector holds 1 MB at most, and a larger one fails the write. */
export const SEARCHED_LENGTH = 250_000;

/** The code points between words: white space, punctuation and symbols.  The
 *  text is part of every recorded `search(…)` index, so a change rebuilds them. */
export const WORD_SEPARATORS: readonly (readonly [number, number])[] = [
  [0x01, 0x2f],
  [0x3a, 0x40],
  [0x5b, 0x60],
  [0x7b, 0xa9],
  [0xab, 0xb1],
  [0xb4, 0xb4],
  [0xb6, 0xb8],
  [0xbb, 0xbb],
  [0xbf, 0xbf],
  [0xd7, 0xd7],
  [0xf7, 0xf7],
  [0x2000, 0x206f],
  [0x20a0, 0x20cf],
  [0x2190, 0x245f],
  [0x2500, 0x2775],
  [0x2794, 0x2bff],
  [0x3000, 0x3003],
  [0x3008, 0x3020],
  [0x30fb, 0x30fb],
  [0xfe30, 0xfe6f],
  [0xff01, 0xff0f],
  [0xff1a, 0xff20],
  [0xff3b, 0xff40],
  [0xff5b, 0xff65],
  [0x1f000, 0x1f0ff],
  [0x1f300, 0x1faff],
];

const pgChar = (c: number): string =>
  c > 0xffff ? `\\U${c.toString(16).padStart(8, "0")}` : `\\u${c.toString(16).padStart(4, "0")}`;

/** The separators as the inside of a Postgres bracket expression. */
export const PG_SEPARATORS = WORD_SEPARATORS.map(([from, to]) =>
  from === to ? pgChar(from) : `${pgChar(from)}-${pgChar(to)}`,
).join("");

/** The words of the text columns `columns` (SQL, already quoted) as a
 *  `tsvector`.  Every function in it is immutable, so an index can hold it. */
export function wordVectorSql(columns: readonly string[]): string {
  const text = columns.map((c) => `coalesce(${c}, '')`).join(" || ' ' || ");
  const long = `([^${PG_SEPARATORS}]{${WORD_LENGTH}})[^${PG_SEPARATORS}]+`;
  return (
    `array_to_tsvector(array_remove(regexp_split_to_array(` +
    `regexp_replace(lower(left(${text}, ${SEARCHED_LENGTH})), '${long}', '\\1', 'g'), ` +
    `'[${PG_SEPARATORS}]+'), ''))`
  );
}
