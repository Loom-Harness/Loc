# Spike for #7879: label flow for `mask unless`

Throwaway, not for merge. Evidence for the design note on #7879.

- `mask-flow.ts.txt`: the prototype. To run it, copy it to `src/ir/enrich/mask-flow.ts` on the head of #7861 and run `npx tsc -b`.
- `hard.mjs.txt`, `hard2.mjs.txt`: write the 56 probe models and what each must answer, into the directory named by `D`.
- `measure.mjs.txt`: runs the prototype and the validator over the files in `LIST` (one shard per process).
- `hardshow.mjs.txt`, `show.mjs.txt`: print the results.

The paths inside the scripts name the container they ran in.
