-- Four Pillars foundation schema (Phase 0 + Phase 1 core).
-- Ledger invariants (balanced, immutable, period-locked, exact decimals) are
-- enforced here in the database, not only in application code.
--
-- Custom SQLSTATEs raised by triggers (mapped to HTTP by the API):
--   OL400 validation, OL404 not found, OL409 conflict, OL423 locked.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fourpillars_app') THEN
    CREATE ROLE fourpillars_app LOGIN PASSWORD 'fourpillars_app';
  END IF;
END $$;

CREATE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;

CREATE FUNCTION app_role() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT coalesce(nullif(current_setting('app.role', true), ''), 'NONE') $$;

CREATE FUNCTION touch_updated() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

-- ───────────────────────── identity (not tenant scoped) ─────────────────────
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  name          text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       int NOT NULL DEFAULT 1
);

CREATE TABLE sessions (
  token_hash   text PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id       uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);

-- ───────────────────────── tenancy ─────────────────────────
CREATE TABLE organizations (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  name               text NOT NULL,
  plan               text NOT NULL DEFAULT 'SELF_HOSTED',
  reporting_currency char(3) NOT NULL DEFAULT 'USD',
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  version            int NOT NULL DEFAULT 1
);

CREATE TABLE memberships (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  user_id      uuid NOT NULL REFERENCES users(id),
  role         text NOT NULL CHECK (role IN ('OWNER','CONTROLLER','ACCOUNTANT','AP_CLERK','APPROVER','EXECUTIVE','AUDITOR')),
  entity_scope uuid[],            -- NULL = all entities
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      int NOT NULL DEFAULT 1,
  UNIQUE (org_id, user_id)
);

-- Lets login find a user's organizations before app.org_id is known.
CREATE FUNCTION user_orgs(p_user_id uuid)
RETURNS TABLE (org_id uuid, org_name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT m.org_id, o.name, m.role FROM memberships m JOIN organizations o ON o.id = m.org_id
   WHERE m.user_id = p_user_id ORDER BY m.created_at $$;

CREATE TABLE entities (
  id                      uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id                  uuid NOT NULL REFERENCES organizations(id),
  name                    text NOT NULL,
  legal_name              text NOT NULL,
  ein_enc                 text,
  functional_currency     char(3) NOT NULL DEFAULT 'USD',
  fiscal_year_start_month int NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  timezone                text NOT NULL DEFAULT 'UTC',
  parent_entity_id        uuid REFERENCES entities(id),
  ownership_pct           numeric(9,4) NOT NULL DEFAULT 100,
  created_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  updated_at              timestamptz NOT NULL DEFAULT now(),
  version                 int NOT NULL DEFAULT 1
);

CREATE TABLE periods (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  entity_id   uuid NOT NULL REFERENCES entities(id),
  name        text NOT NULL,
  start_date  date NOT NULL,
  end_date    date NOT NULL CHECK (end_date >= start_date),
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SOFT_LOCKED','LOCKED')),
  locked_by   uuid,
  locked_at   timestamptz,
  lock_reason text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     int NOT NULL DEFAULT 1,
  UNIQUE (entity_id, start_date)
);

-- ───────────────────────── chart of accounts, dimensions, tax ───────────────
CREATE TABLE accounts (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  code                text NOT NULL,
  name                text NOT NULL,
  type                text NOT NULL CHECK (type IN ('ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE')),
  subtype             text,
  description         text,
  parent_id           uuid REFERENCES accounts(id),
  is_system           boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  default_tax_rate_id uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             int NOT NULL DEFAULT 1,
  UNIQUE (org_id, code)
);
-- exactly one system account per special subtype per org
CREATE UNIQUE INDEX accounts_system_subtype ON accounts (org_id, subtype) WHERE is_system;

CREATE TABLE dimensions (
  id                        uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id                    uuid NOT NULL REFERENCES organizations(id),
  name                      text NOT NULL,
  required_for_account_types text[] NOT NULL DEFAULT '{}',
  status                    text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at                timestamptz NOT NULL DEFAULT now(),
  created_by                uuid,
  updated_at                timestamptz NOT NULL DEFAULT now(),
  version                   int NOT NULL DEFAULT 1,
  UNIQUE (org_id, name)
);

CREATE TABLE dimension_values (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  dimension_id uuid NOT NULL REFERENCES dimensions(id),
  code         text NOT NULL,
  name         text NOT NULL,
  parent_id    uuid REFERENCES dimension_values(id),
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      int NOT NULL DEFAULT 1,
  UNIQUE (dimension_id, code)
);

CREATE TABLE tax_rates (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id               uuid NOT NULL REFERENCES organizations(id),
  name                 text NOT NULL,
  type                 text NOT NULL DEFAULT 'OUTPUT' CHECK (type IN ('OUTPUT','INPUT','EXEMPT','REVERSE_CHARGE')),
  -- [{name, rate (fraction as string), isCompound}]
  components           jsonb NOT NULL DEFAULT '[]',
  liability_account_id uuid REFERENCES accounts(id),
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  version              int NOT NULL DEFAULT 1
);

-- ───────────────────────── contacts, items ─────────────────────────
CREATE TABLE contacts (
  id                          uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id                      uuid NOT NULL REFERENCES organizations(id),
  name                        text NOT NULL,
  is_customer                 boolean NOT NULL DEFAULT false,
  is_supplier                 boolean NOT NULL DEFAULT false,
  email                       text,
  phone                       text,
  address                     jsonb NOT NULL DEFAULT '{}',
  tax_number_enc              text,
  currency                    char(3),
  payment_terms_days          int NOT NULL DEFAULT 30,
  default_sales_account_id    uuid REFERENCES accounts(id),
  default_purchase_account_id uuid REFERENCES accounts(id),
  aliases                     text[] NOT NULL DEFAULT '{}',
  external_refs               jsonb NOT NULL DEFAULT '{}',
  status                      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at                  timestamptz NOT NULL DEFAULT now(),
  created_by                  uuid,
  updated_at                  timestamptz NOT NULL DEFAULT now(),
  version                     int NOT NULL DEFAULT 1
);
CREATE INDEX contacts_org_name ON contacts (org_id, lower(name));

CREATE TABLE items (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  code                text NOT NULL,
  name                text NOT NULL,
  description         text,
  sales_price         numeric(20,4),
  sales_account_id    uuid REFERENCES accounts(id),
  purchase_price      numeric(20,4),
  purchase_account_id uuid REFERENCES accounts(id),
  tax_rate_id         uuid REFERENCES tax_rates(id),
  is_tracked          boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             int NOT NULL DEFAULT 1,
  UNIQUE (org_id, code)
);

CREATE TABLE number_sequences (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  entity_id  uuid NOT NULL REFERENCES entities(id),
  kind       text NOT NULL,
  next_value bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (entity_id, kind)
);

-- ───────────────────────── general ledger ─────────────────────────
CREATE TABLE journal_entries (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  entity_id         uuid NOT NULL REFERENCES entities(id),
  number            bigint,
  date              date NOT NULL,
  period_id         uuid REFERENCES periods(id),
  memo              text,
  source_type       text NOT NULL DEFAULT 'MANUAL',
  source_id         uuid,
  status            text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PENDING_APPROVAL','POSTED','REVERSED')),
  reverses_id       uuid REFERENCES journal_entries(id),
  reversed_by_id    uuid REFERENCES journal_entries(id),
  auto_reverse_date date,
  posted_by         uuid,
  posted_at         timestamptz,
  hash              text,
  prev_hash         text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  version           int NOT NULL DEFAULT 1,
  UNIQUE (entity_id, number)
);
CREATE INDEX journal_entries_source ON journal_entries (source_type, source_id);
CREATE INDEX journal_entries_entity_date ON journal_entries (entity_id, date);

CREATE TABLE journal_lines (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  entity_id        uuid NOT NULL REFERENCES entities(id),
  journal_entry_id uuid NOT NULL REFERENCES journal_entries(id),
  line_no          int NOT NULL,
  date             date NOT NULL,
  account_id       uuid NOT NULL REFERENCES accounts(id),
  debit            numeric(20,4) NOT NULL DEFAULT 0,
  credit           numeric(20,4) NOT NULL DEFAULT 0,
  currency         char(3) NOT NULL,
  fx_rate          numeric(20,10) NOT NULL DEFAULT 1,
  base_debit       numeric(20,4) NOT NULL DEFAULT 0,
  base_credit      numeric(20,4) NOT NULL DEFAULT 0,
  contact_id       uuid REFERENCES contacts(id),
  description      text,
  tax_rate_id      uuid REFERENCES tax_rates(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          int NOT NULL DEFAULT 1,
  UNIQUE (journal_entry_id, line_no),
  CHECK (debit >= 0 AND credit >= 0 AND base_debit >= 0 AND base_credit >= 0),
  CHECK (NOT (debit > 0 AND credit > 0)),
  CHECK (NOT (base_debit > 0 AND base_credit > 0)),
  CHECK (debit + credit + base_debit + base_credit > 0)
);
CREATE INDEX journal_lines_entity_account_date ON journal_lines (entity_id, account_id, date);
CREATE INDEX journal_lines_entity_date ON journal_lines (entity_id, date);
CREATE INDEX journal_lines_entry ON journal_lines (journal_entry_id);

CREATE TABLE journal_line_dimensions (
  org_id          uuid NOT NULL REFERENCES organizations(id),
  journal_line_id uuid NOT NULL REFERENCES journal_lines(id) ON DELETE CASCADE,
  dimension_id    uuid NOT NULL REFERENCES dimensions(id),
  value_id        uuid NOT NULL REFERENCES dimension_values(id),
  PRIMARY KEY (journal_line_id, dimension_id)   -- one value per dimension per line
);
CREATE INDEX journal_line_dimensions_value ON journal_line_dimensions (value_id);

-- Balanced entry check: deferred to COMMIT, so it holds even for raw SQL.
CREATE FUNCTION check_entry_balanced(p_entry uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  st text; n int; bd numeric; bc numeric; bad_ccy text;
BEGIN
  SELECT status INTO st FROM journal_entries WHERE id = p_entry;
  IF st IS NULL OR st NOT IN ('POSTED','REVERSED') THEN RETURN; END IF;
  SELECT count(*), coalesce(sum(base_debit),0), coalesce(sum(base_credit),0)
    INTO n, bd, bc FROM journal_lines WHERE journal_entry_id = p_entry;
  IF n < 2 THEN
    RAISE EXCEPTION 'Journal entry % has fewer than two lines', p_entry USING ERRCODE = 'OL400';
  END IF;
  IF bd <> bc THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced in functional currency (Dr % / Cr %)', p_entry, bd, bc USING ERRCODE = 'OL400';
  END IF;
  SELECT currency INTO bad_ccy FROM journal_lines WHERE journal_entry_id = p_entry
    GROUP BY currency HAVING sum(debit) <> sum(credit) LIMIT 1;
  IF bad_ccy IS NOT NULL THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced in %', p_entry, bad_ccy USING ERRCODE = 'OL400';
  END IF;
END $$;

CREATE FUNCTION trg_lines_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM check_entry_balanced(CASE WHEN TG_OP = 'DELETE' THEN OLD.journal_entry_id ELSE NEW.journal_entry_id END);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT OR UPDATE OR DELETE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_lines_balanced();

CREATE FUNCTION trg_entries_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM check_entry_balanced(NEW.id);
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT OR UPDATE ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_entries_balanced();

-- Lines may only be written while their entry is a draft.
CREATE FUNCTION trg_lines_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM journal_entries
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.journal_entry_id ELSE NEW.journal_entry_id END;
  IF st IS DISTINCT FROM 'DRAFT' AND st IS DISTINCT FROM 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'Posted ledger lines are immutable; reverse the entry instead' USING ERRCODE = 'OL409';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION trg_lines_immutable();

-- Entry state machine + period lock + immutability of posted entries.
CREATE FUNCTION trg_entries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status NOT IN ('DRAFT','PENDING_APPROVAL') THEN
      RAISE EXCEPTION 'Posted journal entries cannot be deleted' USING ERRCODE = 'OL409';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('POSTED','REVERSED') THEN
    IF NOT (OLD.status = 'POSTED' AND NEW.status = 'REVERSED'
            AND OLD.reversed_by_id IS NULL AND NEW.reversed_by_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Posted journal entries are immutable; reverse the entry instead' USING ERRCODE = 'OL409';
    END IF;
    IF (NEW.entity_id, NEW.number, NEW.date, NEW.memo, NEW.hash, NEW.prev_hash, NEW.source_type, NEW.source_id)
       IS DISTINCT FROM (OLD.entity_id, OLD.number, OLD.date, OLD.memo, OLD.hash, OLD.prev_hash, OLD.source_type, OLD.source_id) THEN
      RAISE EXCEPTION 'Posted journal entries are immutable' USING ERRCODE = 'OL409';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.status = 'REVERSED' AND (TG_OP = 'INSERT' OR OLD.status <> 'POSTED') THEN
    RAISE EXCEPTION 'Only posted entries can be reversed' USING ERRCODE = 'OL409';
  END IF;

  -- posting (or creating) an entry: resolve period, enforce lock
  SELECT * INTO p FROM periods WHERE entity_id = NEW.entity_id AND NEW.date BETWEEN start_date AND end_date;
  IF NEW.status = 'POSTED' THEN
    IF p.id IS NULL THEN
      RAISE EXCEPTION 'No accounting period covers %', NEW.date USING ERRCODE = 'OL400';
    END IF;
    IF p.status = 'LOCKED' THEN
      RAISE EXCEPTION 'Period % is locked', p.name USING ERRCODE = 'OL423';
    END IF;
    IF p.status = 'SOFT_LOCKED' AND app_role() NOT IN ('OWNER','CONTROLLER') THEN
      RAISE EXCEPTION 'Period % is soft-locked; only Owner or Controller may post', p.name USING ERRCODE = 'OL423';
    END IF;
  END IF;
  NEW.period_id := p.id;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION trg_entries_guard();

-- Functional currency immutable after first posting.
CREATE FUNCTION trg_entity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.functional_currency IS DISTINCT FROM OLD.functional_currency
     AND EXISTS (SELECT 1 FROM journal_entries WHERE entity_id = OLD.id AND status IN ('POSTED','REVERSED')) THEN
    RAISE EXCEPTION 'Functional currency cannot change after the first posting' USING ERRCODE = 'OL409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entities_guard BEFORE UPDATE ON entities FOR EACH ROW EXECUTE FUNCTION trg_entity_guard();

-- Accounts with postings: no delete, no type change. System accounts: no delete.
CREATE FUNCTION trg_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE has_lines boolean;
BEGIN
  has_lines := EXISTS (SELECT 1 FROM journal_lines WHERE account_id = OLD.id);
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_system THEN RAISE EXCEPTION 'System accounts cannot be deleted' USING ERRCODE = 'OL409'; END IF;
    IF has_lines THEN RAISE EXCEPTION 'Accounts with postings can only be archived' USING ERRCODE = 'OL409'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.type IS DISTINCT FROM OLD.type AND has_lines THEN
    RAISE EXCEPTION 'Account type cannot change after posting' USING ERRCODE = 'OL409';
  END IF;
  IF OLD.is_system AND (NEW.status = 'ARCHIVED' OR NEW.subtype IS DISTINCT FROM OLD.subtype OR NOT NEW.is_system) THEN
    RAISE EXCEPTION 'System accounts cannot be archived or re-typed' USING ERRCODE = 'OL409';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER accounts_guard BEFORE UPDATE OR DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION trg_account_guard();

-- ───────────────────────── audit log (append-only, hash chained) ─────────────
CREATE TABLE audit_log (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id      uuid NOT NULL REFERENCES organizations(id),
  actor_id    uuid,
  actor_type  text NOT NULL DEFAULT 'USER' CHECK (actor_type IN ('USER','API','AGENT','SYSTEM')),
  action      text NOT NULL,
  object_type text NOT NULL,
  object_id   uuid,
  before      jsonb,
  after       jsonb,
  ip          text,
  at          timestamptz NOT NULL DEFAULT now(),
  hash        text NOT NULL,
  prev_hash   text
);
CREATE INDEX audit_log_object ON audit_log (object_type, object_id);
CREATE INDEX audit_log_org_seq ON audit_log (org_id, seq);

CREATE FUNCTION trg_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'OL409';
END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION trg_append_only();

CREATE TABLE notes (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  object_type text NOT NULL,
  object_id   uuid NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     int NOT NULL DEFAULT 1
);
CREATE INDEX notes_object ON notes (object_type, object_id);

-- ───────────────────────── AR / AP documents ─────────────────────────
-- Invoices, bills and their credit notes share one table (they mirror each other).
CREATE TABLE documents (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id                uuid NOT NULL REFERENCES organizations(id),
  entity_id             uuid NOT NULL REFERENCES entities(id),
  type                  text NOT NULL CHECK (type IN ('INVOICE','BILL','CREDIT_NOTE','SUPPLIER_CREDIT')),
  contact_id            uuid NOT NULL REFERENCES contacts(id),
  number                text,
  reference             text,
  date                  date NOT NULL,
  due_date              date,
  currency              char(3) NOT NULL,
  fx_rate               numeric(20,10) NOT NULL DEFAULT 1,
  line_amount_type      text NOT NULL DEFAULT 'EXCLUSIVE' CHECK (line_amount_type IN ('EXCLUSIVE','INCLUSIVE','NO_TAX')),
  status                text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','AWAITING_APPROVAL','AWAITING_PAYMENT','PARTIALLY_PAID','PAID','VOIDED','DELETED')),
  subtotal              numeric(20,4) NOT NULL DEFAULT 0,
  tax_total             numeric(20,4) NOT NULL DEFAULT 0,
  total                 numeric(20,4) NOT NULL DEFAULT 0,
  amount_paid           numeric(20,4) NOT NULL DEFAULT 0,
  amount_credited       numeric(20,4) NOT NULL DEFAULT 0,
  amount_due            numeric(20,4) NOT NULL DEFAULT 0,
  notes                 text,
  journal_entry_id      uuid REFERENCES journal_entries(id),
  void_journal_entry_id uuid REFERENCES journal_entries(id),
  submitted_by          uuid,
  submitted_at          timestamptz,
  approved_by           uuid,
  approved_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by            uuid,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               int NOT NULL DEFAULT 1,
  CHECK (amount_due >= 0 AND amount_paid >= 0 AND amount_credited >= 0)
);
CREATE INDEX documents_entity_type_status ON documents (entity_id, type, status);
CREATE INDEX documents_contact ON documents (contact_id);
CREATE UNIQUE INDEX documents_number ON documents (entity_id, type, number) WHERE number IS NOT NULL AND type IN ('INVOICE','CREDIT_NOTE');

CREATE TABLE document_lines (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id       uuid NOT NULL REFERENCES organizations(id),
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  line_no      int NOT NULL,
  item_id      uuid REFERENCES items(id),
  description  text,
  quantity     numeric(20,4) NOT NULL DEFAULT 1,
  unit_price   numeric(20,4) NOT NULL DEFAULT 0,
  discount_pct numeric(9,4) NOT NULL DEFAULT 0,
  account_id   uuid REFERENCES accounts(id),
  tax_rate_id  uuid REFERENCES tax_rates(id),
  line_amount  numeric(20,4) NOT NULL DEFAULT 0,
  tax_amount   numeric(20,4) NOT NULL DEFAULT 0,
  dimensions   jsonb NOT NULL DEFAULT '{}',   -- {dimension_id: value_id}
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  version      int NOT NULL DEFAULT 1,
  UNIQUE (document_id, line_no)
);

-- Credit notes applied to invoices/bills (no journal: both sides already hit AR/AP).
CREATE TABLE credit_allocations (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  credit_id   uuid NOT NULL REFERENCES documents(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  date        date NOT NULL,
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid
);

-- ───────────────────────── banking & payments ─────────────────────────
CREATE TABLE bank_accounts (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id         uuid NOT NULL REFERENCES organizations(id),
  entity_id      uuid NOT NULL REFERENCES entities(id),
  account_id     uuid NOT NULL UNIQUE REFERENCES accounts(id),
  name           text NOT NULL,
  institution    text,
  mask           text,
  currency       char(3) NOT NULL,
  provider       text NOT NULL DEFAULT 'MANUAL' CHECK (provider IN ('MANUAL','PLAID','TELLER','STRIPE_FC')),
  token_ref_enc  text,
  feed_status    text NOT NULL DEFAULT 'NONE',
  last_synced_at timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  version        int NOT NULL DEFAULT 1
);

CREATE TABLE payments (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  entity_id        uuid NOT NULL REFERENCES entities(id),
  type             text NOT NULL CHECK (type IN ('RECEIVE','SPEND')),
  contact_id       uuid NOT NULL REFERENCES contacts(id),
  date             date NOT NULL,
  bank_account_id  uuid NOT NULL REFERENCES bank_accounts(id),
  amount           numeric(20,4) NOT NULL CHECK (amount > 0),
  currency         char(3) NOT NULL,
  fx_rate          numeric(20,10) NOT NULL DEFAULT 1,
  overpayment      numeric(20,4) NOT NULL DEFAULT 0,
  reference        text,
  status           text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','VOIDED')),
  journal_entry_id uuid REFERENCES journal_entries(id),
  void_journal_entry_id uuid REFERENCES journal_entries(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  version          int NOT NULL DEFAULT 1
);

CREATE TABLE payment_allocations (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  payment_id  uuid NOT NULL REFERENCES payments(id),
  document_id uuid NOT NULL REFERENCES documents(id),
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),
  base_amount numeric(20,4) NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid
);
CREATE INDEX payment_allocations_document ON payment_allocations (document_id);

CREATE TABLE bank_statement_lines (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  entity_id           uuid NOT NULL REFERENCES entities(id),
  bank_account_id     uuid NOT NULL REFERENCES bank_accounts(id),
  external_id         text NOT NULL,
  pending_external_id text,
  date                date NOT NULL,
  amount              numeric(20,4) NOT NULL,   -- signed: + money in, - money out
  description         text,
  payee               text,
  reference           text,
  status              text NOT NULL DEFAULT 'POSTED' CHECK (status IN ('PENDING','POSTED','REMOVED')),
  recon_state         text NOT NULL DEFAULT 'UNRECONCILED' CHECK (recon_state IN ('UNRECONCILED','RECONCILED')),
  user_note           text,
  import_batch_id     uuid,
  raw                 jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  version             int NOT NULL DEFAULT 1,
  UNIQUE (bank_account_id, external_id)
);
CREATE INDEX bank_statement_lines_state ON bank_statement_lines (bank_account_id, recon_state, date);

CREATE TABLE match_links (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  org_id            uuid NOT NULL REFERENCES organizations(id),
  statement_line_id uuid NOT NULL REFERENCES bank_statement_lines(id),
  bank_account_id   uuid NOT NULL REFERENCES bank_accounts(id),
  journal_entry_id  uuid NOT NULL REFERENCES journal_entries(id),
  amount            numeric(20,4) NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid
);
-- a ledger entry is matched at most once per bank account (a transfer matches once on each side)
CREATE UNIQUE INDEX match_links_entry ON match_links (journal_entry_id, bank_account_id);
CREATE INDEX match_links_line ON match_links (statement_line_id);

-- ───────────────────────── updated_at / version maintenance ──────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','organizations','memberships','entities','periods','accounts','dimensions',
    'dimension_values','tax_rates','contacts','items','journal_entries','journal_lines','notes','documents',
    'document_lines','bank_accounts','payments','bank_statement_lines'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_updated()', t, t);
  END LOOP;
END $$;

-- ───────────────────────── row-level security ─────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['memberships','entities','periods','accounts','dimensions','dimension_values',
    'tax_rates','contacts','items','number_sequences','journal_entries','journal_lines','journal_line_dimensions',
    'audit_log','notes','documents','document_lines','credit_allocations','bank_accounts','payments',
    'payment_allocations','bank_statement_lines','match_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id = app_org_id()) WITH CHECK (org_id = app_org_id())', t);
  END LOOP;
END $$;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON organizations USING (id = app_org_id()) WITH CHECK (id = app_org_id());

GRANT USAGE ON SCHEMA public TO fourpillars_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fourpillars_app;
-- S5: no UPDATE/DELETE on the audit log; ledger rows are guarded by triggers above.
REVOKE UPDATE, DELETE ON audit_log FROM fourpillars_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fourpillars_app;
GRANT EXECUTE ON FUNCTION user_orgs(uuid) TO fourpillars_app;
