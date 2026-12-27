// A formula the rule of a `provenanced` write reaches by name: found on the parsed
// model (`src/language/rule-closure.ts`), carried by the IR and written into the
// capture (`src/system/loomsnap.ts`).

/** One formula a rule reaches by name. */
export interface RuleUse {
  kind:
    | "let"
    | "binding"
    | "function"
    | "derived"
    | "criterion"
    | "policy"
    | "operation"
    | "service";
  /** The name it is reached by, with its owner's where it has one. */
  name: string;
  /** Its source: the bound expression of a `let`, else the declaration. */
  text: string;
}
