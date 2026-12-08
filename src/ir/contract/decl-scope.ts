// Where a Frontend Contract enum or value object is declared, read off its
// `context` / `carriers`.  A leaf the contract-built frontends import without
// reaching the contract build.

/** Whether context `ctx` declares `d`: its own declaration, or a copy of a
 *  built-in it names. */
export function declaredIn(d: { context?: string; carriers?: string[] }, ctx: string): boolean {
  return d.context === ctx || (d.carriers?.includes(ctx) ?? false);
}

/** Whether `d` is declared at system level, folded into every context. */
export function isSystemDecl(d: { context?: string; carriers?: string[] }): boolean {
  return d.context === undefined && d.carriers === undefined;
}
