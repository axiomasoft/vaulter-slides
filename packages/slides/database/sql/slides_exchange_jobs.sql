CREATE TABLE v_slides_exchange_jobs (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    tenant_id varchar(64) NOT NULL,
    document_id uuid NOT NULL REFERENCES v_documents(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('import_pptx','export_pptx','export_static_copy','export_pdf')),
    state text NOT NULL CHECK (state IN ('queued','running','succeeded','failed')),
    subject_type text NOT NULL CHECK (octet_length(subject_type) BETWEEN 1 AND 120),
    subject_id varchar(64) NOT NULL,
    request_key text NOT NULL CHECK (octet_length(request_key) BETWEEN 1 AND 255),
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    source_blob_id uuid REFERENCES v_blobs(id) ON DELETE RESTRICT,
    output_blob_id uuid REFERENCES v_blobs(id) ON DELETE RESTRICT,
    diagnostics_json jsonb,
    keep_until timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, subject_type, subject_id, document_id, request_key),
    CHECK (keep_until >= created_at)
);
CREATE INDEX v_slides_exchange_jobs_doc_fk_idx ON v_slides_exchange_jobs (document_id, created_at DESC);
CREATE INDEX v_slides_exchange_jobs_source_blob_fk_idx ON v_slides_exchange_jobs (source_blob_id);
CREATE INDEX v_slides_exchange_jobs_output_blob_fk_idx ON v_slides_exchange_jobs (output_blob_id);
CREATE INDEX v_slides_exchange_jobs_gc_idx ON v_slides_exchange_jobs (keep_until) WHERE state IN ('succeeded','failed');
CREATE INDEX v_slides_exchange_jobs_running_idx ON v_slides_exchange_jobs (updated_at) WHERE state IN ('queued','running');
