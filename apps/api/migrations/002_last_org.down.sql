-- Reverses 002_last_org.sql.
ALTER TABLE users DROP COLUMN IF EXISTS last_org_id;
DELETE FROM schema_migrations WHERE name = '002_last_org.sql';
