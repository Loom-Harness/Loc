// The aggregate or entity part a `response <Name>Response` record answers.  The
// record leaves the row's `id` out; the api sends it all the same, so a page
// reads it off the row.

import { AstUtils } from "langium";
import {
  type Aggregate,
  type EntityPart,
  isAggregate,
  isBoundedContext,
  isEntityPart,
  type PayloadDecl,
} from "./generated/ast.js";

export function answeredEntity(record: PayloadDecl): Aggregate | EntityPart | undefined {
  if (record.kind !== "response" || !record.name.endsWith("Response")) return undefined;
  const name = record.name.slice(0, -"Response".length);
  const aggregates =
    AstUtils.getContainerOfType(record, isBoundedContext)?.members.filter(isAggregate) ?? [];
  return (
    aggregates.find((a) => a.name === name) ??
    aggregates.flatMap((a) => a.members.filter(isEntityPart)).find((p) => p.name === name)
  );
}
