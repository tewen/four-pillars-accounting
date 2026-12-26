# Guidance for coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Its rules on money, ledger invariants, tenancy, authorization and licensing apply to agents too.

## Every change includes tests

- Any change to behavior ships with automated tests in the same pull request. A bug fix includes a test that fails without the fix.
- Cover the ways a change can go wrong, not only the expected path: missing permissions, another organization's data, invalid input, locked periods, unbalanced entries.
- Changes with no behavior to test (documentation, copy, styling, dependency bumps) need no new test. Say so in the pull request description.
- Never delete, skip or weaken a test to get a change through. If the intended behavior changed, update the test and explain why in the pull request.

## Where tests go

| Change | Tests |
|---|---|
| `packages/ledger` | Unit tests in `packages/ledger/test`. Put accounting calculations here so they can be tested without a database. |
| `apps/api` | Tests in `apps/api/test`, run against a real Postgres. Use the helpers in `helpers.ts`; do not mock the database, because it enforces the ledger rules. |
| `apps/web` | Tests in `apps/web/test`, using Vitest and Testing Library. Use `renderApp` and `mockApi` from `helpers.tsx`, and check what the user sees. Calculations still belong in `packages/ledger` and rules in the API. |

To support another bank's CSV, add a small made-up sample of its layout to `FORMATS` in `apps/api/test/csv.test.ts`. Never commit a real statement; `tmp/` is ignored by git for keeping one locally. People can map an unknown layout themselves, so a new sample is for making the guess right. Do not change how existing layouts are read: overlapping exports are recognized by date, amount, description, payee and reference, so a different reading could import rows twice.

Name test files `*.test.ts`, or `*.test.tsx` if they render components. `pnpm test` runs the `test` script of every package, so new files and packages are picked up without changing the workflow.

## Before opening a pull request

```sh
pnpm db:up
pnpm lint && pnpm typecheck && pnpm test
pnpm --filter @fourpillars/api test ledger    # only the API test files matching "ledger"
```

GitHub Actions ([ci.yml](.github/workflows/ci.yml)) runs the same checks on every pull request. `main` only accepts pull requests whose `test` and `security` checks pass; never work around that. Merging to `main` deploys to production.

If a pull request adds a database migration, say so in its description. Migrations are not run by the deployment and have to be applied to production before merging.
