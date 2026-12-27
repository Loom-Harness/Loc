# D-FORBIDDEN-DETAIL-DEV-ECHO — a 403 never names its gate

**Reference:** [ch 17 § `requires`](../language-reference/17-auth.md#requires--the-authorization-gate-http-403)

**Status:** PINNED (owner ruling). DSL source never appears in a response.

**The 403 body.** Every `requires` gate throws `Forbidden: <gate source>`.
That text goes to the backend's `forbidden` log line and nowhere else. The RFC
7807 `detail` is the constant `Forbidden` on every deployable, and the body
carries the catalog `code` `problem.forbidden` for a client to localize by. A
`.ddd` predicate is the model's internals, and the log line already serves a
developer. Every forbidden response funnels through one place per backend (node
`ForbiddenError.detail`, .NET `DomainExceptionFilter`, Java
`ApiExceptionAdvice`, Python `install_error_handlers`, Phoenix
`ProblemDetails.problem_response/4`). The Phoenix LiveView create form's denial
flash follows the same rule.

**Enforced by:** `test/generator/forbidden-detail-echo.test.ts`
