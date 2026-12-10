# Principles

The rules that decide how the Loom language grows. They are true now, and [`target-language.md`](target-language.md) applies them to every construct of the planned language. When a design question has two reasonable answers, the one that keeps these rules wins.

## 1. A new language part is never the reflex answer

A new language part is never the reflex answer to a design question. A proposal first shows what existing constructs, errors and macros give, and adds a part only where that falls short and the part has been thought through as language: its name, where else it applies, what it costs to keep.

A create route answers 201 by reusing the clause an api already has for error statuses, not through a new keyword:

```text
api ShopApi has routes(of: Sales) {
  httpStatus Register -> 201
  route POST "/register" send Ordering.Register
}
```

Stdlib names (an intrinsic, a read verb such as `Account.events(id)`, a built-in type) are not grammar, but they get the same care before they are added, because `version 1` freezes them.

## 2. Domain decisions are visible source; runtime mechanism is generated and documented

Anything a domain expert would recognise as a business rule is in `.ddd` source, written by the author or by a macro. A macro writes real source that `unfold` prints; nothing is derived out of sight from a handler body, a name or a shorthand. The toolchain derives no model route: a scaffold macro writes the handler and its route as source. Only the runtime's own routes (probes, the auth handshake, `/realtime/events`, `/files`) stay automatic. How the system keeps running (delivery, retries, crash handling, the tables that hold machinery state) is generated, and the generated-system documentation describes it.

```text
ui Web has pages(of: [ShopApi]), home {
  action leave() { signOut() }          // the scaffold writes sign-out as visible source
  frame: Frame { banner: { end: Button { "Sign out", onClick: leave } } }
}
```

## 3. Declare it; don't infer it

If the compiler would have to guess, the author says it. A deployable names the api it serves, a ui names its design pack, a page with route placeholders declares its parameters, a handler that returns a value declares its result type.

Names follow one rule: a declaration of another context is written qualified (`Directory.Customer id`) inside a context, and a name is bare at root and at system level (tenancy `of Organization`, ui types, migration steps, timers).

```text
page Detail(id: Customer id) { route: "/customers/:id"  body: … }
deployable api { platform: node  contexts: [Billing]  dataSources: [st]  serves: BillingApi }
```

## 4. Refuse rather than invent

When a model collides with something the compiler needs, the compiler refuses. It does not rename, coerce or fall back. A reserved name is reserved everywhere: an author's `aggregate DeadLetter` or `enum Currency` is an error in every context, and a `Currency` is written `USD`, never `"USD"`.

## 5. Anything wrong is an error; a warning is only for the suspicious

A model that is wrong, unsafe or ambiguous is refused with an error. A warning is only for a shape that is valid and safe but probably unintended, such as a page nothing links to or a `published` mark on a root-level declaration, and for an explicit, named escape hatch the author wrote (`ignoring`, `with p = v`), which warns and is audited. A leak the author did not write is an error, with an explicit opt-out the author writes on the field or channel. A rule that can be checked deterministically is a hard gate, and "refused" means the same on every target. A knob that would do nothing does not parse.

## 6. Fail closed; only an explicit share widens

Access is denied unless something grants it. An absent claim grants nothing. Row rules only narrow, inside the tenant. Reaching rows outside one's own org takes an explicit share or a rule whose condition names that reach and is anchored on stored data, and the compiler proves a share record from the rule itself.

```ddd
policy {
  allow on Category as c where exists CategoryShare as s where s.category == c.id && s.grantee == currentUser.tenantId
}
```

## 7. Failure is a value the caller must handle

Something that can fail says so in its type, and the caller matches every arm. An error never leaves through `return`.

```ddd
let r = raw.toInt()
match r { int v => { qty := v }  ParseError e => { qty := 0 } }
```

## 8. One source of truth, rendered per target

A decision is made once, in the compiler's facts. Every target and every artefact (routes, the OpenAPI document, briefs, tests) renders it; no target re-derives it. A target that cannot render a construct refuses it honestly.

The reference pair is node (Hono) with React and the `shadcn` design pack: every construct is rendered there. The other backends and frontends are frozen. A frozen target changes only by a byte-identical refactor, by a shared change that flows into it and still passes its wire goldens, by an honest refusal, or by a security or dependency version bump, and it returns by passing the conformance gate on the corpus.

## 9. No compatibility debt before `version 1`

Every Loom model lives in this repository, so a removal or rename rewrites every model in the same change: no codemod, no deprecation step, no transition diagnostic. `version 1` is the stable language surface; from then on a breaking change needs a version bump.

## 10. Built-ins are governed like aggregates but are not source

Built-in aggregates such as `DeadLetter` and built-in types such as `ParseError` and `Currency` are ambient and opaque: they have no source an author can see or `unfold`, and the stdlib reference documents them. Access to them goes through the same rules as any aggregate, default-deny included.

```text
policy { write DeadLetter requires currentUser.role == ops }
```

## 11. A context belongs to one deployable; deployables meet at the api and at events

A context is hosted by exactly one deployable, in one schema of one of that deployable's databases, so its tables are never shared. Another deployable is asked through its api and told through events; a command never crosses a deployable. An api call inside a workflow is a durable step: a generated idempotency key, retries, a recorded result, and a final failure fails the step like any other.

```text
resource billing { for: Billing, kind: api, use: BillingApi }
```
