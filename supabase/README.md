# Supabase migration contract

Database changes are SQL-first and live in `supabase/migrations/`. Each migration must add
the required constraints, indexes, RLS policies, audit events, and rollback/reconciliation
notes for the state it introduces.

Before deployment, review Supabase security advisors and test the migration in a safe
environment. Do not commit database passwords, service-role keys, customer receipt files,
or production exports.

## Production database release

The manually dispatched
[`Supabase production release`](../.github/workflows/supabase-production-release.yml) workflow is
the only repository automation allowed to apply canonical migrations to the production database.
It runs only from `main`, uses the GitHub `production` environment, and has no staging, plan, or
dry-run mode. Before the protected job can read credentials, the caller must enter the exact
production project reference in `confirm_production_project_ref`, the exact full reviewed workflow
commit in `confirm_main_commit_sha`, and the phrase `APPLY PRODUCTION MIGRATIONS`.

Configure exactly these GitHub `production` environment secrets with production-only values:

- `SUPABASE_ACCESS_TOKEN`
- `SUPABASE_DB_PASSWORD`

The workflow pins the Supabase CLI, verifies the checked-out commit, links only the production
project, independently checks the CLI linked-project state, then uses the production IPv4 session
pooler to list the migration ledger, apply the canonical migrations, and list the resulting ledger.
It does not seed customers, deploy a runtime, or start Telegram. This workflow does not enable financial execution.
Financial activation remains a separate, explicitly authorized production operation after the
database and runtimes are verified.

### Production TeleBirr trust binding

After the production migrations are current, create the production-only operational material once
with `infra/operations/provision-telebirr-operational-secrets.ps1 -EnvironmentName production`.
The provisioner writes encrypted private material and passwords plus the corresponding public
identifiers directly to the protected GitHub `production` environment. It refuses to overwrite or
rotate any existing name and removes its bounded local temporary directory.

The manually dispatched
[`TeleBirr operational trust`](../.github/workflows/telebirr-operational-trust.yml) workflow then
selects the exact `production` environment, requires the caller to repeat the target, production
project ref, reviewed `main` SHA, and trust-only phrase, and validates every private/public key pair
before opening the database connection. The SQL independently binds the assignment signer key ID to
the selected target. Its serializable operation may insert only the one immutable assignment-signer
trust row while all seven financial/provider switches are disabled and no draft or armed pilot
exists. The returned postcondition includes the exact deployment target. Production trust setup is
a real cryptographic prerequisite for the bridge and Android verifier; it is not financial
activation and cannot claim, settle, transfer, or move money.

### Hosted migration-ledger reconciliation

The staging project contains two 2026-08-29 migration entries created by guarded operational
credential-validity recovery. Their matching repository files are intentionally comment-only
ledger markers: fresh databases must not reproduce an old staging credential lifetime. The
Telegram proof-status migration was first reviewed under source timestamp `20260902224258`, but the
Supabase management migration tool installed the reviewed body under hosted version
`20260903140617`; the canonical filename uses the hosted version. The infrastructure verifier pins
these facts and requires the operational markers to remain no-op. Do not use `migration repair` to
erase or invent history when a hosted entry differs; inspect its exact name and effect first.

Production TeleBirr recovery on 2026-09-16 likewise recorded six guarded operational entries under
hosted versions `20260916131633`, `20260916134441`, `20260916134810`, `20260916134849`,
`20260916135027`, and `20260916141308`. Their repository files are comment-only ledger markers.
Replay-safe canonical finalizers follow the runtime-retry foundation at versions `20260916151200`,
`20260916151300`, `20260916151500`, `20260916152000`, and `20260916152500`; they converge a clean
database and safely validate an already-correct hosted database. This preserves both truthful hosted
history and dependency-correct clean replay without migration-ledger repair.

Production Owner recovery on 2026-11-12 recorded a one-time runtime credential
handoff at hosted version `20261112132147`; its repository file is a comment-only
ledger marker so a fresh database never receives that hosted credential. The
Owner submitted-payments optimization was installed at hosted version
`20261112133617`, also represented by a comment-only marker. The replay-safe
canonical optimization at `20261112134500` applies the function change on a
fresh database and returns without changes on the already-correct hosted one.
