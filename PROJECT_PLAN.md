# Four Pillars: Requirements Specification for an Open Source Accounting / ERP System (Xero-grade usability, Campfire-grade depth)

[fourpillarsaccounting.com](https://fourpillarsaccounting.com)

Build a Postgres-backed, API-first, double-entry ledger that copies Xero's day-to-day bookkeeping ergonomics (reconcile screen, status tabs, fast entry) and adds the four capabilities Xero lacks natively and Campfire sells as its core: unlimited dimensions, multi-entity consolidation with eliminations, ASC 606 revenue schedules, and an in-ledger close checklist.

## TL;DR

- **What to build:** a multi-tenant, multi-entity general ledger with Xero-style AR, AP, bank feeds and reconciliation (Phases 0 to 2), then Campfire-style revenue recognition, consolidation and close management (Phase 3), then AI agents that propose but never silently post (Phase 4). Payroll, manufacturing and full inventory costing are non-goals.
- **Why the slot is open:** Xero raised US prices on October 1, 2026 (Early $25 to $27, Growing $55 to $59, Established $90 to $97 per month, per secondary reporting of Xero's pricing update), still caps reporting at two active tracking categories, and has no native consolidation;\[1\] Campfire covers those gaps but is quote-only. No open source project combines modern UX, multi-entity consolidation, revenue recognition and close: ERPNext is a broad ERP,\[2\] Odoo Community lacks full accounting,\[3\] Bigcapital (AGPL-3.0, 4,281 stars and 637 forks per thecloudrain.org in December 2026) is single-company SMB bookkeeping.
- **How to hand it to Claude Code:** build in the epic order in the Phased Build Plan, one epic per session, each gated by the acceptance criteria and the numeric unit tests in "Worked Specifications". Ledger invariants (balanced, immutable, period-locked, exact decimals) are enforced in the database, not only in application code.

## 1. Executive Summary

**Xero** is SMB cloud accounting: bank feeds and a side-by-side reconcile screen, invoicing and quotes, bills, contacts, items, fixed assets, budgets, tracking categories, reporting, projects, expense claims and multi-currency (Established plan only), US payroll via a Gusto-powered add-on at $36 plus $6 per person, and the JAX AI assistant. US list prices are $27 Early, $59 Growing, $97 Established per organization per month (raised from $25, $55 and $90 on October 1, 2026), unlimited users; Early is capped at 20 invoices and 5 bills per month. Each legal entity is a separate subscription.\[4\]

**Campfire** (Campfire Software, Inc., YC S23, founded 2023) is an "AI-native ERP" for venture-backed and mid-market companies, positioned against QuickBooks, NetSuite and Sage Intacct. It sells Core Accounting (multi-entity, multi-currency GL, AP, AR, bank reconciliation, close checklist, reporting) and Revenue Automation (ASC 606 schedules for subscription, usage, milestone and hybrid billing, invoicing, Stripe sync) on custom annual quotes.\[5\] AI ships as Ember (chat) and Ember Agents (beta since March 12, 2026) on a proprietary "Large Accounting Model". It raised a $35M Series A (June 2025, Accel) and a $65M Series B announced October 15, 2025, co-led by Accel and Ribbit, which Campfire's blog said brought total funding to $100 million.

**Recommended key feature set:** the "Include = Yes" rows of the matrix in Section 3.

**Explicit non-goals:** payroll processing and filing (integrate Gusto, Rippling, ADP); manufacturing, BOM, landed cost and FIFO inventory valuation; point of sale; HR; CRM; tax return filing; money transmission (bill pay produces NACHA files or uses a licensed payments partner, never holds funds).

| Phase | Scope | Outcome |
|---|---|---|
| 0 Foundation | Tenancy, auth, RBAC, audit log, money types, posting engine, COA, dimensions, periods | Ledger that cannot be unbalanced |
| 1 MVP | Contacts, invoices, bills, payments, bank import and feeds, reconciliation, core reports, Xero import | Replace Xero for one entity |
| 2 Xero parity | Quotes, repeating invoices, rules, multi-currency, sales tax, fixed assets, budgets, approvals, OCR, PWA | Daily bookkeeping parity |
| 3 Campfire depth | Multi-entity, intercompany, consolidation, revenue recognition, Stripe sync, schedules, close, flux | Replace Campfire core for a multi-entity SaaS |
| 4 AI | Categorization, agents, NL query, MCP, anomaly detection | Fewer touches per close |

## 2. Key Findings

1. **Xero's intuitive feel comes from repeatable patterns, not visual polish:** status-tabbed lists for every document type (Draft, Awaiting Approval, Awaiting Payment, Paid),\[6\] a side-by-side bank-line-versus-ledger reconcile screen, date shortcuts (t, tom, yes, +1m, next fri, *12),\[7\] an inline calculator in quantity, price, discount, debit and credit fields, and "/" for global search.\[8\] These are cheap to build and belong in Phase 1.
2. **Xero's documented gaps are a growing SaaS company's needs.** Xero allows up to four tracking categories but only two active, with 100 options each a performance recommendation rather than a hard cap; the Product Ideas request to raise the limit, posted September 27, 2025, holds 262 votes at "In discovery" (per Paidnice). In a July 23, 2025 Product Ideas response Xero said consolidated reporting across organizations is "not currently planned".\[9\] There is no built-in revenue recognition.\[10\]
3. **Campfire's differentiators are workflow, not exotic accounting:** a close checklist that records who performed and reviewed each task with timestamps and can require linked journal entries,\[11\] quarterly and annual task frequencies (January 2026 update),\[12\] deferred revenue tracked "by customer, contract, and product",\[13\] contract modifications and SSP allocation,\[14\] unlimited-entity consolidation in 180+ currencies,\[15\] and agents whose "every action is logged, sourced to the underlying GL data, and reviewable before it posts".\[16\]
4. **Campfire's public API is a useful design reference:** resource groups for core accounting, AP, AR, cash management, revenue recognition (performance obligations, revenue and MRR schedule entries), financial statements, intercompany journal entries with per-entity exchange rates, webhooks, OAuth apps and an MCP server.\[17\]\[18\]\[19\]
5. **Campfire complaints point to integration ownership and reporting maturity:** a Ramp sync that overwrites coding corrections,\[20\] intercompany eliminations that "can be improved",\[21\] reporting and invoice customization still developing, thin manufacturing support (G2, 2026).\[22\] Design rule: every synced field has a declared owner and local edits are never silently overwritten.
6. **The open source field leaves the multi-entity SaaS slot empty.** ERPNext (GPL-3.0, 42,257 stars per Trendoday in December 2026) is a full ERP with a steep model; Odoo Community moved full accounting to Enterprise;\[23\] Bigcapital is single-company; the Frappe Books desktop repository was archived on October 2, 2026.\[24\] Ledger engines (TigerBeetle, Formance, Blnk) solve posting, not accounting.\[25\]
7. **Bank feeds are eventually consistent.** Plaid removes a pending transaction and adds a new posted one; Teller usually keeps the ID but dates can shift; Plaid's docs say it checks for transactions "one to four times per day" and pending items post one to five business days later, while Teller, MX and Stripe refresh about daily; Bank of America consents expire at 12 months and Chase users choose 6 months, 1 year or "always".

## 3. Feature Comparison Matrix

| Feature | Xero | Campfire | Include | Priority |
|---|---|---|---|---|
| Chart of accounts, manual journals | Yes | Yes | Yes | P0 |
| Immutable posting with reversal | Partial | Yes (reversal_date) | Yes | P0 |
| Period lock | Yes | Yes | Yes | P0 |
| Bank feeds | Yes | Yes (Plaid per third party) | Yes | P0 |
| Reconcile screen, rules, cash coding | Yes | Yes (AI matching) | Yes | P0 |
| Invoices, credit notes, payments | Yes | Yes | Yes | P0 |
| Quotes, repeating invoices, branding | Yes | Partial | Yes | P1 |
| Bills, approvals, batch payments | Yes | Yes | Yes | P0/P1 |
| Bill OCR capture | Yes (Hubdoc, JAX) | Yes | Yes | P1 |
| Purchase orders | Yes | Unverified | Yes (simple) | P2 |
| Expense claims | Yes (Established) | Via Ramp, Brex | No (integrate) | P2 |
| Items / inventory | Tracked and untracked | Inventory page exists | Untracked | P1 |
| Dimensions | 2 active of 4 | Tags, departments | Unlimited | P0 |
| Multi-currency, revaluation | Yes (Established) | Yes | Yes | P1 |
| Multi-entity consolidation | No native | Yes | Yes | P1 |
| Intercompany, eliminations | No | Yes | Yes | P1 |
| ASC 606 revenue schedules | No | Yes | Yes | P1 |
| Prepaid / accrual amortization | No native | Yes | Yes | P1 |
| Fixed assets | Yes | Yes | Yes | P1 |
| Close checklist, flux | No | Yes | Yes | P1 |
| Budgets | Yes | Yes | Yes | P1 |
| Report packs, custom layouts | Yes | Yes | Yes | P1 |
| SaaS metrics | No | Yes | Yes | P2 |
| Projects, time tracking | Yes (Established) | No | No | Non-goal |
| Payroll | US add-on | Integrations | No | Non-goal |
| API, webhooks | Yes | Yes (+MCP) | Yes | P0 |
| AI assistant / agents | JAX | Ember, Ember Agents | Yes | P2 |
| Mobile | Native app | Not documented | PWA | P1 |

## 4. Global Conventions

- Every table: `id` UUIDv7, `org_id`, `entity_id` where scoped, `created_at`, `created_by`, `updated_at`, `version`. Every tenant table has a Postgres RLS policy on `org_id`.
- Money: `NUMERIC(20,4)` amounts, `NUMERIC(20,10)` rates, ISO 4217 `currency` column; JSON carries decimal strings. Floating point is banned (lint rule plus CI check).
- Documents are subledger records; posting creates exactly one `JournalEntry` linked by `source_type`, `source_id`. Ledger rows are never updated or deleted after posting.
- Roles: Owner, Controller, Accountant, AP Clerk, Approver, Executive (read-only), External Accountant/Auditor.
- Every acceptance criterion maps to an automated test. Every list supports filter, sort, saved views, CSV export and keyboard navigation.

## 5. Feature Catalog

### Organization and Entities

**ORG-01 Organizations, legal entities, fiscal calendars**
- Description: an Organization (tenant) owns Entities with legal name, tax IDs, functional currency, fiscal year start, timezone, parent and ownership %.
- Actors: Owner, Controller. Story: as Owner I add a second entity in under two minutes without a new subscription.
- Entities: Organization(name, plan, reporting_currency); Entity(legal_name, ein_enc, functional_currency, fiscal_year_start_month, parent_entity_id, ownership_pct); Period(entity_id, start, end, status OPEN|SOFT_LOCKED|LOCKED).
- Rules: monthly periods auto-generated; functional currency immutable after first posting.
- Acceptance: new entity has 12 periods; changing functional currency after posting returns 409.
- Security: Owner-only creation; EIN encrypted. Performance: entity switch under 300 ms. Mobile: switcher one tap from header.
- Evidence: Xero is one org per subscription; Campfire offers instant entity creation and unlimited entities. Priority: P0, Phase 0.

### Chart of Accounts and Dimensions

**COA-01 Chart of accounts**
- Description: shared COA per organization with entity-level overrides (inactive per entity).
- Entities: Account(code, name, type ASSET|LIABILITY|EQUITY|REVENUE|EXPENSE, subtype BANK|AR|AP|DEFERRED_REVENUE|RETAINED_EARNINGS|FX_GAIN_LOSS|CTA|INTERCOMPANY|..., parent_id, is_system, status, default_tax_rate_id).
- Rules: system accounts (AR, AP, retained earnings, FX, rounding, CTA, suspense, tax payable) seeded, undeletable; accounts with postings archive only; type change blocked after posting.
- Acceptance: deleting an account with postings fails; archived accounts hidden from pickers, present in history.
- Security: Controller+ edits. Performance: picker search under 100 ms at 5,000 accounts. Mobile: read-only tree.
- Evidence: Xero Accounts endpoint; Campfire chart_accounts API. Priority: P0, Phase 0.

**DIM-01 Unlimited dimensions**
- Description: user-defined Dimensions (Department, Location, Product, Segment) with hierarchical values; any line carries many.
- Entities: Dimension(name, required_for_account_types[]); DimensionValue(code, name, parent_id); JournalLineDimension(journal_line_id, dimension_id, value_id).
- Rules: one value per dimension per line; required dimensions validated at posting.
- Acceptance: P&L by Department x Product renders a matrix; missing required dimension fails with field error.
- Security: optional value-level visibility per role. Performance: matrix P&L over 1M lines under 3 s. Mobile: filters as bottom sheet.
- Evidence: Xero two active categories (gap); Campfire tagging by business unit and subsidiary.\[26\] Priority: P0.

### General Ledger and Journals

**GL-01 Posting engine and manual journals**
- Description: the only code path that writes ledger rows; validates, numbers and writes atomically.
- Entities: JournalEntry(entity_id, number, date, period_id, memo, source_type, source_id, status DRAFT|PENDING_APPROVAL|POSTED|REVERSED, reverses_id, auto_reverse_date, posted_by, hash, prev_hash); JournalLine(account_id, debit, credit, currency, fx_rate, base_debit, base_credit, contact_id, description, tax_rate_id).
- Rules: balanced in transaction and functional currency; one non-zero side per line; no posting into LOCKED periods; corrections are reversal plus new entry; recurring templates, auto-reversal, attachments, foreign currency, optional approval.
- Acceptance: deferred constraint trigger rejects unbalanced commits even via raw SQL; hash chain verifies end to end.
- Security: preparer cannot approve own entry. Performance: 1,000-line entry under 500 ms; 200 entries/s per tenant. Mobile: view, approve, simple 2 to 4 line journals.
- Evidence: Xero ManualJournals and Journals; Xero manual journals reportedly lack approval and foreign currency (DualEntry, competitor marketing); Campfire JE API with reversal_date. Priority: P0.

**GL-02 Period lock, year-end, find and recode**
- Description: soft lock (only Controller posts) and hard lock (nobody) per entity; year-end roll to retained earnings; bulk recode.
- Rules: retained earnings derived in reports; recode = reversal plus corrected entry in the original period if open, else first open period.
- Acceptance: post into hard-locked period returns 423; recoding 500 lines yields 500 audited reversals in one job.
- Security: lock changes Owner/Controller with reason. Performance: 10k-line recode under 2 min. Mobile: lock status.
- Evidence: Xero lock dates, find and recode; Campfire "Lock November" checklist step. Priority: P0 lock, P1 recode.

### Banking and Reconciliation

**BNK-01 Bank accounts and feeds**
- Description: bank and card accounts fed by an aggregator adapter (Plaid default; Teller, Stripe Financial Connections) plus OFX, QFX, CSV, CAMT.053 import.
- Entities: BankAccount(account_id, institution, mask, currency, provider, token_ref_enc, feed_status, last_synced_at); BankStatementLine(external_id, pending_external_id, date, amount, description, payee, reference, status PENDING|POSTED|REMOVED, recon_state, raw jsonb).
- Rules: dedupe on (bank_account_id, external_id); removed transactions become REMOVED, never deleted; only POSTED lines reconcile; re-auth flow on login-required or consent-expiring events.
- Aggregator constraints: Plaid history defaults to 90 days, maximum 730, fixed when the connection is created;\[27\]\[28\] /transactions/sync is cursor-based (added, modified, removed);\[29\] Plaid pricing is sales-quoted;\[30\] a PENDING_DISCONNECT webhook arrives 7 days before consent expiry.\[31\] Teller charges $0.30 per enrollment per month for transactions, refreshes at least daily and advises re-fetching 7 to 10 days back.\[32\]\[33\] MX standard history is 90 days (24 months via a premium job).\[34\]\[35\] Stripe Financial Connections returns up to 180 days and refreshes daily.\[36\]
- Acceptance: replaying a sync page creates zero duplicates; a pending line replaced by its posted line keeps user notes via pending_transaction_id.\[37\]
- Security: only aggregator tokens stored, encrypted. Performance: 24-month backfill as background job; incremental sync under 30 s per account. Mobile: connect and reconnect in mobile browser.
- Evidence: Xero bank feeds; Campfire bank integrations; Plaid, Teller, MX, Stripe docs. Priority: P0, Phase 1.

**BNK-02 Reconciliation workspace, rules, cash coding, transfers**
- Description: per line show a suggested match or create inline; bank rules pre-fill account, contact, tax, dimensions; cash coding grid; transfers between accounts.
- Entities: BankRule(conditions jsonb, actions jsonb, priority, auto_apply); Reconciliation(statement_date, statement_balance, cleared_balance, status); MatchLink(statement_line_id, target_type, target_id, amount).
- Rules: Spec 6.2; a line is RECONCILED only when links sum exactly to its amount; unreconcile removes links, not postings.
- Acceptance: 6.2 fixtures pass; reconciled balance equals statement balance.
- Security: AP Clerk codes; Accountant+ reconciles. Performance: 200 lines with suggestions under 1 s. Mobile: swipe-to-accept card.
- Evidence: Xero reconcile screen, rules, cash coding; Campfire continuous matching with review. Priority: P0 (rules P1).

### Accounts Receivable and Invoicing

**AR-01 Quotes, invoices, repeating invoices, credit notes**
- Entities: Quote(status DRAFT|SENT|ACCEPTED|DECLINED|INVOICED|EXPIRED); Invoice(contact_id, number, date, due_date, currency, fx_rate, line_amount_type EXCLUSIVE|INCLUSIVE|NO_TAX, status, subtotal, tax_total, total, amount_due, amount_paid, amount_credited, revenue_contract_id); InvoiceLine(item_id, qty, unit_price, discount_pct, account_id, tax_rate_id, dimensions, service_start, service_end); RepeatingInvoiceTemplate(schedule, next_date, mode DRAFT|APPROVE|APPROVE_AND_SEND); CreditNote(type, status, remaining).
- State machine: DRAFT -> AWAITING_APPROVAL -> AWAITING_PAYMENT -> PARTIALLY_PAID -> PAID; DRAFT/AWAITING_APPROVAL -> DELETED; AWAITING_PAYMENT with no payments -> VOIDED (mirrors Xero DRAFT, SUBMITTED, AUTHORISED, PAID, VOIDED, DELETED).
- Postings: approve: Dr AR / Cr Revenue or Deferred Revenue per line / Cr Sales Tax Payable. Void: exact reversal. Credit note: Dr Revenue, Dr Tax Payable / Cr AR.
- Acceptance: voiding a paid invoice fails; approval posts one balanced JE; templates generate once per date (idempotency key template_id + date).
- Security: approve and send split; public link token with expiry. Performance: save under 300 ms; PDF under 2 s. Mobile: create, approve, send.
- Evidence: Xero Invoices, Quotes, RepeatingInvoices, CreditNotes and status codes;\[6\] Campfire AR API. Priority: P0 invoices, credit notes; P1 the rest.

**AR-02 Payments, online payments, reminders, statements**
- Entities: Payment(type RECEIVE|SPEND, contact_id, date, bank_account_id, amount, currency, fx_rate); PaymentAllocation(payment_id, target_type, target_id, amount, base_amount); overpayment and prepayment variants with remaining balance.
- Rules: Spec 6.3; Stripe payment link per invoice; webhook posts to a clearing account, payout reconciles in BNK-02; reminders relative to due date.
- Acceptance: 6.3 fixtures; webhook replay idempotent. Security: signature verification. Performance: apply 1,000 receipts under 60 s. Mobile: record payment.
- Evidence: Xero Payments, BatchPayments; Campfire collections, cash matching, dunning.\[38\] Priority: P0 payments; P1 online pay, reminders.

### Accounts Payable and Bills

**AP-01 Bills, approval, capture**
- Entities: Bill, BillLine (mirror Invoice); ApprovalPolicy(conditions, steps[], min_approvals); ApprovalAction(doc_id, step, actor, decision, at); CapturedDocument(attachment_id, extracted jsonb, confidence).
- State machine: DRAFT -> AWAITING_APPROVAL (n steps) -> AWAITING_PAYMENT -> SCHEDULED -> PARTIALLY_PAID -> PAID; VOIDED as AR.
- Postings: Dr Expense/Asset, Dr Input Tax (VAT regions) / Cr AP.
- Rules: email-in and camera OCR create DRAFTs; duplicate check on (vendor, number) and (vendor, amount, date +/- 3 days); vendor bank change forces re-approval.
- Acceptance: over-threshold bill cannot pass without approvals; submitter cannot approve own bill.
- Security: SoD server-side. Performance: OCR under 20 s p95. Mobile: capture and approve in 3 taps.
- Evidence: Xero bills, Hubdoc, JAX bill screening; Campfire AP agents. Priority: P0 bills; P1 approvals, capture.

**AP-02 Batch payments and 1099**
- Rules: approved bills -> PaymentBatch -> NACHA file or licensed partner API; on confirmation Dr AP / Cr Bank. Vendor 1099 flags, W-9 status, encrypted TIN; 1099-NEC/MISC totals on cash basis, excluding card payments.
- Acceptance: NACHA validates. Security: second approver to release. Mobile: approve batch.
- Evidence: Xero batch payments; Campfire bill pay detail unverified. Priority: P1 batches; P2 1099.

### Contacts

**CON-01 Contacts**
- Entities: Contact(name, is_customer, is_supplier, emails, addresses, tax_number_enc, currency, payment_terms, default accounts, external_refs jsonb); ContactGroup.
- Rules: merge re-points documents (audited). Acceptance: merge preserves balances. Security: bank detail changes notify. Mobile: card with balance.
- Evidence: Xero Contacts; Campfire customer and vendor APIs. Priority: P0.

### Items

**ITM-01 Products and services**
- Entities: Item(code, name, sales_price, sales_account_id, purchase_price, purchase_account_id, tax_rate_id, revenue_rule_id, is_tracked=false). Tracked inventory is P2.
- Acceptance: item fills line defaults. Mobile: searchable picker. Evidence: Xero tracked and untracked items. Priority: P1.

### Revenue Recognition

**REV-01 Revenue contracts, performance obligations, schedules**
- Entities: RevenueContract(customer_id, entity_id, start, end, currency, transaction_price, source, status ACTIVE|MODIFIED|TERMINATED); PerformanceObligation(item_id, ssp, allocated_price, pattern RATABLE_DAILY|RATABLE_MONTHLY|POINT_IN_TIME|USAGE|MILESTONE, start, end); RevenueSchedule(version); RevenueScheduleLine(period_id, amount, status); ContractModification(effective_date, type PROSPECTIVE|CATCH_UP|SEPARATE).
- Rules: Spec 6.5; billing credits Deferred Revenue (or debits Unbilled AR when revenue precedes billing); monthly run posts one JE per entity: Dr Deferred Revenue / Cr Revenue with product dimension.
- Acceptance: rollforward ties to GL to the cent; rerun of posted period is a no-op.
- Security: Controller edits; versioned. Performance: 50k contracts under 5 min. Mobile: read-only waterfall.
- Evidence: Campfire Revenue Automation and revenue API; Xero none. Priority: P1, Phase 3.

**REV-02 Billing and CRM sync, SaaS metrics**
- Rules: Stripe connector ingests customers, invoices, charges, refunds, disputes, payouts; maps subscription items to obligations; per-field ownership. MRR/ARR, expansion, contraction, churn from schedules.
- Acceptance: Stripe refund creates credit note and schedule adjustment; ARR bridge reconciles.
- Evidence: Campfire Stripe page;\[39\] HubSpot and Salesforce connectors. Priority: P1 Stripe; P2 CRM, metrics.

### Prepaids, Accruals and Amortization Schedules

**SCH-01 Amortization schedules**
- Entities: AmortizationSchedule(type PREPAID|ACCRUAL, source_line_id, balance_account_id, expense_account_id, start, end, method, total, dimensions).
- Rules: one-click from a bill line; prepaid: Dr Expense / Cr Prepaid monthly; accrual: Dr Expense / Cr Accrued Liabilities, auto-reversed day 1.
- Acceptance: Spec 6.6; remaining balance equals unposted lines. Evidence: Campfire prepaid amortization and accruals; Xero none native. Priority: P1.

### Fixed Assets

**FA-01 Fixed assets and depreciation**
- Entities: AssetType(accounts, method, life_months); FixedAsset(cost, in_service_date, salvage, method SL|DDB|NONE, status DRAFT|REGISTERED|DISPOSED); DepreciationScheduleLine.
- Rules: Spec 6.7; disposal: Dr Accumulated Dep, Dr Proceeds / Cr Asset, gain/loss plug.
- Acceptance: run idempotent per period. Evidence: Xero fixed assets; Campfire fixed assets API. Priority: P1.

### Multi-Currency

**FX-01 Multi-currency and revaluation**
- Entities: Currency(code, decimals); ExchangeRate(base, quote, date, rate, source, type SPOT|AVERAGE|HISTORICAL).
- Rules: Spec 6.4; provider rates plus override; month-end unrealized revaluation with auto-reversal; realized on settlement.
- Acceptance: 6.4 fixture. Mobile: both currencies on cards. Evidence: Xero (Established); Campfire 180+ currencies. Priority: P1.

### Multi-Entity, Intercompany and Consolidation

**ME-01 Intercompany and consolidation**
- Entities: IntercompanyTransaction(from_entity, to_entity, amount, currency, rate_from, rate_to, je_from_id, je_to_id); ConsolidationGroup(entities[], reporting_currency, elimination_entity_id); EliminationRule; EliminationEntry; TranslationRun(period, rates, cta).
- Rules: one action posts paired JEs atomically to INTERCOMPANY accounts; eliminations post only in an elimination entity; translation per 6.8.
- Acceptance: consolidated TB balances; IC mismatches beyond tolerance listed before close.
- Security: consolidated view requires access to all members. Performance: 20 entities, 10M lines under 30 s. Mobile: read-only statements.
- Evidence: Campfire intercompany API, eliminations, translation; Xero none. Priority: P1, Phase 3.

### Tax

**TAX-01 Tax rates and sales tax**
- Entities: TaxRate(components[] {name, rate, is_compound, liability_account}, type OUTPUT|INPUT|EXEMPT|REVERSE_CHARGE).
- Rules: Spec 6.10; manual US rates in MVP plus a tax engine interface for address-based rates; VAT/GST hooks: input/output, reverse charge, inclusive pricing, return box mapping.
- Acceptance: tax report ties to Tax Payable. Evidence: Xero TaxRates; Campfire sales tax integrations. Priority: P1.

### Close Management

**CLS-01 Close checklist, account reconciliations, flux**
- Entities: CloseTask(title, frequency MONTHLY|QUARTERLY|ANNUAL, owner_id, reviewer_id, due_offset_days, depends_on[], requires_linked_je, automation_ref, status OPEN|PREPARED|REVIEWED, prepared_at/by, reviewed_at/by); AccountReconciliation(account_id, period_id, gl_balance, support_balance, variance, evidence); FluxThreshold(pct, abs).
- Rules: "Lock period" enabled only when all tasks REVIEWED; flux requires commentary when change exceeds both thresholds.
- Acceptance: preparer cannot review own task; lock records signer.
- Security: reviewer role enforced. Performance: checklist under 500 ms. Mobile: complete and review tasks, attach photos.
- Evidence: Campfire close management blog and January 2026 updates;\[11\]\[12\] Xero none. Priority: P1, Phase 3.

### Reporting and Dashboards

**RPT-01 Financial statements and reports**
- Reports: TB, P&L, BS, indirect cash flow, GL detail, account transactions, aged AR/AP, sales tax, deferred revenue rollforward, consolidated statements; accrual or cash basis; comparisons (prior period, prior year, budget); dimension filters and matrix; drill-down; custom row layouts.
- Acceptance: TB balances; BS balances including current-year earnings; cash flow ending cash equals BS cash.
- Mobile: collapsible cards. Evidence: Xero Reports and layout editor; Campfire financial statements API. Priority: P0 core; P1 layouts.

**RPT-02 Dashboards and report packs**
- Tiles: bank balances, items to reconcile, invoices owed, bills to pay, cash in/out, close progress; report packs to PDF with commentary. Evidence: Xero dashboard, report packs; Campfire board-ready reports. Priority: P1.

### Budgets

**BUD-01 Budgets**
- Entities: Budget(entity_id, fiscal_year, version); BudgetLine(account_id, dimensions, period_id, amount). CSV import; budget vs actual. Evidence: Xero budgets; Campfire budgets API. Priority: P1.

### Audit Trail and Controls

**AUD-01 History, notes, tamper-evident audit log**
- Entities: AuditLogEntry(actor_id, actor_type USER|API|AGENT, action, object_type, object_id, before, after, ip, at, hash, prev_hash); Note(object, body, author).
- Rules: append-only (no UPDATE/DELETE grants); daily hash anchor to object-locked storage; History and Notes panel on every document.
- Acceptance: verifier detects a modified row. Evidence: Xero History endpoint; Campfire timestamped attribution. Priority: P0.

### Users, Roles and Permissions

**USR-01 RBAC, entity scope, advisor access**
- Entities: Membership(org_id, role, entity_scope[], dimension_scope); Role(permissions[]); ApiKey(scopes, entity_scope).
- Rules: built-in plus custom roles; External Accountant free to invite; Auditor read-only with export.
- Acceptance: user scoped to Entity A gets 404 for Entity B via UI and API. Evidence: Xero roles, advisor access; Campfire granular permissions. Priority: P0.

### Integrations and API

**API-01 REST API, webhooks, MCP**
- OpenAPI 3.1 as source of truth; cursor pagination; Idempotency-Key on POST; HMAC-SHA256 signed webhooks with retries and changes diff; OAuth 2.0 apps; MCP server with read tools and draft-only writes.
- Acceptance: every UI action has an API equivalent; contract tests from spec. Evidence: Xero Accounting API; Campfire API, webhooks, OAuth, MCP. Priority: P0 API; P1 webhooks; P2 MCP.

### Import and Migration

**IMP-01 Importers**
- Xero via OAuth (accounts, contacts, items, tracking categories to dimensions, tax rates, invoices, bills, credit notes, payments, bank transactions, journals); QuickBooks Online; CSV mapping UI; NetSuite via CSV.
- Rules: import to sandbox entity, compare TB per month, then promote. Acceptance: TB parity at every month end. Evidence: Campfire Migration Agent and migration service. Priority: P1.

### AI Assistance

**AI-01 Categorization, agents, natural-language queries**
- Rules: models only propose; writes land as DRAFT or in a suggestion queue with confidence, rationale and source links; logged as AGENT plus approving user; per-agent autonomy setting; provider-agnostic LLM interface with self-hosted option; no training on tenant data without opt-in.
- Agents: categorization, document extraction, missing receipt chase, accrual suggestions, flux commentary, anomaly detection (duplicate bills, changed vendor bank details).
- Acceptance: per-agent precision/recall evaluation in CI. Evidence: Xero JAX (chat available to all users, auto bank rec beta);\[40\]\[41\] Campfire Ember Agents (beta).\[42\] Priority: P2, Phase 4.

## 6. Worked Specifications (turn each example into unit tests)

### 6.1 Posting engine
- Per JE: sum(debit) = sum(credit) in transaction currency and in functional currency. base = round(amount x rate, 2) per line; residual posts to Rounding.
- Example: EUR Dr 33.33, 33.33, 33.34 / Cr AP 100.00 at 1.0837 -> base 36.12, 36.12, 36.13 = 108.37 both sides; no rounding line.
- Balance at D = sum of posted lines dated <= D.

### 6.2 Bank matching
1. Rules by priority pre-fill a "create" suggestion.
2. Exact: open items with equal amount, date within +/- 7 days. Score = 100 - 2 x |days| + 20 if reference equals document number.
3. Fuzzy: equal amount and payee Jaro-Winkler >= 0.85 to contact name or alias.
4. One-to-many: bounded subset-sum over up to 8 open items of one contact summing exactly.
5. Show suggestion only if score >= 70.
- Fixture: +1,500.00 Mar 10 "ACME CORP INV-1042"; INV-1042 due Mar 8 scores 116 (selected); INV-1050 1,500 scores 96.
- Fixture: +2,250.00 Beta LLC; open 1,000, 1,250, 900 -> {1,000, 1,250}.

### 6.3 Payments, credits, cash basis
- Invoice 1,000 (600 consulting, 400 licenses). Payment 500: Dr Bank 500 / Cr AR 500; PARTIALLY_PAID, due 500.
- Credit note 100: Dr Revenue 100 / Cr AR 100 on approval; allocation reduces due to 400, no extra JE.
- Overpayment 1,200 on a 1,000 invoice: Dr Bank 1,200 / Cr AR 1,000 / Cr Customer Credits 200; later Dr Customer Credits 200 / Cr AR 200.
- Cash basis: revenue = line x (allocated payment / invoice total): payment 500 -> consulting 300, licenses 200. Derived from payments, never a second ledger.

### 6.4 Multi-currency
- USD functional. EUR 1,000 invoice Jan 20 at 1.10: Dr AR 1,100 / Cr Revenue 1,100.
- Jan 31 at 1.12: Dr AR 20 / Cr Unrealized FX Gain 20, reversed Feb 1.
- Feb 15 receipt at 1.08: Dr Bank 1,080, Dr Realized FX Loss 20 / Cr AR 1,100.
- Revalue monetary accounts only (bank, AR, AP, IC, customer credits).

### 6.5 ASC 606 schedules
- $12,000 subscription Jan 15, 2026 to Jan 14, 2027 (365 days). Daily: 32.876712/day; Jan (17 days) 558.90; Feb (28) 920.55; last period absorbs rounding so total is 12,000.00.
- Monthly with mid-month start: partial months prorated by days; full months 1,000.00.
- Allocation: license SSP 10,000, onboarding SSP 2,000, price 11,000 -> license 9,166.67 ratable, onboarding 1,833.33 at completion.
- Prospective modification Jul 15: +$6,000 for the rest of term; remaining 6,000 + 6,000 over remaining 184 days.
- Rollforward: opening + billings - recognized +/- adjustments = closing = GL Deferred Revenue.
- Billing in advance: Dr AR 12,000 / Cr Deferred Revenue 12,000; each period Dr Deferred Revenue / Cr Subscription Revenue.

### 6.6 Prepaid
- Mar 1 insurance 6,000 for Mar to Aug: Dr Prepaid / Cr AP 6,000; monthly Dr Insurance 1,000 / Cr Prepaid 1,000; balance after June 2,000.

### 6.7 Depreciation
- SL: 36,000, salvage 0, 36 months, full-month convention: 1,000/month.
- DDB: rate 2 / life; 10,000 over 5 years: 4,000, 2,400, then switch to SL when larger; never below salvage.

### 6.8 Intercompany and translation
- Parent (USD) lends Sub (EUR) USD 10,000: Parent Dr IC Receivable / Cr Bank 10,000; Sub at 1.10 Dr Bank EUR 9,090.91 / Cr IC Payable EUR 9,090.91 (USD-denominated, revalued in Sub).
- Elimination entity: Dr IC Payable 10,000 / Cr IC Receivable 10,000.
- Current rate method (ASC 830): assets and liabilities at closing, P&L at average, equity at historical, plug to CTA in OCI. Sub: assets 1,000, liabilities 400, capital 500 (1.05), NI 100 (avg 1.08), closing 1.10 -> 1,100, 440, 525, 108; CTA = 27.

### 6.9 Statements and aging
- BS: current-year earnings = P&L since fiscal year start; retained earnings = prior years.
- Indirect cash flow: NI 50,000 + depreciation 5,000 - AR increase 12,000 + AP increase 4,000 + deferred revenue increase 20,000 = operating 67,000.
- Aged AR at as-of date uses open amount at that date, buckets Current, 1-30, 31-60, 61-90, 90+.

### 6.10 Sales tax
- Exclusive per line: 199.99 at 8.875% = 17.75. Inclusive: tax = gross x r / (1 + r); 108.88 -> 8.88, net 100.00. Compound components apply on net plus prior components.

### 6.11 Close and lock
- Order: bank recs, subledger tie-outs (aging = control accounts), schedule runs, revaluation, IC match, eliminations, translation, flux, sign-off, hard lock. Corrections after lock go to the first open period, linked to the original.

## 7. UX Principles and Key Screens

Rules derived from Xero's patterns, implemented with original visuals, copy and icons:
1. Plain-language labels ("Money in", "Awaiting payment"); accounting terms in tooltips.
2. Status tabs with counts and totals on every document list.
3. "+ New" quick-create and "/" search on every screen.
4. Keyboard-first entry: Enter adds a line; date shortcuts (t, tom, yes, +Nd, +Nw, +Nm, next fri, *N); arithmetic in numeric fields.
5. Inline list editing; autosaved drafts; undo toasts for non-posting actions.
6. A collapsible "Journal preview" on every document.
7. Every number drills to source.

Screens:
- **Dashboard:** bank tiles (feed vs ledger balance, "N items to reconcile"), invoices owed, bills to pay, cash in/out, close progress, AI suggestion count.
- **Bank reconciliation:** each row pairs the statement line (left) with a suggested match or Match/Create/Transfer tabs (right) and an "OK" button; rule badge; bulk accept; find-and-match panel with running difference.
- **Invoice editor:** header, line grid, totals, journal preview, Save draft / Submit / Approve / Approve and send, history panel.
- **Bill entry:** document image left, extracted form right; duplicate banner; approval route preview.
- **Journal entry:** running debit/credit totals, imbalance indicator, auto-reverse date, attachments.
- **Chart of accounts:** tabs by type, inline balances, archive, dimension requirements.
- **Reports:** favorites; parameter bar (dates, basis, compare, dimensions, entity or group); drill-down; PDF, XLSX, CSV.
- **Close checklist:** percent complete, lock button, tasks by area with owner, due date, prepared/reviewed marks, linked JEs, flux panel.
- **Consolidation:** entity columns plus Eliminations, Translation/CTA, Consolidated; cell drill-down; IC exceptions badge.

## 8. Non-Functional Requirements

### 8.1 Security
- S1 RLS on every tenant table via `current_setting('app.org_id')` set per transaction; CI cross-tenant test on every endpoint returns zero rows.
- S2 Argon2id passwords, TOTP and WebAuthn passkeys, org-enforced MFA; OIDC and SAML SSO; SCIM (P2).
- S3 Server-side, deny-by-default checks per action, entity and dimension scope.
- S4 Segregation of duties for JEs, bills, payment batches, close tasks; logged emergency override.
- S5 No UPDATE/DELETE grants on posted ledger tables; hash chains; daily anchor to write-once storage.
- S6 TLS 1.2+ (1.3 preferred); encryption at rest; per-tenant envelope encryption (KMS or Vault) for bank numbers, TINs, EINs, aggregator tokens.
- S7 Bank credentials never touch the product; tokens revoked on disconnect.
- S8 Secrets in Vault, cloud KMS or Docker secrets; rotation runbook.
- S9 Private bucket, signed URLs expiring in 5 minutes, MIME sniffing, antivirus, 25 MB cap.
- S10 HttpOnly, Secure, SameSite cookies; 30 min idle, 12 h absolute; device revoke.
- S11 Rate limits per IP and token (e.g. 600/min), login throttling, webhook replay protection.
- S12 OWASP ASVS Level 2 checklist; Top 10 tests; SAST, SCA, container scans per PR; SBOM per release.
- S13 WAL archiving with PITR; hosted RPO 5 min, RTO 4 h; quarterly restore drill.
- S14 SOC 1 / SOC 2 readiness: admin audit log, PR-based change management, access review export, environment separation, incident log. Campfire markets SOC 1 and SOC 2, so buyers will ask.

### 8.2 Performance
- P1 API p95 under 200 ms reads, 400 ms document writes, 50 concurrent users per tenant.
- P2 TB, P&L, BS for one entity, 12 months: under 1 s at 1M lines, under 3 s at 10M; 20-entity consolidation under 5 s at 10M.
- P3 LCP under 2.5 s, INP under 200 ms, CLS under 0.1 at p75; interactive under 3.5 s on mid-range Android over 4G.
- P4 journal_lines partitioned by year; indexes (entity_id, account_id, date), (entity_id, date), (source_type, source_id).
- P5 account_period_balance snapshots (entity, account, period, dimension_hash) updated transactionally; reports = snapshots plus delta.
- P6 Cursor pagination, max 500.
- P7 Postgres-backed job queue for sync, imports, schedule runs, revaluation, consolidation, PDF, OCR, webhooks; idempotent job keys.
- P8 Report cache keyed by (entity, params, ledger_version), invalidated on post.
- P9 Exact decimals end to end; round half away from zero to currency decimals.

### 8.3 Mobile Compatibility
- M1 Mobile-first for every screen; breakpoints 360, 390, 768, 1024, 1440 px.
- M2 Touch targets at least 44 x 44 px (above the WCAG 2.2 AA 24 px minimum).
- M3 Tables become cards below 768 px (amount, status, contact).
- M4 Camera capture with client-side compression under 2 MB.
- M5 All approvals usable on mobile.
- M6 Reconciliation as one card per line: accept, skip, detail.
- M7 Installable PWA; offline read cache and queued drafts only, never offline posting.
- M8 WCAG 2.2 AA; axe checks in CI plus manual audit per release.

## 9. Recommended Architecture

| Option | Pros | Cons |
|---|---|---|
| A. TypeScript: React (Vite) + Node (Fastify) + PostgreSQL | One language, strong Claude Code fluency, shared Zod types | Decimal care in JS (decimal.js, string transport) |
| B. Django + React | Mature ORM and admin | Two languages |
| C. Go + React | Speed, single binary | Slower CRUD velocity |

**Recommendation: A.** pnpm monorepo: `apps/web`, `apps/api`, `apps/worker`, `packages/ledger` (pure posting and calculation, no I/O, fully unit-tested), `packages/schema` (OpenAPI plus Zod), `packages/connectors`. PostgreSQL 16+ (RLS, NUMERIC, partitioning, triggers); pg-boss jobs; S3-compatible storage (MinIO self-hosted). Skip TigerBeetle or a ledger service in v1: accounting needs metadata, joins and reporting Postgres already provides.

- Tenancy: shared schema plus RLS; optional dedicated database for large hosted tenants.
- Self-hosting: `docker compose up` (api, web, worker, postgres, minio), migrations on boot.
- The web app uses only the public API. Connectors implement a typed interface (auth, cursor, field ownership, webhooks).

| Licence | Effect | Trade-off |
|---|---|---|
| AGPL-3.0 (Bigcapital uses it) | Hosted forks must share changes | Some enterprises avoid AGPL |
| Open core (MIT/Apache + proprietary) | Easy adoption | Competitors host the core |
| FSL / BSL | Opens later | Not OSI open source |

Recommendation: AGPL-3.0 plus a CLA enabling a commercial licence; monetize managed hosting.

## 10. Phased Build Plan (one epic per Claude Code session)

Definition of done for every epic: merged, reversible migrations, OpenAPI updated, unit and integration tests green, acceptance criteria automated, mobile breakpoints checked, docs page added.

**Phase 0:** E0.1 Repo, CI, Compose, float-ban lint (health check serves; SAST/SCA run). E0.2 Auth, orgs, entities, RBAC, RLS (cross-tenant and cross-entity denial tests). E0.3 Audit log hash chain (tamper test). E0.4 COA, dimensions, periods. E0.5 Posting engine, reversal, lock (6.1, 6.11).

**Phase 1:** E1.1 Contacts, items. E1.2 Invoices, credit notes, payments (6.3). E1.3 Bills. E1.4 Bank import and Plaid sync (dedupe, pending-to-posted). E1.5 Reconciliation (6.2). E1.6 TB, P&L, BS, GL, aging, cash basis (6.9). E1.7 Dashboard, search. E1.8 Xero importer (TB parity).

**Phase 2:** E2.1 Quotes, repeating, reminders, Stripe links. E2.2 Rules, cash coding, transfers. E2.3 Approvals, SoD, OCR. E2.4 Multi-currency (6.4). E2.5 Sales tax (6.10). E2.6 Fixed assets (6.7). E2.7 Budgets, layouts, packs. E2.8 PWA and mobile flows. E2.9 Webhooks, OAuth, QuickBooks importer.

**Phase 3:** E3.1 Prepaid and accruals (6.6). E3.2 Revenue contracts and schedules (6.5). E3.3 Stripe billing sync. E3.4 Intercompany. E3.5 Consolidation and CTA (6.8). E3.6 Close checklist, recs, flux. E3.7 SSO, SCIM, NACHA, 1099.

**Phase 4:** E4.1 Suggestion queue and agent framework. E4.2 Categorization. E4.3 Extraction. E4.4 NL query over snapshots (read-only). E4.5 MCP server. E4.6 Flux and anomaly agents. Each with precision thresholds on evaluation sets.

## 11. Open Source Landscape

| Project | Licence | Stars (late 2026) | Strengths | Gaps |
|---|---|---|---|---|
| ERPNext | GPL-3.0 | 42,257 | Full ERP, multi-company | Heavy UX, no ASC 606 workflow |
| Odoo Community | LGPL-3.0 | 55k | Ecosystem | Full accounting Enterprise-only (OCA modules partly restore) |
| Akaunting | Disputed (one source: BSL) | 10.3k | Simple SMB UX | Single company; licence risk |
| Bigcapital | AGPL-3.0 | 4,281 | TS/React, Docker, bank feeds | No consolidation, rev rec, close |
| Frappe Books | AGPL-3.0 | 4.7k | Clean UX | Desktop archived Oct 2, 2026; web version new |
| hledger, Beancount, Ledger | GPL family | hledger 4.8k | Correctness, scripting | No team workflow |
| Formance Ledger | MIT | 1.4k | Programmable ledger | Not accounting software |
| Blnk | Apache-2.0 | Not verified | Ledger plus reconciliation | Fintech, not GL |
| TigerBeetle | Apache-2.0 | 17k | Throughput, Jepsen-tested | Database layer only |
| LedgerSMB, GnuCash, Tryton, Dolibarr, Invoice Ninja, Crater, Kill Bill | Various | Not verified | Mature niches | None combines multi-entity, rev rec, close, modern UX |
| Manager.io | Proprietary | n/a | Broad features | Not open source |

Reuse ideas: Bigcapital's Docker and AGPL model; ERPNext's multi-company dimensions; hledger balance assertions as test oracles; Kill Bill's subscription model for REV-02.

## 12. Legal and IP Hygiene (not legal advice)

- Implement from public functional descriptions and accounting standards; do not copy code, layouts, icons, help text or copy from Xero or Campfire.
- Avoid "Xero", "JAX", "Campfire", "Ember" or similar names; nominative importer labels ("Import from Xero") only.
- Use vendor APIs only under developer terms with user-authorized OAuth; no scraping.
- Keep a clean-room record; contributors sign the CLA.

## 13. Caveats and Open Questions

- Campfire pricing is quote-only; module boundaries come from third-party reviews. Bill pay rails, purchase orders, 1099, budgeting depth and mobile support were not verifiable publicly.
- Campfire claims (95%+ model accuracy, Fooji close 15 to 3 days, Replit revenue close in 30 minutes) are vendor marketing.\[15\]
- Third-party trackers still show older Xero prices ($25/$55/$90); $27/$59/$97 reflects the October 1, 2026 increase.\[43\]\[44\] Promotions change often.
- Xero gap claims from competitors (DualEntry, Numeric, Cheetah) are marketing; the core facts are corroborated by Xero's Product Ideas portal.
- Some Xero details (Hubdoc, report packs, lock dates, find and recode, advisor role) are from Xero's public documentation as generally known and were not re-fetched.
- JAX auto bank reconciliation is beta; XeroForce month-end agent has no availability date.\[45\]
- Star counts are third-party snapshots and drift. Stripe Financial Connections transaction pricing is third-party reported;\[46\]\[47\] MX pricing is not public.\[30\]
- Not accounting, tax or legal advice: validate ASC 606, ASC 830 and sales tax logic with a CPA.

## Sources

1. [DualEntry vs Xero: Xero Alternative for Multi-Entity Teams](https://www.dualentry.com/versus/dualentry-vs-xero)
2. [9 Best Accounting Software in 2026](https://openalternative.co/categories/business-software/finance-accounting/accounting-software)
3. [Odoo Community vs Enterprise for manufacturers](https://carbon.ms/learn/odoo-community-vs-enterprise)
4. [Xero vs Sage 50: which is better for your UK organisation?](https://www.iplicit.com/blog/xero-vs-sage-50)
5. [Campfire ERP (2026): Pricing, Verdict & Limits](https://hokai.io/hub/tools/campfire)
6. [Accounting API Invoices — Xero Developer](https://developer.xero.com/documentation/api/accounting/invoices)
7. [Xero Hints, Tips & Shortcuts](https://smartiesbookkeeping.co.uk/archives/1860)
8. [Xero shortcuts](https://contando.co.uk/xero-shortcuts/)
9. [Multi-entity reporting in Xero: what you can do natively vs what you actually need](https://clarityledger.uk/blog/multi-entity-reporting-xero)
10. [Let's Talk About Xero’s Multi-Entity Limitations](https://www.accord-consulting.com/news/article/xero-multi-entity-limitations)
11. [Modern Close Management on Campfire](https://campfire.ai/blog/modern-close-management-on-campfire)
12. [January 2026 Product Updates: Automation, Intelligence, and Global Scale](https://campfire.ai/blog/january-2026-product-updates-automation-intelligence-and-global-scale)
13. [ASC 606 Revenue Recognition Criteria: Checklist and Worked Example](https://campfire.ai/resources/606-revenue-recognition-criteria)
14. [Campfire vs Rillet: AI-Native ERP Comparison and Decision Rubric](https://campfire.ai/resources/campfire-vs-rillet)
15. [Campfire](https://campfire.ai/)
16. [Campfire Introduces Ember Agents for Accounting Teams - CPA Practice Advisor](https://www.cpapracticeadvisor.com/2026/03/20/campfire-introduces-ember-agents-for-accounting-teams/180023/)
17. [Campfire Review 2026](https://auditfriendly.co/software/campfire)
18. [Campfire API — Docs, Endpoints & OpenAPI](https://apis.io/providers/campfire/)
19. <https://docs.campfire.ai/>
20. [Campfire Pros and Cons](https://www.g2.com/products/campfire-2026-02-16/reviews?qs=pros-and-cons)
21. [Campfire Core Accounting by Campfire](https://app.airframe.ai/product/campfire-ai-core-accounting)
22. [Campfire Reviews December 2026: Details, Pricing, & Features](https://www.g2.com/products/campfire-2026-02-16/reviews)
23. [Odoo Community Edition: What It Can and Can’t Do for Your Business](https://www.sohob.co.uk/posts/odoo-community-edition-what-it-can-and-cant-do-for-your-business)
24. [Open-Source QuickBooks Alternatives (2027): 9 Free Accounting Tools to Replace QuickBooks Online, From GnuCash and Bigcapital to ERPNext and Dolibarr](https://www.femaleswitch.com/directories/tpost/open-source-quickbooks-alternatives)
25. [5 Best Open Source Banking Software Tools](https://opensourcetools.org/category/banking-software/)
26. [How Fora Travel boosted overall accounting efficiency by 33% with Campfire](https://campfire.ai/blog/fora-case-study)
27. [Request 24 months of transaction history when linking a bank by raj-shah14 · Pull Request #41 · raj-shah14/finance-app · GitHub](https://github.com/raj-shah14/finance-app/pull/41)
28. [Transactions](https://plaid.com/docs/transactions/)
29. [Plaid Transactions API Guide & Sync Flow](https://www.anygen.io/showcase/plaid-transactions-api/index.html)
30. [How Much Does a Bank Data API Really Cost Your Startup in 2026? The Refresh Cadence Decides - Startupik](https://startupik.com/bank-data-api-cost-startup-2026/)
31. [How to Fix the Plaid ITEM\_LOGIN\_REQUIRED Error in 2026 — Babul Jack](https://babuljack.com/blog/plaid-item-login-required-fix)
32. [Transactions - Teller Developer Documentation](https://teller.io/docs/api/account/transactions)
33. [Teller - The API for your bank account](https://teller.io/)
34. [Extended Transaction History - MX Documentation](https://docs.mx.com/products/connectivity/extended-transaction-history)
35. [Aggregation - MX Documentation](https://docs.mx.com/api-reference/platform-api/v20260929/overview/aggregation)
36. <https://docs.stripe.com/financial-connections/transactions>
37. [Plaid overhaul: Canadian banks, scheduled sync, pending → posted by LePet1tPrince · Pull Request #274 · LePet1tPrince/koala\_budget · GitHub](https://github.com/LePet1tPrince/koala_budget/pull/274)
38. [Controllers' Tech Stack: A 2026 Playbook for Modern Finance Teams](https://campfire.ai/blog/controllers-tech-stack-a-2026-playbook-for-modern-finance-teams)
39. [Stripe](https://campfire.ai/integrations/stripe)
40. [Xero Review 2026](https://intelnum.com/tools/xero)
41. [JAX in Xero — What Xero's AI Agent Does Today](https://www.sage2xero.com/jax-ai.html)
42. [Campfire Ember AI Reviewed: What the Anthropic-Powered Agent Actually Does](https://zanovoy.com/blog/campfire-ember-ai-reviewed)
43. [Full Xero Review With Updated US Pricing and Features (2026)](https://eleven.run/blog/xero-review)
44. [Xero Pricing 2026: Plans, Add-Ons & Fees](https://toollers.com/pricing/xero-pricing/)
45. [Xero AI Agents in 2026: Shipped, Beta or Just Announced](https://gravity.fast/blog/xero-ai-agent/)
46. [Stripe Pricing 2027: Fees, Hidden Costs and When It Gets Expensive](https://finix.com/resources/blogs/stripe-pricing)
47. [Best Plaid Alternatives in 2026: 10 Bank Data APIs](https://stablecoininsider.org/plaid-alternatives/)
