import { createHash, randomUUID } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';
import { createPilotPrerequisites } from './private-live-money-pilot.suite.js';

let eventNumber = 89919240000;
const fingerprint = () => createHash('sha256').update(randomUUID()).digest('hex');

async function one<T extends QueryResultRow>(
  client: Client,
  sql: string,
  values: readonly unknown[] = [],
): Promise<T> {
  const rows = (await client.query<T>(sql, [...values])).rows;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function inbound(client: Client, userId: string): Promise<string> {
  eventNumber += 1;
  return (
    await one<{ inbound_event_id: string }>(
      client,
      `select inbound_event_id from app.record_public_telegram_action_inbound_event(
       $1::bigint,$2::bigint,$2::bigint,$3::text,'en'::text)`,
      [String(eventNumber), userId, `hmac-sha256-v1:${fingerprint()}`],
    )
  ).inbound_event_id;
}

type BankFixture = {
  candidateId: string;
  sessionId: string;
  providerId: string;
  receiverId: string;
  receiverVersion: number;
  referenceFingerprint: string;
  referenceCiphertext: string;
  sourceKind: 'pdf' | 'v2';
  amountMinor: number;
  occurredAt: string;
  telegramUserId: string;
};

export async function bankFixture(
  client: Client,
  sourceKind: 'pdf' | 'v2',
  amountMinor = 12500,
  beforeProofEvent?: (context: {
    client: Client;
    priorEvent: string;
    sessionId: string;
    telegramUserId: string;
  }) => Promise<void>,
): Promise<BankFixture> {
  // Structural activation exists only in this rolled-back disposable test.
  await client.query(
    'alter table app.onewin_route_control drop constraint if exists onewin_route_control_preparation_only',
  );
  await client.query(
    'alter table app.onewin_payment_source_controls drop constraint if exists onewin_payment_source_controls_ready_check',
  );
  // Inbound-event timestamps use the transaction clock. A real-time On
  // history trigger here would be later than those synthetic proof events.
  // Keep the explicit backdated On event for this rolled-back fixture only.
  await client.query(
    'alter table app.onewin_route_control disable trigger onewin_route_control_records_changes',
  );
  await client.query(`insert into app.onewin_route_control_history(enabled,changed_at)
    values(true,clock_timestamp()-interval '15 minutes')`);
  await client.query(`update app.onewin_route_control set enabled=true,
    cutover_at=clock_timestamp()-interval '15 minutes' where singleton`);
  await client.query(`update app.onewin_payment_source_controls set ready=true
    where provider_code='cbe_bank'`);
  await client.query(`alter table app.onewin_payment_sessions
    disable trigger onewin_payment_session_guard`);
  // The intentionally partial post-cutover baseline omits the older Owner
  // history function. Production has it; this test-only stub is rolled back.
  await client.query(`create or replace function app.owner_payment_has_pause_history(
    text,timestamptz,timestamptz) returns boolean language sql stable as $$
      select false
    $$`);

  const provider = await one<{ id: string }>(
    client,
    `
    with existing as (select id from app.payment_providers
      where code='cbe_bank' and status='active'),
    inserted as (insert into app.payment_providers(code,display_name,adapter_key)
      select 'cbe_bank','CBE Bank','cbe_bank_fixture'
      where not exists (select 1 from existing) returning id)
    select id from existing union all select id from inserted`,
  );
  const receiver = await one<{ id: string; version: number }>(
    client,
    `
    with existing as (select id,version from app.receiver_accounts
      where provider_id=$1::uuid and status='active'),
    inserted as (insert into app.receiver_accounts(
      provider_id,version,account_holder_name,account_reference_ciphertext,
      account_reference_masked,instructions)
      select $1::uuid,coalesce((select max(version)+1 from app.receiver_accounts
        where provider_id=$1::uuid),1),'Synthetic Bank Receiver',
        'synthetic-bank-cipher','***9001','{}'::jsonb
      where not exists (select 1 from existing) returning id,version)
    select id,version from existing union all select id,version from inserted`,
    [provider.id],
  );
  // The post-cutover fixture deliberately excludes legacy Bank intake.
  // Candidate collision lookup still needs its read-only relation name.
  await client.query(`create table if not exists app.cbe_bank_deposit_candidates(
    reference_fingerprint text)`);
  // The partial post-cutover baseline may have no CBE Bank Owner row yet.
  // Its pre-Bank allowlist also excludes cbe_bank. Widen that fixture-only
  // allowlist inside this rolled-back transaction; production retains its
  // separately migrated Bank control and its actual Owner On/Off guard.
  await client.query(`alter table app.owner_provider_deposit_controls
    drop constraint if exists owner_provider_deposit_controls_supported_check`);
  await client.query(`alter table app.owner_provider_deposit_controls
    add constraint owner_provider_deposit_controls_supported_check
    check (provider_code in ('telebirr','cbe_birr','cbe_bank'))`);
  await client.query(`insert into app.owner_provider_deposit_controls(
    provider_code,enabled,receiver_rotation_pending)
    values('cbe_bank',true,false)
    on conflict(provider_code) do update set
      enabled=excluded.enabled,
      receiver_rotation_pending=excluded.receiver_rotation_pending`);
  await client.query(`update app.owner_deposit_availability set enabled=true where singleton`);
  // The disposable baseline has payment verification in dry-run mode. The
  // positive source-to-credit fixture models an already-live method; policy
  // must still hold the separate Off/history tests below.
  await client.query(`update app.feature_switches set mode='live'
    where feature_key='payment_verification'`);
  // This intentionally partial baseline has no live Bank receiver, routine
  // Companion heartbeat, or live financial switches. Keep the tested Owner
  // On/Off controls real, while replacing only the unrelated legacy readiness
  // probe inside this rolled-back synthetic settlement transaction.
  await client.query(`create or replace function app.owner_provider_deposit_readiness(
    p_provider_code text) returns text language sql stable security definer
    set search_path=pg_catalog as $$ select 'ready'::text $$`);

  const telegramUserId = String(89919250000 + (eventNumber % 50000));
  const start = await inbound(client, telegramUserId);
  const first = await inbound(client, telegramUserId);
  const second = await inbound(client, telegramUserId);
  await one(client, 'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)', [start]);
  const digest = `hmac-sha256-v1:${fingerprint()}`;
  await one(
    client,
    'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
    [first, '234567890', digest],
  );
  const selection = await one<{ selection_id: string }>(
    client,
    'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
    [second, '234567890', digest],
  );
  const session = await one<{ id: string }>(
    client,
    `
    with opened as (select clock_timestamp()-interval '5 minutes' as at)
    insert into app.onewin_payment_sessions(
      customer_id,customer_identity_id,selection_id,payment_provider_id,
      receiver_account_id,receiver_account_version,receiver_reference_ciphertext,
      receiver_reference_fingerprint,receiver_holder_name_snapshot,
      receiver_masked_snapshot,receiver_instructions_snapshot,amount_policy_id,
      amount_policy_version,freshness_window_seconds,opened_at,payment_deadline_at)
    select selection.customer_id,selection.customer_identity_id,selection.id,
      $2::uuid,$3::uuid,$4::integer,'receiver-v1.cbe_bank.fixture',
      $5::text,'Synthetic Bank Receiver','***9001','{}'::jsonb,
      policy.id,policy.version,policy.freshness_window_seconds,
      opened.at,opened.at+interval '1 hour'
    from app.onewin_confirmed_user_ids selection
    cross join app.onewin_deposit_amount_policies policy cross join opened
    where selection.id=$1::uuid and policy.status='active' returning id`,
    [selection.selection_id, provider.id, receiver.id, receiver.version, fingerprint()],
  );
  if (beforeProofEvent) {
    const priorEvent = await inbound(client, telegramUserId);
    await beforeProofEvent({ client, priorEvent, sessionId: session.id, telegramUserId });
  }
  const proofEvent = await inbound(client, telegramUserId);
  await one(
    client,
    `select * from app.bind_telegram_onewin_proof_event(
    $1::uuid,$2::uuid,'cbe_bank','text')`,
    [proofEvent, session.id],
  );
  const referenceCiphertext = `v2.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`;
  const referenceFingerprint = fingerprint();
  const v2Token =
    sourceKind === 'v2'
      ? `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`
      : null;
  const candidate = await one<{ candidate_id: string; duplicate_state: string }>(
    client,
    `
    select * from app.capture_telegram_onewin_payment_candidate(
      $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
      2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
    [
      proofEvent,
      session.id,
      referenceCiphertext,
      referenceFingerprint,
      `hmac-sha256-v1:${fingerprint()}`,
      v2Token,
      v2Token === null ? null : fingerprint(),
    ],
  );
  expect(candidate.duplicate_state).toBe('none');
  const lease = randomUUID();
  await client.query(
    `update app.onewin_cbe_bank_lookup_jobs
    set status='leased',lease_token=$2::uuid,
      lease_expires_at=clock_timestamp()+interval '1 minute'
    where candidate_id=$1::uuid`,
    [candidate.candidate_id, lease],
  );
  const occurredAt = new Date(Date.now() - 60_000).toISOString();
  const completed = await one<{ outcome: string }>(
    client,
    `
    select app.complete_onewin_cbe_bank_lookup_job(
      $1::uuid,$2::uuid,'found',$3::uuid,$4::integer,
      $5::bigint,$6::timestamptz,$7::text,null) as outcome`,
    [
      candidate.candidate_id,
      lease,
      receiver.id,
      receiver.version,
      amountMinor,
      occurredAt,
      fingerprint(),
    ],
  );
  expect(completed.outcome).toBe('verified');
  return {
    candidateId: candidate.candidate_id,
    sessionId: session.id,
    providerId: provider.id,
    receiverId: receiver.id,
    receiverVersion: receiver.version,
    referenceFingerprint,
    referenceCiphertext,
    sourceKind,
    amountMinor,
    occurredAt,
    telegramUserId,
  };
}

export function registerOneWinCbeBankSettlementSqlTests(getClient: () => Client): void {
  describe('dormant 1win CBE Bank authoritative settlement', () => {
    it('is ungranted and has no verified source to settle by default', async () => {
      const client = getClient();
      const result = await one<{ outcome: string; public_execute: boolean }>(
        client,
        `
        select app.settle_next_onewin_cbe_bank_verified() as outcome,
          has_function_privilege('anon',
            'app.settle_next_onewin_cbe_bank_verified()','EXECUTE') as public_execute`,
      );
      expect(result).toEqual({ outcome: 'idle', public_execute: false });
    });

    it('admits a protected 1win Bank session with its real guard, and blocks Off replays', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await bankFixture(client, 'pdf');
        // The Bank settlement fixtures use a legacy synthetic receiver and
        // disable the admission guard. This separate transaction restores the
        // guard, then gives that receiver the protected shape the public
        // admission contract requires. No financial action is executed.
        await client.query('set local session_replication_role=replica');
        await client.query(
          `update app.receiver_accounts set
          account_reference_ciphertext=$2::text,
          account_reference_fingerprint=$3::text,
          rotation_request_id=$4::uuid,
          protection_profile_version=1,encryption_key_version=1,
          fingerprint_key_version=1
          where id=$1::uuid`,
          [
            fixture.receiverId,
            `receiver-v1.cbe_bank.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
            fingerprint(),
            randomUUID(),
          ],
        );
        await client.query('set local session_replication_role=origin');
        await client.query(`alter table app.onewin_payment_sessions
          enable trigger onewin_payment_session_guard`);
        expect(
          (
            await one<{ enabled: string }>(
              client,
              `
          select tgenabled as enabled from pg_catalog.pg_trigger
          where tgrelid='app.onewin_payment_sessions'::regclass
            and tgname='onewin_payment_session_guard'`,
            )
          ).enabled,
        ).toBe('O');

        const telegramUserId = String(89919270000 + (eventNumber % 50000));
        const start = await inbound(client, telegramUserId);
        const first = await inbound(client, telegramUserId);
        const second = await inbound(client, telegramUserId);
        await one(client, 'select * from app.begin_telegram_onewin_user_id_capture($1::uuid)', [
          start,
        ]);
        const digest = `hmac-sha256-v1:${fingerprint()}`;
        await one(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [first, '345678901', digest],
        );
        await one(
          client,
          'select * from app.submit_telegram_onewin_user_id($1::uuid,$2::text,$3::text)',
          [second, '345678901', digest],
        );
        const methodEvent = await inbound(client, telegramUserId);
        const admitted = await one<{
          admitted: boolean;
          reason_code: string | null;
          payment_session_id: string | null;
          already_processed: boolean;
          receiver_reference_ciphertext: string | null;
        }>(
          client,
          `
          select admitted,reason_code,payment_session_id,already_processed,
            receiver_reference_ciphertext
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_bank')`,
          [methodEvent],
        );
        expect(admitted.admitted).toBe(true);
        expect(admitted.reason_code).toBeNull();
        expect(admitted.payment_session_id).not.toBeNull();
        expect(admitted.already_processed).toBe(false);
        expect(admitted.receiver_reference_ciphertext).toMatch(/^receiver-v1\.cbe_bank\./u);
        const repeated = await one<typeof admitted>(
          client,
          `
          select admitted,reason_code,payment_session_id,already_processed,
            receiver_reference_ciphertext
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_bank')`,
          [methodEvent],
        );
        expect(repeated).toMatchObject({
          admitted: true,
          reason_code: null,
          payment_session_id: admitted.payment_session_id,
          already_processed: true,
        });

        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        const hidden = await one<typeof admitted>(
          client,
          `
          select admitted,reason_code,payment_session_id,already_processed,
            receiver_reference_ciphertext
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_bank')`,
          [methodEvent],
        );
        expect(hidden).toMatchObject({
          admitted: false,
          reason_code: 'route_off',
          payment_session_id: null,
          receiver_reference_ciphertext: null,
          already_processed: true,
        });
        const offEvent = await inbound(client, telegramUserId);
        const off = await one<typeof admitted>(
          client,
          `
          select admitted,reason_code,payment_session_id,already_processed,
            receiver_reference_ciphertext
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_bank')`,
          [offEvent],
        );
        expect(off).toMatchObject({
          admitted: false,
          reason_code: 'route_off',
          payment_session_id: null,
          already_processed: false,
        });
        await client.query('update app.onewin_route_control set enabled=true where singleton');
        const offReplay = await one<typeof admitted>(
          client,
          `
          select admitted,reason_code,payment_session_id,already_processed,
            receiver_reference_ciphertext
          from app.admit_telegram_onewin_payment_method($1::uuid,'cbe_bank')`,
          [offEvent],
        );
        expect(offReplay).toMatchObject({
          admitted: false,
          reason_code: 'route_off',
          payment_session_id: null,
          already_processed: true,
        });
      } finally {
        await client.query('rollback');
      }
    });

    for (const sourceKind of ['pdf', 'v2'] as const) {
      it(`settles an exact verified ${sourceKind} receipt once without a KemerBet job`, async () => {
        const client = getClient();
        await client.query('begin');
        try {
          const fixture = await bankFixture(client, sourceKind);
          const before = await one<{ jobs: string }>(
            client,
            'select count(*)::text as jobs from app.deposit_jobs',
          );
          const settled = await one<{ outcome: string }>(
            client,
            'select app.settle_next_onewin_cbe_bank_verified() as outcome',
          );
          const heldReason =
            settled.outcome === 'settled'
              ? null
              : (
                  await one<{ reason_code: string | null }>(
                    client,
                    `
                select coalesce(review.reason_code,result.reason_code) as reason_code
                  from app.onewin_cbe_bank_settlement_results result
                  left join app.onewin_owner_review_cases review
                    on review.candidate_id=result.candidate_id
                 where result.candidate_id=$1::uuid`,
                    [fixture.candidateId],
                  )
                ).reason_code;
          expect(settled.outcome, `unexpected Bank hold: ${heldReason}`).toBe('settled');
          const result = await one<{
            status: string;
            outcome: string;
            reason_code: string | null;
            claims: string;
            jobs: string;
          }>(
            client,
            `
            select job.status,result.outcome,result.reason_code,
              (select count(*)::text from app.deposit_payment_claims claim
                join app.onewin_verified_payment_lineages lineage
                  on lineage.payment_claim_id=claim.id
                where lineage.candidate_id=$1::uuid) as claims,
              (select count(*)::text from app.deposit_jobs) as jobs
            from app.onewin_cbe_bank_lookup_jobs job
            join app.onewin_cbe_bank_settlement_results result
              on result.candidate_id=job.candidate_id
            where job.candidate_id=$1::uuid`,
            [fixture.candidateId],
          );
          expect(result).toEqual({
            status: 'settled',
            outcome: 'settled',
            reason_code: null,
            claims: '1',
            jobs: before.jobs,
          });
          expect(
            (
              await one<{ outcome: string }>(
                client,
                'select app.settle_next_onewin_cbe_bank_verified() as outcome',
              )
            ).outcome,
          ).toBe('idle');
        } finally {
          await client.query('rollback');
        }
      });
    }

    it('holds an exact verified payment when the method is switched Off', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await bankFixture(client, 'pdf');
        await client.query(`update app.owner_provider_deposit_controls
          set enabled=false where provider_code='cbe_bank'`);
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        const held = await one<{ reason_code: string; claims: string }>(
          client,
          `
          select review.reason_code,
            (select count(*)::text from app.deposit_payment_claims claim
              where claim.provider_payment_evidence_id=review.provider_payment_evidence_id)
                as claims
          from app.onewin_owner_review_cases review where review.candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(held.reason_code).toMatch(/^method_off_/u);
        expect(held.claims).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('keeps an intervening 1win Off interval in paid review after the route resumes', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await bankFixture(client, 'v2');
        await client.query(`insert into app.onewin_route_control_history(enabled,changed_at)
          values(false,clock_timestamp())`);
        await client.query(`update app.onewin_route_control
          set enabled=false,cutover_at=null where singleton`);
        // Source settlement may continue while new admission is Off.
        await client.query(`insert into app.onewin_route_control_history(enabled,changed_at)
          values(true,clock_timestamp())`);
        await client.query(`update app.onewin_route_control
          set enabled=true,cutover_at=clock_timestamp() where singleton`);
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        expect(
          (
            await one<{ reason_code: string }>(
              client,
              `
          select reason_code from app.onewin_owner_review_cases
          where candidate_id=$1::uuid`,
              [fixture.candidateId],
            )
          ).reason_code,
        ).toMatch(/^platform_off_/u);
        expect(
          (
            await one<{ claims: string }>(
              client,
              `
          select count(*)::text as claims from app.deposit_payment_claims claim
          join app.provider_payment_evidence evidence
            on evidence.id=claim.provider_payment_evidence_id
          where evidence.canonical_reference_fingerprint=$1::text`,
              [fixture.referenceFingerprint],
            )
          ).claims,
        ).toBe('0');
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('idle');
      } finally {
        await client.query('rollback');
      }
    });

    it('holds a conflicting prior evidence row without a second claim', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await bankFixture(client, 'v2');
        await client.query(
          `insert into app.provider_payment_evidence(
          payment_provider_id,canonical_reference_ciphertext,
          canonical_reference_fingerprint,canonical_reference_masked,
          reference_encryption_key_version,evidence_source,provider_final_status,
          amount_minor,currency_code,occurred_at,matched_receiver_account_id,
          matched_receiver_account_version,evidence_digest,adapter_version,
          normalization_version,retrieved_at)
          values($1::uuid,$2::text,$3::text,'***AB12',2,
            'provider_receipt_lookup','completed',$4::bigint,'ETB',
            $5::timestamptz,$6::uuid,$7::integer,$8::text,
            'cbe-bank-vat-receipt-v1','cbe-bank-ft-v1',clock_timestamp())`,
          [
            fixture.providerId,
            fixture.referenceCiphertext,
            fixture.referenceFingerprint,
            fixture.amountMinor + 100,
            fixture.occurredAt,
            fixture.receiverId,
            fixture.receiverVersion,
            fingerprint(),
          ],
        );
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        const result = await one<{ reason_code: string; status: string }>(
          client,
          `
          select result.reason_code,job.status
          from app.onewin_cbe_bank_settlement_results result
          join app.onewin_cbe_bank_lookup_jobs job using(candidate_id)
          where result.candidate_id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(result).toEqual({ reason_code: 'evidence_mismatch', status: 'held_review' });
        expect(
          (
            await one<{ status: string }>(
              client,
              `
          select app.onewin_payment_candidate_visible_status($1::uuid) as status`,
              [fixture.candidateId],
            )
          ).status,
        ).toBe('source_unavailable');
        const notice = await one<{
          outcome_code: string;
          show_support_button: boolean;
          amount_minor: string | null;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(notice).toMatchObject({
          outcome_code: 'bank_settlement_unavailable',
          show_support_button: true,
          amount_minor: null,
        });
        expect(
          (
            await one<{ count: string }>(
              client,
              `
          select count(*)::text from app.onewin_telegram_outcome_deliveries
          where candidate_id=$1::uuid and outcome_code='bank_settlement_unavailable'`,
              [fixture.candidateId],
            )
          ).count,
        ).toBe('1');
        expect(
          (
            await one<{ count: string }>(
              client,
              `
          select count(*)::text from app.onewin_owner_review_cases
          where candidate_id=$1::uuid`,
              [fixture.candidateId],
            )
          ).count,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('sends an outside-range verified amount to paid Owner review', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const fixture = await bankFixture(client, 'pdf', 2500100);
        const before = await one<{ claims: string; jobs: string }>(
          client,
          `
          select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_jobs) as jobs`,
        );
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        expect(
          (
            await one<{ reason_code: string }>(
              client,
              `
          select reason_code from app.onewin_owner_review_cases
          where candidate_id=$1::uuid`,
              [fixture.candidateId],
            )
          ).reason_code,
        ).toBe('amount_out_of_range');
        expect(
          await one<typeof before>(
            client,
            `
          select (select count(*)::text from app.deposit_payment_claims) as claims,
            (select count(*)::text from app.deposit_jobs) as jobs`,
          ),
        ).toEqual(before);
        expect(
          (
            await one<{ count: string }>(
              client,
              `
          select count(*)::text from app.onewin_telegram_outcome_deliveries
          where candidate_id=$1::uuid and outcome_code='bank_settlement_unavailable'`,
              [fixture.candidateId],
            )
          ).count,
        ).toBe('0');
      } finally {
        await client.query('rollback');
      }
    });

    it('reports a cross-platform claim won after Bank capture once with Support', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const pilot = await createPilotPrerequisites(client);
        const fixture = await bankFixture(client, 'pdf');
        const before = await one<{ jobs: string }>(
          client,
          'select count(*)::text as jobs from app.deposit_jobs',
        );
        const evidence = await one<{ id: string }>(
          client,
          `
          insert into app.provider_payment_evidence(
            payment_provider_id,canonical_reference_ciphertext,
            canonical_reference_fingerprint,canonical_reference_masked,
            reference_encryption_key_version,evidence_source,provider_final_status,
            amount_minor,currency_code,occurred_at,matched_receiver_account_id,
            matched_receiver_account_version,evidence_digest,adapter_version,
            normalization_version,retrieved_at)
          values($1::uuid,$2::text,$3::text,'***AB12',2,
            'provider_receipt_lookup','completed',$4::bigint,'ETB',
            $5::timestamptz,$6::uuid,$7::integer,$8::text,
            'cbe-bank-vat-receipt-v1','cbe-bank-ft-v1',clock_timestamp())
          returning id`,
          [
            fixture.providerId,
            fixture.referenceCiphertext,
            fixture.referenceFingerprint,
            fixture.amountMinor,
            fixture.occurredAt,
            fixture.receiverId,
            fixture.receiverVersion,
            fingerprint(),
          ],
        );
        // A valid KemerBet ledger claim races after the original 1win proof.
        // Its evidence/claim FKs are real; it does not run a provider action.
        const intent = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_intents(
            customer_id,platform_id,player_account_id,payment_provider_id,
            receiver_account_id,expected_amount_minor)
          values($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::bigint)
          returning id`,
          [
            pilot.ownerCustomerId,
            pilot.platformId,
            pilot.playerAccountIds[0],
            fixture.providerId,
            fixture.receiverId,
            fixture.amountMinor,
          ],
        );
        const submission = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_submissions(
            deposit_intent_id,submission_number,submitted_reference_ciphertext,
            submitted_reference_fingerprint,submitted_reference_masked,
            reference_encryption_key_version,status)
          values($1::uuid,1,$2::text,$3::text,'***AB12',2,
            'verification_enqueued') returning id`,
          [intent.id, fixture.referenceCiphertext, fixture.referenceFingerprint],
        );
        const attempt = await one<{ id: string }>(
          client,
          `
          insert into app.deposit_verification_attempts(
            deposit_intent_id,deposit_submission_id,attempt_number,outcome,
            provider_payment_evidence_id,adapter_version,response_digest,
            started_at,completed_at)
          values($1::uuid,$2::uuid,1,'verified',$3::uuid,
            'synthetic-bank-test-v1',$4::text,
            clock_timestamp()-interval '1 second',clock_timestamp())
          returning id`,
          [intent.id, submission.id, evidence.id, fingerprint()],
        );
        await one(
          client,
          `insert into app.deposit_payment_claims(
          deposit_intent_id,provider_payment_evidence_id,verification_attempt_id)
          values($1::uuid,$2::uuid,$3::uuid) returning id`,
          [intent.id, evidence.id, attempt.id],
        );
        const original = await one<{ duplicate_state: string }>(
          client,
          `
          select duplicate_state from app.onewin_payment_proof_candidates
          where id=$1::uuid`,
          [fixture.candidateId],
        );
        expect(original.duplicate_state).toBe('none');

        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('held_review');
        const result = await one<{
          outcome: string;
          reason_code: string;
          status: string;
          claims: string;
          jobs: string;
          reviews: string;
        }>(
          client,
          `
          select result.outcome,result.reason_code,job.status,
            (select count(*)::text from app.deposit_payment_claims claim
              where claim.provider_payment_evidence_id=$2::uuid) as claims,
            (select count(*)::text from app.deposit_jobs) as jobs,
            (select count(*)::text from app.onewin_owner_review_cases review
              where review.candidate_id=$1::uuid) as reviews
          from app.onewin_cbe_bank_settlement_results result
          join app.onewin_cbe_bank_lookup_jobs job using(candidate_id)
          where result.candidate_id=$1::uuid`,
          [fixture.candidateId, evidence.id],
        );
        expect(result).toEqual({
          outcome: 'duplicate',
          reason_code: 'duplicate_payment',
          status: 'held_review',
          claims: '1',
          jobs: before.jobs,
          reviews: '0',
        });
        const notice = await one<{
          notification_id: string;
          outcome_code: string;
          show_support_button: boolean;
        }>(client, 'select * from app.claim_telegram_onewin_outcome()');
        expect(notice).toMatchObject({
          outcome_code: 'duplicate_payment',
          show_support_button: true,
        });
        expect(
          (
            await one<{ count: string }>(
              client,
              `
          select count(*)::text from app.onewin_telegram_outcome_deliveries
          where candidate_id=$1::uuid and outcome_code='duplicate_payment'`,
              [fixture.candidateId],
            )
          ).count,
        ).toBe('1');
        expect(
          (
            await one<{ outcome: string }>(
              client,
              'select app.settle_next_onewin_cbe_bank_verified() as outcome',
            )
          ).outcome,
        ).toBe('idle');

        const repeatedEvent = await inbound(client, fixture.telegramUserId);
        await one(
          client,
          `select * from app.bind_telegram_onewin_proof_event(
          $1::uuid,$2::uuid,'cbe_bank','text')`,
          [repeatedEvent, fixture.sessionId],
        );
        const repeated = await one<{ proof_status: string }>(
          client,
          `
          select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text)`,
          [
            repeatedEvent,
            fixture.sessionId,
            fixture.referenceCiphertext,
            fixture.referenceFingerprint,
            `hmac-sha256-v1:${fingerprint()}`,
          ],
        );
        expect(repeated.proof_status).toBe('duplicate_payment');
        const laterLinkEvent = await inbound(client, fixture.telegramUserId);
        await one(
          client,
          `select * from app.bind_telegram_onewin_proof_event(
          $1::uuid,$2::uuid,'cbe_bank','v2_link')`,
          [laterLinkEvent, fixture.sessionId],
        );
        const laterLink = await one<{ candidate_id: string; proof_status: string }>(
          client,
          `
          select * from app.capture_telegram_onewin_payment_candidate(
            $1::uuid,$2::uuid,'cbe_bank',$3::text,$4::text,'***AB12',
            2::smallint,2::smallint,$5::text,$6::text,$7::text)`,
          [
            laterLinkEvent,
            fixture.sessionId,
            fixture.referenceCiphertext,
            fixture.referenceFingerprint,
            `hmac-sha256-v1:${fingerprint()}`,
            `cbe-bank-v2-token-v1.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(26)}`,
            fingerprint(),
          ],
        );
        expect(laterLink).toMatchObject({
          candidate_id: fixture.candidateId,
          proof_status: 'duplicate_payment',
        });
        const afterReplay = await one<{ candidates: string; followups: string }>(
          client,
          `
          select (select count(*)::text from app.onewin_payment_proof_candidates
            where payment_session_id=$1::uuid) as candidates,
            (select count(*)::text from app.onewin_cbe_bank_v2_followups
            where candidate_id=$2::uuid) as followups`,
          [fixture.sessionId, fixture.candidateId],
        );
        expect(afterReplay).toEqual({ candidates: '1', followups: '0' });
      } finally {
        await client.query('rollback');
      }
    });
  });
}
