// The design a rendering deployable declares.  `design:` is required on every
// deployable that renders a ui (`loom.design-required`), so a generator never
// picks a pack for the author: an absent value here means the source was not
// validated, and the emission stops rather than render a pack nobody chose.

/** The deployable's declared `design:`; throws when it has none. */
export function requireDesign(host: {
  readonly deployable: string;
  readonly design?: string;
}): string {
  if (host.design === undefined) {
    throw new Error(
      `deployable '${host.deployable}' renders a ui but declares no design: ` +
        "(loom.design-required); no design is chosen for it.",
    );
  }
  return host.design;
}
