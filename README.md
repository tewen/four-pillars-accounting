# Four Pillars

[fourpillarsaccounting.com](https://fourpillarsaccounting.com) · Open source accounting and ERP system for small businesses: a Postgres-backed, API-first, double-entry ledger. See [PROJECT_PLAN.md](PROJECT_PLAN.md) for the full specification.

## Quick start

Requires Node 22+, pnpm, and Docker.

```sh
pnpm install
cp .env.example .env
pnpm db:up        # Postgres 18 on localhost:5433
pnpm seed         # optional demo org: demo@fourpillarsaccounting.com / password123
pnpm dev          # API on :3001, web on http://localhost:5173
```

Migrations run automatically when the API starts (and on `pnpm migrate`). `pnpm db:reset` wipes the local database.

The seed creates "Northwind Analytics" with customers, suppliers, invoices and bills in every status, a Department dimension, and a bank statement with unreconciled lines waiting for matches. It also writes `samples/demo-statement-2.csv` for you to try importing (one row overlaps, to show deduplication).

## Layout

| Path | What |
|---|---|
| `packages/ledger` | Pure accounting math, no I/O: decimal money, posting validation and FX rounding, tax, bank matching, cash basis, ASC 606 schedules, amortization, depreciation, translation, aging, date shortcuts. Unit tests encode the worked specs in PROJECT_PLAN §6. |
| `apps/api` | Fastify + `pg`. SQL migrations in `migrations/`, services in `src/services`, routes in `src/routes`. |
| `apps/web` | React + Vite + TanStack Query. Uses only the public API. |

## Ledger invariants (enforced in Postgres)

- **Balanced**: a deferred constraint trigger rejects any posted entry whose debits ≠ credits (per currency and in functional currency) at COMMIT, even via raw SQL.
- **Immutable**: posted lines cannot be updated or deleted. Corrections are reversal + new entry.
- **Period lock**: posting into a `LOCKED` period fails (HTTP 423). `SOFT_LOCKED` allows Owner/Controller only.
- **Exact decimals**: `NUMERIC(20,4)` amounts, `NUMERIC(20,10)` rates, decimal strings in JSON, `decimal.js` in code. `pnpm lint:floats` fails on float money math.
- **Tamper evidence**: journal entries are hash-chained per entity, and the audit log per org. The app DB role has no UPDATE/DELETE on `audit_log`. Verify in the Journals page and Settings → Audit log.
- **Tenancy**: row-level security on every tenant table (`app.org_id` set per transaction). The API connects as the non-superuser `fourpillars_app` role so RLS always applies. One login can belong to several organizations, each a separate set of books with its own chart, contacts and roles; switch or create them from the header. Clients send `X-Org-Id` so a tab left on one organization cannot write into another (HTTP 409). Companies that share a chart belong in one organization as entities.

## What's implemented (this branch)

**Phase 0:** multiple orgs per login with a switcher, entities with monthly periods, sessions (Argon2id, HttpOnly cookies, idle/absolute timeouts, login throttling), 7 built-in roles with deny-by-default permissions, entity-scoped memberships, RLS, hash-chained audit log, chart of accounts with system accounts, unlimited dimensions (required-per-account-type validation), posting engine with reversal and auto-reversal, soft/hard period locks.

**Phase 1:** contacts, items, invoices, bills, credit notes and supplier credits (draft → approval → posted, void, delete, segregation of duties on submitted documents, journal preview), payments with allocation, overpayments and realized FX, credit allocation, CSV bank import with dedupe, reconciliation (spec 6.2 matching: exact, fuzzy payee, one-to-many subset sum), cash coding, transfers, unreconcile, reports (trial balance, P&L accrual/cash with dimension matrix and filters, balance sheet with derived retained/current-year earnings, general ledger, aged AR/AP), dashboard, global "/" search, date shortcuts and arithmetic in fields, mobile card layouts.

**Not yet:** Plaid/Teller feeds (CSV import only), Xero importer, bank rules, quotes, repeating invoices, PDFs and email, OCR, MFA/SSO, webhooks, OpenAPI spec, Docker image for the full stack, and all of Phases 3–4 (revenue recognition, consolidation, close checklist, AI). The pure calculations for rev rec, amortization, depreciation and translation already exist and are tested in `packages/ledger`.

## Tests

```sh
pnpm test         # ledger unit tests + API integration tests
pnpm typecheck
pnpm lint         # license headers + float-money check
```

API integration tests run against a separate `fourpillars_test` database, created automatically, so your dev data is untouched. They cover cross-tenant isolation, entity scoping, raw-SQL unbalanced commits, immutability, hash-chain tamper detection, locks, the spec 6.2/6.3/6.4 fixtures, and the reconciliation flows.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[GNU AGPL-3.0](LICENSE). Contributions require signing the [CLA](CLA.md). Commercial licenses
are available from the project steward, Trevor Ewen.
