// Per-file pins of the code-layout census (`code-layout-census.test.ts`):
// how many layout folders each emitter file still spells outside its
// backend's layout module.  A pin may only fall; lower it in the change that
// moves the spelling into the layout module, and delete it at 0.

export const LAYOUT_PINS: Readonly<
  Record<
    string,
    {
      deferred: string;
      reviewUntil: string;
      blockedBy: string;
      files: Readonly<Record<string, number>>;
    }
  >
> = {};
