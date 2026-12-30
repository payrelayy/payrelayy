# Deposit executor deployment boundary

## Status

[`compose.executor.yaml`](compose.executor.yaml) is the dedicated, disabled-by-default activation
composition for FetanAgent's behind-the-scenes KemerBet deposit executor. It is not part of the
current production deployment. Any activation requires a separate reviewed production go/no-go with
an exact database target and unchanged financial switches. All three Compose services require an
explicit profile, publish no port, and have no
inbound action endpoint. The image also contains a separate one-time readiness-seal command; it is
not a long-running service and is never started by an ordinary deployment.

This artifact does not deploy anything, provision a database login, change either database feature
switch, install credentials, or authorize a transfer. The database `payment_verification` and
`deposit_execution` switches remain unchanged. Starting the long-lived executor is blocked until
every item in [Activation blockers](#activation-blockers) is independently satisfied.

The three services have deliberately different capabilities:

| Service                 | Profile                          | Capability                                                                                                                                                                                                                                                                                                     |
| ----------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `executor`              | `executor`                       | One non-root, single-replica execution/reconciliation loop with the exact database, binding, selector, HMAC, and browser-profile inputs                                                                                                                                                                        |
| `session-provision`     | `executor-session-provision`     | One transient, headed manual browser with one account UUID, X11 authorization, the profile volume, and—only for the supervised one-time seal—the reviewed selector, identity HMAC key, exact-five Player file, and empty output; no database URL, binding map, manifest, history key, or financial-action gate |
| `no-transfer-readiness` | `executor-no-transfer-readiness` | One transient, headless, exact-five lookup probe with one bound profile, the identity key/binding, selector v2, and a one-use Player-ID file; no database credential, pilot manifest, history key, Amount operation, transfer method, or action loop                                                           |

The long-lived service is consume-only at the database boundary. Its executor group/runtime can
execute exactly six transitions: the private-pilot lease and final-action fence plus four recovery
transitions for pre-action cancellation, reconciliation handoff, reconciliation leasing, and
reconciliation recording. The legacy unscoped lease and final-action fence are not granted. The
executor cannot execute `app.enqueue_verified_deposit_execution(uuid)` or create work. Enqueue is
internal to the separate atomic private-pilot settlement boundary, which must be called by an
independently provisioned authoritative-verifier boundary.

The executor also requires one exact, externally approved pilot manifest. It contains only the
contract version, pilot-revision UUID, and configuration digest—never a Player ID, customer ID,
KemerBet agent-account ID, or credential. The database-issued lease and fence must repeat the exact
manifest values and the same immutable reservation and authorization token before the browser can
perform a Transfer action.

The local runtime and browser boundary recheck final-action freshness after the database fence
response and after asynchronous page preparation. The concrete driver checks it again immediately
before the click and before permitting the deposit POST. Authority ends at the earlier of the
original execution-lease expiry and ten seconds after `final_action_fenced_at`, matching the
database's fenced-attempt recovery window; invalid or future timestamps do not grant more time.
Immutable timestamp snapshots and a one-way monotonic deadline also prevent mutable `Date` values
or local clock rollback from extending that window. The monotonic budget starts before the fence
request, conservatively including time spent waiting for its response.
Once fenced, a stale or uncertain attempt is never cancelled back into executable work or blindly
retried. It is handed to reconciliation without asserting a successful player credit. The one-shot
request guard also rejects duplicate and delayed deposit requests after the attempt's allowance is
used or closed. These are source safeguards, not evidence that an executor or transfer is enabled.

The executor image uses the distribution Chromium at `/usr/bin/chromium`; Playwright downloads no
browser. The long-lived executor and headed manual provisioner require Chromium's nested sandbox
and do not add a `--no-sandbox` argument. The separately hardened private-preview and one-time
readiness-seal containers use the host-verified outer container sandbox because Chromium's nested
namespace sandbox cannot initialize inside their read-only, capability-free boundary. Activation
Compose has no build section and accepts only the same reviewed
`repository@sha256:<64 lowercase hex>` image reference for every service.

Manual sign-in and the one-time seal are an explicitly trusted, supervised enrollment ceremony.
The operator already trusts the live KemerBet page while typing the credential; during that ceremony
the enrollment container's unsandboxed Chromium renderer and trusted Node process share UID `10001`
and the seal-only selector, identity HMAC, exact-five Player input, profile, and output mounts.
Therefore a compromised enrollment renderer is outside the confidentiality/containment guarantee,
even though the route guard exposes no financial endpoint and the v3 binding cannot be installed
until the exact BrowserContext has closed. Compromised-renderer containment begins only after that
terminal close, when the retained profile enters the isolated snapshot/recheck architecture below.

## Validation only

These commands inspect or build the artifacts. They do not start a service:

```powershell
node infra/verify-executor-deployment.mjs
pnpm --filter @fetanagent/executor build
pnpm --filter @fetanagent/executor test
docker build --target executor --build-arg VCS_REF=<reviewed-full-commit> `
  --build-arg FETANAGENT_CHROMIUM_PACKAGE_VERSION=<reviewed-exact-debian-version> `
  --build-arg FETANAGENT_DEBIAN_SECURITY_SNAPSHOT=<reviewed-snapshot-timestamp> `
  --tag <reviewed-registry>/fetanagent-deposit-executor:<reviewed-commit-tag> .
docker compose -f infra/compose.executor.yaml --profile executor config
docker compose -f infra/compose.executor.yaml --profile executor-session-provision config
docker compose -f infra/compose.executor.yaml --profile executor-no-transfer-readiness config
```

Building is separate from activation. Push the reviewed image through the approved registry path,
record its resulting manifest digest, and set `FETANAGENT_EXECUTOR_IMAGE_REFERENCE` to the complete
`repository@sha256:<64 lowercase hex>` value. Never substitute a tag, image ID, or abbreviated
digest. Do not set a deployment target or start this optional service without a separate reviewed
production activation. Once that review supplies both non-secret values, rerun
`node infra/verify-executor-deployment.mjs` and both
Compose projection commands. Account/display values safely default to empty and external inputs
safely default to fixed host paths, so rendering one inactive profile does not require the other
profile's data. Do not use a real secret merely to render the configuration. Docker is not available
in every local development environment; the checked-in static verifier remains mandatory even when
Docker-based validation is also performed.

## Manual session provisioning

The provisioner creates or reuses exactly
`/var/lib/fetanagent/kemerbet-sessions/<platform-agent-account-uuid>` with mode `0700`, opens one
headed browser, and then waits for the browser to close or for `SIGINT`/`SIGTERM`. It does not
navigate, read a page, or perform any financial action. The operator controls the visible browser
manually. It must run while the long-lived executor is stopped.

Prepare the host profile root once with the container service identity:

```bash
sudo install -d -o 10001 -g 10001 -m 0700 /var/lib/fetanagent/kemerbet-sessions
```

Use a dedicated local X11 display and a copied, least-privilege Xauthority file owned by UID/GID
`10001` with mode `0400`. Do not mount a general credential directory or share a browser profile
between accounts. After the reviewed image exists, the transient command is:

```bash
docker compose -f infra/compose.executor.yaml \
  --profile executor-session-provision run --rm session-provision
```

The required non-secret Compose inputs are the reviewed immutable image reference, one canonical
platform-agent-account UUID, and the dedicated display name. The Xauthority source is an external
file input. The Compose file mounts the X11 socket read-only and gives this service no executor
secret or configuration object.

## External executor inputs

Nothing below belongs in Git or a shared `.env` file. Production paths inside the container are
fixed by `@fetanagent/config`:

| Container path                                                                    | Required content                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/run/secrets/kemerbet_executor_database_url`                                     | Exact target-matched direct-PostgreSQL URL for only `fetanagent_deposit_executor_runtime`, database `postgres`, port `5432`, and `sslmode=verify-full`                                                                |
| `/run/secrets/kemerbet_agent_identity_bindings`                                   | Unique v3 lines of `<canonical UUID> hmac-sha256-agent-identity-v1:<64-lowercase-hex> hmac-sha256-agent-profile-pin-v3:<same 64-lowercase-hex>`; the one-account readiness artifact is exactly 230 bytes including LF |
| `/run/secrets/kemerbet_history_reference_hmac_key`                                | Exactly 64 lowercase hexadecimal characters encoding an independently generated 32-byte key                                                                                                                           |
| `/run/secrets/kemerbet_agent_identity_hmac_key`                                   | Exactly 64 lowercase hexadecimal characters encoding a different independently generated 32-byte key                                                                                                                  |
| `/run/secrets/kemerbet_no_transfer_readiness_player_ids`                          | Exactly five distinct canonical Player IDs, one per line; one-use Phase 1 input, never logged, committed, retained as a pilot manifest, or mounted into the long-lived executor                                       |
| `/run/fetanagent-kemerbet-readiness-seal-output/kemerbet_agent_identity_bindings` | One-time, atomically created mode-`0600` identity-binding output; the command refuses to overwrite an existing file                                                                                                   |
| `/run/configs/private_live_deposit_pilot.v1.json`                                 | Canonical one-line JSON with exact ordered keys `contractVersion`, `pilotRevisionId`, `configurationDigest`; no Player, customer, or account identifiers                                                              |
| `/etc/fetanagent/kemerbet-selector-contract.v2.json`                              | Separately reviewed selector contract v2                                                                                                                                                                              |
| `/run/configs/supabase_ca_certificate`                                            | Public Supabase CA downloaded and fingerprint-verified through the reviewed operator path                                                                                                                             |
| `/var/lib/fetanagent/kemerbet-sessions`                                           | Service-owned `0700` root with one service-owned `0700` child per bound account                                                                                                                                       |

The executor rejects symlinks, path substitution, unsafe owner/mode metadata, file replacement while
reading, equal HMAC keys, malformed or duplicate bindings, missing profiles, unauthenticated or
CAPTCHA sessions, and a visible agent identity that does not match its externally supplied binding.
Errors and health responses contain no account, player, reference, key, or credential material.

## Activation blockers

Do not run `docker compose ... --profile executor up` until all of these are closed:

1. Review `infra/executor-browser.lock.json`, including its exact Debian Chromium package, signed
   Debian Security snapshot timestamp, package digests, and exact-pinned Playwright version. Pass the
   locked package and snapshot as `FETANAGENT_CHROMIUM_PACKAGE_VERSION` and
   `FETANAGENT_DEBIAN_SECURITY_SNAPSHOT`, build and vulnerability-review the image, and record its
   registry manifest digest. Configure the same complete immutable image reference for both
   services and prove the rendered Compose projection contains no tag or build section. The build
   fails unless the package is exact and its major equals the Chromium contract shipped by
   exact-pinned `playwright-core@1.62.1`. The snapshot prevents an upstream repository update from
   silently changing the browser; other apt dependencies still select their newest compatible
   versions from the configured repositories. The resulting image digest—not the Dockerfile
   alone—is the deployable unit.
2. Prove non-root Chromium sandbox startup on the exact target kernel with `cap_drop: ALL`,
   `no-new-privileges`, the read-only root filesystem, and no `--no-sandbox` fallback. A failed
   sandbox probe is a launch blocker, not a reason to disable the sandbox.
3. Provision and review the fingerprint-verified public Supabase CA, selector contract, distinct
   HMAC keys, identity-binding map, exact private-pilot manifest, and one exact authenticated
   profile for every active database agent account. Prove the manifest exactly matches the armed
   database revision/configuration digest and contains no Player, customer, or account identifier.
   Prove `/readyz` rejects a swapped, stale, logged-out, or CAPTCHA profile.
4. Provision a dedicated runtime LOGIN credential outside Git and prove the startup catalog
   preflight plus lifetime singleton acquisition and loss behavior. The checked-in runtime role
   scaffold is `NOLOGIN` and unprovisioned.
5. Apply the reviewed database migrations through the separate database release process. Prepare
   and arm exactly one five-Player pilot revision while every financial switch remains disabled,
   then make only the pilot-scoped verification, execution, and final-action switches live through
   a separately reviewed activation migration and Owner operation. This Compose file cannot arm a
   pilot or change a database switch.
6. Wire the authoritative verifier to the atomic private-pilot verified-payment
   settlement/enqueue command. It must create only receipt-derived, independently verified proof
   lineage and an immutable capped reservation. A checked-in database command or advisory outcome
   without that trusted caller cannot produce an execution job.
7. Prove incident stop, circuit-open alerting, redacted logs, database and browser shutdown under
   the 60-second stop grace, fenced-action crash recovery, backups, and rollback procedures.
8. Validate the real Compose projection, the manifest/config/secret ownership, IPv6/direct-database
   reachability, and internal `/healthz` and `/readyz` behavior on the target host without
   performing a transfer. Confirm the private-pilot gate, manifest contract version, and redacted
   configured state in startup logs without logging its revision UUID or digest.

Any long-lived start requires a separate written production go/no-go with the database role,
migrations, feature switches, secrets, profiles, CA verification, immutable image digest, and
recovery evidence independently rechecked. Any later real deposit also requires its own authorized operational procedure. Do not use
configuration rendering, image construction, or manual session provisioning as evidence that
financial execution is authorized.
