# Kiln

A pottery studio's workshop booking app, written from the docs alone as an evaluation of the page language.
Node + React on shadcn, no tenancy, English and German.

- `Site` (port 3001): public pages without sign-in. Browse, search, book as a guest.
- `Desk` (port 3002): signed in. Customers see their own bookings; staff approve, plan and report.

```bash
node bin/cli.js generate system examples/kiln/main.ddd -o out --locales examples/kiln/locales
cd out && docker compose up --build
```

Dev users: `demo-role-customer`, `demo-role-staff`, `demo-role-manager` (the password is the user name).

## Written around a gap

- `Bookings` lists its routes by hand and `CreateBooking` has none: the listener of an anonymous request's
  event has no system principal, so the create cannot be gated on `currentUser.isSystem`.
- `Bookings` operations answer `Booking or TooLate` instead of using `when`: two contexts with a
  parameterless `when` in one deployable clash on `CanResult`.
- Pages do not use `now()`, scalar route parameters or a store field as a start value: the React code would
  not compile. `LocaleSwitcher` sits in a component for the same reason.
- `Listing.book` has no rate limit, because a page action cannot call the workflow that carries one.
