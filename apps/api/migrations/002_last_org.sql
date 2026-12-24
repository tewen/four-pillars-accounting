-- Remembers the organization a user last worked in, so sign-in returns there.
-- Only a hint: login re-checks membership before using it.
ALTER TABLE users ADD COLUMN last_org_id uuid REFERENCES organizations(id) ON DELETE SET NULL;
