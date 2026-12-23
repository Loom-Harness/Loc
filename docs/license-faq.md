# Loom — License FAQ

Loom's toolchain is **proprietary** to Loom-Harness: the source is
published for viewing, and every right not granted in the
[`LICENSE`](../LICENSE) is reserved.  The code Loom generates for you is
yours, under the MIT License.

If the answer here ever conflicts with the [`LICENSE`](../LICENSE)
file, the LICENSE file is authoritative.

---

## 1. What does the LICENSE cover?

Everything in this repository: the `ddd` CLI, the Langium grammar, the
IR, the per-platform generators, the design packs, the playground, the
editor tooling, and the documentation.  This is the **generator
itself**.

You may view it, and fork it on GitHub as GitHub's Terms of Service
allow for public repositories.  Using, copying, modifying,
redistributing or deploying it needs a separate written agreement with
Loom-Harness.  You may use Loom through the services Loom-Harness
operates, such as the hosted playground, under those services' terms.

## 2. What about the code Loom *generates*?

**The output Loom generates is yours.  It is licensed to you under the
[MIT License](https://opensource.tenant/license/mit), unencumbered by the
generator's license.**

Concretely:

- Every project Loom emits — `<outdir>/api/`, `<outdir>/web_app/`,
  `<outdir>/catalog_web/`, the docker-compose.yml, the e2e suite —
  is yours to ship under whatever license your project uses.
- `ddd new` writes a `LICENSE` file at the project root containing
  the MIT grant for the generated code, alongside the `main.ddd` /
  `README.md` / `.loomignore` it scaffolds, so the posture is
  self-documenting in a project Loom started.  `ddd generate` does
  **not** write one: it emits build output into a tree you may have
  already licensed differently, and a licence it re-created after
  every delete would be the wrong default.  The grant holds either
  way: it is a property of the generator's license, not of a file in
  your output directory.
- Any small runtime helper snippets the generator embeds verbatim
  into the output (error classes, mapping helpers, page-object
  bases, etc.) are licensed **MIT OR Apache-2.0** when they ship
  inside generated projects, so you can vendor and modify them.

You are not required to attribute Loom in your generated project,
though we'd appreciate it.  You may not use the "Loom" name or
trademarks to brand your own product.

## 3. The generator emits Dockerfiles, docker-compose.yml, and infrastructure scaffolding — is that MIT too?

Yes.  Everything Loom generates — including `docker-compose.yml`,
`db-init/`, generated `Dockerfile`s, CI scaffolding,
`contracts/<deployable>.openapi.json` — is generated output and is licensed to
you under MIT.

## 4. What if I pin a generated file via `.loomignore`?

Pinning a file (see [`tools.md`](tools.md)) tells Loom to leave it
alone on subsequent regens.  Once pinned, the file is yours to edit
freely; the MIT grant from §2 still applies to whatever Loom wrote
the first time, and your modifications are yours under whatever
license you choose for your project.

## 5. Where do I send licensing questions that aren't covered here?

Open an issue on the GitHub repository, or contact the maintainers
listed in `package.json`.  Legal notices should reference the
specific part of the LICENSE file your question is about.
