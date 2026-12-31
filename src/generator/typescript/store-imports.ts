// The exception of the import rules that goes away (`restricted-imports.ts`): generated
// modules that ask the frame who the caller is.

/** Modules that ask the ambient frame who the caller is, or in which tenant, instead of
 *  the `work` they stand in (#7878).  The last one takes the frame's copy of the caller
 *  with it.  The list only shrinks, and its length is pinned. */
export const AMBIENT_READERS: readonly { readonly file: RegExp; readonly asks: string }[] = [
  {
    file: /^platform\/delivery\.ts$/,
    asks: "whether an event goes out in the frame it was raised in",
  },
];
