// How large a request body a deployable accepts.
//
// Every body has a ceiling, checked before the body is held in memory; past it
// the answer is `RAW_BODY_TOO_LARGE` (413).  Two sorts of request need more than
// the default, and one environment variable each moves them:
//
//   - a request that carries declared `bytes(max: N)` fields: the default covers
//     its other fields, and the bytes are allowed on top, at their base64 size;
//   - a file upload, whose size no field declares.

import { INT32_MAX } from "../../util/numeric-range.js";
import type { BoundedContextIR } from "../types/loom-ir.js";
import { bytesType } from "../util/bytes-type.js";

/** The largest body, declared `bytes` aside. */
export const DEFAULT_BODY_LIMIT = 1024 * 1024;
/** The largest upload to the file routes. */
export const DEFAULT_UPLOAD_LIMIT = 25 * 1024 * 1024;
/** The most an operator may set it to: a file's `size` is an `int`. */
export const LARGEST_UPLOAD_LIMIT = INT32_MAX;

/** What declared `bytes` may add to one request: the most any record of the
 *  hosted contexts carries, at its base64 size. */
export function declaredBytesAllowance(
  contexts: readonly Pick<BoundedContextIR, "payloads">[],
): number {
  const carried = contexts.flatMap((c) =>
    c.payloads.map((p) =>
      p.fields.reduce((sum, f) => sum + Math.ceil((bytesType(f.type)?.max ?? 0) / 3) * 4, 0),
    ),
  );
  return Math.max(0, ...carried);
}
