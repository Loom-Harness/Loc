// The files `GET /info` reads on node, named once for the route and the
// Dockerfile that writes one of them.

/** Written next to the built bundle (`dist/`) at image build: the hash of the
 *  generated project the image was built from. */
export const BUILD_HASH_FILE = "build-hash";

/** The migrator's journal, shipped in the image: it names each migration the
 *  ledger records by its `when`. */
export const MIGRATION_JOURNAL_PATH = "db/migrations/meta/_journal.json";
