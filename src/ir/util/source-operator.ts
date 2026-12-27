import type { BinaryChain } from "../../language/generated/ast.js";
import type { BinOp } from "../types/loom-ir.js";

// The source spells the logical operators as words, the IR keeps one symbol per
// operator.  Both directions live here, so whatever quotes an operator to the author
// writes what the author writes.

const WORDS = { "&&": "and", "||": "or", "!": "not" } as const;

export const irOperator = (op: BinaryChain["ops"][number]): BinOp =>
  op === "and" ? "&&" : op === "or" ? "||" : (op as BinOp);

/** `op` as a `.ddd` source writes it. */
export const sourceOperator = (op: BinOp | "!"): string =>
  op === "&&" || op === "||" || op === "!" ? WORDS[op] : op;
