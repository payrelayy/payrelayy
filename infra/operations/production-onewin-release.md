# 1win production release boundary

The normal production Compose release leaves 1win Off. The 1win worker overlay,
API/bot customer-flow overlay, and five dedicated secrets are staged only when
the protected production workflow selects `confirm_onewin_package=prepared` and
`confirm_onewin_customer_flow=prepared` with the exact 1win staging phrase. The
release still starts with the existing KemerBet runtime and does not enable
the 1win SQL admission route.

## Preconditions

1. Apply and test the ordered 1win migrations while `app.onewin_route_control`
   remains Off. The receiver-SMS source matcher must precede its distinct
   source-unavailable claimer and grant to `fetanagent_player_actions`.
2. Provision the four dedicated, non-inheriting 1win runtime roles with their
   exact function grants and one connection each. Store their distinct
   64-character passwords and the 1win Agent API key as the five named GitHub
   production secrets. Never put those values in a workflow input or log.
3. Review the exact helper diff, rotate the production helper and digest-pinned
   sudoers under the separate root-controlled rotation procedure, and verify
   the installed helper digest. The checked-in helper change alone does not
   rotate the VM copy.
4. Stage a new exact main release with both sealed overlays selected. Confirm
   all existing production services remain healthy and the 1win marker is
   inactive. Check the read-only VM capacity output before start.
5. Run **Production 1win runtime profile** with `action=start`. The first start
   requires the route Off and an empty 1win work ledger. A later restart uses a
   prior successful stop receipt and keeps the route Off while historical
   source and notice work resumes. The workflow requires the exact current
   commit, sufficient VM headroom, and four separate protected database credentials. It
   provisions the four dedicated role passwords, starts the profiled workers,
   verifies those workers and API/bot are healthy, and only then marks all
   three source lanes and credit transport ready. It does not turn the Owner
   1win admission route On. If the start or its health check fails after the
   helper is called, the workflow inspects the exact marker, drains credit,
   clears readiness, and restores the base profile. It leaves the dedicated
   role passwords provisioned; routine rollback does not retire them.
6. Verify the source and credit preflights, notices, Owner review, and the
   platform-specific 1win link in the inactive route. Enable the 1win route
   only through its separately reviewed Owner control after these checks.

The versioned `app.public_deposit_registry_onewin_v2()` projection is staged
without an Owner grant. The successor Owner app continues to use the original
catalog until the post-deploy grant is applied. Granting the v2 function and
restoring the paused 1win API and Owner function grants must happen only after
the successor API and Owner are healthy. The old Owner and API images have
exact function-grant allowlists and must not receive these grants while live.
The required order is: apply `242000` grant pause, stage `243000` ungranted
catalog, deploy the successor API and Owner with the 1win route Off, verify
both `/readyz` checks and release identities, then apply `244000` grant resume.
Do not include `244000` in an ordinary migration push before that deploy.
It may be merged into the exact release commit before deployment, but the
production Supabase workflow applies **every pending migration**; do not run
that workflow from the `244000` commit until the successor health checks pass.
`244000` requires zero 1win capture sessions, payment sessions, verified
openings, and API attempts. It leaves the route Off and adds the v2 Owner
catalog grant to route readiness. Any failed guard stops the handoff for
investigation; it is not a reason to delete or retry 1win work.

## Rollback after activation

An older production image cannot be started as a direct rollback while 1win is
active. Turn the Owner 1win route Off first, then drain and reconcile every
already-admitted payment, pending notice, prepared or fenced credit attempt,
and open Owner case. An uncertain external credit requires an exact history
check or Owner resolution; never send a second API credit request to make a
rollback possible. Stop the 1win profile through its guarded workflow only
when its drained-state check passes. Before starting the old `8243cf4` API
and Owner images, use a reviewed database change to revoke the v2 catalog
EXECUTE grant, the 19 1win Player-action EXECUTE grants, and the six 1win
Owner EXECUTE grants; verify both predecessor exact-grant preflights. Keep
one-use claims, attempt fences, and outcome records intact.

## One-use helper rotation before the new release

The read-only production status run for the current main release verified
Droplet `593344964`, release `8243cf456c8946ec751572a37daaac53695c8f9a`,
and installed helper SHA-256
`0263922632b157fac3eb862c2445df71f1d8f3fd5461bb8cdcdba8a58ab8f292`.
The reviewed successor helper and sudoers pin are
`a63d4777f1e8f88e69643795c23cc86f704181831dfbcc545f22b852ad99e485`.
The one-use root script is
`infra/operations/fetanagent-production-v2-onewin-helper-rotation-v1.sh`.
It does not restart services or enable 1win.

On the Droplet, stage that exact successor helper as root-owned mode `0600` at
`/root/fetanagent-production-v2-onewin-helper-rotation-v1-input/fetanagent-production-deploy-helper-v2.next`
inside a root-owned mode `0700` directory. Stage the reviewed rotation script
separately as root-owned mode `0700`. Confirm both local hashes match the
reviewed files. Run the script as root with `inspect`; it must report
`predecessor-exact; no production runtime changed`. Run it with
`rotate 'ROTATE EXACT PRODUCTION V2 1WIN HELPER V1'`. It takes the production
helper lock, archives the predecessor, disables its sudoers grant before the
swap, installs the exact successor, validates sudoers and production health,
and records completion. Run `inspect` again; it must report
`successor-exact; rotation complete; no production runtime changed`. Stop on
any unexpected state. This rotation completed before the 1win staging release;
this is the historical procedure for that helper transition.

## GNU awk capacity-check repair

The first protected 1win profile start on the sealed
`88e8b6f9e2c2c40a314b56bdd2c616b7addf3f25` release stopped during its
read-only host capacity check. The measured memory, disk, CPU, and load passed
their limits, but GNU awk rejects `load` as a variable name. The profile did
not start, and the 1win admission route stayed Off. The reviewed helper uses
`current_load`; its actual capacity function is tested with GNU awk at the
measured values and both sides of the load threshold.

The installed predecessor helper digest is
`a63d4777f1e8f88e69643795c23cc86f704181831dfbcc545f22b852ad99e485`.
The repaired helper and its sudoers grant use
`d7a1eb5584395e246e784f8302fc58f9b6f42ea62ff19d94ef506f9368e9e20f`.
The one-use root script is
`infra/operations/fetanagent-production-v2-onewin-capacity-helper-rotation-v2.sh`.
Its SHA-256 is
`7987013894434fdad986935b02f88c8ce7f0368ec40d36d691b5bc1742fbb666`.
It does not start 1win, restart a container, change a database role, or enable
a financial switch.

Before deploying a release containing the repaired helper, stage the exact
reviewed helper from that commit through an authenticated channel to a
root-owned mode `0700` directory at
`/root/fetanagent-production-v2-onewin-capacity-helper-rotation-v2-input`.
Save it there as `fetanagent-production-deploy-helper-v2.next`, owned by root
with mode `0600`. Stage the exact rotation script separately as a root-owned
mode `0700` file. On the Droplet, use `sha256sum` to compare **both** staged
files to the reviewed commit, and run `bash -n` on both. Stop if either hash,
the active release, or the installed predecessor helper differs. Do not run a
production deployment concurrently with rotation.

After the two files are staged, run this in the root shell. The `inspect`
command is read-only and must report `predecessor-exact` before `rotate` is
considered:

```bash
set -euo pipefail
[[ "$(id -u)" == 0 ]] || { printf 'root shell required\n' >&2; exit 1; }
helper=/root/fetanagent-production-v2-onewin-capacity-helper-rotation-v2-input/fetanagent-production-deploy-helper-v2.next
rotation=/root/fetanagent-production-v2-onewin-capacity-helper-rotation-v2.sh
printf '%s  %s\n' \
  d7a1eb5584395e246e784f8302fc58f9b6f42ea62ff19d94ef506f9368e9e20f "$helper" \
  7987013894434fdad986935b02f88c8ce7f0368ec40d36d691b5bc1742fbb666 "$rotation" | sha256sum -c -
bash -n "$helper"
bash -n "$rotation"
"$rotation" inspect
"$rotation" rotate 'ROTATE EXACT PRODUCTION V2 1WIN CAPACITY HELPER V2'
"$rotation" inspect
```

Run the staged script as root with `inspect`; it must report
`predecessor-exact; no production runtime changed`. Then run `rotate` with the
exact argument `ROTATE EXACT PRODUCTION V2 1WIN CAPACITY HELPER V2`. It holds
the production helper lock, archives the old helper, disables the old sudoers
grant, installs the reviewed successor and grant, verifies the restricted
account, and checks the active release health. Run `inspect` again; it must
report `successor-exact; rotation complete; no production runtime changed`.
Only then deploy the reviewed release and rerun the protected 1win profile
start with the Owner route still Off. The profile start must pass the capacity
step before any dedicated credentials are provisioned. Its later checks must
still verify the workers, source readiness, and credit transport before a
separate Owner route activation.

## Pausing and stopping

Turn the 1win SQL route Off first. This is the emergency financial pause: it
blocks new admissions and credits while the proof, source, settlement, and
outcome notifier processes remain available for previously admitted payments.
Keep those processes running while admitted payments and uncertain credits are
reconciled. The route Off state does not by itself prove that prior work is
drained. `action=stop` refuses to run while an unresolved session, pending
source/media job, prepared or fenced credit attempt, open Owner review, or
pending notice remains. A resolved Owner case must have its matching credited
or rejected notice sent or durably unavailable; each confirmed 1win API credit
must have its own final credited notice sent or durably unavailable. Historical
review sessions with that terminal case and notice are allowed, so a later
profile restart is not blocked by completed reviews. The protected workflow arms the 1win
credit drain, clears source and credit readiness, then has the helper restore
the base API/bot configuration and stop the four 1win workers. It disarms the
exact drain on completion. The four dedicated database logins remain valid,
with their passwords in protected stores, but the stopped 1win workers do not
use them and the Owner admission route remains Off. Routine stop and failed
start rollback must not retire these logins: stale Supavisor authentication
attempts against newly disabled roles can trigger a shared pooler IP ban and
interrupt unrelated KemerBet deposits. The explicit `action=retire` remains
available only for a separately reviewed emergency after confirming no client
will retry those logins and preparing pooler recovery. A future routine
credential retirement needs its own pooler-safe procedure. The normal
production `mode=stop` refuses an active 1win profile;
perform the guarded 1win profile stop first. If stop fails and the helper restores healthy
profiled workers, the workflow restores readiness with the route still Off.
KemerBet remains on the existing production release.

Unverified historical proof can pass the stop gate only after its exact
source-unavailable or duplicate Support notice is sent or durably unavailable,
with no authoritative paid evidence or 1win claim. The proof remains in the
ledger for support and late source reconciliation. A later signed source may
arrive while the profile is stopped; the guarded restart starts workers and
the notifier while admission remains Off. Paid Owner review stays blocked
from full stop until Owner resolves it and the final customer notice reaches
sent or unavailable. An uncertain 1win API credit never receives an automatic
second attempt.

An active 1win profile is bound to its exact release. A later main deployment
must stage both overlays. The protected main workflow arms the separate 1win
credit lease drain and waits until no prepared, fenced, or uncertain credit
remains before it carries the exact profile marker. New verified payments may
queue during this handoff; the Owner route need not be turned Off. If the drain
does not reach idle, the deployment fails and disarms its own drain without
moving the marker or reposting a final credit request. During a failed guarded
deployment, rollback restores the predecessor marker and its profiled
services; finalization clears the handoff receipt. Do not delete 1win claims,
fences, or outcome records.

No production action is performed by this document.
