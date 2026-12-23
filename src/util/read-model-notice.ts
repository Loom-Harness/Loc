/** The frame type a folded projection's completion notice travels under: the
 *  backend's publisher and the browser's handler both name it from here
 *  (docs/channels.md → "Completion notices"). */
export function noticeType(projection: string): string {
  return `${projection}.updated`;
}
