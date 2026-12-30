The address of a stored file opens for whoever may read it, in the four cases of #9112.

Fixes #9112

**Not armed: it gets an attack review first. Stacked on #9107**, so until that lands this diff shows its files too. Only the last commit is this PR's.

The server writes the right tenant into the address when it answers:

| The value | The tenant its address names |
|---|---|
| a file on a row of a tenant | the row's own, whoever reads it |
| a file on a row that a policy lets other tenants read | the reader's, as before |
| a value the handler has just saved | the one the save ran in |
| any other value | the request's, as before |

```ddd
commandHandler PinThere(cmd: PinThere): PinnedResponse {
  with currentTenant = cmd.org { let n = Note.create(text: "there", attachment: cmd.file) }
  return PinnedResponse { file: cmd.file }     // opened nothing: it named the request's tenant
}
```

```ts
// note.wire.ts
attachment: { ...note.attachment, url: fileAddress(note.attachment, currentUser, note.tenant) }
// platform/file-address.ts
const tenant = rowTenant ?? savedIn.get(file) ?? user?.operatingTenant ?? null;
```

1. **`HEAD`** reads a link's tenant as `GET` does.
2. **A handler that saves in a `with currentTenant` block and answers the same value.** The save remembers the tenant for that object (`savedIn`, a `WeakMap`). It is the server's own note: nothing a client sends can set it.
3. **A read with `ignoring tenantOwned`.** Each row's file names the row's tenant.
4. **`tenant: user.<claim>`.** An address that is kept, in a recorded change or an event, always names its tenant, because others read it.

There is **no second lookup at download**: the download route and its checks are unchanged. An earlier version had one. This covers the four cases without another way in.

**What a reader now sees.** With `ignoring tenantOwned`, the address shows the id of the row's tenant. It opens for a member of that tenant only.

**Not covered.** A row of an aggregate that a policy shares, when a handler reads it with `ignoring tenantOwned`: its address names the reader's tenant, as today, because the serializer cannot tell the two reads apart.

## Checks

- `file-link.mjs`, 189 of 189, for the header, path and claim sources. It covers each case, a row shared into the reader's tenant, and a non-member, who gets 403 or 404 at these addresses.
- On #9107 without this change, 19 of the then 186 checks fail, each case among them.
- Mutations: without the row's tenant, without the save's note, and without the exception for shared rows, the matching checks fail.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01EvP37F75F6VjPCPeYapMUa
