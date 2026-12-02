// The build-hash file `GET /info` reads on node, named once for the route and
// the Dockerfile that writes it.

/** Written next to the built bundle (`dist/`) at image build: the hash of the
 *  generated project the image was built from. */
export const BUILD_HASH_FILE = "build-hash";
