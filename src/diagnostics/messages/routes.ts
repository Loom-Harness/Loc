// The `routes` family of the diagnostic-message catalog: an api's routes — the
// record a route sends, its handler, its path placeholders and its binding block.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["route"] as const;

export const messages = {
  "loom.route-path-invalid": (p: { method: unknown; path: unknown; wanted?: unknown }) =>
    `\`route ${p.method} "${p.path}"\` is not a path of the api. ` +
    (p.wanted
      ? `Write \`"${p.wanted}"\`.`
      : "A path starts with `/`, writes a parameter as `{id}` and has no query."),
  "loom.route-get-command": (p: { name: unknown; path: unknown; command: unknown }) =>
    `api '${p.name}' sends the command '${p.command}' on \`GET ${p.path}\`, and a GET may be repeated or prefetched. Use POST, or make it a query.`,
  "loom.route-operation-duplicate": (p: {
    name: unknown;
    first: unknown;
    second: unknown;
    handler: unknown;
    operationId: unknown;
  }) =>
    `Deployable '${p.name}' serves routes '${p.first}' and '${p.second}', which both reach ` +
    `${p.handler}, so its OpenAPI document would publish operationId '${p.operationId}' twice.  ` +
    `An operation is named by the handler its route reaches: keep one of the routes, or give the ` +
    `second its own handler.`,
  "loom.route-operation-duplicate#start": (p: {
    name: unknown;
    first: unknown;
    second: unknown;
    other: unknown;
    handler: unknown;
    operationId: unknown;
  }) =>
    `Deployable '${p.name}' serves routes '${p.first}' and '${p.second}', which reach ${p.other} ` +
    `and ${p.handler}, so its OpenAPI document would publish operationId '${p.operationId}' twice.  ` +
    `A workflow's own route is named by the record its create catches, and any other operation by ` +
    `what its route reaches (the handler, or the workflow it starts): rename one of the two.`,
  "loom.route-tenant-param-reserved": (p: { api: unknown; path: unknown }) =>
    `api '${p.api}': route '${p.path}' binds a query parameter named \`tenant\`, which a link-only ` +
    'route reads as the tenant switch.  Give the field another wire name (`query "…"`).',
  "loom.route-path-reserved": (p: {
    api: unknown;
    route: unknown;
    served: unknown;
    address: unknown;
  }) =>
    `api '${p.api}': route '${p.route}' is served at '${p.served}', which reaches '${p.address}', an ` +
    `address the generated runtime keeps for its own routes. Give the route another first segment.`,
  "loom.route-path-reserved#beside": (p: { api: unknown; route: unknown }) =>
    `api '${p.api}': '${p.route}' is the name of a route the generated runtime answers beside ` +
    `'/api'. Give the route another path.`,
  "loom.route-path-reserved#aggregate": (p: { name: unknown; address: unknown }) =>
    `aggregate '${p.name}' would be served at '${p.address}', an address the generated runtime ` +
    `keeps for its own routes. Declare another plural for it in the 'language' dictionary, or ` +
    `rename it.`,
  "loom.route-send-record": (p: { label: unknown; record: unknown; context: unknown }) =>
    `route '${p.label}' sends '${p.context}.${p.record}', but '${p.context}' declares no \`command\` or \`query\` record named '${p.record}'.`,
  "loom.route-send-record#scaffolded": (p: { label: unknown; record: unknown; context: unknown }) =>
    `\`has routes(of: …)\` routes '${p.label}' to '${p.context}.${p.record}', but '${p.context}' declares no \`command\` or \`query\` record named '${p.record}'. ` +
    `Give '${p.context}' \`has handlers\`, or write the record and its handler. To serve the api without this route, write its routes out in place of \`has routes\`.`,
  "loom.route-send-record#by-name": (p: { context: string; name: string; records: string }) =>
    `\`has routes(of: …)\` routes the requests of '${p.name}', but the header of '${p.context}' names its handlers one by one and leaves '${p.name}' out, so nothing takes ${p.records}. ` +
    `Add \`handlers(of: ${p.name})\` to it, or write the records and their handlers.`,
  "loom.route-handler-mismatch": (
    p: Record<"context" | "record" | "aggregate" | "subject", unknown>,
  ) =>
    `\`has routes(of: …)\` would route a request for one ${p.aggregate} to '${p.context}.${p.record}', whose \`id\` names a ${p.subject}. ` +
    `Rename '${p.record}' and its handler, or write the route for ${p.aggregate} in the api.`,
  "loom.route-handler-mismatch#ambiguous": (
    p: Record<"context" | "operation" | "aggregate" | "names" | "route", unknown>,
  ) =>
    `\`has routes(of: …)\` cannot tell which handler of '${p.context}' serves '${p.aggregate}.${p.operation}': ${p.names} both take the id of one. ` +
    `Say it in the api: \`${p.route}\`.`,
  "loom.route-send-record#internal": (p: { label: unknown; record: unknown; operation: unknown }) =>
    `route '${p.label}' sends '${p.record}', but '${p.operation}' is an internal operation: ` +
    `workflows, listeners and handlers call it, and no route may.`,
  "loom.route-send-placeholder": (p: { label: unknown; record: unknown; placeholder: unknown }) =>
    `route '${p.label}' sends '${p.record}', but its path placeholder '{${p.placeholder}}' names no field of '${p.record}'. A path placeholder binds the record field of the same name.`,
  "loom.route-send-binding#unknown-field": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
  }) => `route '${p.label}' binds '${p.field}', which is not a field of '${p.record}'.`,
  "loom.route-send-binding#raw-body-twice": (p: { label: unknown; record: unknown }) =>
    `route '${p.label}' binds the raw body to more than one field of '${p.record}'; a request has one body.`,
  "loom.route-send-binding#path-field": (p: { label: unknown; field: unknown }) =>
    `route '${p.label}' binds '${p.field}' in its binding block, but its path placeholder '{${p.field}}' binds it too. Bind each field once.`,
  "loom.route-send-binding#raw-body-type": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
  }) =>
    `route '${p.label}' binds the raw body to '${p.record}.${p.field}', which is not a byte string. Declare it \`${p.field}: bytes(max: N)\` — the maximum is the largest body the route reads.`,
  "loom.route-send-binding#header-type": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
    header: unknown;
  }) =>
    `route '${p.label}' binds header "${p.header}" to '${p.record}.${p.field}', which is not a \`string\`. A header is text: declare the field \`string\` (or \`string?\` when the header may be absent).`,
  "loom.route-send-binding#runtime-header": (p: {
    label: unknown;
    field: unknown;
    header: unknown;
  }) =>
    `route '${p.label}' binds '${p.field}' to header "${p.header}", which the runtime reads or writes itself (credentials, the tenant switch, request dedupe, tracing, framing). Bind the field to a header of its own, or drop the binding.`,
  "loom.route-send-binding#wire-twice": (p: { label: unknown; where: unknown }) =>
    `route '${p.label}' binds ${p.where} to more than one field. Each request part binds one field.`,
  "loom.route-send-binding#path-missing": (p: { label: unknown; field: unknown; wire: unknown }) =>
    `route '${p.label}' binds '${p.field}' to path "${p.wire}", but its path has no placeholder '{${p.wire}}'. Add the placeholder to the path, or bind the field elsewhere.`,
  "loom.route-send-binding#scalar-type": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
    where: unknown;
  }) =>
    `route '${p.label}' binds ${p.where} to '${p.record}.${p.field}', which one text value cannot carry. A path, query or form value binds a scalar, an id or an enum (optional only on a query or form value), not a list, a record, \`bytes\` or \`money\`.`,
  "loom.route-send-binding#part-type": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
    wire: unknown;
  }) =>
    `route '${p.label}' binds part "${p.wire}" to '${p.record}.${p.field}', which is neither \`bytes(max: N)\` nor \`string\`. A multipart part carries a file's bytes or a text value; an app stores its own files with \`File\` and \`/files\`.`,
  "loom.route-send-binding#form-method": (p: { label: unknown; method: unknown; where: unknown }) =>
    `route '${p.label}' binds ${p.where}, but a ${p.method} request carries no body. Use POST, PUT or PATCH.`,
  "loom.route-send-binding#raw-body-form": (p: { label: unknown }) =>
    `route '${p.label}' binds both the raw body and a form field or part; a request has one body. Keep one of them.`,
  "loom.route-send-binding#form-json-field": (p: {
    label: unknown;
    record: unknown;
    fields: unknown;
  }) =>
    `route '${p.label}' binds a form field or part, so the request body is a form, not JSON — but '${p.record}' field '${p.fields}' would ride a JSON body. Bind it with \`form "…"\`, a header, a query parameter or a path placeholder.`,
  "loom.route-send-binding#raw-body-method": (p: { label: unknown; method: unknown }) =>
    `route '${p.label}' binds the raw body, but a ${p.method} request carries no body. Use POST, PUT or PATCH.`,
  "loom.route-send-binding#raw-body-json-field": (p: {
    label: unknown;
    record: unknown;
    fields: unknown;
  }) =>
    `route '${p.label}' binds the raw body, so the request body is those bytes, not JSON — but '${p.record}' field '${p.fields}' would ride a JSON body. Bind it to a header or a path placeholder.`,
  "loom.route-send-handler#none": (p: { label: unknown; record: unknown; kind: unknown }) =>
    `route '${p.label}' sends '${p.record}', but no ${p.kind === "query" ? "queryHandler" : "commandHandler"} takes '${p.record}' as its only parameter. Declare its one handler.`,
  "loom.route-send-handler#several": (p: { label: unknown; record: unknown; handlers: unknown }) =>
    `route '${p.label}' sends '${p.record}', which '${p.handlers}' all catch. A record has exactly one handler.`,
  "loom.route-param-undecodable#event": (p: {
    label: unknown;
    handler: unknown;
    param: unknown;
    record: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes '${p.param}: ${p.record}', an event.  A request body shaped as an event would let any caller forge a fact the system raises.  Declare a \`command\` or \`payload\` record with the fields the caller sends.`,
  "loom.route-param-undecodable#variant": (p: {
    label: unknown;
    handler: unknown;
    param: unknown;
    record: unknown;
    variant: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes '${p.param}: ${p.record}', whose variant '${p.variant}' cannot be read from a request body.  A union a route takes holds records, value objects and scalars: replace an aggregate with its '<Aggregate> id', list a nested union's variants in this one, and take a list of value objects instead of a list of records.`,
  "loom.route-param-undecodable#nested": (p: {
    label: unknown;
    handler: unknown;
    param: unknown;
    record: unknown;
    nested: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes '${p.param}: ${p.record}', and '${p.nested}' is the answer the server gives for an aggregate or part, not a request.  Declare a \`command\` or \`payload\` record with the fields the caller sends.`,
  "loom.route-param-undecodable#source": (p: {
    label: unknown;
    handler: unknown;
    param: unknown;
    record: unknown;
    from: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes '${p.param}: ${p.record}' from the ${p.from}, which carries text, not a record.  Use a method with a body (\`POST\` / \`PUT\` / \`PATCH\`), or take the record's values as scalar parameters.`,
  "loom.route-param-undecodable#path-list": (p: {
    label: unknown;
    handler: unknown;
    field: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes the list '${p.field}' from the path, whose placeholder holds one value.  Leave '{${p.field}}' out of the path: a \`GET\` or \`DELETE\` route reads a list from a repeated query key, any other from its body.`,
  "loom.route-param-undecodable#value-object": (p: {
    label: unknown;
    handler: unknown;
    param: unknown;
    record: unknown;
    from: unknown;
  }) =>
    `route '${p.label}': handler '${p.handler}' takes '${p.param}', a '${p.record}' value object, from the ${p.from}: a path or query value binds a scalar, an id or an enum.  Use a method with a body (\`POST\` / \`PUT\` / \`PATCH\`), or take the value object's fields as scalar parameters.`,
  "loom.route-reply#no-record": (p: { label: unknown; handler: unknown }) =>
    `route '${p.label}' has a \`reply\` block, but '${p.handler}' returns no declared record. A reply maps the fields of a \`response\` or \`payload\` record the handler returns.`,
  "loom.route-reply#unknown-field": (p: { label: unknown; record: unknown; field: unknown }) =>
    `route '${p.label}' replies with '${p.field}', which is not a field of '${p.record}'.`,
  "loom.route-reply#field-twice": (p: { label: unknown; field: unknown }) =>
    `route '${p.label}' binds '${p.field}' more than once in its \`reply\` block. Bind each field once.`,
  "loom.route-reply#media-type": (p: { label: unknown; mediaType: unknown }) =>
    `route '${p.label}' answers a raw body of media type "${p.mediaType}", which is not a \`type/subtype\` media type ("text/csv", "application/pdf"). A \`string\` body gets its charset from the runtime.`,
  "loom.route-reply#raw-body-type": (p: { label: unknown; record: unknown; field: unknown }) =>
    `route '${p.label}' answers '${p.record}.${p.field}' as the raw body, but it is neither \`bytes(max: N)\` nor \`string\` (sent as UTF-8).`,
  "loom.route-reply#raw-body-twice": (p: { label: unknown }) =>
    `route '${p.label}' answers more than one field as the raw body; a response has one body.`,
  "loom.route-reply#header-name": (p: { label: unknown; header: unknown }) =>
    `route '${p.label}' answers header "${p.header}", which is not an HTTP header name.`,
  "loom.route-reply#runtime-header": (p: { label: unknown; field: unknown; header: unknown }) =>
    `route '${p.label}' answers '${p.field}' in header "${p.header}", which the runtime writes itself (credentials, cookies, tracing, framing; the file name goes through \`attachment\`). Use a header of its own.`,
  "loom.route-reply#header-twice": (p: { label: unknown; header: unknown }) =>
    `route '${p.label}' answers header "${p.header}" from more than one field.`,
  "loom.route-reply#header-type": (p: {
    label: unknown;
    record: unknown;
    field: unknown;
    header: unknown;
  }) =>
    `route '${p.label}' answers '${p.record}.${p.field}' in header "${p.header}", but one header carries one scalar, id or enum value, not a list, a record, \`bytes\` or \`money\`.`,
  "loom.route-reply#attachment-type": (p: { label: unknown; record: unknown; field: unknown }) =>
    `route '${p.label}' names the attachment after '${p.record}.${p.field}', which is not a \`string\`.`,
  "loom.route-reply#attachment-twice": (p: { label: unknown }) =>
    `route '${p.label}' names more than one \`attachment\` field; a response has one file name.`,
  "loom.route-reply#unbound-field": (p: { label: unknown; record: unknown; fields: unknown }) =>
    `route '${p.label}' answers a raw body, so no JSON remains to carry '${p.record}' field '${p.fields}'. Bind it to a header or the attachment, or drop it from the record.`,
  "loom.route-reply#redirect-body": (p: { label: unknown; record: unknown; fields: unknown }) =>
    `route '${p.label}' answers a redirect, which carries no body, so '${p.record}' field '${p.fields}' must be a response header. Bind it with \`header "…"\` (the target with \`header "Location"\`), or drop it from the record.`,
} satisfies Record<string, MessageEntry>;
