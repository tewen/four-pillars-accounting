-- Reverses 001_foundation.sql (drops all application objects).
DROP TABLE IF EXISTS match_links, bank_statement_lines, payment_allocations, payments, bank_accounts,
  credit_allocations, document_lines, documents, notes, audit_log, journal_line_dimensions, journal_lines,
  journal_entries, number_sequences, items, contacts, tax_rates, dimension_values, dimensions, accounts,
  periods, entities, memberships, organizations, sessions, users CASCADE;
DROP FUNCTION IF EXISTS app_org_id(), app_role(), touch_updated(), user_orgs(uuid), check_entry_balanced(uuid),
  trg_lines_balanced(), trg_entries_balanced(), trg_lines_immutable(), trg_entries_guard(), trg_entity_guard(),
  trg_account_guard(), trg_append_only() CASCADE;
DELETE FROM schema_migrations WHERE name = '001_foundation.sql';
