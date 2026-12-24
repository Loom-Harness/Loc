// The values a refusal may carry: what a rule read, on its way to the caller as
// the problem's `params`.  Plain wire values only; a domain object, a `Decimal`
// or a `Date` is encoded where the rule throws.
export type ProblemValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ProblemValue[]
  | { readonly [key: string]: ProblemValue };

export type ProblemParams = { readonly [name: string]: ProblemValue };
