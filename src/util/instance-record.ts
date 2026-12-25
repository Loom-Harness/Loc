import { upperFirst } from "./naming.js";

/** `<W>Instance` — the record an instance of workflow `workflow` is answered
 *  as, and the only one its value fits. */
export function instanceRecordName(workflow: string): string {
  return `${upperFirst(workflow)}Instance`;
}
