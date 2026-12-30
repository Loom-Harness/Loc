// The values a refused rule answers as its `params`, where a mask hides one of them.
//
// The rule stands in an aggregate, which knows no caller.  So its refusal carries what
// anybody may read, and the function that ran the act, which has the caller, puts in the
// rest:
//
//   throw guardedParams(new DomainError(…), (viewer) => ({ …(viewer !== null && … ? { cost } : {}), to }));
//   refusedTo(stampedBy(work.caller).currentUser, () => product.reprice(to))
//
// A refusal nobody puts them in leaves the value out.

const guarded = new WeakMap<object, (viewer: unknown) => unknown>();

/** `err` with the params anybody may read, and `params` kept for `refusedTo`. */
export function guardedParams<User, Refusal extends { readonly params: unknown }>(
  err: Refusal,
  params: (viewer: User | null) => Refusal["params"],
): Refusal {
  (err as { params: unknown }).params = params(null);
  guarded.set(err, params as (viewer: unknown) => unknown);
  return err;
}

/** Runs `act`; a refusal of one of its rules answers what `viewer` may read. */
export function refusedTo<Result>(viewer: object | null, act: () => Result): Result {
  try {
    return act();
  } catch (err) {
    const params = guarded.get(err as object);
    if (params !== undefined) (err as { params: unknown }).params = params(viewer);
    throw err;
  }
}
