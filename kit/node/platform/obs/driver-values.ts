// Auto-generated.
// drizzle reads a `timestamptz` with `new Date("0001-01-01 00:00:00+00")`,
// which JavaScript's legacy parser takes for the year 2001 (and 0099 for
// 1999).  Read the same text as ISO 8601, which has no two-digit years.
import { PgTimestamp } from "drizzle-orm/pg-core";

const FOUR_DIGIT_YEAR = /^\d{4}-/;
const HOUR_OFFSET = /([+-]\d\d)$/;

const read = PgTimestamp.prototype.mapFromDriverValue;
PgTimestamp.prototype.mapFromDriverValue = function (value) {
  if (typeof value !== "string" || !FOUR_DIGIT_YEAR.test(value)) return read.call(this, value);
  const iso = value.replace(" ", "T");
  return new Date(this.withTimezone ? iso.replace(HOUR_OFFSET, "$1:00") : `${iso}Z`);
};
