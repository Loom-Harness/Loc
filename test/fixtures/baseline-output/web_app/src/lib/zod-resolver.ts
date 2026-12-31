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

/** The inputs `path` names in `values`: `*` is each row of a list, and a group
 *  that is not there has none. */
export function inputsAt(values: unknown, path: string): { path: string[]; value: unknown }[] {
  let found: { path: string[]; value: any }[] = [{ path: [], value: values }];
  for (const key of path.split("."))
    found = found.flatMap((at) => {
      if (at.value === null || at.value === undefined) return [];
      if (key !== "*") return [{ path: [...at.path, key], value: at.value[key] }];
      return (at.value as unknown[]).map((row, i) => ({ path: [...at.path, String(i)], value: row }));
    });
  return found;
}

const blank = (value: any): boolean =>
  value === null || value === undefined || value.length === 0 || (typeof value === "string" && value.trim() === "");

/** `resolve`, refusing a blank at each of `paths`, and at each of `untouched`
 *  one the user did not leave there: the form could not show what is stored, or
 *  the input takes a number.  Sending the blank would overwrite the stored value.
 *  A blank one of `kept` is left out of the request, which keeps it. */
export function refusingBlanks<R>(
  resolve: R,
  paths: readonly (string | false)[],
  untouched: readonly (string | false)[] = [],
  kept: readonly string[] = [],
): R {
  return (async (held: any, context: any, options: any) => {
    const values = { ...held };
    for (const name of kept) if (values[name] === "") values[name] = undefined;
    const result = await (resolve as any)(values, context, options);
    const at = (all: readonly (string | false)[], refused: (value: unknown) => boolean) =>
      all.flatMap((path) => (path === false ? [] : inputsAt(values, path).filter((i) => refused(i.value))));
    const missing = [...at(paths, blank), ...at(untouched, (value) => value === undefined)];
    if (missing.length === 0) return result;
    const errors: any = { ...result.errors };
    for (const { path } of missing) {
      const last = path[path.length - 1] as string;
      let node = errors;
      for (const key of path.slice(0, -1)) node = node[key] = { ...node[key] };
      node[last] = { type: "required", message: "Required", messageCode: "field.missing" };
    }
    return { values: {}, errors };
  }) as R;
}
