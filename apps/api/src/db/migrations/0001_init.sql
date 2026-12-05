CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS ops; CREATE SCHEMA IF NOT EXISTS kb; CREATE SCHEMA IF NOT EXISTS cmms;
CREATE SCHEMA IF NOT EXISTS inv; CREATE SCHEMA IF NOT EXISTS qms; CREATE SCHEMA IF NOT EXISTS ehs;

-- ops
CREATE TABLE ops.machines (id text PRIMARY KEY, name text NOT NULL, model text NOT NULL, line text NOT NULL,
  location text, qr_code text UNIQUE, criticality text CHECK (criticality IN ('A','B','C')));
CREATE TABLE ops.users (id text PRIMARY KEY, name text NOT NULL, role text NOT NULL
  CHECK (role IN ('technician','operator','quality','stores','supervisor','ehs')),
  skills text[] DEFAULT '{}', languages text[] DEFAULT '{}', shift text, phone text);
CREATE TABLE ops.shifts (id serial PRIMARY KEY, line text, date date, shift_code text, supervisor_id text REFERENCES ops.users(id));
CREATE TABLE ops.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id text REFERENCES ops.users(id),
  machine_id text REFERENCES ops.machines(id), started_at timestamptz DEFAULT now(), ended_at timestamptz,
  minutes numeric DEFAULT 0, resume_handle text);
CREATE TABLE ops.live_usage (day date PRIMARY KEY, minutes numeric NOT NULL DEFAULT 0);
CREATE TABLE ops.pending_actions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), session_id uuid REFERENCES ops.sessions(id),
  tool text NOT NULL, payload jsonb NOT NULL, summary text NOT NULL, created_by text, created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','committed','cancelled','expired')),
  result jsonb);
CREATE TABLE ops.audit_log (id bigserial PRIMARY KEY, session_id uuid, user_id text, tool text, args jsonb, result jsonb,
  ok boolean, latency_ms int, at timestamptz DEFAULT now());
CREATE TABLE ops.turn_metrics (id bigserial PRIMARY KEY, session_id uuid, turn_no int, lang text,
  voice_latency_ms int, tool_latency_ms int, interrupted boolean, at timestamptz DEFAULT now());
CREATE TABLE ops.setup_sheets (part_no text, machine_model text, parameters jsonb, tooling text, sop_ref text,
  PRIMARY KEY (part_no, machine_model));
CREATE TABLE ops.changeovers (id bigserial PRIMARY KEY, machine_id text REFERENCES ops.machines(id), from_part text,
  to_part text, started_at timestamptz DEFAULT now(), ended_at timestamptz, by text);
CREATE TABLE ops.production_logs (id bigserial PRIMARY KEY, machine_id text, shift_id int, good_qty int,
  downtime_min int, reason text, at timestamptz DEFAULT now());

-- kb
CREATE TABLE kb.documents (id text PRIMARY KEY, type text NOT NULL CHECK (type IN ('manual','sop','opl','chat','ticket','fix','spec','complaint')),
  machine_model text, title text NOT NULL, language text, uri text, created_at timestamptz DEFAULT now());
CREATE TABLE kb.chunks (id bigserial PRIMARY KEY, document_id text REFERENCES kb.documents(id) ON DELETE CASCADE,
  machine_model text, machine_id text, section text, page int, citation text NOT NULL, text text NOT NULL,
  content_hash text NOT NULL, language text, approved boolean NOT NULL DEFAULT true, doc_date date,
  embedding vector(768), tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(section,'') || ' ' || text)) STORED);
CREATE INDEX chunks_embedding_hnsw ON kb.chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tsv ON kb.chunks USING gin (tsv);
CREATE INDEX chunks_model ON kb.chunks (machine_model);
CREATE UNIQUE INDEX chunks_hash ON kb.chunks (content_hash);
-- Embedding cache keyed by content hash, so re-ingesting never re-pays for unchanged text.
CREATE TABLE kb.embedding_cache (content_hash text PRIMARY KEY, model text NOT NULL, embedding vector(768) NOT NULL);
CREATE TABLE kb.alarm_codes (machine_model text, code text, message text, cause text, remedy text, manual_ref text,
  PRIMARY KEY (machine_model, code));
CREATE TABLE kb.knowledge_entries (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id), symptom text, root_cause text,
  fix_steps text, spoken_by text, language text, transcript text, status text NOT NULL DEFAULT 'pending'
  CHECK (status IN ('pending','approved','rejected')), approved_by text, created_at timestamptz DEFAULT now());

-- cmms
CREATE TABLE cmms.work_orders (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id),
  type text CHECK (type IN ('breakdown','pm','request','rca')), priority text CHECK (priority IN ('low','medium','high','critical')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_parts','closed')),
  symptom text, notes text, alarm_code text, assigned_to text REFERENCES ops.users(id), created_by text,
  opened_at timestamptz DEFAULT now(), closed_at timestamptz);
CREATE TABLE cmms.work_order_events (id bigserial PRIMARY KEY, work_order_id text REFERENCES cmms.work_orders(id),
  type text CHECK (type IN ('note','status','reassign','escalate')), text text, by text, at timestamptz DEFAULT now());
CREATE TABLE cmms.pm_plans (id text PRIMARY KEY, machine_id text REFERENCES ops.machines(id), frequency text, due_date date);
CREATE TABLE cmms.pm_steps (pm_plan_id text REFERENCES cmms.pm_plans(id), step_no int, text text, expected_min numeric,
  expected_max numeric, unit text, PRIMARY KEY (pm_plan_id, step_no));
CREATE TABLE cmms.pm_records (id bigserial PRIMARY KEY, pm_plan_id text, step_no int, status text CHECK (status IN ('ok','not_ok','skipped')),
  reading numeric, by text, at timestamptz DEFAULT now());

-- inventory
CREATE TABLE inv.parts (part_no text PRIMARY KEY, description text, machine_models text[], uom text, reorder_level int, location_bin text);
CREATE TABLE inv.stock (part_no text REFERENCES inv.parts(part_no), store text, on_hand int, reserved int DEFAULT 0, PRIMARY KEY (part_no, store));
CREATE TABLE inv.reservations (id text PRIMARY KEY, part_no text, qty int, work_order_id text, status text DEFAULT 'reserved', at timestamptz DEFAULT now());
CREATE TABLE inv.purchase_requests (id text PRIMARY KEY, part_no text, qty int, reason text, status text DEFAULT 'raised', at timestamptz DEFAULT now());

-- quality
CREATE TABLE qms.specs (part_no text, characteristic text, nominal numeric, lower_tol numeric, upper_tol numeric, unit text,
  control_plan_ref text, PRIMARY KEY (part_no, characteristic));
CREATE TABLE qms.ncrs (id text PRIMARY KEY, part_no text, batch_no text, defect text, qty int, status text DEFAULT 'open',
  batch_hold boolean DEFAULT false, raised_by text, at timestamptz DEFAULT now());
CREATE TABLE qms.complaints (id text PRIMARY KEY, part_no text, customer text, summary text, root_cause text, closed_at date);

-- safety
CREATE TABLE ehs.loto_procedures (machine_model text, step_no int, text text, energy_source text, PRIMARY KEY (machine_model, step_no));
CREATE TABLE ehs.permits (id text PRIMARY KEY, machine_id text, type text, steps_confirmed int[], by text, issued_at timestamptz DEFAULT now(), closed_at timestamptz);
CREATE TABLE ehs.incidents (id text PRIMARY KEY, type text CHECK (type IN ('near_miss','injury','unsafe_condition')), location text,
  description text, reported_by text, at timestamptz DEFAULT now());

-- Human-readable ID sequences (WO-1043, RES-0012, ...). Seed data uses ids below these starts.
CREATE SEQUENCE cmms.wo_seq START 1043;
CREATE SEQUENCE inv.res_seq START 12;
CREATE SEQUENCE inv.pr_seq START 5;
CREATE SEQUENCE qms.ncr_seq START 7;
CREATE SEQUENCE ehs.permit_seq START 4;
CREATE SEQUENCE ehs.incident_seq START 3;
CREATE SEQUENCE kb.entry_seq START 31;
