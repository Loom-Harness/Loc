// The unfinished-work vocabulary generated output must not carry, shared by the
// gates that scan it (`test/conformance/generated-output-sentinels.test.ts`,
// `test/system/pipeline-fuzz-deep.test.ts`).

/** Unfinished-work markers.  `\b…\b` so `UnsupportedOperationException` (one
 *  token, no trailing boundary after "Unsupported") is NOT matched — only a
 *  standalone `unsupported` comment is. */
const SENTINEL = /\b(?:TODO|FIXME|XXX|HACK|unsupported|unimplemented)\b/i;

/** Phrases that CONTAIN a sentinel word but are not unfinished work — scrubbed
 *  from the line before the test, so a genuine `TODO` sharing the line still
 *  trips: the IANA reason phrase for 415, which every backend emits as an
 *  OpenAPI `description` and an RFC 7807 `title` once a body-carrying route
 *  declares the media-type refusal, and that refusal's wire code. */
const LEGIT_PHRASES = [/Unsupported Media Type/g, /problem\.unsupported-media-type/g];

/** The unfinished-work marker `line` carries, or undefined. */
export function sentinelIn(line: string): string | undefined {
  return SENTINEL.exec(LEGIT_PHRASES.reduce((s, r) => s.replace(r, ""), line))?.[0];
}
