import { R } from "./react-symbols.js";
import { isUrlStateCell } from "./url-state.js";

// ---------------------------------------------------------------------------
// The locals of a page or component that nothing in it reads.
//
// The shell binds the router, the user and a setter per state field before it
// knows what the body, its forms and its handlers spell, and an answer before it
// knows whether a branch reads it.  Whether one is read shows in the finished
// code, so this is asked of that.  Only what does nothing by itself is left out:
// a read of a hook, a name for a value.  A name that stands anywhere else in the
// code, in a text too, counts as read.
// ---------------------------------------------------------------------------

const READS = [
  R.useRouterNavigate,
  R.useVisitNavigate,
  R.useSession,
  R.useOptionalSession,
] as const;

const BINDING = /^( *)const (\S+) = (.*;)$/;
const STATE = /^( *const \[[\w$]+), ([\w$]+)(\] = .*)$/;

const NAME_CHARACTER = /[\w$]/;

/** How often `name`, a name or the reference to one, stands in `code`. */
function uses(code: string, name: string): number {
  let count = 0;
  for (let i = code.indexOf(name); i >= 0; i = code.indexOf(name, i + name.length))
    if (
      !NAME_CHARACTER.test(code[i - 1] ?? "") &&
      !NAME_CHARACTER.test(code[i + name.length] ?? "")
    )
      count++;
  return count;
}

/** The app shell without the reader of the open page where no menu entry marks it. */
export const withoutActiveMark = (shell: string): string =>
  uses(shell, "isActive") > 1 ? shell : shell.replace("  const isActive = useIsActive();\n", "");

/** `code`, the code of a page or component with its references unresolved, without the
 *  locals nothing reads. */
export function withoutUnread(code: string): string {
  const unread = (name: string): boolean => uses(code, name) === 1;
  return code
    .split("\n")
    .flatMap((line) => {
      const [, indent = "", name = "", value = ""] = BINDING.exec(line) ?? [];
      if (name && READS.some((hook) => value.includes(`${hook}()`)) && unread(name)) return [];
      if (name === "result" && value.startsWith("await ") && unread(name))
        return [`${indent}${value}`];
      const [, state, setter, rest] = STATE.exec(line) ?? [];
      if (setter && (rest!.includes(R.useState) || isUrlStateCell(rest!)) && unread(setter))
        return [`${state}${rest}`];
      return [line];
    })
    .join("\n");
}
