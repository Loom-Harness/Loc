// `src/lib/write.ts`: the one hook every write of a React app goes out through
// (D-WRITE-DRAFT).
// The rule it keeps is `kit/react/src/platform/draft.ts`; this half binds it to
// the query library and to the component that opens the draft.
//
// The draft counts one version per save where the answer names none.  That rests on
// the server: a guarded save writes `expected + 1` on the root row, once per request
// and with the parts in the same transaction, under both persistence adapters
// (`src/generator/typescript/saved-version.ts`, held by
// `test/generator/save-advances-version.test.ts`).

import {
  IDEMPOTENCY_KEY_TTL_HOURS,
  REQUEST_KEY_TAKEN,
  REQUEST_RUNNING,
} from "../../ir/plan/effect-key.js";

/** Where the app keeps what its server does with a repeated write. */
export const DRAFT_PARAMS_PATH = "src/platform/draft.params.ts";

/** The draft, as the generated `src/lib/write.ts` imports it. */
const DRAFT_MODULE = "../platform/draft";

/** `draft.params.ts`: a key is repeated for half the time the server keeps it. */
export function draftParamsTs(dedupesRequests: boolean): string {
  const hours = dedupesRequests ? IDEMPOTENCY_KEY_TTL_HOURS / 2 : 0;
  return `// Auto-generated.  Do not edit by hand.

/** How long an unanswered write is repeated under its key.${
    dedupesRequests
      ? ` The server keeps one
 *  for ${IDEMPOTENCY_KEY_TTL_HOURS} hours.`
      : ` The server keeps none, so
 *  a repeat would run again.`
  } */
export const REPEATS_FOR_MS: number = ${hours} * 60 * 60 * 1000;
/** The codes the server's key store refuses a repeat with. */
export const REQUEST_RUNNING: string = ${JSON.stringify(REQUEST_RUNNING.code)};
export const REQUEST_KEY_TAKEN: string = ${JSON.stringify(REQUEST_KEY_TAKEN.code)};
`;
}

/** Where the app keeps the hook. */
export const WRITE_PATH = "src/lib/write.ts";

export const WRITE_TS = `// Auto-generated.  Do not edit by hand.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { type Draft, openDraft, type SendWrite, type WriteTarget } from "${DRAFT_MODULE}";
import { showRefusalToast } from "./refusal-toast";

export { EarlierSave } from "${DRAFT_MODULE}";

export interface Write<I, O> {
  /** A new draft, for a form: from when it opens until it closes. */
  begin(target?: WriteTarget): Draft<I, O>;
  /** The draft of one press, for a button.  A button has no moment of opening, so
   *  a press after a lost answer finds the draft of the press before it.  Drafts
   *  are kept by record, in the component that holds the hook, and are gone with
   *  its page. */
  press(target?: WriteTarget): Draft<I, O>;
  /** Send the write of a button.  A press while it runs does nothing; a failure
   *  is shown in a toast. */
  click(target: WriteTarget, input: I, done?: () => void): void;
  /** A write is on its way. */
  readonly isPending: boolean;
}

/** What a write answers. */
export type WriteAnswer<W> = W extends Write<never, infer O> ? O : never;

/** The write \`send\` makes.  What it changes is not only its own record, so every
 *  read is refreshed, and the write does not wait for them; one without an answer
 *  may have changed as much.  \`versionedRead\` names the read of the record whose
 *  version the server checks. */
export function useWrite<I, O>(
  send: SendWrite<I, O>,
  versionedRead?: (to: { readonly id?: string }, input: I) => readonly unknown[],
): Write<I, O> {
  const queryClient = useQueryClient();
  const { mutateAsync, isPending } = useMutation({
    mutationFn: (run: () => Promise<O>) => run(),
    onSettled: () => void queryClient.invalidateQueries(),
  });
  const pressed = useRef(new Map<string, Draft<I, O>>());
  const begin = (target: WriteTarget = {}): Draft<I, O> =>
    openDraft<I, O>(
      (to, input, headers) => mutateAsync(() => send(to, input, headers)),
      target,
      (to, input) =>
        versionedRead &&
        queryClient.getQueryData<{ rowVersion?: number }>(versionedRead(to, input))?.rowVersion,
    );
  const press = (target: WriteTarget = {}): Draft<I, O> => {
    const id = target.id ?? "";
    const kept = pressed.current.get(id);
    if (kept && !kept.settled) return kept;
    const draft = begin(target);
    pressed.current.set(id, draft);
    return draft;
  };
  const running = useRef(new Set<string>());
  const click = (target: WriteTarget, input: I, done?: () => void): void => {
    const id = target.id ?? "";
    if (running.current.has(id)) return;
    running.current.add(id);
    void press(target)
      .send(input)
      .then(done, showRefusalToast)
      .finally(() => running.current.delete(id));
  };
  return { begin, press, click, isPending };
}

/** The write of a form that is open for as long as its page: one draft, whose
 *  every answered send is followed by a new attempt. */
export function useFormWrite<I, O>(write: Write<I, O>): Draft<I, O> & { readonly isPending: boolean } {
  const [draft] = useState(() => write.begin());
  return {
    send: draft.send,
    get settled() {
      return draft.settled;
    },
    get earlier() {
      return draft.earlier;
    },
    isPending: write.isPending,
  };
}
`;
