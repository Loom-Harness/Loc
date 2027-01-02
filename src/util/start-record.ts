import { upperFirst } from "./naming.js";

/** The implicit record a positional workflow `create` catches: `Start<W>` for
 *  the unnamed one, `<Name><W>` for `create <name>(…)` (`create raise(…)` on
 *  `Escalation` → `RaiseEscalation`). */
export function startRecordName(workflow: string, createName?: string | null): string {
  return `${upperFirst(createName || "start")}${upperFirst(workflow)}`;
}
