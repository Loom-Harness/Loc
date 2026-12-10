// Binding the arguments of a call to the callee's parameters.
//
// A positional argument fills the parameter at its index; a named argument
// (`g(b: 1, a: 2)`) fills the parameter it names, in whatever order it is
// written.  The validator reports an unknown or doubly-bound name through this
// binding, and the lowerer reorders the arguments by it, so a named call and
// the positional call it spells are one call on every backend.

export interface BoundCallArgs {
  /** For each parameter index, the index of the argument bound to it (or
   *  `undefined` when none is). */
  byParam: (number | undefined)[];
  /** Indices of named arguments that name no parameter. */
  unknown: number[];
  /** Indices of arguments bound to a parameter another argument already took. */
  duplicate: number[];
}

export function bindCallArgs(
  paramNames: readonly string[],
  args: readonly { name?: string | undefined }[],
): BoundCallArgs {
  const byParam: (number | undefined)[] = paramNames.map(() => undefined);
  const unknown: number[] = [];
  const duplicate: number[] = [];
  args.forEach((arg, i) => {
    const slot = arg.name ? paramNames.indexOf(arg.name) : i;
    if (arg.name && slot < 0) unknown.push(i);
    else if (slot >= paramNames.length) return;
    else if (byParam[slot] !== undefined) duplicate.push(i);
    else byParam[slot] = i;
  });
  return { byParam, unknown, duplicate };
}

/** The argument indices in parameter order, when every parameter is bound
 *  exactly once; `undefined` otherwise (the validator reports why). */
export function callArgOrder(
  paramNames: readonly string[],
  args: readonly { name?: string | undefined }[],
): number[] | undefined {
  if (!args.some((a) => a.name) || args.length !== paramNames.length) return undefined;
  const { byParam, unknown, duplicate } = bindCallArgs(paramNames, args);
  if (unknown.length > 0 || duplicate.length > 0) return undefined;
  return byParam as number[];
}
