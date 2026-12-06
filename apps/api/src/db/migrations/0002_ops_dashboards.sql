-- Dashboards, logs, photos, inventory movements, mock outbound notifications, knowledge growth.

-- Every caption line of every voice session (worker and agent), for the logs dashboard and KB indexing.
CREATE TABLE ops.transcripts (id bigserial PRIMARY KEY, session_id uuid REFERENCES ops.sessions(id) ON DELETE CASCADE,
  who text NOT NULL CHECK (who IN ('worker','agent','system')), text text NOT NULL, lang text, at timestamptz DEFAULT now());
CREATE INDEX transcripts_session ON ops.transcripts (session_id, at);

-- System event log: sessions, dashboard actions, notifications, photos, KB indexing, errors.
CREATE TABLE ops.event_log (id bigserial PRIMARY KEY, at timestamptz DEFAULT now(),
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','error')),
  category text NOT NULL, message text NOT NULL, session_id uuid, user_id text, ref text, data jsonb);
CREATE INDEX event_log_at ON ops.event_log (at DESC);

-- Photos taken from the technician app (also sent to the model as an image).
CREATE SEQUENCE ops.photo_seq START 1;
CREATE TABLE ops.photos (id text PRIMARY KEY, session_id uuid REFERENCES ops.sessions(id) ON DELETE SET NULL, user_id text,
  machine_id text, work_order_id text, mime text NOT NULL, data bytea NOT NULL, caption text, at timestamptz DEFAULT now());

-- Mock outbound channel (SMS / WhatsApp / email / vendor portal). Nothing is actually sent.
CREATE TABLE ops.notifications (id bigserial PRIMARY KEY, channel text NOT NULL, recipient text NOT NULL, text text NOT NULL,
  ref text, session_id uuid, at timestamptz DEFAULT now());

-- Inventory ledger: every change to on_hand / reserved.
CREATE TABLE inv.stock_movements (id bigserial PRIMARY KEY, part_no text REFERENCES inv.parts(part_no),
  type text NOT NULL CHECK (type IN ('receive','issue','adjust','reserve','release')),
  qty int NOT NULL, on_hand_after int, reserved_after int, ref text, note text, by text, at timestamptz DEFAULT now());

-- Work orders: where they came from, how they were resolved, and richer timeline events.
ALTER TABLE cmms.work_orders ADD COLUMN session_id uuid, ADD COLUMN resolution text, ADD COLUMN root_cause text, ADD COLUMN vendor_ref text;
ALTER TABLE cmms.work_order_events DROP CONSTRAINT work_order_events_type_check;
ALTER TABLE cmms.work_order_events ADD CONSTRAINT work_order_events_type_check
  CHECK (type IN ('note','status','reassign','escalate','photo','parts','resolution','notify','created'));

ALTER TABLE inv.purchase_requests ADD COLUMN po_no text, ADD COLUMN vendor text, ADD COLUMN by text;
ALTER TABLE qms.ncrs ADD COLUMN disposition text;
ALTER TABLE ehs.incidents ADD COLUMN status text NOT NULL DEFAULT 'open';

-- Knowledge from live operations (work orders -> 'ticket', voice sessions -> 'chat') is marked uri 'live:...'.
CREATE INDEX documents_uri ON kb.documents (uri);
