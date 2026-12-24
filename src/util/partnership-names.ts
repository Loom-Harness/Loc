// The names `partnership using P(…)` writes for its host P, spelled once: the
// macro emits them and the IR plans read them (the cross-tenant emit check
// exempts the link's own events).

import { repositoryName } from "./naming.js";

/** The declarations `partnership` writes for host P. */
export function partnershipNames(host: string) {
  return {
    aggregate: host,
    repository: repositoryName(host),
    criterion: `${host}To`,
    linked: `${host}Linked`,
    unlinked: `${host}Unlinked`,
    link: `Link${host}`,
    linkHandler: `Link${host}Handler`,
    unlink: `Unlink${host}`,
    unlinkHandler: `Unlink${host}Handler`,
    field: "other",
  } as const;
}
