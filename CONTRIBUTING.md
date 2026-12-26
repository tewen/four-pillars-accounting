# Contributing to Four Pillars

Thanks for helping. A few rules keep the project legally clean and the accounting trustworthy.

## License and CLA

Four Pillars is licensed under the [GNU AGPL-3.0](LICENSE). Before we can merge your first pull
request you must sign the [Contributor License Agreement](CLA.md). The CLA bot will prompt you on
the PR. The CLA lets the project steward also offer the code under commercial terms, which funds
development of the open-source version.

Every TypeScript and JavaScript source file starts with
`// SPDX-License-Identifier: AGPL-3.0-only`. `pnpm lint` checks this; `pnpm license:fix` adds the
header to new files.

## Clean-room policy

We build from public descriptions of functionality and from domain knowledge (accounting standards,
tax practice, bookkeeping conventions). Do **not** contribute anything derived from another
product's source code, UI screenshots, help-article text, templates or document forms. Don't use
other vendors' trademarks in product names, identifiers or copy beyond fair nominative comparison.
Record notable design decisions and their public sources in the PR description.

## Development

```sh
corepack enable pnpm
pnpm install
cp .env.example .env
pnpm db:up        # Postgres on localhost:5433
pnpm seed         # migrates and loads the demo organization
pnpm dev
```

Before opening a PR, run `pnpm lint && pnpm typecheck && pnpm test`.

## Ground rules for code

- **Money** is an exact decimal: `NUMERIC(20,4)` in Postgres, strings in JSON and `Decimal` in
  TypeScript. Exchange rates are `NUMERIC(20,10)`. Never use JavaScript floats for money. Use
  `@fourpillars/ledger`.
- **Ledger invariants** are enforced in Postgres, not only in the app. Posted entries must balance
  and are never edited; corrections are reversals. Don't bypass the triggers or period locks.
- **Tenancy**: every tenant table has an RLS policy keyed to the organization.
- **Authorization** is checked on the server and denied by default. Never trust a resource ID
  without checking organization and entity access.
- **Audit**: mutations write their audit entry in the same transaction.
- **Mobile first**: every screen must work on a phone-sized display.

## Commit and PR conventions

Small, focused PRs. Every change to behavior includes tests, and the `test` and `security` checks must
pass before merging; [AGENTS.md](AGENTS.md) says where tests go. Reference the relevant section or spec ID from
[PROJECT_PLAN.md](PROJECT_PLAN.md) in the PR description. All changes go through PR review.
