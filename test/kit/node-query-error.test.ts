// The node kit's query-error rewrite (`kit/node/platform/obs/query-error`): a
// failed query names its statement and the database's own error, and no bound
// value, wherever the error is printed.

import { inspect } from "node:util";
import { DrizzleQueryError } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "~/platform/obs/query-error";

const hidden = "S3CRET-hash";
const statement = 'insert into "accts" ("name", "hash") values ($1, $2)';

describe("a value the database cannot take", () => {
  it("is not in the error, though the database's own message quotes it", () => {
    const cause = Object.assign(new Error(`invalid input syntax for type uuid: "${hidden}"`), {
      code: "22P02",
    });
    const err = new DrizzleQueryError(statement, ["Ann", hidden], cause);
    expect(err.message).toBe(
      `Failed query: ${statement}: a value cannot be read as the type it is stored as [22P02]`,
    );
    for (const text of [err.stack ?? "", inspect(err, { depth: 5 })])
      expect(text).not.toContain(hidden);
  });
});

describe("a failed query's error", () => {
  const cause = Object.assign(new Error('duplicate key value violates "accts_pkey"'), {
    code: "23505",
  });
  const err = new DrizzleQueryError(statement, ["Ann", hidden], cause);

  it("names the statement and the database's error and code", () => {
    expect(err.message).toBe(
      `Failed query: ${statement}: duplicate key value violates "accts_pkey" [23505]`,
    );
    expect(err.query).toBe(statement);
    expect(err.cause).toBe(cause);
  });

  it("carries no bound value in its message, its stack or an inspection", () => {
    for (const text of [err.message, err.stack ?? "", String(err), inspect(err, { depth: 5 })]) {
      expect(text).not.toContain(hidden);
    }
    expect(err.params).toBeUndefined();
  });
});
