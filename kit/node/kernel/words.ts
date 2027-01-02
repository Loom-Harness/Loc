// The words of a text, for `matches(q, title, …)`: lower case, then runs of whatever
// is not a separator, each counted by its first 255 characters.  The query is always
// cut here.  The rows are cut by the database in `wordVector`, and here where they
// are held in memory: the two have to cut alike.

const WORD_LENGTH = 255;
const SEARCHED_LENGTH = 250_000;

/** The code points between words, as the inside of a Postgres bracket expression. */
const SEPARATORS =
  "\\u0001-\\u002f\\u003a-\\u0040\\u005b-\\u0060\\u007b-\\u00a9\\u00ab-\\u00b1\\u00b4" +
  "\\u00b6-\\u00b8\\u00bb\\u00bf\\u00d7\\u00f7\\u2000-\\u206f\\u20a0-\\u20cf\\u2190-\\u245f" +
  "\\u2500-\\u2775\\u2794-\\u2bff\\u3000-\\u3003\\u3008-\\u3020\\u30fb\\ufe30-\\ufe6f" +
  "\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65" +
  "\\U0001f000-\\U0001f0ff\\U0001f300-\\U0001faff";

const BETWEEN_WORDS = new RegExp(
  `[\\0${SEPARATORS.replace(/\\U0*([0-9a-f]+)/g, "\\u{$1}")}]+`,
  "u",
);

/** Lower case as the database has it: one character for one character. */
const lower = (c: string): string => String.fromCodePoint(c.toLowerCase().codePointAt(0) ?? 0);

function wordsOf(text: string): string[] {
  const chars = Array.from(text.slice(0, 2 * SEARCHED_LENGTH)).slice(0, SEARCHED_LENGTH);
  return chars
    .map(lower)
    .join("")
    .split(BETWEEN_WORDS)
    .filter((word) => word !== "")
    .map((word) => (word.length > WORD_LENGTH ? Array.from(word).slice(0, WORD_LENGTH).join("") : word));
}

/** Whether every word of `asked` starts a word in one of `fields`.  Nothing asked
 *  matches everything. */
export function matchesWords(
  asked: string | null | undefined,
  ...fields: (string | null | undefined)[]
): boolean {
  const starts = wordsOf(asked ?? "");
  if (starts.length === 0) return true;
  const words = wordsOf(fields.map((field) => field ?? "").join(" "));
  return starts.every((start) => words.some((word) => word.startsWith(start)));
}

/** The words of `asked` as the text of a `tsquery`, or `""` where it has none.  A
 *  word holds no quote and no backslash: both are separators. */
export function wordQuery(asked: string | null | undefined): string {
  return [...new Set(wordsOf(asked ?? ""))].map((word) => `'${word}':*`).join(" & ");
}

const LONG_WORD = `([^${SEPARATORS}]{${WORD_LENGTH}})[^${SEPARATORS}]+`;

/** The words of stored text as a `tsvector`, around the text: `[before, after]`. */
export const WORD_VECTOR = [
  "array_to_tsvector(array_remove(regexp_split_to_array(regexp_replace(lower(left(",
  `, ${SEARCHED_LENGTH})), '${LONG_WORD}', '\\1', 'g'), '[${SEPARATORS}]+'), ''))`,
] as const;

/** `matches` over the columns `columns`, as a condition and the values it binds. */
export function wordCondition(
  asked: string | null | undefined,
  ...columns: string[]
): [condition: string, values: string[]] {
  const query = wordQuery(asked);
  if (query === "") return ["1 = 1", []];
  const text = columns.map((column) => `coalesce(${column}, '')`).join(" || ' ' || ");
  return [`${WORD_VECTOR[0]}${text}${WORD_VECTOR[1]} @@ ?::tsquery`, [query]];
}
