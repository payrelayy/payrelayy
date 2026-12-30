# Infrastructure contract

## Production operations

The production stack is defined in [`compose.production.yaml`](compose.production.yaml) and
deployed through the exact-target `production-runtime.yml` workflow. See the
[non-financial operations guide](../docs/nonfinancial-operations.md) for service health,
download troubleshooting, and verification limits. The production stack does not deploy a
financial executor. The optional compositions below do not describe currently deployed production
services.

Every live or shadow TeleBirr deployment is also bound to the reviewed pilot UUID in
[`production-telebirr-pilot-binding`](production-telebirr-pilot-binding). Rotate that marker in a
reviewed commit before deploying a different pilot. This ensures that a pilot change produces a
new immutable production release instead of silently reusing a finalized commit with stale
assignment-broker configuration.

## Optional isolated compositions

The repository provides:

- [`../Dockerfile`](../Dockerfile): locked dependency builds and distinct non-root API,
  customer-web, Owner-control, beta-admission, bot, executor, TeleBirr assignment-broker,
  TeleBirr device-state-broker, trusted TeleBirr verifier, and secret-free gateway runtime targets
  with no secret copied into them;
- [`compose.inactive.yaml`](compose.inactive.yaml): an explicitly `inactive` Compose profile on an
  internal Docker network, with neither an image-exposed nor published host port; it contains the
  API and customer-web fail-closed runtime containers.
- [`compose.executor.yaml`](compose.executor.yaml): a separate, explicit-profile-only, non-root
  deposit-executor activation composition plus an isolated manual session provisioner. Both consume
  one immutable image reference; the executor requires an explicit deployment target and a lifetime
  database singleton. It publishes no port and changes no database switch; see
  [`executor.md`](executor.md);
- [`compose.telebirr-device-pilot.yaml`](compose.telebirr-device-pilot.yaml): an explicit-profile,
  no-money composition for the two private Unix-socket brokers and the database-free Android
  bridge. It publishes no host port, gives each broker separate database egress, gives the bridge
  only the internal Caddy ingress network, and contains no calendar stop; see
  [`telebirr-device-pilot.md`](telebirr-device-pilot.md);
- [`compose.trusted-telebirr-verifier.yaml`](compose.trusted-telebirr-verifier.yaml): a separate
  explicit-profile-only, non-root trusted-verifier worker with one direct PostgreSQL connection,
  lifetime singleton, no published port, fixed loopback health, and database-staged evidence as its
  only work ingress.
  Its image, short-lived login, public-key pins, CA, and three activation gates are all required at
  invocation time and none is provisioned by this repository;
- [`compose.production-trusted-telebirr-verifier.yaml`](compose.production-trusted-telebirr-verifier.yaml):
  a production-only explicit profile pinned to a staged Docker content ID and reviewed public-key
  manifest, with all process gates fixed off. Its manual exact-target stage/status controls,
  deliberately absent activation route, and independent emergency kill switches are documented in
  [`production-trusted-telebirr-verifier.md`](production-trusted-telebirr-verifier.md);
- [`compose.telebirr-shadow-verifier.yaml`](compose.telebirr-shadow-verifier.yaml): a separate
  explicit-profile-only, dry-run-only authenticated shadow observer. It uses a distinct no-login
  runtime/function surface and append-only lineage, publishes no port, fixes both live-money gates
  off, and can record only advisory outcomes with null financial IDs and false settlement;
- [`.github/workflows/customer-web-image-smoke.yml`](../.github/workflows/customer-web-image-smoke.yml):
  builds the real customer-web image, verifies its non-root identity and immutable revision label,
  requires the credential-free production entrypoint to fail closed, and probes the built app only
  through inert Auth and PostgreSQL ports with every runtime gate disabled;
- [`.dockerignore`](../.dockerignore): excludes local configuration, Git metadata, credentials,
  runtime data, and generated output from the image context.

The inactive API container is read-only, has all Linux capabilities dropped, and uses a small
temporary filesystem. Its default healthcheck uses `/healthz`.

## Validation only

When Docker is available, these commands validate the artifact; they do not provision a VM or
enable a customer-facing service:

```powershell
docker build --target api --build-arg VCS_REF=<reviewed-commit> `
  --tag fetanagent-api:inactive-<short-commit> .
docker build --target customer-web --build-arg VCS_REF=<reviewed-commit> `
  --tag fetanagent-customer-web:inactive-<short-commit> .
docker compose -f infra/compose.inactive.yaml config
node infra/verify-executor-deployment.mjs
node infra/verify-customer-web-image.mjs
node infra/verify-trusted-telebirr-verifier-deployment.mjs
node infra/verify-telebirr-shadow-verifier-deployment.mjs
```

The `inactive` profile guards against an accidental default `up`. Production secrets are supplied
outside this repository through separately scoped protected runtimes. No container may mount the
Docker socket or receive secrets outside its assigned role.
