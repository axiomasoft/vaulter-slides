CREATE TABLE v_slides_commands (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    tenant_id varchar(64) NOT NULL,
    document_id uuid NOT NULL REFERENCES v_documents(id) ON DELETE CASCADE,
    subject_type text NOT NULL CHECK (octet_length(subject_type) BETWEEN 1 AND 120),
    subject_id varchar(64) NOT NULL,
    command_id text NOT NULL CHECK (octet_length(command_id) BETWEEN 1 AND 255),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    generation bigint NOT NULL CHECK (generation >= 0),
    base_position bigint NOT NULL CHECK (base_position >= 0),
    state text NOT NULL CHECK (state IN ('running','committed','rejected','expired')),
    intent jsonb,
    receipt_id uuid UNIQUE,
    committed_position bigint CHECK (committed_position >= 0),
    error_code text,
    evidence jsonb,
    replay_until timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, subject_type, subject_id, document_id, command_id),
    CHECK (replay_until >= created_at),
    CHECK (
        (state = 'running' AND intent IS NOT NULL AND receipt_id IS NULL AND committed_position IS NULL AND error_code IS NULL) OR
        (state = 'committed' AND receipt_id IS NOT NULL AND committed_position IS NOT NULL AND committed_position >= base_position AND error_code IS NULL) OR
        (state = 'rejected' AND receipt_id IS NULL AND committed_position IS NULL AND error_code IS NOT NULL) OR
        (state = 'expired' AND intent IS NULL AND evidence IS NULL AND error_code IS NULL)
    )
);
CREATE INDEX v_slides_commands_doc_fk_idx ON v_slides_commands (document_id, generation, committed_position);
CREATE INDEX v_slides_commands_expiry_idx ON v_slides_commands (replay_until) WHERE state IN ('committed','rejected');
CREATE INDEX v_slides_commands_running_idx ON v_slides_commands (updated_at) WHERE state = 'running';
