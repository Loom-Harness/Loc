// Property blocks whose clauses parse in any order: the grammar admits every
// clause, so a missing or repeated one is reported here.  Also the separator
// rule shared by every block: a comma between members is optional, but one
// block that writes it after some members and not after others is flagged.

import {
  type AstNode,
  type CstNode,
  GrammarUtils,
  isCompositeCstNode,
  type ValidationAcceptor,
} from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { Model } from "../generated/ast.js";
import { commaDecides } from "../internal-comma.js";
import { modelContents } from "./model-contents.js";

interface BlockKeys {
  /** The keyword a reader sees for the clause. */
  readonly label: string;
  /** AST property → the clause keyword; every one must appear. */
  readonly required: Readonly<Record<string, string>>;
  /** AST property → the clause keyword; none may appear twice. */
  readonly single: Readonly<Record<string, string>>;
}

const BLOCKS: Readonly<Record<string, BlockKeys>> = {
  Deployable: {
    label: "deployable",
    required: { platform: "platform" },
    single: {
      platform: "platform",
      port: "port",
      auth: "auth",
      design: "design",
      favicon: "favicon",
    },
  },
  Storage: {
    label: "storage",
    required: { type: "type" },
    single: { type: "type", instance: "instance", connection: "connection" },
  },
  Resource: {
    label: "resource",
    required: {},
    single: {
      context: "for",
      kind: "kind",
      use: "use",
      schema: "schema",
      tablePrefix: "tablePrefix",
      keyPrefix: "keyPrefix",
      ttl: "ttl",
      isolationLevel: "isolationLevel",
      readonly: "readonly",
      shape: "shape",
    },
  },
  Channel: {
    label: "channel",
    required: { carries: "carries" },
    single: { delivery: "delivery", retention: "retention", key: "key" },
  },
  ChannelSource: {
    label: "channelSource",
    required: { channel: "for" },
    single: { channel: "for", use: "use" },
  },
  TimerSource: {
    label: "timerSource",
    required: { event: "for" },
    single: { event: "for", cron: "cron", every: "every" },
  },
  Solution: { label: "solution", required: {}, single: { title: "title" } },
  TestCase: { label: "testCase", required: {}, single: { title: "title" } },
  Retrieval: {
    label: "retrieval",
    required: {},
    single: { where: "where" },
  },
  Api: { label: "api", required: {}, single: { urlStyle: "urlStyle" } },
};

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
  let last: AstNode | undefined;
  for (let i = open + 1; i < children.length; i++) {
    const c = children[i]!;
    const t = c.text;
    if (isCompositeCstNode(c)) {
      // A composite right after `:` is a clause's value, not a member.
      if (depth === 0 && children[i - 1]?.text !== ":") {
        // A comma that decides what `internal` belongs to is no style.
        if (members > 0 && !commaDecides(last, c.astNode)) flags.push(comma);
        last = c.astNode;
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
      for (const [prop, keyword] of Object.entries(spec.single)) {
        const cst = node.$cstNode ? GrammarUtils.findNodesForProperty(node.$cstNode, prop) : [];
        if (cst.length > 1) {
          accept(
            "error",
            diagMessage("loom.block-key-duplicate", { block: spec.label, key: keyword }),
            { node, range: cst[1]!.range, code: "loom.block-key-duplicate" },
          );
        }
      }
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
