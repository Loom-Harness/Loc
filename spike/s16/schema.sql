CREATE TABLE IF NOT EXISTS ledger._workflow_run (
    id uuid PRIMARY KEY,                 -- run id: the effectKey / sent-command-id base (row 403)
    workflow text NOT NULL,
    handler text NOT NULL,               -- 'create' | 'on:<Event>'
    instance_id uuid,                    -- null for a stateless reaction (row 445)
    tenant text,                         -- null for a crossTenant-started run (row 398)
    origin jsonb,                        -- short principal copy (row 365)
    start_message_id uuid UNIQUE,        -- inbox message that started it: a redelivery is a no-op
    status text NOT NULL,                -- running|waiting|undoing|done|failed|failed-to-undo
    direction text NOT NULL,             -- forward|backward
    position int NOT NULL,               -- ordinal of the newest committed (forward) / not-yet-undone (backward) step; -1 = none
    saved jsonb NOT NULL,                -- inputs + lets live across a step boundary (undoInputs ∪ resume inputs)
    steps jsonb NOT NULL DEFAULT '[]',   -- [{ordinal,name,state:committed|undone|failed,attempt,at}] for W.instance(id)
    failure jsonb,                       -- {step, problem} -> the problem+json "step" member (row 590)
    waiting_on uuid,                     -- outbox message id of a cross-db send awaiting Done/Rejected/Exhausted
    attempt int NOT NULL DEFAULT 1,
    lease_owner text, lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
