// Clauses that parse in any order: the grammar admits every one of them any
// number of times, so a missing or repeated one is reported here.  A repeat is
// read off the source of every node, not off a list.  Also the separator
// rule shared by every block: a comma between members is optional, but one
// block that writes it after some members and not after others is flagged.

import {
  type AstNode,
  type CstNode,
  GrammarAST,
  GrammarUtils,
  isCompositeCstNode,
  isLeafCstNode,
  type ValidationAcceptor,
} from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { headerCalls } from "../decl-header.js";
import {
  type DeclHeader,
  isDeclHeader,
  isOidcConfig,
  isProperty,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

interface BlockKeys {
  /** The keyword a reader sees for the clause. */
  readonly label: string;
  /** AST property → the clause keyword; every one must appear. */
  readonly required: Readonly<Record<string, string>>;
}

const BLOCKS: Readonly<Record<string, BlockKeys>> = {
  Deployable: { label: "deployable", required: { platform: "platform" } },
  Storage: { label: "storage", required: { type: "type" } },
  Channel: { label: "channel", required: { carries: "carries" } },
  ChannelSource: { label: "channelSource", required: { channel: "for" } },
  TimerSource: { label: "timerSource", required: { event: "for" } },
};

interface Repeat {
  readonly key: string;
  readonly at: CstNode;
  /** The other word, where two modifiers set one thing (`managed immutable`). */
  readonly other?: string;
}

/** The repeated clauses and modifiers of `node`, each with its second occurrence: a
 *  value the grammar holds once and the source writes twice, or a `key:` written twice
 *  whose values the parser would join. */
function repeats(node: AstNode): Repeat[] {
  const root = node.$cstNode;
  if (!root) return [];
  // The node's own tokens, a nested node being one of them.
  const tokens: CstNode[] = [];
  const held = new Map<string, CstNode[]>();
  const walk = (cst: CstNode, assigned: boolean): void => {
    if (isLeafCstNode(cst) && cst.hidden) return;
    const own = cst.astNode === node;
    const assignment = assigned || !own ? undefined : GrammarUtils.findAssignment(cst);
    if (assignment && assignment.operator !== "+=") {
      const at = held.get(assignment.feature);
      if (at) at.push(cst);
      else held.set(assignment.feature, [cst]);
    }
    if (own && isCompositeCstNode(cst))
      for (const c of cst.content) walk(c, assigned || assignment !== undefined);
    else tokens.push(cst);
  };
  walk(root, false);

  const out: Repeat[] = [];
  const isWord = (t: CstNode | undefined): t is CstNode =>
    t?.astNode === node && GrammarAST.isKeyword(t.grammarSource) && /^\w+$/.test(t.text);
  // `key: …`, `key { … }` and `key [ … ]`.
  const seen = new Set<string>();
  tokens.forEach((token, i) => {
    const next = tokens[i + 1]?.text;
    if (!isWord(token) || !(next === ":" || (i > 0 && /^[{[]/.test(next ?? "")))) return;
    const key = next === ":" ? `${token.text}:` : token.text;
    if (seen.has(key) && !out.some((r) => r.key === key)) out.push({ key, at: token });
    seen.add(key);
  });
  // A nested value the parser dropped for a later one hangs in no tree.
  const lead = (t: CstNode | undefined): string | undefined =>
    /^\w+(?::|(?=\())/.exec(t?.text ?? "")?.[0];
  tokens.forEach((token, i) => {
    const word = tokens[i - 1];
    // What follows a `:` is the value of a clause the loop above has read.
    if (token.astNode === node || token.astNode.$container || word?.text === ":") return;
    const later = tokens.slice(i + 1);
    const at = isWord(word)
      ? later.find((t) => isWord(t) && t.text === word.text)
      : later.find((t) => lead(t) !== undefined && lead(t) === lead(token));
    const key = isWord(word) ? word.text : lead(token);
    if (at && key && !out.some((r) => r.key === key)) out.push({ key, at });
  });
  // A value or a modifier with no `:`.
  for (const [first, second] of held.values()) {
    if (!first || !second) continue;
    const word = tokens.filter((t) => t.end <= second.offset).at(-1);
    if (word?.text === ":") continue;
    if (isWord(word) && tokens.some((t) => t !== word && t.text === word.text))
      out.push({ key: word.text, at: word });
    else if (first.text === second.text) out.push({ key: second.text, at: second });
    else out.push({ key: second.text, at: second, other: first.text });
  }
  return out;
}

/** The header items (`is timestamped, timestamped`) a declaration names twice, the
 *  same item with the same arguments. */
function repeatedItems(header: DeclHeader): Repeat[] {
  const seen = new Set<string>();
  return headerCalls(header).flatMap((call) => {
    const at = call.$cstNode;
    const key = at?.text.replace(/\s+/g, " ");
    if (!at || !key) return [];
    if (seen.has(key)) return [{ key, at }];
    seen.add(key);
    return [];
  });
}

/** What a message calls the node that repeats a clause. */
function ownerWord(node: AstNode): string {
  if (isProperty(node)) return `field '${node.name}'`;
  if (isOidcConfig(node)) return "oidc";
  return (
    BLOCKS[node.$type]?.label ?? (blockWord(node.$cstNode?.text ?? "") || node.$type.toLowerCase())
  );
}

/** A required clause is present when its AST property holds a value. */
function present(node: AstNode, prop: string): boolean {
  const v: unknown = Reflect.get(node, prop);
  return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== false;
}

/** Blocks whose members the separator rule applies to. */
const COMMA_BLOCKS: ReadonlySet<string> = new Set([
  "Aggregate",
  "EntityPart",
  "ValueObject",
  "EnumDecl",
  "EventDecl",
  "PayloadDecl",
  "Capability",
  "Adapter",
  "UserBlock",
  "RolesBlock",
  "PermissionsBlock",
  "SensitivityBlock",
  "AuthBlock",
  "OidcConfig",
  "I18nBlock",
  "TenancyDecl",
  "MatchExpr",
  "ThemeBlock",
  "Page",
  "StateBlock",
  "Requirement",
  "LanguageTerm",
  "PolicyDecl",
  "Seed",
  "Projection",
  "Solution",
  "TestCase",
  "Retrieval",
  "Api",
  "ClaimsMap",
  "UiComposeBinding",
  "Resource",
  "Storage",
  "Channel",
  "ChannelSource",
  "TimerSource",
  "Deployable",
]);

/** The keyword a block opens with (`enum` for `published enum Status { … }`). */
const blockWord = (text: string): string =>
  /^(?:(?:published|abstract)\s+)?(\w+)/.exec(text)?.[1] ?? "";

/** A projection's members end where its query clauses begin; their commas are list commas. */
const QUERY_CLAUSES: ReadonlySet<string> = new Set(["from", "where", "group", "select"]);
const NO_STOP: ReadonlySet<string> = new Set();

/** For each boundary between two consecutive members of the block, whether a
 *  comma separates them.  A member is a nested composite node, or a `key:`
 *  clause (a leaf followed by `:`) at the block's own depth. */
function separatorFlags(block: CstNode, stopAt: ReadonlySet<string>): boolean[] {
  let cur: CstNode = block;
  // The rule's own composite may wrap a single child spanning the same text.
  while (isCompositeCstNode(cur) && cur.content.length === 1 && isCompositeCstNode(cur.content[0]!))
    cur = cur.content[0]!;
  if (!isCompositeCstNode(cur)) return [];
  const children = [...cur.content];
  const open = children.findIndex((c) => c.text === "{");
  if (open < 0) return [];
  const flags: boolean[] = [];
  let depth = 0;
  let members = 0;
  let comma = false;
  for (let i = open + 1; i < children.length; i++) {
    const c = children[i]!;
    const t = c.text;
    if (isCompositeCstNode(c)) {
      // A composite right after `:` is a clause's value, not a member.
      if (depth === 0 && children[i - 1]?.text !== ":") {
        if (members > 0) flags.push(comma);
        members++;
        // A member rule may swallow its own trailing comma.
        comma = t.trimEnd().endsWith(",");
      }
      continue;
    }
    if (t === "[" || t === "(" || t === "{") depth++;
    else if (t === "]" || t === ")" || t === "}") {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0) {
      if (stopAt.has(t)) break;
      if (t === ",") comma = true;
      else if (children[i + 1]?.text === ":") {
        if (members > 0) flags.push(comma);
        members++;
        comma = false;
      }
    }
  }
  return flags;
}

export function checkBlockKeys(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const spec = BLOCKS[node.$type];
    if (spec) {
      for (const [prop, keyword] of Object.entries(spec.required)) {
        if (!present(node, prop)) {
          accept(
            "error",
            diagMessage("loom.block-key-missing", { block: spec.label, key: keyword }),
            { node, property: "name" in node ? "name" : undefined, code: "loom.block-key-missing" },
          );
        }
      }
    }
    const found = isDeclHeader(node) ? repeatedItems(node) : repeats(node);
    for (const { key, at, other } of found) {
      const block = ownerWord(isDeclHeader(node) ? node.$container : node);
      accept(
        "error",
        other === undefined
          ? diagMessage("loom.block-key-duplicate", { block, key })
          : diagMessage("loom.block-key-duplicate#one-of", { block, key, other }),
        { node, range: at.range, code: "loom.block-key-duplicate" },
      );
    }
    if (COMMA_BLOCKS.has(node.$type) && node.$cstNode) {
      const flags = separatorFlags(
        node.$cstNode,
        node.$type === "Projection" ? QUERY_CLAUSES : NO_STOP,
      );
      if (flags.includes(true) && flags.includes(false)) {
        accept(
          "warning",
          diagMessage("loom.block-comma-mixed", { block: blockWord(node.$cstNode.text) }),
          {
            node,
            code: "loom.block-comma-mixed",
          },
        );
      }
    }
  }
}
