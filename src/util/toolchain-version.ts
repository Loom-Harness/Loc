// The toolchain's version: the `version` of this package, stated once.  The
// CLI's `--version`, the toolkit reports' `loomVersion` and the `/info` route a
// generated backend serves all read it (a test pins it to `package.json`).

export const TOOLCHAIN_VERSION = "1.0.0";

/** The one language version this toolchain compiles: the toolchain's semver
 *  major (toolchain 1.x.y compiles `version 1`).  Derived, so a release that
 *  moves the major moves the language version with it. */
export const LANGUAGE_VERSION: number = Number(TOOLCHAIN_VERSION.split(".")[0]);
