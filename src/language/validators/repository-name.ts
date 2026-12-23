// `loom.repository-name-taken` — every aggregate is read through a repository
// the macro layer names (`repositoryName`: its declared plural, else
// `<Aggregate>Repository`).  A
// context member already holding that name leaves the aggregate without one,
// so the reads, handlers and routes written from it would be missing.

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { blockedRepositories } from "../../macros/stdlib/aggregate-repositories.js";
import {
  type ContextMember,
  isBoundedContext,
  isPayloadDecl,
  isRepository,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The member kinds whose source keyword is not the lower-cased node type. */
const KEYWORDS: Readonly<Record<string, string>> = {
  EnumDecl: "enum",
  ValueObject: "value object",
  EventDecl: "event",
  DomainService: "domainService",
  PortDecl: "port",
  PolicyDecl: "policy",
  CommandHandler: "commandHandler",
  QueryHandler: "queryHandler",
};

function described(holder: ContextMember, name: string): string {
  // A repository holding the name is another aggregate's, spliced under the
  // same declared plural.
  if (isRepository(holder)) return `The repository of aggregate '${holder.aggregate.$refText}'`;
  const keyword = isPayloadDecl(holder)
    ? holder.kind
    : (KEYWORDS[holder.$type] ?? holder.$type.toLowerCase());
  return `The ${keyword} '${name}'`;
}

export function checkRepositoryNames(model: Model, accept: ValidationAcceptor): void {
  for (const ctx of modelContents(model)) {
    if (!isBoundedContext(ctx)) continue;
    for (const { aggregate, name, holder } of blockedRepositories(ctx)) {
      // A written `repository` is refused on its own (`loom.removed-repository`).
      if (isRepository(holder) && holder.$cstNode) continue;
      accept(
        "error",
        diagMessage("loom.repository-name-taken", {
          name,
          holder: described(holder, name),
          aggregate: aggregate.name,
          ctxName: ctx.name,
        }),
        // A second aggregate under one declared plural is reported on itself: its
        // holder is a spliced repository with no source of its own.
        {
          node: isRepository(holder) ? aggregate : holder,
          property: "name" as never,
          code: "loom.repository-name-taken",
        },
      );
    }
  }
}
