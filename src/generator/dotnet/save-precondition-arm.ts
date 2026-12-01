// The `DomainExceptionFilter` arm answering a failed save-time precondition.
//
// A repository's guarded write raises `SavePreconditionException(<error>, …)`
// when its `UPDATE … WHERE` / `DELETE … WHERE` matched no row.  The declared
// error's problem document is the shared `savePreconditionProblems`
// (`src/generator/_persistence/save-precondition-sql.ts`); the filter spells it.

export {
  type SavePreconditionProblem,
  savePreconditionProblems,
} from "../_persistence/save-precondition-sql.js";
