// The name an author wrote for a binding.
//
// Lowering may give a binding a name of its own in the IR (`lower/body-names.ts`), which
// stands nowhere in the model.  Whatever prints a binding for a person (a diagnostic, a
// diagram) asks here; whatever looks a binding up uses the IR name.

/** Carried by a binding, and by whatever names it, where the IR's name is not the
 *  author's: on an `op-call` it is the written name of its `target`. */
export interface Written {
  written?: string;
}

type Named =
  | { readonly name: string }
  | { readonly var: string }
  | { readonly target: string }
  | { readonly binding: string };

export function writtenName(b: Named & Written): string {
  if (b.written !== undefined) return b.written;
  if ("name" in b) return b.name;
  if ("var" in b) return b.var;
  return "target" in b ? b.target : b.binding;
}
