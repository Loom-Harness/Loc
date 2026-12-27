# Walking a generated app

A walk uses a generated app the way two or three impatient people would, and
compares what the page says with what the api stored. It finds what the test
suites do not ask. Node with React on `shadcn` only.

## Set up

```bash
npx tsc -b
node test/walk/host.mjs test/walk/models/hr.ddd 5941 test/walk/people.json   # wait for READY
node my-walk.mjs                                                             # imports ./test/walk/lib.mjs
```

Run one or two apps at a time: each build takes about 1 GB. A model with
`auth { … }` needs the people file, one without takes none. Look at the api with
`curl` or `page.evaluate(fetch)`: the claim "saved" is worth nothing until the
stored row says so.

`people.json`: `ann` (staff) and `mia` (staff with one permission) and `adm` (hr)
in one organisation, `bob` (hr) in another. `hr.ddd` shows how a sample on another
backend is moved to node with a sign-in.

## What to do on every page

| Do | Look for |
|---|---|
| Browser zone Pacific/Auckland, and America/New_York with `de-DE` | a time or date that moves |
| Open an update form and save it unchanged | any field that differs (compare the JSON) |
| Fill only the required fields | an optional one that blocks the form or stores `""`, `0`, `[]` |
| Double click every submit | two records |
| `loseFirstAnswer`, then press again | two records, or your own change blamed on someone else |
| The same, then go away, come back and mean it | a second write that is swallowed |
| `slow` a save, then press Back or open another record | being pulled back, or a write to the wrong record |
| `slow` an upload, then save; pick two files | a record without the file, or with the first one |
| Two tabs on one record, both save | the first change gone without a word |
| Leave a dialog open, change the record elsewhere, `comeBack` | the old values saved over the new ones |
| Sign in as someone else in another tab, then write in the first | a write or a read under the wrong name, a kept draft |
| Ask for each masked field: list, detail, picker, sort, filter, the text of a refusal | the value, or a different answer that tells it |
| Another organisation's id in the address and in a request | anything but 404 |
| Unknown id, malformed id, unknown path | an empty page |
| `ddd i18n init <model> en-XA`, switch to it | plain English: it bypassed the catalog |
| 360 px wide | content outside the screen |

Before calling something a bug, read the reference and search the issues: several
surprises are written rules (a blank optional text is no value, a caller who
cannot read a masked field cannot change it).

A bug that loses, changes or shows data to the wrong person gets a browser test
under `test/behavioral/`, and the test is run once without the fix. A leak is
reported by message, never on GitHub.

## Mistakes that cost time

- Editing `src/` while tests or a host use the same checkout: use a second worktree.
- Two UI runs starting at once: both install system packages, and one fails on the lock.
- A page's reads count as fresh for 5 s: wait before `comeBack`.
- A test that ends signed in as somebody else changes what the next one proves.

## Models here

- `every-type.ddd`, `nested-and-json.ddd`: a field of each type, optional, listed and nested.
- `files.ddd`: a required and an optional file behind a role.
- `flow.ddd`: a workflow with an instance page, one without, and texts to translate.
- `hr.ddd`: roles, masks, two organisations.

Also walked: the samples in `web/src/examples` and `examples`, `journey/`, the
`ddd new` templates, and five ported models.

## Not covered

- A file of the wrong type, a cancelled file dialog, changing a stored file and
  then opening the old link.
- The back button restoring a page from the browser's cache (only the event was
  simulated), and a tab that was offline while someone else signed in.
- Live events while the page is slow or signed out, and several browsers on one
  live list.
- Many rows: nothing over a few hundred, no long session, no memory check.
- Firefox, Safari, touch, keyboard only, a screen reader, right-to-left languages.
- An app update while a page is open (old page, new api) and a migration with data.
- The MikroORM build, a real identity provider, S3, a broker, two api processes.
- Payment-like flows over more than one deployable.
- Every frontend and backend other than React and node.
