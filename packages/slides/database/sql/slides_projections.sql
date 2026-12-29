CREATE TABLE v_slides_projections (
    document_id uuid PRIMARY KEY REFERENCES v_documents(id) ON DELETE CASCADE,
    tenant_id varchar(64) NOT NULL,
    generation bigint NOT NULL CHECK (generation >= 0),
    position bigint NOT NULL CHECK (position >= 0),
    slide_count integer NOT NULL CHECK (slide_count >= 0),
    hidden_slide_count integer NOT NULL CHECK (hidden_slide_count >= 0 AND hidden_slide_count <= slide_count),
    outline_json jsonb NOT NULL,
    notes_index_text text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_slides_projections_tenant_doc_idx ON v_slides_projections (tenant_id, document_id);
