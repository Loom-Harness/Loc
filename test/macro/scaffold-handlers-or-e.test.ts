// `handlers` over an operation whose result is an expected failure
// (`T or E`): the minted commandHandler declares the operation's result and
// answers it from a terminal statement `match` — one `return` per variant — so
// the error reaches the wire at its mapped status and rolls the command back,
// as a hand-written handler of that shape does.  An operation with no `error`
// variant answers its result bare.  The behavioural witness is
// corpus `scaffold-handlers-or-e`.

import { readFileSync } from "node:fs";
import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { type CommandHandler, isCommandHandler } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { lspCodes } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = readFileSync("test/fixtures/corpus/scaffold-handlers-or-e.ddd", "utf8").replace(
  "__PLATFORM__",
  platformSource("node"),
);

const WITH_PLAIN_OPS = SOURCE.replace(
  "        operation close(): Order or Unsettled {",
  "        operation bump() { paid := paid + 1 }\n        operation total(): int { return paid }\n        operation tally(): int or string { return paid }\n        operation close(): Order or Unsettled {",
);

async function handler(src: string, name: string): Promise<string> {
  const { model } = await parseString(src, { validate: false });
  const h = [...AstUtils.streamAllContents(model)]
    .filter(isCommandHandler)
    .find((c) => c.name === name) as CommandHandler | undefined;
  expect(h, `no handler ${name}`).toBeDefined();
  return printStructural(h!);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

describe("handlers over an operation answering `T or E`", () => {
  it("declares the result and answers every variant from its own arm", async () => {
    const settle = squash(await handler(SOURCE, "SettleOrder"));
    expect(settle).toContain(
      "command SettleOrder { cmd: SettleOrder }  commandHandler SettleOrder(cmd: SettleOrder): int or Unsettled",
    );
    expect(settle).toContain("let order = Orders.get(cmd.id)");
    expect(settle).toContain("let result = order.settle()");
    expect(settle).toContain(
      "match result { int value => { return value } Unsettled value => { fail value } }",
    );

    const close = squash(await handler(SOURCE, "CloseOrder"));
    expect(close).toContain(
      "command CloseOrder { cmd: CloseOrder }  commandHandler CloseOrder(cmd: CloseOrder): Order or Unsettled",
    );
    expect(close).toContain(
      "match result { Order value => { return value } Unsettled value => { fail value } }",
    );
  });

  it("validates clean: the minted union result is an expected failure", async () => {
    const { diagnostics } = await parseString(SOURCE, { validate: true });
    expect(lspCodes(diagnostics)).toEqual([]);
  });

  it("keeps the bare call for an operation without a result", async () => {
    const bump = squash(await handler(WITH_PLAIN_OPS, "BumpOrder"));
    expect(bump).toContain("order.bump()");
    expect(bump).not.toContain("match");
  });

  it("returns an operation's value result", async () => {
    const total = squash(await handler(WITH_PLAIN_OPS, "TotalOrder"));
    expect(total).toContain(
      "command TotalOrder { cmd: TotalOrder }  commandHandler TotalOrder(cmd: TotalOrder): int",
    );
    expect(total).toContain("let result = order.total()");
    expect(total).toContain("return result");
    expect(total).not.toContain("match");
  });

  it("carries an operation answering a union with no error variant", async () => {
    const { model } = await parseString(WITH_PLAIN_OPS, { validate: false });
    const names = [...AstUtils.streamAllContents(model)]
      .filter(isCommandHandler)
      .map((c) => c.name);
    expect(names).toContain("TotalOrder");
    expect(names).toContain("TallyOrder");
  });
});
