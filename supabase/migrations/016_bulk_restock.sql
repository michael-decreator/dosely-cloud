BEGIN;
CREATE TABLE dosely_data.restock_imports (
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES dosely_data.workspaces(id),
 delivery_reference TEXT NOT NULL CHECK(length(delivery_reference) BETWEEN 1 AND 120),
 delivery_key TEXT NOT NULL CHECK(length(delivery_key) BETWEEN 1 AND 240),
 content_hash TEXT NOT NULL CHECK(content_hash ~ '^[a-f0-9]{64}$'),
 filename TEXT NOT NULL CHECK(length(filename) BETWEEN 1 AND 200),
 created_at TEXT NOT NULL,
 created_by TEXT NOT NULL,
 updated_at TEXT NOT NULL,
 version BIGINT NOT NULL DEFAULT 1 CHECK(version>0),
 rows_json TEXT NOT NULL CHECK(jsonb_typeof(rows_json::jsonb)='array' AND jsonb_array_length(rows_json::jsonb) BETWEEN 1 AND 100),
 UNIQUE(workspace_id,delivery_key)
);
CREATE INDEX restock_imports_content_idx ON dosely_data.restock_imports(workspace_id,content_hash);
ALTER TABLE dosely_data.restock_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dosely_data.restock_imports FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON dosely_data.restock_imports TO dosely_backend;
CREATE POLICY api_read ON dosely_data.restock_imports FOR SELECT TO dosely_backend USING (true);
CREATE POLICY api_insert ON dosely_data.restock_imports FOR INSERT TO dosely_backend WITH CHECK (true);
CREATE POLICY api_update ON dosely_data.restock_imports FOR UPDATE TO dosely_backend USING (true) WITH CHECK (true);
COMMIT;
