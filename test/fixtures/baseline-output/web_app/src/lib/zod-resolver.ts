// Auto-generated.  Do not edit by hand.
import { zodResolver as baseZodResolver } from "@hookform/resolvers/zod";

interface ProblemIssue {
  path: PropertyKey[];
  params?: { code?: string; values?: Record<string, unknown> };
}

function isBlank(values: unknown, path: PropertyKey[]): boolean {
  let value: any = values;
  for (const segment of path) value = value?.[segment as string];
  return value === "" || value === null || value === undefined;
}

/** The stock zodResolver, plus each issue's catalog code (`messageCode`)
 *  and a field limit's bound (`messageValues`) on its field error, so the
 *  error localizes when the form RENDERS
 *  (`fieldErrorText`) rather than when the schema was built. */
export const zodResolver = ((schema: any, schemaOptions?: any, resolverOptions?: any) => {
  const resolve = baseZodResolver(schema, schemaOptions, resolverOptions);
  return async (values: any, context: any, options: any) => {
    const result = await resolve(values, context, options);
    if (Object.keys(result.errors).length === 0) return result;
    const parsed = await schema.safeParseAsync(values);
    for (const issue of (parsed.error?.issues ?? []) as ProblemIssue[]) {
      const code = issue.params?.code ?? (isBlank(values, issue.path) ? "field.missing" : undefined);
      if (!code) continue;
      let node: any = result.errors;
      for (const segment of issue.path) node = node?.[segment as string];
      if (node && typeof node === "object" && node.messageCode === undefined) {
        node.messageCode = code;
        if (code === "field.missing") node.message = "Required";
        if (issue.params?.values) node.messageValues = issue.params.values;
      }
    }
    return result;
  };
}) as typeof baseZodResolver;

/** `resolve`, refusing a blank at each of `paths`: an input whose stored value
 *  the form could not show, or a number, whose blank is no number.  Its schema
 *  may take the blank, and sending it would overwrite what is stored. */
export function refusingBlanks<R>(resolve: R, paths: readonly (string | false)[]): R {
  return (async (values: any, context: any, options: any) => {
    const result = await (resolve as any)(values, context, options);
    const blank = paths.filter((path): path is string => {
      if (path === false) return false;
      const value: any = path.split(".").reduce((held: any, key) => held?.[key], values);
      return value == null || value.length === 0 || (typeof value === "string" && value.trim() === "");
    });
    if (blank.length === 0) return result;
    const errors: any = { ...result.errors };
    for (const path of blank) {
      const keys = path.split(".");
      const last = keys.pop() as string;
      let node = errors;
      for (const key of keys) node = node[key] = { ...node[key] };
      node[last] = { type: "required", message: "Required", messageCode: "field.missing" };
    }
    return { values: {}, errors };
  }) as R;
}
