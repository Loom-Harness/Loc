// Auto-generated.  Do not edit by hand.

export function enumParam<T extends string>(
  raw: string | undefined,
  values: readonly T[],
): T | undefined {
  return values.find((v) => v === raw);
}
