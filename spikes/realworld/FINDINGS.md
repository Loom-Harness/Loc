# RealWorld (Conduit) in Loom: spike findings

Spec: `gothinkster/realworld` at `specs/api/openapi.yml`, `docs/.../specifications/backend/*.md` and the hurl suite `specs/api/hurl/*.hurl`. The repo ships no backend implementation.
Loom: this checkout (`claude/gallant-thompson-qvyg87`, 6 commits behind `origin/main` at the time of the spike).

## Summary

1. **Domain fit is decent, wire fit is poor.** Of the 31 spec elements mapped below, 6 FIT, 5 need EXTERN, 16 are WORKAROUNDs (simplified or bent) and 4 are MISSING.
2. **Routes:** all 19 RealWorld operations exist at the right method and path under `/api`. But **0 of 19** match the spec's response byte for byte, for four reasons:
   - every write returns a tagged `{type, …}` union;
   - 201 is ignored for union results;
   - errors are `application/problem+json`, not `{"errors":{…}}`;
   - the auth scheme is `Bearer`, not `Token`.
   22 extra operations are also mounted (13 derived CRUD, 9 `/api/workflows/*`), some of them unsafe without hand-added gates.
3. **Line counts:** contract-faithful `model.ddd` is 491 lines; Loom-native `native.ddd` is 192 lines; the first draft was 380 lines. Both models parse with 0 errors and 0 warnings and both generate.
4. **Typecheck:** `tsc --noEmit` reports **28 errors** for `model.ddd` (24 in generated `routes.ts`/`workflows.ts` and 4 in scaffolded hatch stubs) and **1 error** for `native.ddd`. None of them was caused by the model.
5. **Silent bugs that compile:**
   - `xs.first(pred)` drops its predicate;
   - `Repo.remove` skips the `destroy` gate;
   - anonymous routes leave `currentUser` unset;
   - a repeat favorite double-counts in memory;
   - the create response carries `slug: ""`;
   - an aggregate named `User` silently becomes the `auditable` principal;
   - a `parse`-clean model crashes `generate`.

## Mapping table

The classifications are:
- **FITS:** a direct construct, nothing lost.
- **EXTERN:** hand-written hatch.
- **WORKAROUND:** expressible only by bending or simplifying. Every simplification is in this class.
- **MISSING:** not expressible.

| # | Spec element | Loom construct (`model.ddd`) | Class | Note / what was lost |
|---|---|---|---|---|
| 1 | Register `POST /users` (password, JWT issue) | `commandHandler Register { requires true }` extern | EXTERN | Credentials are "the identity provider's job, not planned" (target-language §8). Loom verifies OIDC tokens; it never issues them. |
| 2 | Login `POST /users/login` | extern `Login` | EXTERN | Same as #1. The hatch has to issue a token that Loom's own verifier (OIDC/JWKS) would accept. |
| 3 | `Authorization: Token <jwt>` | none | MISSING | The verifier accepts only `Bearer` (`www-authenticate: Bearer`). |
| 4 | `GET /user` returns `{user:{email,token,username,bio,image}}` | queryHandler that binds `authorization: header "Authorization"` and echoes it after `.replace("Bearer ","")` | WORKAROUND | `token` must echo the caller's JWT. The binding compiles, although target-language §3 says `Authorization` is "refused on both sides". |
| 5 | `PUT /user` (email, username, password, bio, image) | workflow → `Profile.updateProfile(newX?)` | WORKAROUND | `password` is dropped. `email` changes only the local copy; the IdP still owns it. |
| 6 | Profile (username, bio, image) | `aggregate Profile` + `unique (username)`, `unique (email)` | FITS | |
| 7 | `following` on profile/article reads (optional auth) | constant `false` on anonymous reads | WORKAROUND | Optional auth is MISSING (#28), so anonymous readers can't be personalised and signed-in readers aren't either. |
| 8 | Follow / unfollow | `Follow` aggregate (stamped `followerSubject`, `unique (followerSubject, followee)`) + `Following`/`Unfollowing` workflows | WORKAROUND | A commandHandler may touch one aggregate type and reads count (`loom.command-handler-multi-aggregate`), so it needs a transactional workflow plus a `ProfileResponse or NoProfile` union just to return 200 with a profile. |
| 9 | Article fields + `createdAt`/`updatedAt` | `aggregate Article with auditable` | FITS | |
| 10 | Unique slug from title; duplicate titles give distinct slugs; slug follows the title | `managed slug`, `stamp onCreate/onUpdate { slug := slugOf() }`, `unique (slug)` | WORKAROUND | A duplicate title now gets **409** instead of a distinct slug (errors_articles.hurl:120 "Duplicate titles are allowed"). A stamp can't read the table to pick a suffix. |
| 11 | `tagList: string[]` | `tagList: string[]` | FITS | Stored as a column array. |
| 12 | `favoritesCount` | `derived favoritesCount = favoritedBy.count` | FITS | |
| 13 | `favorited` | `a.favoritedBy.contains(me.id)` in signed-in reads; `false` on anonymous reads | WORKAROUND | Same cause as #7. |
| 14 | Favorite / unfavorite | `favoritedBy: Profile id[]` + ops + workflows | WORKAROUND | Same workflow+union shape as #8. See the code review for the double-count bug. |
| 15 | Comments create/list/delete, `id: integer` | `Comment` aggregate; VO field `commentId: Comment id` | WORKAROUND | Ids are UUIDs, never integers. `id` is a keyword, so a VO can't have an `id` field ("'id' is a Loom keyword…"). |
| 16 | Delete own comment | `Uncommenting` workflow with an explicit `requires c.author == me.id` | WORKAROUND | `Repo.remove` doesn't run the destroy gate (papercut P9). The model also doesn't check `c.article == a.id`; Loom didn't prompt for it. |
| 17 | Delete article that has comments → 204 (comments.hurl) | `Deleting` workflow: loop-removes up to 1000 comments, then the article | WORKAROUND | The FK is `ON DELETE RESTRICT`. Loom has no cascade for a non-contained reference, and "Deleting a referenced row → 409 `Referenced`" is "coming". |
| 18 | `GET /articles?tag=` | extern `ListArticles` | EXTERN | `this.tagList.contains(tag)` gives `loom.find-where-not-queryable … (collection op '.contains')`. |
| 19 | `?author=` | (extern, same handler) | EXTERN | Writable natively in `native.ddd` (criterion `ByAuthor`), but one handler can't branch over optional filters (`return` must be last; an optional criterion param is refused). |
| 20 | `?favorited=<username>` | (extern) | EXTERN | The natural criterion `exists Profile as u where u.username == name && this.favoritedBy.contains(u.id)` passes `parse` and then **crashes `generate`** (P7). |
| 21 | `limit`/`offset` (defaults 20/0) | `int?` + `?? 20` and `page:{offset,limit}` | WORKAROUND | `offset: int = 0` loses its default (the zod field becomes required). |
| 22 | `articlesCount` = total matching rows (pagination.hurl:53, 64) | `xs.count` | MISSING | A non-paged handler can't count the total. `paged` gives `{items,page,pageSize,total,totalPages}`, which is the wrong envelope and page-based, not offset-based. |
| 23 | Feed (followed authors, newest first) | `criterion MyFeed` (`exists Follow`) + `retrieval RecentFeed` | WORKAROUND | The filter and ordering fit. The author join is done in memory with `ps.first(p => …)`, which is **miscompiled** (P1). `articlesCount` is wrong (#22). |
| 24 | Single-key envelopes `{article}`, `{profile}`, … | `payload SingleArticle { article: ArticleView }` with VOs | WORKAROUND | A payload can't nest a response record ("'UserResponse' is a response, a transport record — it may be named as a type only as …"), so every view is re-declared as a value object. Write routes then add a `type` key, which breaks the hurl `count($.*) == 1` checks. |
| 25 | List items omit `body` | separate `ArticleListItem` VO | FITS | |
| 26 | Errors `{"errors":{field:[msg]}}` | none | MISSING | RFC 9457 problem+json is fixed. |
| 27 | 422 "can't be blank" etc. | `precondition`s / invariants → 422 | WORKAROUND | The status matches; the body shape and message keys don't. |
| 28 | Optional auth (`GET /profiles`, `/articles`, `/articles/{slug}`, comments) | none | MISSING | A route is either anonymous (the token is never read) or authenticated. |
| 29 | 201 on create/register/comment | `httpStatus Register -> 201`, … | WORKAROUND | Honoured for a plain command result; **ignored for union results** (contract and runtime both say 200). The faithful model needs unions, so every create is 200. |
| 30 | `PUT /articles/{slug}` partial update; `tagList: null` → 422 (articles.hurl:279) | `newX?` + `??` | WORKAROUND | Merge-patch is "coming". An explicit `null` and an absent field mean the same thing, so the null→422 case is lost. |
| 31 | Owner-only update/delete → 403 `{"errors":{"article":["forbidden"]}}` (errors_authorization.hurl) | `requires … currentUser` gates | FITS (status) | Body shape as in #26. The gates had to be written by hand on every derived route (see wire diff). |

Totals: FITS 6 (6, 9, 11, 12, 25, 31). EXTERN 5 (1, 2, 18, 19, 20). WORKAROUND 16 (4, 5, 7, 8, 10, 13-17, 21, 23, 24, 27, 29, 30). MISSING 4 (3, 22, 26, 28). Row 29's 201-on-union half is a missing feature, counted with the workaround.

## Wire-contract diff, route by route

The reference is `contracts/api.openapi.json`, generated from `model.ddd`, compared against `openapi.yml`. The diffs present on every route are listed once instead of being repeated in each row:
- (E) The error body is `application/problem+json`, not `GenericErrorModel`.
- (A) The auth scheme is Bearer, not `Token`.
- (U) Write routes return `{type:"<Payload>", …}`. The extra `type` key fails the hurl `$[?count($.*) == 1]` assertions.
- (S) `bio`/`image` are left out of `required` (they are nullable in the spec, but present).

| Route (spec status) | Loom | Differences beyond (E)(A) |
|---|---|---|
| `POST /users/login` (200) | extern, 200 | (U). Body `{user:{email,password}}` binds (VO). Token issuance is hand-written. |
| `POST /users` (201, 409, 422) | extern, 200 | Status **200**: the `httpStatus 201` was ignored (v1 showed served 201 while the reference contract said 200). 409 comes only from the hatch. |
| `GET /user` | 200 | The contract publishes an `Authorization` **header parameter** on the operation, which the spec doesn't have. |
| `PUT /user` | 200 | (U). Same header param. No `password`. |
| `GET /profiles/{username}` (optional auth) | 200, anonymous | `following` always false. |
| `POST /profiles/{username}/follow` | 200 | (U). Repeat follow → 409 (spec silent). |
| `DELETE /profiles/{username}/follow` | 200 | (U). |
| `GET /articles/feed` | 200 | `articlesCount` = page size. Authors are miscompiled (P1). |
| `GET /articles` (optional auth) | 200, anonymous, extern | The served Hono schema for a payload-returning queryHandler is `z.unknown()`, while the reference contract types it. `favorited` is always false. |
| `POST /articles` (201) | 200 | (U). Response `slug` is `""` (code review). |
| `GET /articles/{slug}` | 200 | `favorited`/`following` false. |
| `PUT /articles/{slug}` (200, 403) | 200 | (U). null-vs-absent lost. |
| `DELETE /articles/{slug}` (204) | 204 | Matches. Comments are removed in a loop of at most 1000. |
| `GET /articles/{slug}/comments` | 200 | Comment `id` → `commentId` (uuid string). |
| `POST /articles/{slug}/comments` (201) | 200 | (U), plus the `commentId` difference. |
| `DELETE /articles/{slug}/comments/{id}` (204) | 204 | `{id}` is a uuid, not an integer. |
| `POST /articles/{slug}/favorite` | 200 | (U). |
| `DELETE /articles/{slug}/favorite` | 200 | (U). |
| `GET /tags` | 200, extern | Matches the shape (`{tags:[…]}`), but only because it is hand-written. |
| (spec has none) | **extra operations** | 22 beyond the spec's 19 (41 in the contract). Derived CRUD (13): `/api/articles/{id}/edit`, `/{id}/unfavorite`, `/api/profiles` (+`/{id}/update_profile`), `/api/follows` ×4, `/api/comments` ×4. Plus nine `/api/workflows/*` routes that duplicate the spec routes with a JSON body. An api that lists `route`s still mounts every aggregate's derived routes. Before I gated them, `POST /api/comments` accepted a client-chosen `author` and `/api/articles/{id}/edit` had no owner check. The derived article response also exposes `favoritedBy` (every favouriter's profile id). |

**Verdict:**
- Loom cannot serve the RealWorld contract today. Paths and methods can be reproduced exactly, but 6 of 6 cross-cutting conventions differ:
  - the auth scheme;
  - the error body;
  - the single-key envelopes (the union `type` tag);
  - 201 on union results;
  - optional auth;
  - integer comment ids.
  The first five are not settable in the language.
- A team that must pass the hurl suite would hand-write the HTTP layer in front of Loom, or post-process the response. That gives up the point of the generated api.
- What a team would do: put an adapter (reverse proxy or Hono middleware) in front that
  - rewrites `Token`→`Bearer`;
  - strips `type`;
  - maps problem+json to `{"errors":…}`;
  - rewrites the statuses;
  - blocks the derived routes.
  It would still need a real IdP and the hand-written register/login, list, tags and optional-auth reads. The relevant `route … reply { … }` is marked "coming" in target-language §3, and that row fixes the success status per result record. Nothing listed as coming addresses the error body, the `Token` scheme or optional auth.

## Gaps vs the target language

| Gap | target-language.md row | When |
|---|---|---|
| Response shaping (`reply { … }`), success status per record | §3 `route … reply { … }` | coming |
| Partial update / merge patch (null vs absent) | §3 merge patch `n.patch` | coming |
| `requires true` as an explicit "anonymous" marker | §3 | coming (used today and works) |
| No built-in derived endpoints | §3 "no built-in domain endpoints" | coming. Today the derived CRUD is still mounted next to `route`s. |
| Delete a referenced row | §5 "Deleting a referenced row → 409 `Referenced`" | coming. A cascade for a non-contained reference is not planned. |
| `this.tagList.contains(tag)` / `ids.contains(col)` in a query | §6 Decided: `ids.contains(col)` and `this.name.contains(q)` | decided. Array-column membership (`this.tagList.contains(x)`) isn't covered by either form. |
| Registration, login, password, token issuance | §8 "Users, credentials, … — the identity provider's job" | not planned |
| `Token` auth scheme, optional auth, `{"errors":…}` body, integer ids, total count with offset paging, slug de-duplication | none | **no row**: not planned and not tracked |
| Runtime `Authorization` header binding | §3 says refused | it is **accepted** today (P4) |

How much of the gap is idiom and how much is missing features:
- About a third is idiom that a Loom-native design simply wouldn't have: envelopes, `commentId`, the workflow+union shape, `requires true` hatches.
- About two thirds is missing features: `Token`, optional auth, the errors body, 201 on unions, total count, array membership in queries, slug suffixing.

## Papercuts

P1. **`.first(pred)` drops the predicate (silent miscompile).** In `model.ddd:292` (the Feed), `ps.first(p => p.id == a.author).username` emits the following (`api/blog/dispatch.ts:165`). Every author becomes the first profile in the table. It compiles, and `tsc` is clean on it.
```ts
((__c) => { if (__c.length === 0) throw …; return __c[0]; })((ps)).username
```

P2. **Repeat favorite double-counts in memory.** `Article.favorite` emits `this._favoritedBy.push(by)` (`api/blog/article.ts:68-69`) with no dedupe. The join-table PK keeps the stored row unique, but the response's `favoritesCount` counts the duplicate.

P3. **An aggregate named `User` silently becomes the `auditable` principal.** `auditable` stamps `createdBy: User id` (`src/macros/prelude.ts`, `PRINCIPAL_TYPE_NAME`). With an aggregate called `User`, `created_by` became a UUID FK to `users` and was filled with the OIDC subject string. There was no diagnostic. A control model with the aggregate renamed to `Member` gave a TEXT column.

P4. **The `header "Authorization"` binding is accepted and compiles**, contradicting target-language §3 ("runtime headers (`Authorization`, …) are refused on both sides").

P5. **Contradictory workflow-result message.** "Workflow 'W': 'create' declares result type 'Article', which a workflow route cannot answer yet. Supported: … a payload record, an aggregate (answered as its response) … or a union of these with at least one 'error' variant." The message lists an aggregate and a payload as supported, but they are accepted only inside `or E`.

P6. **`transactional` both required and flagged.** A union result without `transactional` gives `loom.workflow-implicit-transaction`. With `transactional` and no mutation, the warning `loom.transactional-no-effect` fires.

P7. **`parse` passes, `generate` crashes.** `QueryEmissionRefusal … loom.query-emission-invalid … where-clause for find 'findAllByFavoritedByName'` for `exists Profile as u where u.username == name && this.favoritedBy.contains(u.id)`.

P8. **Hatch stubs don't compile.** `ddd scaffold` writes `*-handler-impl.ts` without importing the payload/response type it returns (`MultipleArticles`, `SingleUser`, `TagList`, `ArticleResponse[]`). This accounts for 4 of the 28 `tsc` errors.

P9. **`Repo.remove(x)` skips the aggregate's `destroy` `requires` gate**, while an op call in the same workflow runs its gate. A gated `destroy` is therefore bypassable from any workflow.

P10. **Anonymous routes and `currentUser`.** `policy { read X requires true }` makes a GET anonymous, and ANONYMOUS_ROUTES in `platform/auth/middleware.ts` then skips token verification entirely. A handler on that route that reads `currentUser.id` compiles and throws for every caller, including signed-in callers. There is no diagnostic.

P11. **Exists-gates are checked outside the transaction.** A workflow calling an exists-gated op runs the gate on `db`, not on `tx` (`host/workflows.ts`, `dispatchFavoriteArticle`). The doc claim that this pattern is refused with `loom.exists-outside-query` is stale: it parses and generates.

P12. **Union + VO payload emitter bugs (24 `tsc` errors).**
- `ProfileViewSchema` is used before its declaration (`routes.ts:24-27`).
- `Cannot find name 'ProfileViewSchema'` (`workflows.ts:66-69`).
- `{ ...handlerResult.article, createdAt: handlerResult.article.createdAt.toISOString() … }` spreads `unknown`, giving TS2698/TS18046 (`routes.ts:334, 390, 468, 520, 549`).

P13. **Paged handler and `currentUser`.** A paged handler over a criterion that reads `currentUser` is called without it: `conduit-api/routes.ts(109,37) Expected 5 arguments, but got 4` (`native.ddd`'s Feed; also in v1).

P14. **`DomainError` arity mismatch.** A named `precondition` only in a `create` body gives kernel `DomainError` 3-arg vs 5-arg call errors. Root cause: `src/generator/_i18n/domain-floor.ts:55` `hasDomainFloorMessages` checks `a.operations` only, not lifecycle bodies.

P15. **A VO field `string[]?` generates an `equals()` that fails TS18047.**

P16. **Query field defaults dropped.** `offset: int = 0` on a query loses its default (the zod field becomes required).

P17. **Two contract divergences:**
- A payload-returning queryHandler is served with `z.unknown()`, while the reference OpenAPI types it (`SingleArticleResponse`).
- `httpStatus R -> 201` is ignored for union results, and was served-vs-contract inconsistent for Register in v1.

P18. **`Article.create(author: <string>)` in a handler is not type-checked by Loom.** Only `tsc` caught it.

P19. **Rule-name collision text.** "Rule name 'emailLooksValid' is already used in 'User' — … share one rule namespace per owner" is reasonable, but the namespace spans create preconditions, op preconditions and invariants, which is surprising.

P20. **Native-style refusals that block the obvious idiom:**
- `allow write own` gives `loom.policy-target-not-tenant-owned` ("A write rule composes with the tenant floor, so it applies only to tenant-owned aggregates."). Ownership without tenancy has no row rule.
- `crudish(requires: P)` gives `loom.default-deny-ungated` (a parameterless policy can't read the row).
- `group by` over a `string[]` gives `loom.projection-columnless-source`.
- `scaffoldPaged` requires `requires:` even when `read X requires true` is present.

P21. **Docs nit.** target-language says a commandHandler "changes one aggregate type", but reads count too (`loom.command-handler-multi-aggregate`). "touches" would be the accurate word.

## Idiomatic redesign (`native.ddd`, 192 lines vs `model.ddd` 491)

What changed:
- **Identity.** Profiles use `auditable` `createdBy` as the owner. There are no `subject` fields or stamps, and `Follow`, `Favorite` and `Tagging` are their own aggregates with `unique (createdBy, X)`. This replaces `favoritedBy: Profile id[]` and `tagList: string[]`, so tag and favourite filters become `exists` criteria (`Tagged`, `FavoritedBy`), and the tag cloud and favourite counts become `projection`s with `group by`/`count`.
- **Reads.** Five `scaffoldPaged(of: …)` + `scaffoldPagedApi` replace six hand-written queryHandlers and the extern list. The extern count drops from 4 to 2 (register/login are now just the IdP).
- **Writes.** The lifecycle runs on the derived routes with `requires createdBy == currentUser.id` gates. There are no workflows, no unions and no envelopes.
- **Auth.** `denyByDefault` with `policy Anyone()` / `SignedIn()`.

Effects:
- **Shorter and clearer:** 61% fewer lines, and no workflow ceremony for a one-row write.
- **Classification changes:**
  - Tag/author/favorited filters: EXTERN → FITS.
  - Tags: EXTERN → FITS (projection).
  - Follow/favorite writes: WORKAROUND → FITS (a plain `create`/`destroy` with `unique`).
  - Total count: MISSING → FITS (`paged` total), but in Loom's envelope.
- **Wire:** further from RealWorld. The routes are `/api/articles/{id}` (uuid, not slug), `/api/favorites` and `POST /api/taggings`. The responses are flat response records, `paged` envelopes and `{items,…}`. Native Loom doesn't approximate the contract; it replaces it.
- **Still wrong:**
  - The slug is a client param, with no derivation.
  - Owner checks on create need an `exists Profile` gate.
  - `tsc` has 1 error (P13).

Idioms that felt wrong:
- No `own` without tenancy (P20).
- `crudish` couldn't take the ownership gate, so the lifecycle was written by hand anyway.
- `requires true` on every projection.
- Modelling a tag as an aggregate (`Tagging`) just to make it queryable is a persistence decision leaking into the domain. `tagList` as a value list is the natural domain shape, and Loom can't query it.

## Where Loom adds quality

Each point was checked against `openapi.yml`, the backend docs and the hurl suite. Points the spec already covers are excluded: ownership (errors_authorization.hurl), slug uniqueness (endpoints.md:191), a delete with comments (comments.hurl), the meaning of `articlesCount` (pagination.hurl:53), ordering (endpoints.md:132, 140) and blank fields on create (errors_articles.hurl).

**(a) Guarantees the spec leaves unspecified that the generated code pins down:**
1. **Lost updates on an article are refused.** `save` is versioned (`where rowVersion == expected`, `ConcurrencyError` → 409, `article.repository.ts:79-80`). The spec says nothing about concurrent edits. The cost is that two concurrent *favorites* of one article also conflict (code review).
2. **A repeat favorite never creates a second row.** The join-table PK is `(article_id, profile_id)` with `onConflictDoNothing` (migration lines 37-42). No hurl test covers a repeat favorite, and the spec is silent. This holds at the row level only; the in-memory count is wrong (P2).
3. **A repeat follow can't create a duplicate edge.** `unique (followerSubject, followee)` gives 409. The spec and tests are silent; a team may prefer an idempotent 200.
4. **Title stays non-blank on update.** In `model.ddd` this is an explicit `precondition` (which also works around P14); in `native.ddd` it is an aggregate invariant checked after every operation. errors_articles.hurl tests blank fields on **create** only; nothing tests `PUT` with `"title": ""`. Credit Loom's invariant model for making this the default place to write it. Loom doesn't infer it.
5. **Referential integrity is a schema fact.** A comment's article and author and a follow's followee are FKs (`ON DELETE RESTRICT`). The spec has no rule about orphans; it only tests the article-delete case.

**(b) Holes the modelling exposed in the spec:**
1. **Slug collision on update.** The spec says the slug follows the title (endpoints.md:189) and must be unique (endpoints.md:191). It doesn't say what happens when a title change maps to an existing slug, or whether old slugs keep resolving. Loom's `unique (slug)` made this visible as a 409 path. The spec, through the duplicate-title rule, implies a re-suffix instead.
2. **A comment id under the wrong article.** `DELETE /articles/{slug}/comments/{id}` doesn't say what happens if `{id}` belongs to a different article. The hurl suite only tests an unknown id (errors_comments.hurl:80, 88). My model has the same hole (`model.ddd:419-425` doesn't check `c.article == a.id`); Loom didn't flag it.
3. **Optional auth with an invalid token.** Optional-auth endpoints (endpoints.md:86, 132, 221) don't say whether a bad or expired token gives 401 or is ignored. Loom's binary anonymous/authenticated routes (P10) forced the question.
4. **Self-follow and self-favorite** are unspecified and untested. I did not model a refusal, so this is no Loom advantage; it is listed only as a hole.

No Loom diagnostic pointed at any spec hole; each came from a modelling decision.

## Code review: reference implementation vs generated

**There is no reference implementation.** `gothinkster/realworld` contains specs, docs, hurl/bruno tests and e2e helpers only, so this review judges the generated code against the spec and tests alone.

Slice reviewed: articles + favourite/unfavourite, covering the endpoint, validation, ownership, persistence, count and schema.

**Size of the slice:**
- `.ddd` behind it: about 60 lines (`model.ddd:82-131` Article, `362-391` the two workflows, `469-470` routes, plus the shared VOs).
- Generated TS: about 1,150 lines, made of
  - `blog/article.ts` (127);
  - `blog/article.repository.ts` (180);
  - `conduit-api/article.routes.ts` (192);
  - the favourite parts of `conduit-api/routes.ts` (about 60) and `host/workflows.ts` (about 120, including the duplicate `/workflows/favoriting` and `/unfavoriting` routes at 597 and 651);
  - the article schema and migration (`migrations/contexts/Blog/20260101000000_blog_initial.sql:17-44`).
- A hand-written Hono+Drizzle slice for the same spec would plausibly be 150-250 lines.

**Readability:**
- Typed and consistently structured.
- Noisy: repeated `as unknown as` casts, `inspect` getters, and a whole-aggregate load and save to add one join row. `article.repository.ts:84-95` re-reads and diffs the entire `article_favorited_by` set on every save.

**Correctness and safety:**
- **Ownership: OK on the spec routes. Unsafe on the derived ones unless gated by hand.**
  - `/api/articles/{id}/unfavorite` takes a `by` body and is safe only because I added `exists Profile … p.subject == currentUser.id` (`article.routes.ts:131`).
  - Without that, any user could unfavorite for anyone.
  - The derived `ArticleResponse` leaks `favoritedBy` (`article.routes.ts:52`).
- **Favourite uniqueness:** the DB is safe (PK + `onConflictDoNothing`), but the response is wrong on a repeat:
  ```ts
  public favorite(by: Ids.ProfileId): void {
    this._favoritedBy.push(by);      // article.ts:68-69, no dedupe
  ```
  so a second POST returns `favoritesCount` one too high.
- **Concurrency:** each favourite bumps the article's `rowVersion` (`article.repository.ts:79`). Two users favouriting the same article at once give one of them a 409 `ConcurrencyError`. A hand-written `INSERT … ON CONFLICT DO NOTHING` has no such contention.
- **Gate outside the transaction** (`host/workflows.ts`, `dispatchFavoriteArticle`):
  ```ts
  await db.transaction(async (tx) => {
    const profiles = new ProfileRepository(tx, __deferred);
    …
    if (!(((await new ProfileRepository(db, events).existsForArticleFavorite0(me.id, currentUser)) !== null))) throw new ForbiddenError(…);
  ```
  The gate is redundant here (`me` was just loaded by subject) and reads on a second connection.
- **Slug uniqueness under concurrency:** a unique index (`articles_slug_uq`), so it is race-safe. But a duplicate title gives 409, against the spec.
- **Create response:** the slug is stamped onto the *row* only (`platform/audit-stamp.ts:31`: `return { ...row, slug: aggregate.slugOf(), createdAt: new Date(), … }`). The response is built from the in-memory aggregate, so `POST /articles` returns `slug: ""` and an in-memory `createdAt` that differs from the stored one.
- **Boundary validation:**
  - Path params get only a NUL-byte refine.
  - Body fields are zod-typed.
  - Blank-field checks are domain preconditions (422 problem+json, not the spec's body).
- **Error responses:** 403/404/409/422 statuses are right; every body is the wrong shape for the hurl suite (`$.errors.article[0] == "forbidden"`).
- **Dead code in the handler:** each favourite route has a dead branch: `if (workflowResult.type === "NoProfile") throw __rollback;` runs on a value that was just set to `"SingleArticle"`.

**Typecheck:** `npm install && npx tsc --noEmit` in `realworld-out/api`:
- **28 errors**: `conduit-api/routes.ts` 21, `host/workflows.ts` 3, hatch stubs 4 (P8, P12).
- The project does **not** build as generated.
- `native.ddd` output has 1 error (P13).

Not done: booting the stack or running the hurl suite against it. The suite would fail at `Token` auth before any route logic runs.

## Files and generate results

| File | Role |
|---|---|
| `/home/user/Loc/spikes/realworld/model.ddd` | Contract-faithful model (491 lines). `ddd parse`: 0 errors, 0 warnings. |
| `/home/user/Loc/spikes/realworld/native.ddd` | Loom-native redesign (192 lines). `ddd parse`: 0 errors. |
| `/home/user/Loc/spikes/realworld/FINDINGS.md` | This file. |
| `/tmp/claude-0/s/396253037709/scratchpad/model-v1.ddd` | First draft (380 lines): flat responses, `-> handler` routes. |
| `/tmp/claude-0/s/396253037709/scratchpad/spikes/realworld-out/` | `generate system` of `model.ddd`. 211 files + 4 hatch stubs from `ddd scaffold`. Deployables: `api` (node, port 3000, auth required) and `web` (React/shadcn, port 3001). `contracts/api.openapi.json`, `asyncapi.yaml`, `messages.en.json`. `tsc`: 28 errors. |
| `/tmp/claude-0/s/396253037709/scratchpad/spikes/realworld-native/` | `generate system` of `native.ddd`. `tsc`: 1 error. |
| `/tmp/claude-0/s/396253037709/scratchpad/exp/` | Small refusal and acceptance experiments (optional criterion params, nested responses, VO nesting, workflow results, query defaults). |
