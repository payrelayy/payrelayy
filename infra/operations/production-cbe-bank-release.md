# CBE Bank production release

This release adds the separate `cbe_bank` method. The existing TeleBirr and CBE Birr switches, claims, and Companion final-action fence retain their current controls. The bank route and Owner method toggle start off. Customer proofs produce FT candidates; only the public bank receipt PDF supplies payment facts.

## Exact release boundary

- Production project: `xzztugbgtulptnbpoelr`; Droplet: `593344964`.
- Current production release before this rotation: `69c9f8f469ec21507b935e4bf4c5a17b82188cde`.
- Installed helper digest: `fc43f0e001e66e3fcc79e650499488ffe0fd2b40d4d7ce4179e06241d4d54586`.
- Reviewed successor helper digest: `9552bd3fb9c2f1fa3cf60ff1d47c583702af1a9020e716b16186a531ddc12e1e`.
- Root-only rotation: `fetanagent-production-v2-cbe-bank-runtime-helper-rotation-v1.sh`. It refuses a different release, helper, sudoers rule, runtime mode, or routine marker. The rotation changes no running container, database role, or financial switch.

## Order of operations

1. Merge the reviewed PR after all required CI checks pass. Record the exact resulting main commit. Recheck the current production runtime status and the existing financial profile.
2. On the production Droplet, stage the exact merged-main deploy helper as `/root/fetanagent-production-v2-cbe-bank-runtime-helper-rotation-v1-input/fetanagent-production-deploy-helper-v2.next` in a root-owned `0700` directory, with the file root-owned `0600`. Stage the matching rotation script in that root-only directory. Verify the helper digest above and the script's Git blob against the merged commit. As root, run the script with `inspect`; it must report `predecessor-exact`. Then run `rotate 'ROTATE EXACT PRODUCTION V2 CBE BANK RUNTIME HELPER V1'` and run `inspect` again; it must report `successor-exact`. Do not hand-edit the helper or sudoers rule.
3. Confirm the 11 bank migrations and the tracked `20261223162135` customer-grant handoff migration are applied. The latter temporarily removes only the two bank customer function grants so the predecessor API stays healthy during deployment. Dispatch `supabase-production-release.yml` from the exact main commit with project `xzztugbgtulptnbpoelr`, that commit SHA, and `APPLY PRODUCTION MIGRATIONS` to verify migration history. The bank route remains off.
4. Dispatch `production-runtime.yml` from the same main commit with `mode=deploy-inert`, project and Droplet above, exact commit SHA, `confirm_operation=DEPLOY SCREENSHOT READER WITH CBE LIVE`, both TeleBirr pilot inputs `not-applicable`, routine transport `enabled`, financial profile `cbe-live-v1`, and database route `pooler`. This profile name refers to the existing CBE Birr switch. The guarded deployment creates the two dedicated CBE Bank worker logins, deploys separate lookup and settlement processes, and checks their health with the bank customer grants still off. Check runtime `status` for the new commit after deployment.
5. In Owner Payment methods, set the CBE Bank receiver to account `1000804108468` and holder `Bizuayehu Alemayehu Asefa`, using the initial configuration reason. Leave the bank method off while inspecting the saved masked account `***8468`.
6. Dispatch `production-cbe-bank-route.yml` from the deployed main commit with `mode=activate`, project and Droplet above, exact deployed commit, receiver mask `***8468`, and `ACTIVATE CBE BANK`. The workflow verifies the installed helper, healthy release, receiver revision, worker roles, existing financial route, and bank-only route state. It grants both bank customer functions in the same transaction that opens the bank route. Then enable only CBE Bank in Owner Payment methods.
7. Use a new small real deposit to check FT extraction, official PDF facts, one submitted payment, one one-use claim, one fenced Companion credit, and the ordinary bot completion. Try a wrong FT and a receipt to the wrong or retired receiver; neither may credit. Observe the Owner queue and worker health. The old 230 ETB sample is outside the one-hour window and must not be used for a credit pilot.

## Bank-only stop

Turn off the CBE Bank method in Owner, then dispatch `production-cbe-bank-route.yml` with `mode=stop`, exact production project and Droplet, current release SHA, receiver mask `not-applicable`, and `STOP CBE BANK`. This stops new bank intake and lookup claims and removes the two bank customer grants. Already fenced external actions remain subject to the existing reconciliation and Owner review path. The workflow does not change TeleBirr, CBE Birr, or the shared financial switches.
