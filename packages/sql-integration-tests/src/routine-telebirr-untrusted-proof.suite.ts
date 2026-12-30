import { createHash, randomUUID } from 'node:crypto';
import { loadApiConfig } from '@fetanagent/config/api';
import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';

import {
  captureTelegramRoutineTelebirrCandidate,
  type TelegramRoutineTelebirrCandidateDatabase,
} from '../../../apps/api/src/telegram-routine-telebirr-candidate-intake.js';
import { persistentPolicyFixture } from './routine-telebirr-processing-policy.suite.js';

const TABLE = 'app.routine_telebirr_untrusted_proof_requests';
const LOOKUP_TABLE = 'app.routine_telebirr_lookup_challenges';
const OBSERVATION_TABLE = 'app.routine_telebirr_observation_receipts';
const POLL_CLAIMS_TABLE = 'app.routine_telebirr_no_money_poll_claims';
const ENROLLMENT_TABLE = 'app.routine_telebirr_device_enrollments';
const SIGNER_TABLE = 'app.routine_telebirr_lookup_signers';
const ISSUE =
  'select * from app.issue_routine_telebirr_lookup_challenge($1::uuid, $2::uuid, $3::uuid)';
const ISSUE_MATERIAL =
  'select * from app.issue_routine_telebirr_lookup_assignment_material($1::uuid, $2::uuid, $3::uuid)';
const ISSUE_NO_MONEY_POLL =
  'select * from app.issue_routine_telebirr_no_money_poll_assignment($1::uuid, $2::uuid, $3::text, $4::timestamptz, $5::uuid)';
const ISSUE_PAID_POLL =
  'select challenge_id, candidate_id from app.issue_routine_telebirr_paid_poll_assignment($1::uuid, $2::uuid, $3::text, $4::timestamptz, $5::uuid)';
const LOAD_ENROLLMENT = 'select * from app.load_routine_telebirr_no_money_enrollment($1::uuid)';
const LOAD_OBSERVATION_MATERIAL =
  'select * from app.load_routine_telebirr_no_money_observation_material($1::uuid)';
export const CAPTURE = `
  select * from app.capture_telegram_routine_telebirr_untrusted_proof(
    $1::uuid, $2::text, 'telebirr'::text, $3::text, $4::text, $5::text,
    2::smallint, 2::smallint, $6::text
  )
`;

function digest(seed: string = randomUUID()): string {
  return createHash('sha256').update(seed).digest('hex');
}

function semanticHmac(): string {
  return `hmac-sha256-v1:${digest()}`;
}

function productionCandidateConfig() {
  const keyFingerprint = (hex: string): string =>
    `sha256:${createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex')}`;
  return loadApiConfig({
    NODE_ENV: 'test',
    INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
    INTERNAL_TELEGRAM_ACTION_CAPABILITY_CONTRACT_ENABLED: 'true',
    INTERNAL_TELEGRAM_PLAYER_ACTION_RUNTIME_ENABLED: 'true',
    TELEGRAM_ROUTINE_TELEBIRR_CANDIDATE_PRODUCTION_ENABLED: 'true',
    PLAYER_ACTION_DEPLOYMENT_TARGET: 'production',
    BOT_TO_API_ACTION_HMAC_SECRET: 'a'.repeat(64),
    API_TELEGRAM_CAPABILITY_HMAC_SECRET: 'b'.repeat(64),
    API_TELEGRAM_ACTION_SEMANTIC_HMAC_SECRET: 'c'.repeat(64),
    API_TELEGRAM_PLAYER_ACTION_PAYLOAD_HMAC_SECRET: 'd'.repeat(64),
    CBE_DEPOSIT_REFERENCE_ENCRYPTION_SECRET: 'e'.repeat(64),
    CBE_DEPOSIT_REFERENCE_FINGERPRINT_SECRET: 'f'.repeat(64),
    CBE_DEPOSIT_REFERENCE_KEY_PROFILE: JSON.stringify({
      encryptionKeyFingerprint: keyFingerprint('e'.repeat(64)),
      fingerprintKeyFingerprint: keyFingerprint('f'.repeat(64)),
      version: 1,
    }),
    DEPOSIT_PROOF_REFERENCE_ENCRYPTION_MASTER_SECRET: '1'.repeat(64),
    DEPOSIT_PROOF_REFERENCE_FINGERPRINT_MASTER_SECRET: '2'.repeat(64),
    DEPOSIT_PROOF_REFERENCE_PROFILE: JSON.stringify({
      encryptionMasterFingerprint: keyFingerprint('1'.repeat(64)),
      fingerprintMasterFingerprint: keyFingerprint('2'.repeat(64)),
      version: 2,
    }),
    PLAYER_ACTION_DATABASE_URL:
      'postgres://fetanagent_player_actions_runtime:password@db.xzztugbgtulptnbpoelr.supabase.co:5432/postgres?sslmode=verify-full',
  });
}

type CaptureRow = {
  proof_request_id: string;
  provider_code: string;
  proof_status: string;
  submitted_at: Date;
  request_replayed: boolean;
};

async function rollback<T>(client: Client, body: () => Promise<T>): Promise<T> {
  await client.query('begin');
  try {
    return await body();
  } finally {
    await client.query('rollback');
  }
}

async function rejected(
  client: Client,
  query: string,
  values: readonly unknown[] = [],
): Promise<void> {
  await client.query('savepoint routine_proof_rejection');
  try {
    await expect(client.query(query, [...values])).rejects.toBeDefined();
  } finally {
    await client.query('rollback to savepoint routine_proof_rejection');
    await client.query('release savepoint routine_proof_rejection');
  }
}

async function fixtureIdentity(client: Client): Promise<{
  customerId: string;
  identityId: string;
}> {
  const customer = await client.query<{ id: string }>(
    'insert into app.customers default values returning id',
  );
  const identity = await client.query<{ id: string }>(
    `insert into app.customer_identities (customer_id, identity_kind, external_subject)
     values ($1::uuid, 'telegram', $2::text) returning id`,
    [customer.rows[0]!.id, `routine-proof-${randomUUID()}`],
  );
  return { customerId: customer.rows[0]!.id, identityId: identity.rows[0]!.id };
}

export async function fixtureTelegramActor(
  client: Client,
  ownerAdminId: string,
  admitted = true,
): Promise<{ customerId: string; identityId: string }> {
  const customer = await client.query<{ id: string }>(
    `insert into app.customers (status) values ('active') returning id`,
  );
  const customerId = customer.rows[0]!.id;
  const telegramUserId = `${800_000_000_000n + BigInt(`0x${randomUUID().replaceAll('-', '').slice(0, 10)}`)}`;
  const identity = await client.query<{ id: string }>(
    `insert into app.customer_identities (customer_id, identity_kind, external_subject, status)
     values ($1::uuid, 'telegram', $2::text, 'active') returning id`,
    [customerId, telegramUserId],
  );
  const identityId = identity.rows[0]!.id;
  await client.query(
    `insert into app.telegram_identities (
       customer_identity_id, telegram_user_id, private_chat_id, preferred_locale
     ) values ($1::uuid, $2::bigint, $2::bigint, 'en')`,
    [identityId, telegramUserId],
  );
  await client.query(`insert into app.bot_conversations (telegram_identity_id) values ($1::uuid)`, [
    identityId,
  ]);
  if (admitted) {
    const admissionEventId = await fixtureInboundEvent(client, identityId);
    const inviteDigest = `sha256-v1:${digest()}`;
    await client.query(
      `insert into app.telegram_beta_invites (
         token_digest, expires_at, issued_by_admin_id, created_at
       ) values ($1::text, clock_timestamp() + interval '1 hour',
         $2::uuid, clock_timestamp() - interval '10 minutes')`,
      [inviteDigest, ownerAdminId],
    );
    await client.query(
      `update app.telegram_beta_invites
          set status = 'redeemed',
              redeemed_telegram_user_id = $2::bigint,
              redeemed_private_chat_id = $2::bigint,
              redeemed_customer_id = $3::uuid,
              redeemed_customer_identity_id = $4::uuid,
              redeemed_inbound_event_id = $5::uuid,
              redeemed_at = clock_timestamp() - interval '5 minutes'
        where token_digest = $1::text`,
      [inviteDigest, telegramUserId, customerId, identityId, admissionEventId],
    );
  }
  return { customerId, identityId };
}

export async function fixtureInboundEvent(client: Client, identityId: string): Promise<string> {
  const event = await client.query<{ id: string }>(
    `insert into app.inbound_events (
       channel, external_event_id, customer_identity_id, payload_digest
     ) values ('telegram', $1::text, $2::uuid, $3::text) returning id`,
    [
      `update:${BigInt(`0x${randomUUID().replaceAll('-', '').slice(0, 15)}`)}`,
      identityId,
      semanticHmac(),
    ],
  );
  return event.rows[0]!.id;
}

export async function fixtureEligiblePlayer(
  client: Client,
  ownerCustomerId?: string,
): Promise<string> {
  const customerId =
    ownerCustomerId ??
    (
      await client.query<{ id: string }>(
        `insert into app.customers (status) values ('active') returning id`,
      )
    ).rows[0]!.id;
  const platform = await client.query<{ id: string }>(
    `select id from app.platforms where code = 'kemerbet' and status = 'active'`,
  );
  const playerId = `ROUTINE-${randomUUID()}`;
  const player = await client.query<{ id: string }>(
    `insert into app.customer_platform_players (customer_id, platform_id, player_id)
     values ($1::uuid, $2::uuid, $3::text) returning id`,
    [customerId, platform.rows[0]!.id, playerId],
  );
  await client.query(
    `insert into app.player_validation_attempts (
       player_account_id, attempt_number, outcome, reason_code, adapter_version,
       started_at, completed_at, result_digest
     ) values ($1::uuid, 1, 'valid', 'routine_proof_fixture', 'fixture_v1',
       clock_timestamp() - interval '1 second', clock_timestamp(), $2::text)`,
    [player.rows[0]!.id, `routine-proof-validation-${randomUUID()}`],
  );
  await client.query(
    `update app.customer_platform_players set validation_status = 'valid' where id = $1::uuid`,
    [player.rows[0]!.id],
  );
  await client.query(
    `insert into app.player_deposit_eligibility_decisions
       (player_account_id, decision_version, decision, reason_code, actor_kind)
     values ($1::uuid, 1, 'eligible', 'financial_eligibility_approved', 'system')`,
    [player.rows[0]!.id],
  );
  return playerId;
}

export async function fixtureTelebirrReceiver(
  client: Client,
  activeFrom?: string,
): Promise<{
  readonly id: string;
  readonly version: number;
}> {
  const existing = await client.query<{ id: string; version: number }>(
    `select receiver.id, receiver.version from app.receiver_accounts receiver
       join app.payment_providers provider on provider.id = receiver.provider_id
      where provider.code = 'telebirr' and receiver.status = 'active'`,
  );
  if (existing.rows.length > 0) return existing.rows[0]!;
  const inserted = await client.query<{ id: string; version: number }>(
    `insert into app.receiver_accounts (
       provider_id, version, account_holder_name, account_reference_ciphertext,
       account_reference_masked, account_reference_fingerprint,
       protection_profile_version, encryption_key_version, fingerprint_key_version,
       rotation_request_id, rotation_reason, active_from
     ) select provider.id, 1, 'FetanAgent Fixture',
              $1::text, '***7001', $2::text, 1, 1, 1,
              $3::uuid, 'initial_configuration', coalesce($4::timestamptz, now())
         from app.payment_providers provider where provider.code = 'telebirr'
     returning id, version`,
    [
      `receiver-v1.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
      digest(),
      randomUUID(),
      activeFrom ?? null,
    ],
  );
  return inserted.rows[0]!;
}

export function captureArguments(eventId: string, playerId: string): readonly string[] {
  return [
    eventId,
    playerId,
    `v2.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(16)}`,
    digest(),
    '***AB12',
    semanticHmac(),
  ];
}

async function fixtureFastPaidCandidate(
  client: Client,
  ownerAdminId: string,
  ageSeconds: number,
): Promise<string> {
  const actor = await fixtureTelegramActor(client, ownerAdminId);
  const playerId = await fixtureEligiblePlayer(client);
  await fixtureTelebirrReceiver(client);
  const sourceId = (
    await client.query<CaptureRow>(CAPTURE, [
      ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
    ])
  ).rows[0]!.proof_request_id;
  const paidEventId = await fixtureInboundEvent(client, actor.identityId);
  const submittedAt = (
    await client.query<{ processed_at: Date }>(
      `update app.inbound_events
          set processed_at = date_trunc('milliseconds', clock_timestamp())
            - ($2::integer * interval '1 second')
        where id = $1::uuid returning processed_at`,
      [paidEventId, ageSeconds],
    )
  ).rows[0]!.processed_at;
  return (
    await client.query<{ id: string }>(
      `insert into ${TABLE} (
         submitting_customer_id, origin_identity_id, origin_channel,
         origin_request_key, semantic_input_hmac, platform_id,
         player_account_id, player_deposit_eligibility_decision_id,
         payment_provider_id, provider_code, candidate_reference_ciphertext,
         candidate_reference_fingerprint, candidate_reference_masked,
         reference_encryption_key_version, reference_profile_version,
         receiver_account_id, receiver_account_version, submitted_at, intake_mode
       ) select submitting_customer_id, origin_identity_id, origin_channel,
           $2::uuid, semantic_input_hmac, platform_id,
           player_account_id, player_deposit_eligibility_decision_id,
           payment_provider_id, provider_code, candidate_reference_ciphertext,
           candidate_reference_fingerprint, candidate_reference_masked,
           reference_encryption_key_version, reference_profile_version,
           receiver_account_id, receiver_account_version, $3::timestamptz, 'paid'
         from ${TABLE} where id = $1::uuid returning id`,
      [sourceId, paidEventId, submittedAt],
    )
  ).rows[0]!.id;
}

export async function fixtureRoutineLookupTrust(
  client: Client,
  candidateId: string,
): Promise<{
  enrollmentId: string;
  signerId: string;
  deviceId: string;
  deviceKeyId: string;
  deviceKeyDigest: string;
  receiverProfileDigest: string;
  expectedReceiverNameDigest: string;
}> {
  const signer = await client.query<{ id: string }>(
    `insert into ${SIGNER_TABLE} (
       signer_key_id, public_key_spki_sha256, valid_from, valid_until
     ) values ($1::text, $2::text, clock_timestamp() - interval '1 hour',
       clock_timestamp() + interval '1 day') returning id`,
    [`routine-signer-${randomUUID()}`, `sha256:${digest()}`],
  );
  const deviceId = `routine-device-${randomUUID()}`;
  const deviceKeyId = `routine-key-${randomUUID()}`;
  const deviceKeyDigest = `sha256:${digest()}`;
  const enrollment = await client.query<{
    id: string;
    receiver_profile_digest: string;
    expected_receiver_name_digest: string;
  }>(
    `insert into ${ENROLLMENT_TABLE} (
       pairing_evidence_digest, device_id, device_key_id,
       device_public_key_spki_sha256, receiver_account_id, receiver_account_version,
       receiver_profile_digest, expected_receiver_name_digest, valid_from, valid_until
     ) select $2::text, $3::text, $4::text, $5::text,
              receiver.id, receiver.version,
              app.routine_telebirr_receiver_profile_digest(
                receiver.id, receiver.version, receiver.account_reference_fingerprint,
                receiver.account_holder_name),
              app.routine_telebirr_receiver_name_digest(receiver.account_holder_name),
              clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 day'
         from ${TABLE} candidate
         join app.receiver_accounts receiver on receiver.id = candidate.receiver_account_id
        where candidate.id = $1::uuid
     returning id, receiver_profile_digest, expected_receiver_name_digest`,
    [candidateId, `sha256:${digest()}`, deviceId, deviceKeyId, deviceKeyDigest],
  );
  expect(enrollment.rows).toHaveLength(1);
  return {
    enrollmentId: enrollment.rows[0]!.id,
    signerId: signer.rows[0]!.id,
    deviceId,
    deviceKeyId,
    deviceKeyDigest,
    receiverProfileDigest: enrollment.rows[0]!.receiver_profile_digest,
    expectedReceiverNameDigest: enrollment.rows[0]!.expected_receiver_name_digest,
  };
}

async function snapshot(client: Client): Promise<string> {
  const result = await client.query<{ state: string }>(`
    select jsonb_build_object(
      'intents', (select count(*) from app.deposit_intents),
      'evidence', (select count(*) from app.provider_payment_evidence),
      'claims', (select count(*) from app.deposit_payment_claims),
      'jobs', (select count(*) from app.deposit_jobs),
      'attempts', (select count(*) from app.deposit_execution_attempts),
      'live_switches', (select count(*) from app.feature_switches where mode = 'live')
    )::text as state
  `);
  return result.rows[0]!.state;
}

export function registerRoutineTelebirrUntrustedProofSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
): void {
  describe('dormant non-pilot TeleBirr proof foundation', () => {
    it('has forced RLS, no policies, no application access, and no amount or pilot column', async () => {
      const client = getClient();
      const catalog = await client.query<{
        force_rls: boolean;
        rls: boolean;
        policies: string;
        accessible_roles: string;
        amount_columns: string;
        pilot_columns: string;
      }>(`
        select class.relrowsecurity as rls,
               class.relforcerowsecurity as force_rls,
               (select count(*)::text from pg_catalog.pg_policies policy
                 where policy.schemaname = 'app'
                   and policy.tablename = 'routine_telebirr_untrusted_proof_requests') as policies,
               (select count(*)::text from pg_catalog.pg_roles role
                 where role.rolname in (
                   'anon', 'authenticated', 'service_role',
                   'fetanagent_player_actions', 'fetanagent_player_actions_runtime',
                   'fetanagent_customer_web', 'fetanagent_customer_web_runtime',
                   'fetanagent_telebirr_shadow_verifier_runtime',
                   'fetanagent_trusted_telebirr_verifier_runtime',
                   'fetanagent_routine_deposit_broker_runtime',
                   'fetanagent_deposit_executor_runtime'
                 ) and pg_catalog.has_table_privilege(role.rolname, class.oid,
                   'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) as accessible_roles,
               (select count(*)::text from information_schema.columns column_info
                 where column_info.table_schema = 'app'
                   and column_info.table_name = 'routine_telebirr_untrusted_proof_requests'
                   and column_info.column_name like '%amount%') as amount_columns,
               (select count(*)::text from information_schema.columns column_info
                 where column_info.table_schema = 'app'
                   and column_info.table_name = 'routine_telebirr_untrusted_proof_requests'
                   and column_info.column_name like '%pilot%') as pilot_columns
          from pg_catalog.pg_class class
         where class.oid = '${TABLE}'::pg_catalog.regclass
      `);
      expect(catalog.rows).toEqual([
        {
          rls: true,
          force_rls: true,
          policies: '0',
          accessible_roles: '0',
          amount_columns: '0',
          pilot_columns: '0',
        },
      ]);
    });

    it('binds a mandatory receiver revision through a private insert trigger', async () => {
      const client = getClient();
      const binding = await client.query<{
        receiver_not_null: boolean;
        version_not_null: boolean;
        trigger_enabled: boolean;
        function_owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        service_allowed: boolean;
        player_allowed: boolean;
      }>(`
        select
          (select attnotnull from pg_catalog.pg_attribute
            where attrelid = '${TABLE}'::pg_catalog.regclass
              and attname = 'receiver_account_id') as receiver_not_null,
          (select attnotnull from pg_catalog.pg_attribute
            where attrelid = '${TABLE}'::pg_catalog.regclass
              and attname = 'receiver_account_version') as version_not_null,
          exists (select 1 from pg_catalog.pg_trigger trigger
            where trigger.tgrelid = '${TABLE}'::pg_catalog.regclass
              and trigger.tgname = 'routine_telebirr_candidate_bind_receiver_revision'
              and trigger.tgenabled = 'O' and not trigger.tgisinternal) as trigger_enabled,
          routine.proowner::pg_catalog.regrole::text as function_owner,
          routine.prosecdef as security_definer,
          pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE') as public_allowed,
          pg_catalog.has_function_privilege('service_role', routine.oid, 'EXECUTE') as service_allowed,
          pg_catalog.has_function_privilege(
            'fetanagent_player_actions', routine.oid, 'EXECUTE') as player_allowed
        from pg_catalog.pg_proc routine
        where routine.oid =
          'app.bind_routine_telebirr_candidate_receiver_revision()'::pg_catalog.regprocedure
      `);
      expect(binding.rows).toEqual([
        {
          receiver_not_null: true,
          version_not_null: true,
          trigger_enabled: true,
          function_owner: 'postgres',
          security_definer: true,
          public_allowed: false,
          service_allowed: false,
          player_allowed: false,
        },
      ]);
    });

    it('keeps the routine lookup and observation ledgers private and non-financial', async () => {
      const client = getClient();
      const catalog = await client.query<{
        name: string;
        rls: boolean;
        force_rls: boolean;
        policies: string;
        accessible_roles: string;
        forbidden_columns: string;
      }>(`
        select class.relname as name, class.relrowsecurity as rls,
               class.relforcerowsecurity as force_rls,
               (select count(*)::text from pg_catalog.pg_policies policy
                 where policy.schemaname = 'app' and policy.tablename = class.relname) as policies,
               (select count(*)::text from pg_catalog.pg_roles role
                 where role.rolname in (
                   'anon', 'authenticated', 'service_role',
                   'fetanagent_player_actions', 'fetanagent_player_actions_runtime',
                   'fetanagent_customer_web', 'fetanagent_customer_web_runtime',
                   'fetanagent_telebirr_assignment_broker_runtime',
                   'fetanagent_telebirr_device_state_runtime',
                   'fetanagent_routine_deposit_broker_runtime',
                   'fetanagent_trusted_telebirr_verifier_runtime',
                   'fetanagent_deposit_executor_runtime'
                 ) and pg_catalog.has_table_privilege(role.rolname, class.oid,
                   'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) as accessible_roles,
               (select count(*)::text from information_schema.columns column_info
                 where column_info.table_schema = 'app'
                   and column_info.table_name = class.relname
                   and (column_info.column_name like '%amount%'
                     or column_info.column_name like '%raw%'
                     or column_info.column_name like '%claim%'
                     or column_info.column_name like '%job%')) as forbidden_columns
          from pg_catalog.pg_class class
         where class.oid in (
           '${LOOKUP_TABLE}'::pg_catalog.regclass,
           '${OBSERVATION_TABLE}'::pg_catalog.regclass
         ) order by class.relname
      `);
      expect(catalog.rows).toEqual([
        {
          name: 'routine_telebirr_lookup_challenges',
          rls: true,
          force_rls: true,
          policies: '0',
          accessible_roles: '0',
          forbidden_columns: '0',
        },
        {
          name: 'routine_telebirr_observation_receipts',
          rls: true,
          force_rls: true,
          policies: '0',
          accessible_roles: '0',
          forbidden_columns: '0',
        },
      ]);
      const lineage = await client.query<{
        candidate_cascade: boolean;
        observation_cascade: boolean;
        candidate_snapshot_columns: number;
      }>(`
        select
          exists (select 1 from pg_catalog.pg_constraint relation_constraint
            where relation_constraint.conrelid = '${LOOKUP_TABLE}'::pg_catalog.regclass
              and relation_constraint.conname = 'routine_telebirr_lookup_candidate_snapshot_fkey'
              and relation_constraint.confdeltype = 'c') as candidate_cascade,
          exists (select 1 from pg_catalog.pg_constraint relation_constraint
            where relation_constraint.conrelid = '${OBSERVATION_TABLE}'::pg_catalog.regclass
              and relation_constraint.conname = 'routine_telebirr_observation_receipts_challenge_id_fkey'
              and relation_constraint.confdeltype = 'c') as observation_cascade,
          (select pg_catalog.array_length(relation_constraint.conkey, 1)
             from pg_catalog.pg_constraint relation_constraint
            where relation_constraint.conrelid = '${LOOKUP_TABLE}'::pg_catalog.regclass
              and relation_constraint.conname = 'routine_telebirr_lookup_candidate_snapshot_fkey')
            as candidate_snapshot_columns
      `);
      expect(lineage.rows).toEqual([
        { candidate_cascade: true, observation_cascade: true, candidate_snapshot_columns: 5 },
      ]);
    });

    it('keeps routine signer, enrollment, and issuer authority private and pilot-independent', async () => {
      const client = getClient();
      const catalog = await client.query<{
        name: string;
        rls: boolean;
        force_rls: boolean;
        policies: string;
        runtime_grants: string;
      }>(`
        select class.relname as name, class.relrowsecurity as rls,
               class.relforcerowsecurity as force_rls,
               (select count(*)::text from pg_catalog.pg_policies policy
                 where policy.schemaname = 'app' and policy.tablename = class.relname) as policies,
               (select count(*)::text from pg_catalog.pg_roles role
                 where role.rolname in ('anon', 'authenticated', 'service_role',
                   'fetanagent_routine_deposit_broker',
                   'fetanagent_routine_deposit_broker_runtime',
                   'fetanagent_telebirr_assignment_broker_runtime',
                   'fetanagent_telebirr_device_state_runtime')
                   and pg_catalog.has_table_privilege(role.rolname, class.oid,
                     'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) as runtime_grants
          from pg_catalog.pg_class class
         where class.oid in (
           '${SIGNER_TABLE}'::pg_catalog.regclass,
           'app.routine_telebirr_lookup_signer_revocations'::pg_catalog.regclass,
           '${ENROLLMENT_TABLE}'::pg_catalog.regclass,
           'app.routine_telebirr_device_enrollment_revocations'::pg_catalog.regclass
         ) order by class.relname
      `);
      expect(catalog.rows).toEqual(
        [
          'routine_telebirr_device_enrollment_revocations',
          'routine_telebirr_device_enrollments',
          'routine_telebirr_lookup_signer_revocations',
          'routine_telebirr_lookup_signers',
        ].map((name) => ({
          name,
          rls: true,
          force_rls: true,
          policies: '0',
          runtime_grants: '0',
        })),
      );
      const issuer = await client.query<{
        owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        service_allowed: boolean;
        broker_allowed: boolean;
      }>(`
        select routine.proowner::pg_catalog.regrole::text as owner,
               routine.prosecdef as security_definer,
               pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE')
                 as public_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'EXECUTE')
                 as service_allowed,
               pg_catalog.has_function_privilege('fetanagent_routine_deposit_broker_runtime',
                 routine.oid, 'EXECUTE') as broker_allowed
          from pg_catalog.pg_proc routine
         where routine.oid =
           'app.issue_routine_telebirr_lookup_challenge(uuid,uuid,uuid)'::pg_catalog.regprocedure
      `);
      expect(issuer.rows).toEqual([
        {
          owner: 'postgres',
          security_definer: true,
          public_allowed: false,
          service_allowed: false,
          broker_allowed: false,
        },
      ]);
      const name = '  PILOT\tRECEIVER  ';
      const digestRow = await client.query<{ value: string }>(
        'select app.routine_telebirr_receiver_name_digest($1::text) as value',
        [name],
      );
      // Fixed by the TypeScript/Android routine contract's independent vector.
      expect(digestRow.rows[0]!.value).toBe(
        'sha256:6f4b944f412c74330943d7cedb2a1b96906fe1b3d19f493551bead5d29ce03bd',
      );
      const profileDigestRow = await client.query<{ value: string }>(
        `select app.routine_telebirr_receiver_profile_digest(
           '33333333-3333-4333-8333-333333333333'::uuid, 3, $1::text, $2::text
         ) as value`,
        ['c'.repeat(64), '  ROUTINE\tRECEIVER  '],
      );
      expect(profileDigestRow.rows[0]!.value).toBe(
        'sha256:15041ad5b0e4c4527f10cf34c9180d51bb867905b79ce97407592aeb74142699',
      );
    });

    it('returns exact encrypted assignment material only to postgres and rejects shared keys', async () => {
      const client = getClient();
      const catalog = await client.query<{
        owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        service_allowed: boolean;
        broker_allowed: boolean;
        pilot_broker_allowed: boolean;
        key_separation_trigger: boolean;
      }>(`
        select routine.proowner::pg_catalog.regrole::text as owner,
               routine.prosecdef as security_definer,
               pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE')
                 as public_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'EXECUTE')
                 as service_allowed,
               pg_catalog.has_function_privilege('fetanagent_routine_deposit_broker_runtime',
                 routine.oid, 'EXECUTE') as broker_allowed,
               pg_catalog.has_function_privilege('fetanagent_telebirr_assignment_broker_runtime',
                 routine.oid, 'EXECUTE') as pilot_broker_allowed,
               exists (select 1 from pg_catalog.pg_trigger trigger_row
                 where trigger_row.tgrelid = '${LOOKUP_TABLE}'::pg_catalog.regclass
                   and trigger_row.tgname = 'routine_telebirr_lookup_distinct_keys'
                   and not trigger_row.tgisinternal) as key_separation_trigger
          from pg_catalog.pg_proc routine
         where routine.oid =
           'app.issue_routine_telebirr_lookup_assignment_material(uuid,uuid,uuid)'::pg_catalog.regprocedure
      `);
      expect(catalog.rows).toEqual([
        {
          owner: 'postgres',
          security_definer: true,
          public_allowed: false,
          service_allowed: false,
          broker_allowed: false,
          pilot_broker_allowed: false,
          key_separation_trigger: true,
        },
      ]);
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        await client.query('set local role fetanagent_routine_deposit_broker');
        await rejected(client, ISSUE_MATERIAL, [candidateId, trust.enrollmentId, trust.signerId]);
        await client.query('reset role');

        const material = await client.query<{
          challenge_id: string;
          challenge_digest: string;
          issued_at: Date;
          expires_at: Date;
          candidate_id: string;
          candidate_reference_ciphertext: string;
          candidate_reference_fingerprint: string;
          receiver_revision_id: string;
          receiver_profile_digest: string;
          expected_receiver_name_digest: string;
          device_enrollment_id: string;
          device_id: string;
          device_key_id: string;
          assignment_signer_id: string;
          source_profile: string;
        }>(ISSUE_MATERIAL, [candidateId, trust.enrollmentId, trust.signerId]);
        expect(material.rows).toHaveLength(1);
        const row = material.rows[0]!;
        expect(row.challenge_digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
        expect(row.expires_at.getTime() - row.issued_at.getTime()).toBe(300_000);
        expect(row.candidate_id).toBe(candidateId);
        expect(row.candidate_reference_ciphertext).toMatch(/^v2\.telebirr\./u);
        expect(row.candidate_reference_ciphertext).not.toContain('FTAN12345678');
        expect(row.candidate_reference_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
        expect(row.receiver_profile_digest).toBe(trust.receiverProfileDigest);
        expect(row.expected_receiver_name_digest).toBe(trust.expectedReceiverNameDigest);
        expect(row.device_enrollment_id).toBe(trust.enrollmentId);
        expect(row.device_id).toBe(trust.deviceId);
        expect(row.device_key_id).toBe(trust.deviceKeyId);
        expect(row.assignment_signer_id).toBe(trust.signerId);
        expect(row.source_profile).toBe('telebirr_official_receipt_v1');
        const pinned = await client.query<{ exact: boolean }>(
          `select challenge.candidate_id = $2::uuid
                    and challenge.device_enrollment_id = $3::uuid
                    and challenge.assignment_signer_id = $4::uuid
                    and challenge.receiver_account_id = $5::uuid
                    and challenge.challenge_digest = $6::text as exact
             from ${LOOKUP_TABLE} challenge where challenge.challenge_id = $1::uuid`,
          [
            row.challenge_id,
            candidateId,
            trust.enrollmentId,
            trust.signerId,
            row.receiver_revision_id,
            row.challenge_digest,
          ],
        );
        expect(pinned.rows).toEqual([{ exact: true }]);

        const sharedSigner = await client.query<{ id: string }>(
          `insert into ${SIGNER_TABLE} (
             signer_key_id, public_key_spki_sha256, valid_from, valid_until
           ) values ($1::text, $2::text, clock_timestamp() - interval '1 hour',
             clock_timestamp() + interval '1 day') returning id`,
          [trust.deviceKeyId, trust.deviceKeyDigest],
        );
        await rejected(client, ISSUE_MATERIAL, [
          candidateId,
          trust.enrollmentId,
          sharedSigner.rows[0]!.id,
        ]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('reads back only the active encrypted challenge snapshot for no-money upload review', async () => {
      const client = getClient();
      const catalog = await client.query<{
        function_name: string;
        owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        service_allowed: boolean;
        pilot_broker_allowed: boolean;
        routine_broker_allowed: boolean;
      }>(`
        select routine.proname as function_name,
               routine.proowner::pg_catalog.regrole::text as owner,
               routine.prosecdef as security_definer,
               pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE')
                 as public_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'EXECUTE')
                 as service_allowed,
               pg_catalog.has_function_privilege('fetanagent_telebirr_assignment_broker_runtime',
                 routine.oid, 'EXECUTE') as pilot_broker_allowed,
               pg_catalog.has_function_privilege('fetanagent_routine_deposit_broker_runtime',
                 routine.oid, 'EXECUTE') as routine_broker_allowed
          from pg_catalog.pg_proc routine
         where routine.oid in (
           'app.load_routine_telebirr_no_money_enrollment(uuid)'::pg_catalog.regprocedure,
           'app.load_routine_telebirr_no_money_observation_material(uuid)'::pg_catalog.regprocedure)
         order by routine.proname
      `);
      expect(catalog.rows).toEqual(
        [
          'load_routine_telebirr_no_money_enrollment',
          'load_routine_telebirr_no_money_observation_material',
        ].map((functionName) => ({
          function_name: functionName,
          owner: 'postgres',
          security_definer: true,
          public_allowed: false,
          service_allowed: false,
          pilot_broker_allowed: false,
          routine_broker_allowed: false,
        })),
      );
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const enrollment = await client.query(LOAD_ENROLLMENT, [trust.enrollmentId]);
        expect(enrollment.rows).toHaveLength(1);
        expect(enrollment.rows[0]!.enrollment_id).toBe(trust.enrollmentId);
        expect(enrollment.rows[0]!.receiver_profile_digest).toBe(trust.receiverProfileDigest);
        const issued = await client.query(ISSUE_MATERIAL, [
          candidateId,
          trust.enrollmentId,
          trust.signerId,
        ]);
        expect(issued.rows).toHaveLength(1);
        const challengeId = issued.rows[0]!.challenge_id as string;
        expect((await client.query(LOAD_OBSERVATION_MATERIAL, [challengeId])).rows).toEqual(
          issued.rows,
        );
        expect((await client.query(LOAD_OBSERVATION_MATERIAL, [randomUUID()])).rows).toEqual([]);

        await client.query('set local role service_role');
        await rejected(client, LOAD_ENROLLMENT, [trust.enrollmentId]);
        await rejected(client, LOAD_OBSERVATION_MATERIAL, [challengeId]);
        await client.query('reset role');

        await client.query(
          `insert into app.routine_telebirr_lookup_signer_revocations
             (signer_id, reason_code) values ($1::uuid, 'rotation')`,
          [trust.signerId],
        );
        expect((await client.query(LOAD_OBSERVATION_MATERIAL, [challengeId])).rows).toEqual([]);
        await client.query(
          `insert into app.routine_telebirr_device_enrollment_revocations
             (enrollment_id, reason_code) values ($1::uuid, 'owner_revoked')`,
          [trust.enrollmentId],
        );
        expect((await client.query(LOAD_ENROLLMENT, [trust.enrollmentId])).rows).toEqual([]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('issues only a five-minute no-money lookup for a current candidate and separate routine trust', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        await rejected(client, ISSUE, [candidateId, randomUUID(), randomUUID()]);
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const mismatchedEnrollment = await client.query<{ id: string }>(
          `insert into ${ENROLLMENT_TABLE} (
             pairing_evidence_digest, device_id, device_key_id,
             device_public_key_spki_sha256, receiver_account_id, receiver_account_version,
             receiver_profile_digest, expected_receiver_name_digest, valid_from, valid_until
           ) select $2::text, $3::text, $4::text, $5::text,
                    receiver_account_id, receiver_account_version,
                    $6::text, $7::text,
                    clock_timestamp() - interval '1 hour', clock_timestamp() + interval '1 day'
               from ${TABLE} where id = $1::uuid returning id`,
          [
            candidateId,
            `sha256:${digest()}`,
            `routine-device-${randomUUID()}`,
            `routine-key-${randomUUID()}`,
            `sha256:${digest()}`,
            `sha256:${digest()}`,
            trust.expectedReceiverNameDigest,
          ],
        );
        await rejected(client, ISSUE, [
          candidateId,
          mismatchedEnrollment.rows[0]!.id,
          trust.signerId,
        ]);
        await client.query('set local role fetanagent_routine_deposit_broker');
        await rejected(client, ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        await client.query('reset role');

        const issued = await client.query<{
          challenge_id: string;
          challenge_digest: string;
          issued_at: Date;
          expires_at: Date;
          receiver_profile_digest: string;
          expected_receiver_name_digest: string;
        }>(ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        expect(issued.rows).toHaveLength(1);
        const first = issued.rows[0]!;
        expect(first.challenge_digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
        expect(first.expires_at.getTime() - first.issued_at.getTime()).toBe(300_000);
        expect(first.receiver_profile_digest).toBe(trust.receiverProfileDigest);
        expect(first.expected_receiver_name_digest).toBe(trust.expectedReceiverNameDigest);
        const bound = await client.query<{
          exact_candidate: boolean;
          exact_device: boolean;
          exact_signer: boolean;
          exact_receiver: boolean;
        }>(
          `
          select challenge.candidate_id = candidate.id
                   and challenge.candidate_reference_fingerprint =
                     candidate.candidate_reference_fingerprint
                   and challenge.candidate_submitted_at = candidate.submitted_at
                     as exact_candidate,
                 challenge.device_enrollment_id = enrollment.id
                   and challenge.device_id = enrollment.device_id
                   and challenge.device_key_id = enrollment.device_key_id
                   and challenge.device_public_key_spki_sha256 =
                     enrollment.device_public_key_spki_sha256 as exact_device,
                 challenge.assignment_signer_id = signer.id as exact_signer,
                 challenge.receiver_account_id = candidate.receiver_account_id
                   and challenge.receiver_account_version = candidate.receiver_account_version
                   and challenge.receiver_profile_digest = enrollment.receiver_profile_digest
                   and challenge.expected_receiver_name_digest =
                     enrollment.expected_receiver_name_digest as exact_receiver
            from ${LOOKUP_TABLE} challenge
            join ${TABLE} candidate on candidate.id = challenge.candidate_id
            join ${ENROLLMENT_TABLE} enrollment on enrollment.id = challenge.device_enrollment_id
            join ${SIGNER_TABLE} signer on signer.id = challenge.assignment_signer_id
           where challenge.challenge_id = $1::uuid`,
          [first.challenge_id],
        );
        expect(bound.rows).toEqual([
          {
            exact_candidate: true,
            exact_device: true,
            exact_signer: true,
            exact_receiver: true,
          },
        ]);
        const issuance = await client.query<{ issuance_mode: string }>(
          `select issuance_mode from ${LOOKUP_TABLE} where challenge_id = $1::uuid`,
          [first.challenge_id],
        );
        expect(issuance.rows).toEqual([{ issuance_mode: 'no_money' }]);
        await rejected(
          client,
          `update ${LOOKUP_TABLE} set issuance_mode = 'paid' where challenge_id = $1::uuid`,
          [first.challenge_id],
        );
        await rejected(
          client,
          `update ${LOOKUP_TABLE} set challenge_digest = $2::text where challenge_id = $1::uuid`,
          [first.challenge_id, `sha256:${digest()}`],
        );
        await client.query('savepoint revoked_enrollment');
        await client.query(
          `insert into app.routine_telebirr_device_enrollment_revocations
             (enrollment_id, reason_code) values ($1::uuid, 'device_lost')`,
          [trust.enrollmentId],
        );
        await rejected(client, ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        await client.query('rollback to savepoint revoked_enrollment');
        await client.query('release savepoint revoked_enrollment');
        await client.query('savepoint revoked_signer');
        await client.query(
          `insert into app.routine_telebirr_lookup_signer_revocations
             (signer_id, reason_code) values ($1::uuid, 'key_compromise')`,
          [trust.signerId],
        );
        await rejected(client, ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        await client.query('rollback to savepoint revoked_signer');
        await client.query('release savepoint revoked_signer');
        await client.query('savepoint stale_player');
        await client.query(
          `insert into app.player_deposit_eligibility_decisions (
             player_account_id, decision_version, decision, reason_code, actor_kind
           ) select id, 2, 'revoked', 'financial_eligibility_revoked', 'system'
               from app.customer_platform_players where player_id = $1::text`,
          [playerId],
        );
        await rejected(client, ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        await client.query('rollback to savepoint stale_player');
        await client.query('release savepoint stale_player');
        for (let remaining = 0; remaining < 4; remaining += 1) {
          await client.query(ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        }
        await rejected(client, ISSUE, [candidateId, trust.enrollmentId, trust.signerId]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('pins a candidate snapshot, allows one receipt per challenge, and follows 7-day purge', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const withTrust = (values: readonly unknown[]): unknown[] => [
          ...values,
          trust.enrollmentId,
          trust.signerId,
        ];
        const challengeId = randomUUID();
        const challengeDigest = `sha256:${digest()}`;
        const insert = `
          insert into ${LOOKUP_TABLE} (
            challenge_id, candidate_id, receiver_account_id, receiver_account_version,
            candidate_reference_fingerprint, candidate_submitted_at,
            device_id, device_key_id, device_public_key_spki_sha256,
            device_enrollment_id, assignment_signer_id,
            receiver_profile_digest, expected_receiver_name_digest,
            challenge_digest, issued_at, expires_at
          ) select $1::uuid, candidate.id, candidate.receiver_account_id,
                   candidate.receiver_account_version + $3::integer,
                   coalesce($4::text, candidate.candidate_reference_fingerprint),
                   candidate.submitted_at,
                   enrollment.device_id, enrollment.device_key_id, $5::text,
                   enrollment.id, signer.id,
                   enrollment.receiver_profile_digest, enrollment.expected_receiver_name_digest,
                   $6::text, issued.now_at,
                   issued.now_at + $7::integer * interval '1 minute'
              from ${TABLE} candidate
              cross join ${ENROLLMENT_TABLE} enrollment
              cross join ${SIGNER_TABLE} signer
              cross join lateral (
                select date_trunc('milliseconds', clock_timestamp()) as now_at
              ) issued
             where candidate.id = $2::uuid and enrollment.id = $8::uuid
               and signer.id = $9::uuid
          returning challenge_id
        `;
        const keyDigest = `sha256:${digest()}`;
        const args = [challengeId, candidateId, 0, null, keyDigest, challengeDigest, 5];
        expect((await client.query(insert, withTrust(args))).rows).toEqual([
          { challenge_id: challengeId },
        ]);
        await client.query('set local role fetanagent_routine_deposit_broker');
        await rejected(client, `select * from ${LOOKUP_TABLE}`);
        await rejected(client, `select * from ${OBSERVATION_TABLE}`);
        await client.query('reset role');
        await rejected(
          client,
          insert,
          withTrust([randomUUID(), candidateId, 1, null, keyDigest, `sha256:${digest()}`, 5]),
        );
        await rejected(
          client,
          insert,
          withTrust([
            randomUUID(),
            candidateId,
            0,
            'f'.repeat(64),
            keyDigest,
            `sha256:${digest()}`,
            5,
          ]),
        );
        await rejected(
          client,
          insert,
          withTrust([challengeId, candidateId, 0, null, keyDigest, `sha256:${digest()}`, 5]),
        );
        await rejected(
          client,
          insert,
          withTrust([randomUUID(), candidateId, 0, null, keyDigest, challengeDigest, 5]),
        );
        await rejected(
          client,
          insert,
          withTrust([randomUUID(), candidateId, 0, null, keyDigest, `sha256:${digest()}`, 6]),
        );
        await rejected(
          client,
          insert,
          withTrust([
            randomUUID(),
            candidateId,
            0,
            null,
            'not-a-key-digest',
            `sha256:${digest()}`,
            5,
          ]),
        );
        await rejected(
          client,
          `insert into ${LOOKUP_TABLE} (
            candidate_id, receiver_account_id, receiver_account_version,
            candidate_reference_fingerprint, candidate_submitted_at,
            device_id, device_key_id, device_public_key_spki_sha256,
            device_enrollment_id, assignment_signer_id,
            receiver_profile_digest, expected_receiver_name_digest,
            challenge_digest, issued_at, expires_at
          ) select candidate.id, candidate.receiver_account_id,
                   candidate.receiver_account_version,
                   candidate.candidate_reference_fingerprint, candidate.submitted_at,
                   enrollment.device_id, enrollment.device_key_id, $2::text,
                   enrollment.id, signer.id,
                   enrollment.receiver_profile_digest, enrollment.expected_receiver_name_digest,
                   $3::text, candidate.submitted_at + interval '6 days 23 hours 59 minutes',
                   candidate.submitted_at + interval '7 days 4 minutes'
              from ${TABLE} candidate
              cross join ${ENROLLMENT_TABLE} enrollment
              cross join ${SIGNER_TABLE} signer
             where candidate.id = $1::uuid and enrollment.id = $4::uuid
               and signer.id = $5::uuid`,
          [candidateId, keyDigest, `sha256:${digest()}`, trust.enrollmentId, trust.signerId],
        );
        const receipt = `insert into ${OBSERVATION_TABLE}
          (challenge_id, observation_body_digest, observation_signature_digest)
          values ($1::uuid, $2::text, $3::text) returning challenge_id`;
        expect(
          (await client.query(receipt, [challengeId, `sha256:${digest()}`, `sha256:${digest()}`]))
            .rows,
        ).toEqual([{ challenge_id: challengeId }]);
        await rejected(client, receipt, [challengeId, `sha256:${digest()}`, `sha256:${digest()}`]);
        await rejected(client, receipt, [randomUUID(), `sha256:${digest()}`, `sha256:${digest()}`]);

        // Expired candidate cleanup must also remove its digest-only descendants.
        const oldCandidate = await client.query<{ id: string }>(
          `
          insert into ${TABLE} (
            submitting_customer_id, origin_identity_id, origin_channel,
            origin_request_key, semantic_input_hmac, platform_id, player_account_id,
            player_deposit_eligibility_decision_id, payment_provider_id, provider_code,
            candidate_reference_ciphertext, candidate_reference_fingerprint,
            candidate_reference_masked, reference_encryption_key_version,
            reference_profile_version, submitted_at
          ) select submitting_customer_id, origin_identity_id, origin_channel,
                   pg_catalog.gen_random_uuid(), $2::text, platform_id, player_account_id,
                   player_deposit_eligibility_decision_id, payment_provider_id, provider_code,
                   candidate_reference_ciphertext, candidate_reference_fingerprint,
                   candidate_reference_masked, reference_encryption_key_version,
                   reference_profile_version, statement_timestamp() - interval '8 days'
              from ${TABLE} where id = $1::uuid returning id
        `,
          [candidateId, semanticHmac()],
        );
        const oldChallengeId = randomUUID();
        await client.query(
          `
          insert into ${LOOKUP_TABLE} (
            challenge_id, candidate_id, receiver_account_id, receiver_account_version,
            candidate_reference_fingerprint, candidate_submitted_at,
            device_id, device_key_id, device_public_key_spki_sha256,
            device_enrollment_id, assignment_signer_id,
            receiver_profile_digest, expected_receiver_name_digest,
            challenge_digest, issued_at, expires_at
          ) select $1::uuid, candidate.id, candidate.receiver_account_id,
                   candidate.receiver_account_version,
                   candidate.candidate_reference_fingerprint, candidate.submitted_at,
                   enrollment.device_id, enrollment.device_key_id, $3::text,
                   enrollment.id, signer.id,
                   enrollment.receiver_profile_digest, enrollment.expected_receiver_name_digest,
                   $4::text, candidate.submitted_at + interval '1 hour',
                   candidate.submitted_at + interval '1 hour 5 minutes'
              from ${TABLE} candidate
              cross join ${ENROLLMENT_TABLE} enrollment
              cross join ${SIGNER_TABLE} signer
             where candidate.id = $2::uuid and enrollment.id = $5::uuid
               and signer.id = $6::uuid
        `,
          [
            oldChallengeId,
            oldCandidate.rows[0]!.id,
            keyDigest,
            `sha256:${digest()}`,
            trust.enrollmentId,
            trust.signerId,
          ],
        );
        await client.query(receipt, [oldChallengeId, `sha256:${digest()}`, `sha256:${digest()}`]);
        const purged = await client.query<{ deleted_count: number }>(
          'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
        );
        expect(purged.rows[0]!.deleted_count).toBe(1);
        expect(
          (
            await client.query(
              `select count(*)::text from ${LOOKUP_TABLE}
          where challenge_id = $1::uuid`,
              [oldChallengeId],
            )
          ).rows,
        ).toEqual([{ count: '0' }]);
        expect(
          (
            await client.query(
              `select count(*)::text from ${OBSERVATION_TABLE}
          where challenge_id = $1::uuid`,
              [oldChallengeId],
            )
          ).rows,
        ).toEqual([{ count: '0' }]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('claims signed no-money polls once and stages only exact observation replays', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const requestId = randomUUID();
        const replayIdentity = `sha256:${digest()}`;
        const claim = `select app.claim_routine_telebirr_no_money_poll(
          $1::uuid, $2::uuid, $3::text, $4::timestamptz) as claimed`;
        const expiresAt = new Date(Date.now() + 40_000).toISOString();
        expect(
          (await client.query(claim, [trust.enrollmentId, requestId, replayIdentity, expiresAt]))
            .rows,
        ).toEqual([{ claimed: true }]);
        expect(
          (await client.query(claim, [trust.enrollmentId, requestId, replayIdentity, expiresAt]))
            .rows,
        ).toEqual([{ claimed: false }]);
        expect(
          (await client.query(claim, [trust.enrollmentId, randomUUID(), replayIdentity, expiresAt]))
            .rows,
        ).toEqual([{ claimed: false }]);
        await rejected(client, claim, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 120_000).toISOString(),
        ]);

        const issued = await client.query<{ challenge_id: string }>(ISSUE, [
          candidateId,
          trust.enrollmentId,
          trust.signerId,
        ]);
        const challengeId = issued.rows[0]!.challenge_id;
        const stage = `select app.stage_routine_telebirr_no_money_observation_digest(
          $1::uuid, $2::text, $3::text, $4::text, $5::text) as status`;
        const digests = [
          challengeId,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
        ];
        expect((await client.query(stage, digests)).rows).toEqual([{ status: 'recorded' }]);
        expect((await client.query(stage, digests)).rows).toEqual([{ status: 'exact_replay' }]);
        expect(
          (
            await client.query(stage, [
              digests[0],
              digests[1],
              `sha256:${digest()}`,
              digests[3],
              digests[4],
            ])
          ).rows,
        ).toEqual([{ status: 'conflict' }]);
        expect(
          (
            await client.query(
              `select assignment_body_digest, observation_body_digest,
          observation_signature_digest, replay_identity from ${OBSERVATION_TABLE}
          where challenge_id = $1::uuid`,
              [challengeId],
            )
          ).rows,
        ).toEqual([
          {
            assignment_body_digest: digests[1],
            observation_body_digest: digests[2],
            observation_signature_digest: digests[3],
            replay_identity: digests[4],
          },
        ]);

        await client.query('set local role service_role');
        await rejected(client, claim, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
        ]);
        await rejected(client, stage, digests);
        await rejected(client, `select * from ${POLL_CLAIMS_TABLE}`);
        await client.query('reset role');
        expect(await snapshot(client)).toBe(before);
      });
    });

    for (const version of [1, 2] as const) {
      it(`archives a v${version} signed observation without financial authority`, async () => {
        const client = getClient();
        await rollback(client, async () => {
          const before = await snapshot(client);
          const actor = await fixtureTelegramActor(client, getOwnerAdminId());
          const playerId = await fixtureEligiblePlayer(client);
          await fixtureTelebirrReceiver(client);
          const captured = await client.query<CaptureRow>(CAPTURE, [
            ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
          ]);
          const trust = await fixtureRoutineLookupTrust(client, captured.rows[0]!.proof_request_id);
          const issued = await client.query<{ challenge_id: string }>(ISSUE, [
            captured.rows[0]!.proof_request_id,
            trust.enrollmentId,
            trust.signerId,
          ]);
          const challengeId = issued.rows[0]!.challenge_id;
          const challenge = await client.query<{
            candidate_id: string;
            candidate_reference_fingerprint: string;
            challenge_digest: string;
            device_id: string;
            device_key_id: string;
            receiver_account_id: string;
            receiver_account_version: number;
            receiver_profile_digest: string;
            expected_receiver_name_digest: string;
          }>(
            `select candidate_id, candidate_reference_fingerprint, challenge_digest,
                   device_id, device_key_id, receiver_account_id, receiver_account_version,
                   receiver_profile_digest, expected_receiver_name_digest
              from ${LOOKUP_TABLE} where challenge_id = $1::uuid`,
            [challengeId],
          );
          const row = challenge.rows[0]!;
          const bodyDigest = `sha256:${digest()}`;
          const signedObservation = {
            contractVersion: version,
            providerCode: 'telebirr',
            protocolMode: `routine_signed_observation_v${version}`,
            transcriptVersion: `telebirr-routine-observation-transcript-v${version}`,
            bodyDigestAlgorithm: 'sha256',
            bodyDigest,
            signatureAlgorithm: 'ecdsa-p256-sha256',
            signatureEncoding: 'ieee-p1363-base64url',
            body: {
              contractVersion: version,
              providerCode: 'telebirr',
              protocolMode: `routine_signed_observation_v${version}`,
              candidateId: row.candidate_id,
              referenceFingerprint: row.candidate_reference_fingerprint,
              receiverRevisionId: row.receiver_account_id,
              receiverVersion: row.receiver_account_version,
              receiverProfileDigest: row.receiver_profile_digest,
              expectedReceiverNameDigest: row.expected_receiver_name_digest,
              deviceId: row.device_id,
              keyId: row.device_key_id,
              challengeId,
              challengeDigest: row.challenge_digest,
              sourceDocumentDigest: `sha256:${digest()}`,
              normalizedFactsDigest: `sha256:${digest()}`,
              facts: {
                amountMinor: 2500,
                ...(version === 2 ? { sourceOriginAttestation: 'official_tls_origin' } : {}),
              },
            },
            signature: 'A'.repeat(86),
          };
          const archive = `select app.stage_routine_telebirr_no_money_signed_observation(
          $1::uuid,$2::text,$3::text,$4::text,$5::text,$6::jsonb,$7::text) as status`;
          const args = [
            challengeId,
            `sha256:${digest()}`,
            bodyDigest,
            `sha256:${createHash('sha256').update(Buffer.from(signedObservation.signature, 'base64url')).digest('hex')}`,
            `sha256:${digest()}`,
            JSON.stringify(signedObservation),
            'signed_evidence_matches_policy',
          ];
          expect(
            (
              await client.query(archive, [
                ...args.slice(0, 5),
                JSON.stringify({
                  ...signedObservation,
                  body: {
                    ...signedObservation.body,
                    protocolMode:
                      version === 1
                        ? 'routine_signed_observation_v2'
                        : 'routine_signed_observation_v1',
                  },
                }),
                args[6],
              ])
            ).rows,
          ).toEqual([{ status: 'conflict' }]);
          expect(
            (
              await client.query(archive, [
                ...args.slice(0, 5),
                JSON.stringify({
                  ...signedObservation,
                  body: {
                    ...signedObservation.body,
                    facts:
                      version === 1
                        ? { amountMinor: 2500, sourceOriginAttestation: 'official_tls_origin' }
                        : { amountMinor: 2500 },
                  },
                }),
                args[6],
              ])
            ).rows,
          ).toEqual([{ status: 'conflict' }]);
          expect((await client.query(archive, args)).rows).toEqual([{ status: 'recorded' }]);
          expect((await client.query(archive, args)).rows).toEqual([{ status: 'exact_replay' }]);
          expect(
            (
              await client.query(
                `select count(*)::text from
          app.routine_telebirr_signed_observation_payloads where challenge_id = $1::uuid`,
                [challengeId],
              )
            ).rows,
          ).toEqual([{ count: '1' }]);
          expect(
            (
              await client.query(archive, [
                ...args.slice(0, 5),
                JSON.stringify({ ...signedObservation, signature: 'B'.repeat(86) }),
                args[6],
              ])
            ).rows,
          ).toEqual([{ status: 'conflict' }]);
          await client.query('set local role service_role');
          await rejected(client, archive, args);
          await rejected(client, 'select * from app.routine_telebirr_signed_observation_payloads');
          await client.query('reset role');
          expect(await snapshot(client)).toBe(before);
        });
      });
    }

    it('atomically spends a signed no-money poll and reserves only one encrypted lookup', async () => {
      const client = getClient();
      const catalog = await client.query<{
        owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        service_allowed: boolean;
        routine_broker_allowed: boolean;
      }>(`
        select routine.proowner::pg_catalog.regrole::text as owner,
               routine.prosecdef as security_definer,
               pg_catalog.has_function_privilege('public', routine.oid, 'EXECUTE')
                 as public_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'EXECUTE')
                 as service_allowed,
               pg_catalog.has_function_privilege('fetanagent_routine_deposit_broker_runtime',
                 routine.oid, 'EXECUTE') as routine_broker_allowed
          from pg_catalog.pg_proc routine
         where routine.oid =
           'app.issue_routine_telebirr_no_money_poll_assignment(uuid,uuid,text,timestamptz,uuid)'::pg_catalog.regprocedure
      `);
      expect(catalog.rows).toEqual([
        {
          owner: 'postgres',
          security_definer: true,
          public_allowed: false,
          service_allowed: false,
          routine_broker_allowed: false,
        },
      ]);
      await rollback(client, async () => {
        const financialBefore = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const sharedSigner = await client.query<{ id: string }>(
          `insert into ${SIGNER_TABLE} (
             signer_key_id, public_key_spki_sha256, valid_from, valid_until
           ) values ($1::text, $2::text, clock_timestamp() - interval '1 hour',
             clock_timestamp() + interval '1 day') returning id`,
          [trust.deviceKeyId, trust.deviceKeyDigest],
        );
        const rejectedRequestId = randomUUID();
        await rejected(client, ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          rejectedRequestId,
          `sha256:${digest()}`,
          new Date(Date.now() + 40_000).toISOString(),
          sharedSigner.rows[0]!.id,
        ]);
        expect(
          (
            await client.query(
              `select count(*)::text from ${POLL_CLAIMS_TABLE}
                where enrollment_id = $1::uuid and request_id = $2::uuid`,
              [trust.enrollmentId, rejectedRequestId],
            )
          ).rows,
        ).toEqual([{ count: '0' }]);
        const requestId = randomUUID();
        const replayIdentity = `sha256:${digest()}`;
        const expiresAt = new Date(Date.now() + 40_000).toISOString();
        const input = [trust.enrollmentId, requestId, replayIdentity, expiresAt, trust.signerId];

        const issued = await client.query<{
          challenge_id: string;
          candidate_id: string;
          candidate_reference_ciphertext: string;
          device_enrollment_id: string;
          assignment_signer_id: string;
        }>(ISSUE_NO_MONEY_POLL, input);
        expect(issued.rows).toHaveLength(1);
        expect(issued.rows[0]).toMatchObject({
          candidate_id: candidateId,
          device_enrollment_id: trust.enrollmentId,
          assignment_signer_id: trust.signerId,
        });
        expect(issued.rows[0]!.candidate_reference_ciphertext).toMatch(/^v2\.telebirr\./u);
        expect(issued.rows[0]!.candidate_reference_ciphertext).not.toContain('FTAN12345678');
        expect(
          (
            await client.query(
              `select count(*)::text from ${POLL_CLAIMS_TABLE}
            where enrollment_id = $1::uuid`,
              [trust.enrollmentId],
            )
          ).rows,
        ).toEqual([{ count: '1' }]);

        await rejected(client, ISSUE_NO_MONEY_POLL, input);
        const second = await client.query(ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
          trust.signerId,
        ]);
        expect(second.rows).toEqual([]);
        expect(
          (
            await client.query(
              `select count(*)::text from ${LOOKUP_TABLE} where candidate_id = $1::uuid`,
              [candidateId],
            )
          ).rows,
        ).toEqual([{ count: '1' }]);
        expect(
          (
            await client.query(
              `select count(*)::text from ${POLL_CLAIMS_TABLE}
            where enrollment_id = $1::uuid`,
              [trust.enrollmentId],
            )
          ).rows,
        ).toEqual([{ count: '2' }]);

        await client.query('set local role service_role');
        await rejected(client, ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
          trust.signerId,
        ]);
        await client.query('reset role');
        expect(await snapshot(client)).toBe(financialBefore);
      });
    });

    it('accepts no-money phone evidence with CBE configured live only while shared deposits are stopped', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        await client.query(
          `update app.feature_switches set mode = 'live'
             where feature_key = 'cbe_birr_authoritative_verification'`,
        );
        const stopped = await snapshot(client);
        const expiresAt = new Date(Date.now() + 40_000).toISOString();
        const input = [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
          trust.signerId,
        ];
        const issued = await client.query<{ challenge_id: string; candidate_id: string }>(
          ISSUE_NO_MONEY_POLL,
          input,
        );
        expect(issued.rows).toHaveLength(1);
        expect(issued.rows[0]!.candidate_id).toBe(candidateId);
        const challengeId = issued.rows[0]!.challenge_id;
        const material = await client.query(
          'select * from app.load_routine_telebirr_no_money_observation_material($1::uuid)',
          [challengeId],
        );
        expect(material.rows).toHaveLength(1);
        const stage = `select app.stage_routine_telebirr_no_money_observation_digest(
          $1::uuid, $2::text, $3::text, $4::text, $5::text) as status`;
        const digests = [
          challengeId,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
          `sha256:${digest()}`,
        ];
        expect((await client.query(stage, digests)).rows).toEqual([{ status: 'recorded' }]);
        await client.query(
          `update app.feature_switches set mode = 'live'
             where feature_key = 'withdrawal_validation'`,
        );
        await rejected(client, ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
          trust.signerId,
        ]);
        await rejected(client, stage, digests);
        await client.query(
          `update app.feature_switches set mode = 'disabled'
             where feature_key = 'withdrawal_validation'`,
        );
        expect(await snapshot(client)).toBe(stopped);
        await client.query(
          `update app.feature_switches set mode = 'live'
             where feature_key in ('payment_verification', 'deposit_execution')`,
        );
        const livePoll = await client.query(ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          expiresAt,
          trust.signerId,
        ]);
        expect(livePoll.rows).toEqual([]);
      });
    });

    it('rechecks a previously accepted no-money receipt after its 24-hour proof expires', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const candidateId = captured.rows[0]!.proof_request_id;
        const trust = await fixtureRoutineLookupTrust(client, candidateId);
        const oldChallengeId = randomUUID();
        const oldBodyDigest = `sha256:${digest()}`;
        const oldReplay = `sha256:${digest()}`;
        // Build a protected historical ledger fixture directly. The one-microsecond
        // challenge is expired before the poll, and no provider lookup is performed.
        await client.query(
          `insert into app.routine_telebirr_lookup_challenges (
             challenge_id, candidate_id, receiver_account_id,
             receiver_account_version, candidate_reference_fingerprint,
             candidate_submitted_at, device_id, device_key_id,
             device_public_key_spki_sha256, device_enrollment_id,
             assignment_signer_id, receiver_profile_digest,
             expected_receiver_name_digest, challenge_digest,
             issued_at, expires_at, issuance_mode
           ) select $4::uuid, candidate.id, candidate.receiver_account_id,
                    candidate.receiver_account_version,
                    candidate.candidate_reference_fingerprint,
                    candidate.submitted_at, enrollment.device_id,
                    enrollment.device_key_id,
                    enrollment.device_public_key_spki_sha256,
                    enrollment.id, signer.id,
                    enrollment.receiver_profile_digest,
                    enrollment.expected_receiver_name_digest,
                    $5::text, statement_timestamp(),
                    statement_timestamp() + interval '1 microsecond',
                    'no_money'
               from app.routine_telebirr_untrusted_proof_requests candidate
               join app.routine_telebirr_device_enrollments enrollment
                 on enrollment.id = $2::uuid
               join app.routine_telebirr_lookup_signers signer
                 on signer.id = $3::uuid
              where candidate.id = $1::uuid`,
          [candidateId, trust.enrollmentId, trust.signerId, oldChallengeId, `sha256:${digest()}`],
        );
        await client.query(
          `insert into app.routine_telebirr_observation_receipts (
             challenge_id, assignment_body_digest, observation_body_digest,
             observation_signature_digest, replay_identity, received_at
           ) values ($1::uuid, $2::text, $3::text, $4::text, $5::text,
             clock_timestamp() - interval '25 hours')`,
          [oldChallengeId, `sha256:${digest()}`, oldBodyDigest, `sha256:${digest()}`, oldReplay],
        );
        await client.query(
          `insert into app.routine_telebirr_signed_observation_payloads (
             challenge_id, observation_body_digest, replay_identity,
             signed_observation, server_policy_result, recorded_at
           ) values ($1::uuid, $2::text, $3::text,
             jsonb_build_object(
               'contractVersion', '2', 'bodyDigest', $2::text,
               'signature', 'fixture',
               'body', jsonb_build_object(
                 'challengeId', $1::text,
                 'facts', jsonb_build_object(
                   'sourceOriginAttestation', 'official_tls_origin'))),
             'signed_evidence_matches_policy',
             clock_timestamp() - interval '25 hours')`,
          [oldChallengeId, oldBodyDigest, oldReplay],
        );
        await client.query(
          `update app.feature_switches set mode = 'live'
             where feature_key = 'cbe_birr_authoritative_verification'`,
        );
        const before = await snapshot(client);
        const first = await client.query<{ challenge_id: string; candidate_id: string }>(
          ISSUE_NO_MONEY_POLL,
          [
            trust.enrollmentId,
            randomUUID(),
            `sha256:${digest()}`,
            new Date(Date.now() + 40_000).toISOString(),
            trust.signerId,
          ],
        );
        expect(first.rows).toHaveLength(1);
        expect(first.rows[0]!.candidate_id).toBe(candidateId);
        expect(first.rows[0]!.challenge_id).not.toBe(oldChallengeId);
        const second = await client.query(ISSUE_NO_MONEY_POLL, [
          trust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 40_000).toISOString(),
          trust.signerId,
        ]);
        expect(second.rows).toEqual([]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('removes expired no-money poll identifiers through the existing retention job', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const trust = await fixtureRoutineLookupTrust(client, captured.rows[0]!.proof_request_id);
        const requestId = randomUUID();
        await client.query(
          `insert into ${POLL_CLAIMS_TABLE}
          (enrollment_id, request_id, replay_identity, claimed_at, request_expires_at)
          values ($1::uuid, $2::uuid, $3::text,
            statement_timestamp() - interval '8 days',
            statement_timestamp() - interval '8 days' + interval '30 seconds')`,
          [trust.enrollmentId, requestId, `sha256:${digest()}`],
        );
        await client.query('select app.purge_expired_routine_telebirr_untrusted_proofs()');
        expect(
          (
            await client.query(
              `select count(*)::text from ${POLL_CLAIMS_TABLE}
          where request_id = $1::uuid`,
              [requestId],
            )
          ).rows,
        ).toEqual([{ count: '0' }]);
      });
    });

    it('retains separate untrusted candidates without creating financial lineage', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const firstIdentity = await fixtureIdentity(client);
        const secondIdentity = await fixtureIdentity(client);
        const platform = await client.query<{ id: string }>(
          `select id from app.platforms where code = 'kemerbet' and status = 'active'`,
        );
        const provider = await client.query<{ id: string }>(
          `select id from app.payment_providers where code = 'telebirr' and status = 'active'`,
        );
        const receiver = await fixtureTelebirrReceiver(client);
        expect(platform.rows).toHaveLength(1);
        expect(provider.rows).toHaveLength(1);
        const player = await client.query<{ id: string }>(
          `insert into app.customer_platform_players (customer_id, platform_id, player_id)
           values ($1::uuid, $2::uuid, $3::text) returning id`,
          [firstIdentity.customerId, platform.rows[0]!.id, `ROUTINE-${randomUUID()}`],
        );
        const playerId = player.rows[0]!.id;
        await client.query(
          `insert into app.player_validation_attempts (
             player_account_id, attempt_number, outcome, reason_code, adapter_version,
             started_at, completed_at, result_digest
           ) values ($1::uuid, 1, 'valid', 'routine_proof_fixture', 'fixture_v1',
             clock_timestamp() - interval '1 second', clock_timestamp(), $2::text)`,
          [playerId, `routine-proof-validation-${randomUUID()}`],
        );
        await client.query(
          `update app.customer_platform_players set validation_status = 'valid' where id = $1::uuid`,
          [playerId],
        );
        const eligibility = await client.query<{ id: string }>(
          `insert into app.player_deposit_eligibility_decisions
             (player_account_id, decision_version, decision, reason_code, actor_kind)
           values ($1::uuid, 1, 'eligible', 'financial_eligibility_approved', 'system')
           returning id`,
          [playerId],
        );
        const referenceCiphertext = `v2.telebirr.${'A'.repeat(16)}.${'B'.repeat(22)}.${'C'.repeat(11)}`;
        const values = [
          firstIdentity.customerId,
          firstIdentity.identityId,
          randomUUID(),
          `hmac-sha256-v1:${'a'.repeat(64)}`,
          platform.rows[0]!.id,
          playerId,
          eligibility.rows[0]!.id,
          provider.rows[0]!.id,
          referenceCiphertext,
          'b'.repeat(64),
          '***AB12',
        ];
        const insert = `
          insert into ${TABLE} (
            submitting_customer_id, origin_identity_id, origin_channel,
            origin_request_key, semantic_input_hmac, platform_id, player_account_id,
            player_deposit_eligibility_decision_id, payment_provider_id,
            candidate_reference_ciphertext, candidate_reference_fingerprint,
            candidate_reference_masked, reference_encryption_key_version,
            reference_profile_version
          ) values (
            $1::uuid, $2::uuid, 'telegram', $3::uuid, $4::text,
            $5::uuid, $6::uuid, $7::uuid, $8::uuid,
            $9::text, $10::text, $11::text, 2, 2
          ) returning id, receiver_account_id, receiver_account_version
        `;
        const first = await client.query<{
          id: string;
          receiver_account_id: string;
          receiver_account_version: number;
        }>(insert, values);
        expect(first.rows).toHaveLength(1);
        expect(first.rows[0]).toMatchObject({
          receiver_account_id: receiver.id,
          receiver_account_version: receiver.version,
        });
        await rejected(client, insert, values); // An origin event has one immutable result.
        await rejected(
          client,
          `update ${TABLE} set candidate_reference_masked = '***ZZ99' where id = $1::uuid`,
          [first.rows[0]!.id],
        );
        await rejected(client, `delete from ${TABLE} where id = $1::uuid`, [first.rows[0]!.id]);
        await rejected(client, `truncate ${TABLE}`);
        await rejected(client, insert, [...values.slice(0, 9), 'not-a-fingerprint', values[10]]);
        const second = await client.query<{ id: string }>(insert, [
          secondIdentity.customerId,
          secondIdentity.identityId,
          randomUUID(),
          values[3],
          ...values.slice(4),
        ]);
        expect(second.rows).toHaveLength(1);
        expect(second.rows[0]!.id).not.toBe(first.rows[0]!.id);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('purges only 7-day-old candidates through the postgres-only fixed batch', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const current = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        ]);
        const old = await client.query<{ id: string }>(
          `insert into ${TABLE} (
             submitting_customer_id, origin_identity_id, origin_channel,
             origin_request_key, semantic_input_hmac, platform_id, player_account_id,
             player_deposit_eligibility_decision_id, payment_provider_id, provider_code,
             candidate_reference_ciphertext, candidate_reference_fingerprint,
             candidate_reference_masked, reference_encryption_key_version,
             reference_profile_version, submitted_at
           ) select submitting_customer_id, origin_identity_id, origin_channel,
                    pg_catalog.gen_random_uuid(), $2::text, platform_id, player_account_id,
                    player_deposit_eligibility_decision_id, payment_provider_id, provider_code,
                    candidate_reference_ciphertext, candidate_reference_fingerprint,
                    candidate_reference_masked, reference_encryption_key_version,
                    reference_profile_version, statement_timestamp() - interval '8 days'
               from ${TABLE} source
               cross join pg_catalog.generate_series(1, 1002) series
              where source.id = $1::uuid returning id`,
          [current.rows[0]!.proof_request_id, semanticHmac()],
        );
        expect(old.rows).toHaveLength(1002);

        await rejected(client, `delete from ${TABLE} where id = $1::uuid`, [
          current.rows[0]!.proof_request_id,
        ]);
        const privilegedDueDelete = await client.query(
          `delete from ${TABLE} where id = $1::uuid returning id`,
          [old.rows[0]!.id],
        );
        expect(privilegedDueDelete.rows).toEqual([{ id: old.rows[0]!.id }]);
        await rejected(
          client,
          `update ${TABLE} set candidate_reference_masked = '***ZZ99'
            where id = $1::uuid`,
          [old.rows[1]!.id],
        );
        await client.query('set local role fetanagent_player_actions');
        await rejected(client, 'select app.purge_expired_routine_telebirr_untrusted_proofs()');
        await client.query('reset role');

        const purged = await client.query<{ deleted_count: number }>(
          'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
        );
        expect(purged.rows[0]!.deleted_count).toBe(1000);
        expect(
          (
            await client.query<{ count: string }>(
              `select count(*) from ${TABLE}
                where submitted_at <= statement_timestamp() - interval '7 days'`,
            )
          ).rows[0]!.count,
        ).toBe('1');
        expect(
          (
            await client.query<{ deleted_count: number }>(
              'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
            )
          ).rows[0]!.deleted_count,
        ).toBe(1);
        expect(
          (
            await client.query<{ deleted_count: number }>(
              'select app.purge_expired_routine_telebirr_untrusted_proofs() as deleted_count',
            )
          ).rows[0]!.deleted_count,
        ).toBe(0);
        const remaining = await client.query<{ id: string }>(
          `select id from ${TABLE} where origin_identity_id = $1::uuid`,
          [actor.identityId],
        );
        expect(remaining.rows).toEqual([{ id: current.rows[0]!.proof_request_id }]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('does not grant candidate retention execution to public or application roles', async () => {
      const client = getClient();
      const catalog = await client.query<{
        owner: string;
        security_definer: boolean;
        public_allowed: boolean;
        player_allowed: boolean;
        service_allowed: boolean;
        nonce_allowed: boolean;
        function_settings: string[];
      }>(`
        select owner.rolname as owner,
               routine.prosecdef as security_definer,
               exists (
                 select 1 from pg_catalog.aclexplode(
                   coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
                 ) privilege
                 where privilege.grantee = 0 and privilege.privilege_type = 'EXECUTE'
               ) as public_allowed,
               pg_catalog.has_function_privilege('fetanagent_player_actions', routine.oid, 'execute')
                 as player_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'execute')
                 as service_allowed,
               pg_catalog.has_function_privilege('fetanagent_nonce_retention', routine.oid, 'execute')
                 as nonce_allowed,
               routine.proconfig as function_settings
          from pg_catalog.pg_proc routine
          join pg_catalog.pg_roles owner on owner.oid = routine.proowner
         where routine.oid = 'app.purge_expired_routine_telebirr_untrusted_proofs()'
           ::pg_catalog.regprocedure
      `);
      expect(catalog.rows).toEqual([
        {
          owner: 'postgres',
          security_definer: false,
          public_allowed: false,
          player_allowed: false,
          service_allowed: false,
          nonce_allowed: false,
          function_settings: ['search_path=pg_catalog'],
        },
      ]);
    });

    it('grants only the private candidate capture wrapper to Player actions', async () => {
      const client = getClient();
      const catalog = await client.query<{
        readonly owner: string;
        readonly security_definer: boolean;
        readonly search_path: string[];
        readonly public_allowed: boolean;
        readonly player_allowed: boolean;
        readonly runtime_allowed: boolean;
        readonly anon_allowed: boolean;
        readonly authenticated_allowed: boolean;
        readonly service_allowed: boolean;
        readonly unexpected_grants: number;
      }>(`
        select owner.rolname as owner,
               routine.prosecdef as security_definer,
               routine.proconfig as search_path,
               exists (
                 select 1 from pg_catalog.aclexplode(
                   coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
                 ) privilege
                 where privilege.grantee = 0 and privilege.privilege_type = 'EXECUTE'
               ) as public_allowed,
               pg_catalog.has_function_privilege('fetanagent_player_actions', routine.oid, 'execute')
                 as player_allowed,
               pg_catalog.has_function_privilege(
                 'fetanagent_player_actions_runtime', routine.oid, 'execute'
               ) as runtime_allowed,
               pg_catalog.has_function_privilege('anon', routine.oid, 'execute')
                 as anon_allowed,
               pg_catalog.has_function_privilege('authenticated', routine.oid, 'execute')
                 as authenticated_allowed,
               pg_catalog.has_function_privilege('service_role', routine.oid, 'execute')
                 as service_allowed,
               (
                 select count(*)::integer
                   from pg_catalog.aclexplode(
                     coalesce(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
                   ) privilege
                  where privilege.privilege_type = 'EXECUTE'
                    and privilege.grantee not in (
                      routine.proowner,
                      (select oid from pg_catalog.pg_roles
                        where rolname = 'fetanagent_player_actions')
                    )
               ) as unexpected_grants
          from pg_catalog.pg_proc routine
          join pg_catalog.pg_roles owner on owner.oid = routine.proowner
         where routine.oid = 'app.capture_telegram_routine_telebirr_untrusted_proof(
           uuid,text,text,text,text,text,smallint,smallint,text
         )'::pg_catalog.regprocedure
      `);
      expect(catalog.rows).toEqual([
        {
          owner: 'postgres',
          security_definer: true,
          search_path: ['search_path=pg_catalog'],
          public_allowed: false,
          player_allowed: true,
          runtime_allowed: true,
          anon_allowed: false,
          authenticated_allowed: false,
          service_allowed: false,
          unexpected_grants: 0,
        },
      ]);
      const historicalCore = await client.query<{ runtime_allowed: boolean }>(`
        select pg_catalog.has_function_privilege(
          'fetanagent_player_actions_runtime',
          'app.capture_telegram_routine_telebirr_no_money_core(
            uuid,text,text,text,text,text,smallint,smallint,text
          )', 'EXECUTE'
        ) as runtime_allowed
      `);
      expect(historicalCore.rows).toEqual([{ runtime_allowed: false }]);
      for (const signature of [
        'app.prepare_telegram_routine_telebirr_paid_destination_core(uuid,text,text)',
        'app.prepare_telegram_live_telebirr_destination_pilot_core(uuid,text,text)',
      ]) {
        const privateCore = await client.query<{ runtime_allowed: boolean }>(
          `select pg_catalog.has_function_privilege(
            'fetanagent_player_actions_runtime', $1::text, 'EXECUTE') as runtime_allowed`,
          [signature],
        );
        expect(privateCore.rows).toEqual([{ runtime_allowed: false }]);
      }
    });

    it('captures only an admitted private Telegram candidate, replays exactly, and never creates money', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const secondActor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client); // Deliberately owned by neither submitter.
        const receiver = await fixtureTelebirrReceiver(client);
        const eventId = await fixtureInboundEvent(client, actor.identityId);
        const args = captureArguments(eventId, playerId);

        await client.query('set local role anon');
        await rejected(client, CAPTURE, args);
        await client.query('reset role');

        const first = await client.query<CaptureRow>(CAPTURE, [...args]);
        expect(first.rows).toHaveLength(1);
        expect(first.rows[0]).toMatchObject({
          provider_code: 'telebirr',
          proof_status: 'untrusted_received',
          request_replayed: false,
        });
        const replay = await client.query<CaptureRow>(CAPTURE, [...args]);
        expect(replay.rows).toEqual([{ ...first.rows[0], request_replayed: true }]);
        await rejected(client, CAPTURE, [...args.slice(0, 3), digest(), ...args.slice(4)]);
        const stored = await client.query<{
          readonly submitting_customer_id: string;
          readonly origin_identity_id: string;
          readonly origin_request_key: string;
          readonly player_owner_customer_id: string;
          readonly receiver_account_id: string;
          readonly receiver_account_version: number;
          readonly processed_at: Date;
        }>(
          `
          select proof.submitting_customer_id, proof.origin_identity_id,
                 proof.origin_request_key, player.customer_id as player_owner_customer_id,
                 proof.receiver_account_id, proof.receiver_account_version,
                 event.processed_at
            from ${TABLE} proof
            join app.customer_platform_players player on player.id = proof.player_account_id
            join app.inbound_events event on event.id = proof.origin_request_key
           where proof.id = $1::uuid
        `,
          [first.rows[0]!.proof_request_id],
        );
        expect(stored.rows).toHaveLength(1);
        expect(stored.rows[0]).toMatchObject({
          submitting_customer_id: actor.customerId,
          origin_identity_id: actor.identityId,
          origin_request_key: eventId,
          receiver_account_id: receiver.id,
          receiver_account_version: receiver.version,
          processed_at: first.rows[0]!.submitted_at,
        });
        expect(stored.rows[0]!.player_owner_customer_id).not.toBe(actor.customerId);

        // The candidate is not globally claimed at intake; a second submitter can offer it.
        const otherEvent = await fixtureInboundEvent(client, secondActor.identityId);
        const second = await client.query<CaptureRow>(CAPTURE, [
          otherEvent,
          playerId,
          args[2],
          args[3],
          args[4],
          semanticHmac(),
        ]);
        expect(second.rows).toHaveLength(1);
        expect(second.rows[0]!.proof_request_id).not.toBe(first.rows[0]!.proof_request_id);
        await client.query(
          `update app.receiver_accounts
              set status = 'inactive', retired_at = clock_timestamp()
            where id = $1::uuid`,
          [receiver.id],
        );
        const historicalBinding = await client.query<{
          receiver_account_id: string;
          receiver_account_version: number;
        }>(
          `select receiver_account_id, receiver_account_version
             from ${TABLE} where id = $1::uuid`,
          [first.rows[0]!.proof_request_id],
        );
        expect(historicalBinding.rows).toEqual([
          {
            receiver_account_id: receiver.id,
            receiver_account_version: receiver.version,
          },
        ]);
        expect(await snapshot(client)).toBe(before);
      });
    });

    it('accepts an uninvited Telegram customer for another eligible Player under current authority, without creating money', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId(), false);
        const otherCustomerPlayerId = await fixtureEligiblePlayer(client);
        const revokedPlayerId = await fixtureEligiblePlayer(client);
        await client.query(
          `insert into app.player_deposit_eligibility_decisions
             (player_account_id, decision_version, decision, reason_code, actor_kind)
           select player.id, 2, 'revoked', 'financial_eligibility_revoked', 'system'
             from app.customer_platform_players player where player.player_id = $1::text`,
          [revokedPlayerId],
        );
        await fixtureTelebirrReceiver(client);
        const eventId = await fixtureInboundEvent(client, actor.identityId);
        const args = captureArguments(eventId, otherCustomerPlayerId);
        const auth = await client.query<{ auth_user_id: string }>(
          `select auth_user_id from app.admin_users where id = $1::uuid`,
          [getOwnerAdminId()],
        );
        await client.query(
          `select app.stop_owner_routine_telebirr_processing($1::uuid, $2::uuid)`,
          [auth.rows[0]!.auth_user_id, randomUUID()],
        );
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification', 'deposit_execution')`);
        const before = await snapshot(client);

        await rejected(client, CAPTURE, args);
        await persistentPolicyFixture(client, auth.rows[0]!.auth_user_id);
        await rejected(client, CAPTURE, captureArguments(eventId, 'UNKNOWN-PLAYER-ID'));
        await rejected(client, CAPTURE, captureArguments(eventId, revokedPlayerId));
        // Disposable database only: TeleBirr presentation must remain available
        // when CBE's separate verifier switch is later activated.
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key = 'cbe_birr_authoritative_verification'`);
        const presentationEventId = await fixtureInboundEvent(client, actor.identityId);
        const presentationHmac = semanticHmac();
        const present = `select * from app.prepare_telegram_live_telebirr_destination(
          $1::uuid, $2::text, $3::text)`;
        await rejected(client, present, [presentationEventId, revokedPlayerId, presentationHmac]);
        const presentation = await client.query<{
          payments_enabled: boolean;
          request_replayed: boolean;
          receiver_account_reference_ciphertext: string;
        }>(present, [presentationEventId, otherCustomerPlayerId, presentationHmac]);
        expect(presentation.rows).toMatchObject([
          {
            payments_enabled: true,
            request_replayed: false,
            receiver_account_reference_ciphertext: expect.stringMatching(
              /^receiver-v1[.]telebirr[.]/u,
            ),
          },
        ]);
        const presentationReplay = await client.query(present, [
          presentationEventId,
          otherCustomerPlayerId,
          presentationHmac,
        ]);
        expect(presentationReplay.rows).toEqual([
          { ...presentation.rows[0], request_replayed: true },
        ]);
        const presentationBinding = await client.query<{
          customer_id: string;
          player_owner_customer_id: string;
          routine_authorized: boolean;
          activation_epoch: string | null;
        }>(
          `select receipt.customer_id, player.customer_id as player_owner_customer_id,
                  receipt.routine_processing_authorization_id is not null
                    as routine_authorized, receipt.activation_epoch
             from app.telegram_telebirr_destination_receipts receipt
             join app.customer_platform_players player on player.id = receipt.player_account_id
            where receipt.origin_inbound_event_id = $1::uuid`,
          [presentationEventId],
        );
        expect(presentationBinding.rows).toMatchObject([
          {
            customer_id: actor.customerId,
            player_owner_customer_id: expect.any(String),
            routine_authorized: true,
            activation_epoch: null,
          },
        ]);
        expect(presentationBinding.rows[0]!.player_owner_customer_id).not.toBe(actor.customerId);
        await client.query(`update app.feature_switches set mode = 'disabled'
          where feature_key = 'deposit_execution'`);
        await rejected(client, CAPTURE, args);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key = 'deposit_execution'`);

        await client.query('set local role fetanagent_player_actions_runtime');
        const first = await client.query<CaptureRow>(CAPTURE, [...args]);
        expect(first.rows).toMatchObject([
          { provider_code: 'telebirr', proof_status: 'paid_pending', request_replayed: false },
        ]);
        const replay = await client.query<CaptureRow>(CAPTURE, [...args]);
        expect(replay.rows).toEqual([{ ...first.rows[0], request_replayed: true }]);
        await client.query('reset role');
        await client.query(`update app.feature_switches set mode = 'disabled'
          where feature_key = 'cbe_birr_authoritative_verification'`);

        const stored = await client.query<{
          intake_mode: string;
          submitting_customer_id: string;
          player_owner_customer_id: string;
          processed_at: Date;
        }>(
          `select proof.intake_mode, proof.submitting_customer_id,
                   player.customer_id as player_owner_customer_id, event.processed_at
              from ${TABLE} proof
              join app.customer_platform_players player on player.id = proof.player_account_id
              join app.inbound_events event on event.id = proof.origin_request_key
             where proof.id = $1::uuid`,
          [first.rows[0]!.proof_request_id],
        );
        expect(stored.rows).toEqual([
          {
            intake_mode: 'paid',
            submitting_customer_id: actor.customerId,
            player_owner_customer_id: expect.any(String),
            processed_at: first.rows[0]!.submitted_at,
          },
        ]);
        expect(stored.rows[0]!.player_owner_customer_id).not.toBe(actor.customerId);
        expect(await snapshot(client)).toBe(before);

        const trust = await fixtureRoutineLookupTrust(client, first.rows[0]!.proof_request_id);
        const issued = await client.query<{ candidate_id: string; challenge_id: string }>(
          `select candidate_id, challenge_id
             from app.issue_routine_telebirr_paid_lookup_assignment_material(
               $1::uuid, $2::uuid, $3::uuid)`,
          [first.rows[0]!.proof_request_id, trust.enrollmentId, trust.signerId],
        );
        expect(issued.rows).toEqual([
          {
            candidate_id: first.rows[0]!.proof_request_id,
            challenge_id: expect.any(String),
          },
        ]);
        expect(await snapshot(client)).toBe(before);

        await client.query(
          `select app.stop_owner_routine_telebirr_processing($1::uuid, $2::uuid)`,
          [auth.rows[0]!.auth_user_id, randomUUID()],
        );
        await rejected(
          client,
          CAPTURE,
          captureArguments(
            await fixtureInboundEvent(client, actor.identityId),
            otherCustomerPlayerId,
          ),
        );
        await client.query(`update app.feature_switches set mode = 'disabled'
          where feature_key in ('payment_verification', 'deposit_execution')`);
        await rejected(client, CAPTURE, args);
      });
    });

    it('sends no early reply but one honest notice after two minutes of unverified payment', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const noMoneyId = (
          await client.query<CaptureRow>(CAPTURE, [
            ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
          ])
        ).rows[0]!.proof_request_id;
        const paidEventId = await fixtureInboundEvent(client, actor.identityId);
        const submittedAt = (
          await client.query<{ processed_at: Date }>(
            `update app.inbound_events
              set processed_at = date_trunc('milliseconds', clock_timestamp()) - interval '40 seconds'
            where id = $1::uuid returning processed_at`,
            [paidEventId],
          )
        ).rows[0]!.processed_at;
        const cloneCandidateSql = `insert into ${TABLE} (
             submitting_customer_id, origin_identity_id, origin_channel,
             origin_request_key, semantic_input_hmac, platform_id,
             player_account_id, player_deposit_eligibility_decision_id,
             payment_provider_id, provider_code, candidate_reference_ciphertext,
             candidate_reference_fingerprint, candidate_reference_masked,
             reference_encryption_key_version, reference_profile_version,
             receiver_account_id, receiver_account_version, submitted_at, intake_mode
           ) select submitting_customer_id, origin_identity_id, origin_channel,
               $2::uuid, semantic_input_hmac, platform_id,
               player_account_id, player_deposit_eligibility_decision_id,
               payment_provider_id, provider_code, candidate_reference_ciphertext,
               candidate_reference_fingerprint, candidate_reference_masked,
               reference_encryption_key_version, reference_profile_version,
               receiver_account_id, receiver_account_version,
               $3::timestamptz, 'paid'
             from ${TABLE} where id = $1::uuid returning id`;
        const paidId = (
          await client.query<{ id: string }>(cloneCandidateSql, [
            noMoneyId,
            paidEventId,
            submittedAt,
          ])
        ).rows[0]!.id;
        await client.query(
          `update app.telegram_deposit_outcome_cutover
              set enabled_at = clock_timestamp() - interval '1 day',
                  waiting_enabled_at = clock_timestamp() - interval '1 day',
                  checking_enabled_at = clock_timestamp() - interval '1 day'
            where singleton = true`,
        );
        const tooEarly = await client.query<{ notification_outcome_code: string }>(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(tooEarly.rows).toEqual([]);
        const oldEventId = await fixtureInboundEvent(client, actor.identityId);
        const oldSubmittedAt = (
          await client.query<{ processed_at: Date }>(
            `update app.inbound_events
                set processed_at = date_trunc('milliseconds', clock_timestamp()) - interval '2 minutes 10 seconds'
              where id = $1::uuid returning processed_at`,
            [oldEventId],
          )
        ).rows[0]!.processed_at;
        const oldPaidId = (
          await client.query<{ id: string }>(cloneCandidateSql, [
            noMoneyId,
            oldEventId,
            oldSubmittedAt,
          ])
        ).rows[0]!.id;
        const afterTwoMinutes = await client.query<{ notification_outcome_code: string }>(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(afterTwoMinutes.rows).toMatchObject([{ notification_outcome_code: 'checking' }]);
        const deliveries = await client.query<{ notification_stage: string; outcome_code: string }>(
          `select notification_stage, outcome_code
             from app.telegram_deposit_outcome_deliveries where candidate_id = $1::uuid`,
          [oldPaidId],
        );
        expect(deliveries.rows).toEqual([
          { notification_stage: 'checking', outcome_code: 'checking' },
        ]);
        const stillEarly = await client.query<{ notification_stage: string }>(
          `select notification_stage from app.telegram_deposit_outcome_deliveries
            where candidate_id = $1::uuid`,
          [paidId],
        );
        expect(stillEarly.rows).toEqual([]);
      });
    });

    it('sends a final not-credited result after the paid lookup window closes', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const sourceId = (
          await client.query<CaptureRow>(CAPTURE, [
            ...captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
          ])
        ).rows[0]!.proof_request_id;
        const paidEventId = await fixtureInboundEvent(client, actor.identityId);
        const submittedAt = (
          await client.query<{ processed_at: Date }>(
            `update app.inbound_events
                set processed_at = date_trunc('milliseconds', clock_timestamp()) - interval '71 minutes'
              where id = $1::uuid returning processed_at`,
            [paidEventId],
          )
        ).rows[0]!.processed_at;
        const paidId = (
          await client.query<{ id: string }>(
            `insert into ${TABLE} (
               submitting_customer_id, origin_identity_id, origin_channel,
               origin_request_key, semantic_input_hmac, platform_id,
               player_account_id, player_deposit_eligibility_decision_id,
               payment_provider_id, provider_code, candidate_reference_ciphertext,
               candidate_reference_fingerprint, candidate_reference_masked,
               reference_encryption_key_version, reference_profile_version,
               receiver_account_id, receiver_account_version, submitted_at, intake_mode
             ) select submitting_customer_id, origin_identity_id, origin_channel,
                 $2::uuid, semantic_input_hmac, platform_id,
                 player_account_id, player_deposit_eligibility_decision_id,
                 payment_provider_id, provider_code, candidate_reference_ciphertext,
                 candidate_reference_fingerprint, candidate_reference_masked,
                 reference_encryption_key_version, reference_profile_version,
                 receiver_account_id, receiver_account_version,
                 $3::timestamptz, 'paid'
               from ${TABLE} where id = $1::uuid returning id`,
            [sourceId, paidEventId, submittedAt],
          )
        ).rows[0]!.id;
        await client.query(
          `update app.telegram_deposit_outcome_cutover
              set enabled_at = $1::timestamptz - interval '1 minute',
                  waiting_enabled_at = $1::timestamptz - interval '1 minute',
                  checking_enabled_at = $1::timestamptz - interval '1 minute'
            where singleton = true`,
          [submittedAt],
        );
        const claimed = await client.query<{ notification_outcome_code: string }>(
          'select * from app.claim_telegram_deposit_outcome_notification()',
        );
        expect(claimed.rows).toMatchObject([{ notification_outcome_code: 'not_verified' }]);
        const deliveries = await client.query<{
          notification_stage: string;
          outcome_code: string;
        }>(
          `select notification_stage, outcome_code
             from app.telegram_deposit_outcome_deliveries where candidate_id = $1::uuid`,
          [paidId],
        );
        expect(deliveries.rows).toEqual([
          { notification_stage: 'final', outcome_code: 'not_verified' },
        ]);
      });
    });

    it('resolves only signed post-cutover check reasons and holds uncertain checks by five minutes', async () => {
      const client = getClient();
      await rollback(client, async () => {
        await client.query(`update app.routine_telebirr_fast_result_cutover
          set enabled_at = clock_timestamp() - interval '1 day' where singleton`);
        await client.query(`update app.routine_telebirr_paid_check_audit_cutover
          set enabled_at = clock_timestamp() - interval '1 day' where singleton`);
        await client.query(`update app.telegram_deposit_outcome_cutover
          set enabled_at = clock_timestamp() - interval '1 day',
              waiting_enabled_at = clock_timestamp() - interval '1 day',
              checking_enabled_at = clock_timestamp() - interval '1 day'
          where singleton`);
        for (const [reason, expected] of [
          ['explicit_invalid_reference', 'invalid_reference'],
          ['provider_status_not_completed', 'invalid_reference'],
          ['currency_mismatch', 'invalid_reference'],
          ['amount_out_of_range', 'invalid_reference'],
          ['receiver_mismatch', 'wrong_receiver'],
          ['reference_mismatch', 'unrelated_receipt'],
        ] as const) {
          const candidateId = await fixtureFastPaidCandidate(client, getOwnerAdminId(), 30);
          await client.query(
            `insert into app.routine_telebirr_paid_check_audit
              (candidate_id, challenge_id, source, reason_code,
               classification_code, evidence_digest, checked_at)
             values ($1::uuid,$2::uuid,'check_review',$3::text,'review',$4::text,
                     clock_timestamp())`,
            [candidateId, randomUUID(), reason, `sha256:${digest()}`],
          );
          await client.query('select app.resolve_routine_telebirr_fast_results()');
          const result = await client.query<{ outcome_code: string; reason_code: string }>(
            `select outcome_code, reason_code from app.routine_telebirr_fast_results
              where candidate_id = $1::uuid`,
            [candidateId],
          );
          expect(result.rows).toEqual([{ outcome_code: expected, reason_code: reason }]);
          const delivery = await client.query<{ outcome_code: string }>(
            `select outcome_code from app.telegram_deposit_outcome_deliveries
              where candidate_id = $1::uuid and notification_stage = 'final'`,
            [candidateId],
          );
          expect(delivery.rows).toEqual([{ outcome_code: expected }]);
        }
        const transient = await fixtureFastPaidCandidate(client, getOwnerAdminId(), 6 * 60);
        await client.query(
          `insert into app.routine_telebirr_paid_check_audit
            (candidate_id, challenge_id, source, reason_code,
             classification_code, evidence_digest, checked_at)
           values ($1::uuid,$2::uuid,'check_review','network_unavailable',
                   'review',$3::text,clock_timestamp())`,
          [transient, randomUUID(), `sha256:${digest()}`],
        );
        const noPhone = await fixtureFastPaidCandidate(client, getOwnerAdminId(), 71 * 60);
        await client.query('select * from app.claim_telegram_deposit_outcome_notification()');
        const held = await client.query<{ candidate_id: string; reason_code: string }>(
          `select candidate_id, reason_code from app.routine_telebirr_fast_results
            where candidate_id in ($1::uuid,$2::uuid) order by candidate_id`,
          [transient, noPhone],
        );
        expect(held.rows).toEqual(
          expect.arrayContaining([
            { candidate_id: transient, reason_code: 'network_unavailable' },
            { candidate_id: noPhone, reason_code: 'no_phone_result' },
          ]),
        );
        const legacyFinal = await client.query<{ outcome_code: string }>(
          `select outcome_code from app.telegram_deposit_outcome_deliveries
            where candidate_id = $1::uuid and notification_stage = 'final'`,
          [noPhone],
        );
        expect(legacyFinal.rows).toEqual([{ outcome_code: 'held_review' }]);
        const alerts = await client.query<{ count: string }>(
          `select count(*)::text as count from app.routine_telebirr_fast_owner_alerts
            where alert_code = 'held_review'`,
        );
        expect(alerts.rows).toEqual([{ count: '2' }]);
      });
    });

    it('requires a second attested not-found challenge after a minute', async () => {
      const client = getClient();
      await rollback(client, async () => {
        await client.query(`update app.routine_telebirr_fast_result_cutover
          set enabled_at = clock_timestamp() - interval '1 day' where singleton`);
        const candidateId = await fixtureFastPaidCandidate(client, getOwnerAdminId(), 2 * 60);
        for (const secondsAgo of [70, 5]) {
          await client.query(
            `insert into app.routine_telebirr_paid_check_audit
              (candidate_id, challenge_id, source, reason_code,
               classification_code, evidence_digest, checked_at)
             values ($1::uuid,$2::uuid,'check_review','official_not_found',
                     'review',$3::text,clock_timestamp() - ($4::integer * interval '1 second'))`,
            [candidateId, randomUUID(), `sha256:${digest()}`, secondsAgo],
          );
          await client.query('select app.resolve_routine_telebirr_fast_results()');
          const result = await client.query<{ outcome_code: string }>(
            `select outcome_code from app.routine_telebirr_fast_results
              where candidate_id = $1::uuid`,
            [candidateId],
          );
          expect(result.rows).toEqual(
            secondsAgo === 70 ? [] : [{ outcome_code: 'invalid_reference' }],
          );
        }
      });
    });

    it('trips the unrelated-receipt circuit after three different customers', async () => {
      const client = getClient();
      await rollback(client, async () => {
        await client.query(`update app.routine_telebirr_fast_result_cutover
          set enabled_at = clock_timestamp() - interval '1 day' where singleton`);
        for (let index = 0; index < 4; index += 1) {
          const candidateId = await fixtureFastPaidCandidate(client, getOwnerAdminId(), 30);
          await client.query(
            `insert into app.routine_telebirr_paid_check_audit
              (candidate_id, challenge_id, source, reason_code,
               classification_code, evidence_digest, checked_at)
             values ($1::uuid,$2::uuid,'check_review','invalid_layout',
                     'review',$3::text,clock_timestamp())`,
            [candidateId, randomUUID(), `sha256:${digest()}`],
          );
          await client.query('select app.resolve_routine_telebirr_fast_results()');
          const result = await client.query<{ outcome_code: string }>(
            `select outcome_code from app.routine_telebirr_fast_results
              where candidate_id = $1::uuid`,
            [candidateId],
          );
          expect(result.rows).toEqual([
            {
              outcome_code: index < 2 ? 'unrelated_receipt' : 'held_review',
            },
          ]);
          if (index === 0) {
            for (let repeat = 0; repeat < 2; repeat += 1) {
              await client.query(
                `insert into app.routine_telebirr_paid_check_audit
                  (candidate_id, challenge_id, source, reason_code,
                   classification_code, evidence_digest, checked_at)
                 values ($1::uuid,$2::uuid,'check_review','invalid_layout',
                         'review',$3::text,clock_timestamp())`,
                [candidateId, randomUUID(), `sha256:${digest()}`],
              );
            }
          }
        }
        const alert = await client.query<{ alert_code: string }>(
          `select alert_code from app.routine_telebirr_fast_owner_alerts
            where alert_code = 'receipt_layout_changed'`,
        );
        expect(alert.rows).toEqual([{ alert_code: 'receipt_layout_changed' }]);
      });
    });

    it('runs the production API adapter with the exact durable Player-action grant', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const before = await snapshot(client);
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const eventId = await fixtureInboundEvent(client, actor.identityId);
        const action = {
          version: 1,
          kind: 'deposit_proof_command',
          updateId: '10',
          telegramUserId: '20',
          privateChatId: '20',
          preferredLocale: 'en',
          providerCode: 'telebirr',
          playerId,
          transactionReference: 'FTAN12345678',
        } as const;
        const database: TelegramRoutineTelebirrCandidateDatabase = {
          async query(query, values) {
            return client.query(query, [...values]);
          },
        };

        const exactPrivilege = await client.query<{ allowed: boolean }>(`
          select pg_catalog.has_function_privilege(
            'fetanagent_player_actions_runtime',
            'app.capture_telegram_routine_telebirr_untrusted_proof(
              uuid,text,text,text,text,text,smallint,smallint,text
            )', 'EXECUTE'
          ) as allowed
        `);
        expect(exactPrivilege.rows[0]!.allowed).toBe(true);
        await client.query('set local role fetanagent_player_actions_runtime');
        const first = await captureTelegramRoutineTelebirrCandidate(
          database,
          eventId,
          action,
          productionCandidateConfig(),
        );
        expect(first).toEqual({
          version: 1,
          outcome: 'telebirr_routine_candidate_recorded_no_money',
          providerCode: 'telebirr',
          providerName: 'TeleBirr',
          proofStatus: 'untrusted_received',
          verificationMode: 'not_started_no_money',
        });
        expect(
          await captureTelegramRoutineTelebirrCandidate(
            database,
            eventId,
            action,
            productionCandidateConfig(),
          ),
        ).toEqual(first);
        await client.query('reset role');

        const stored = await client.query<{
          readonly origin_request_key: string;
          readonly candidate_reference_ciphertext: string;
          readonly candidate_reference_fingerprint: string;
          readonly candidate_reference_masked: string;
          readonly processed_at: Date;
        }>(
          `
          select proof.origin_request_key, proof.candidate_reference_ciphertext,
                 proof.candidate_reference_fingerprint, proof.candidate_reference_masked,
                 event.processed_at
            from ${TABLE} proof
            join app.inbound_events event on event.id = proof.origin_request_key
           where proof.origin_request_key = $1::uuid
        `,
          [eventId],
        );
        expect(stored.rows).toHaveLength(1);
        expect(stored.rows[0]).toMatchObject({
          origin_request_key: eventId,
          candidate_reference_masked: '***5678',
        });
        expect(stored.rows[0]!.processed_at).toBeInstanceOf(Date);
        expect(stored.rows[0]!.candidate_reference_ciphertext).toMatch(/^v2\.telebirr\./u);
        expect(stored.rows[0]!.candidate_reference_fingerprint).toMatch(/^[0-9a-f]{64}$/u);
        expect(JSON.stringify(stored.rows[0])).not.toContain(action.transactionReference);
        expect(await snapshot(client)).toBe(before);
      });
      const privilege = await client.query<{ allowed: boolean }>(`
        select pg_catalog.has_function_privilege(
          'fetanagent_player_actions_runtime',
          'app.capture_telegram_routine_telebirr_untrusted_proof(
            uuid,text,text,text,text,text,smallint,smallint,text
          )', 'EXECUTE'
        ) as allowed
      `);
      expect(privilege.rows[0]!.allowed).toBe(true);
    });

    it('rejects an inactive identity, processed event, and any armed financial switch', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const processedEvent = await fixtureInboundEvent(client, actor.identityId);
        await client.query(
          `update app.inbound_events set processed_at = clock_timestamp() where id = $1::uuid`,
          [processedEvent],
        );
        await rejected(client, CAPTURE, captureArguments(processedEvent, playerId));

        await client.query(
          `update app.customer_identities set status = 'inactive' where id = $1::uuid`,
          [actor.identityId],
        );
        await rejected(
          client,
          CAPTURE,
          captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        );
        await client.query(
          `update app.customer_identities set status = 'active' where id = $1::uuid`,
          [actor.identityId],
        );

        await client.query(
          `update app.feature_switches set mode = 'dry_run'
            where feature_key = 'withdrawal_validation'`,
        );
        await rejected(
          client,
          CAPTURE,
          captureArguments(await fixtureInboundEvent(client, actor.identityId), playerId),
        );
        const count = await client.query<{ count: string }>(`select count(*) from ${TABLE}`);
        expect(count.rows[0]!.count).toBe('0');
      });
    });

    it('bounds new stored candidates per Telegram identity without claiming a reference', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        for (let index = 0; index < 5; index += 1) {
          const eventId = await fixtureInboundEvent(client, actor.identityId);
          const rows = await client.query<CaptureRow>(CAPTURE, [
            ...captureArguments(eventId, playerId),
          ]);
          expect(rows.rows).toHaveLength(1);
        }
        const rejectedEventId = await fixtureInboundEvent(client, actor.identityId);
        await rejected(client, CAPTURE, captureArguments(rejectedEventId, playerId));
        const count = await client.query<{ count: string }>(
          `select count(*) from ${TABLE} where origin_identity_id = $1::uuid`,
          [actor.identityId],
        );
        expect(count.rows[0]!.count).toBe('5');
      });
    });

    it('isolates historical no-money references from privately issued paid challenges', async () => {
      const client = getClient();
      await rollback(client, async () => {
        const actor = await fixtureTelegramActor(client, getOwnerAdminId());
        const playerId = await fixtureEligiblePlayer(client);
        await fixtureTelebirrReceiver(client);
        const eventId = await fixtureInboundEvent(client, actor.identityId);
        const captured = await client.query<CaptureRow>(CAPTURE, [
          ...captureArguments(eventId, playerId),
        ]);
        const noMoneyId = captured.rows[0]!.proof_request_id;
        const noMoneyTrust = await fixtureRoutineLookupTrust(client, noMoneyId);
        const noMoneyChallenge = await client.query<{ challenge_id: string }>(ISSUE, [
          noMoneyId,
          noMoneyTrust.enrollmentId,
          noMoneyTrust.signerId,
        ]);
        const storedNoMoney = await client.query<{
          intake_mode: string;
          issuance_mode: string;
        }>(
          `select candidate.intake_mode, challenge.issuance_mode
             from ${TABLE} candidate join ${LOOKUP_TABLE} challenge
               on challenge.candidate_id = candidate.id
            where challenge.challenge_id = $1::uuid`,
          [noMoneyChallenge.rows[0]!.challenge_id],
        );
        expect(storedNoMoney.rows).toEqual([
          { intake_mode: 'no_money', issuance_mode: 'no_money' },
        ]);

        await rejected(
          client,
          `insert into ${LOOKUP_TABLE} (
             challenge_id, candidate_id, receiver_account_id, receiver_account_version,
             candidate_reference_fingerprint, candidate_submitted_at,
             device_id, device_key_id, device_public_key_spki_sha256,
             challenge_digest, source_profile, issued_at, expires_at,
             device_enrollment_id, assignment_signer_id,
             receiver_profile_digest, expected_receiver_name_digest, issuance_mode
           ) select $2::uuid, candidate_id, receiver_account_id, receiver_account_version,
               candidate_reference_fingerprint, candidate_submitted_at,
               device_id, device_key_id, device_public_key_spki_sha256,
               $3::text, source_profile, issued_at, expires_at,
               device_enrollment_id, assignment_signer_id,
               receiver_profile_digest, expected_receiver_name_digest, 'paid'
             from ${LOOKUP_TABLE} where challenge_id = $1::uuid`,
          [noMoneyChallenge.rows[0]!.challenge_id, randomUUID(), `sha256:${digest()}`],
        );

        const auth = await client.query<{ auth_user_id: string }>(
          `select auth_user_id from app.admin_users where id = $1::uuid`,
          [getOwnerAdminId()],
        );
        await persistentPolicyFixture(client, auth.rows[0]!.auth_user_id);
        const paidEventId = await fixtureInboundEvent(client, actor.identityId);
        const paidSubmittedAt = await client.query<{ submitted_at: Date }>(
          `update app.inbound_events
              set processed_at = date_trunc('milliseconds', clock_timestamp())
            where id = $1::uuid returning processed_at as submitted_at`,
          [paidEventId],
        );
        const paidCandidate = await client.query<{ id: string }>(
          `insert into ${TABLE} (
             submitting_customer_id, origin_identity_id, origin_channel,
             origin_request_key, semantic_input_hmac, platform_id,
             player_account_id, player_deposit_eligibility_decision_id,
             payment_provider_id, provider_code, candidate_reference_ciphertext,
             candidate_reference_fingerprint, candidate_reference_masked,
             reference_encryption_key_version, reference_profile_version,
             receiver_account_id, receiver_account_version, submitted_at, intake_mode
           ) select submitting_customer_id, origin_identity_id, origin_channel,
               $2::uuid, semantic_input_hmac, platform_id,
               player_account_id, player_deposit_eligibility_decision_id,
               payment_provider_id, provider_code, candidate_reference_ciphertext,
               candidate_reference_fingerprint, candidate_reference_masked,
               reference_encryption_key_version, reference_profile_version,
               receiver_account_id, receiver_account_version,
               $3::timestamptz, 'paid'
             from ${TABLE} where id = $1::uuid returning id`,
          [noMoneyId, paidEventId, paidSubmittedAt.rows[0]!.submitted_at],
        );
        const paidId = paidCandidate.rows[0]!.id;
        const paidTrust = await fixtureRoutineLookupTrust(client, paidId);
        await rejected(client, ISSUE, [paidId, paidTrust.enrollmentId, paidTrust.signerId]);
        await rejected(
          client,
          'select * from app.issue_routine_telebirr_paid_lookup_challenge($1::uuid,$2::uuid,$3::uuid)',
          [paidId, paidTrust.enrollmentId, paidTrust.signerId],
        );
        const disabledPollRequestId = randomUUID();
        const disabledPoll = await client.query(ISSUE_PAID_POLL, [
          paidTrust.enrollmentId,
          disabledPollRequestId,
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          paidTrust.signerId,
        ]);
        expect(disabledPoll.rows).toEqual([]);
        const disabledEffects = await client.query<{
          claims: string;
          challenges: string;
        }>(
          `select
             (select count(*) from app.routine_telebirr_paid_poll_claims
               where request_id = $1::uuid)::text as claims,
             (select count(*) from ${LOOKUP_TABLE}
               where candidate_id = $2::uuid)::text as challenges`,
          [disabledPollRequestId, paidId],
        );
        expect(disabledEffects.rows).toEqual([{ claims: '0', challenges: '0' }]);

        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key = 'payment_verification'`);
        await rejected(client, ISSUE_PAID_POLL, [
          paidTrust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          paidTrust.signerId,
        ]);

        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key = 'deposit_execution'`);
        await rejected(
          client,
          'select * from app.issue_routine_telebirr_paid_lookup_challenge($1::uuid,$2::uuid,$3::uuid)',
          [noMoneyId, noMoneyTrust.enrollmentId, noMoneyTrust.signerId],
        );
        const paidPoll = [
          paidTrust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          paidTrust.signerId,
        ];
        const issued = await client.query<{
          challenge_id: string;
          candidate_id: string;
        }>(ISSUE_PAID_POLL, paidPoll);
        expect(issued.rows).toEqual([{ challenge_id: expect.any(String), candidate_id: paidId }]);
        await rejected(client, ISSUE_PAID_POLL, paidPoll);
        const emptyPoll = await client.query(ISSUE_PAID_POLL, [
          paidTrust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          paidTrust.signerId,
        ]);
        expect(emptyPoll.rows).toEqual([]);
        const spent = await client.query<{ count: string }>(
          'select count(*) from app.routine_telebirr_paid_poll_claims where enrollment_id = $1::uuid',
          [paidTrust.enrollmentId],
        );
        expect(spent.rows[0]!.count).toBe('2');
        const paid = await client.query<{
          challenge_id: string;
          candidate_id: string;
          issuance_mode: string;
        }>(
          `select challenge_id, candidate_id, issuance_mode
             from ${LOOKUP_TABLE} where challenge_id = $1::uuid`,
          [issued.rows[0]!.challenge_id],
        );
        expect(paid.rows).toEqual([
          { challenge_id: expect.any(String), candidate_id: paidId, issuance_mode: 'paid' },
        ]);
        await rejected(
          client,
          `insert into ${OBSERVATION_TABLE} (
             challenge_id, assignment_body_digest, observation_body_digest,
             observation_signature_digest, replay_identity
           ) values ($1::uuid, $2::text, $3::text, $4::text, $5::text)`,
          [
            paid.rows[0]!.challenge_id,
            `sha256:${digest()}`,
            `sha256:${digest()}`,
            `sha256:${digest()}`,
            `sha256:${digest()}`,
          ],
        );
        const laterEventId = await fixtureInboundEvent(client, actor.identityId);
        const laterSubmittedAt = await client.query<{ submitted_at: Date }>(
          `update app.inbound_events
              set processed_at = date_trunc('milliseconds', clock_timestamp())
            where id = $1::uuid returning processed_at as submitted_at`,
          [laterEventId],
        );
        await client.query(
          `insert into ${TABLE} (
             submitting_customer_id, origin_identity_id, origin_channel,
             origin_request_key, semantic_input_hmac, platform_id,
             player_account_id, player_deposit_eligibility_decision_id,
             payment_provider_id, provider_code, candidate_reference_ciphertext,
             candidate_reference_fingerprint, candidate_reference_masked,
             reference_encryption_key_version, reference_profile_version,
             receiver_account_id, receiver_account_version, submitted_at, intake_mode
           ) select submitting_customer_id, origin_identity_id, origin_channel,
               $2::uuid, semantic_input_hmac, platform_id,
               player_account_id, player_deposit_eligibility_decision_id,
               payment_provider_id, provider_code, candidate_reference_ciphertext,
               candidate_reference_fingerprint, candidate_reference_masked,
               reference_encryption_key_version, reference_profile_version,
               receiver_account_id, receiver_account_version,
               $3::timestamptz, 'paid'
             from ${TABLE} where id = $1::uuid`,
          [noMoneyId, laterEventId, laterSubmittedAt.rows[0]!.submitted_at],
        );
        await client.query(`update app.feature_switches set mode = 'disabled'
          where feature_key in ('payment_verification', 'deposit_execution')`);
        const noMoneyPoll = await client.query(ISSUE_NO_MONEY_POLL, [
          noMoneyTrust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          noMoneyTrust.signerId,
        ]);
        expect(noMoneyPoll.rows).toEqual([]);
        await client.query(`update app.feature_switches set mode = 'live'
          where feature_key in ('payment_verification', 'deposit_execution')`);
        await client.query(
          `select app.stop_owner_routine_telebirr_processing($1::uuid, $2::uuid)`,
          [auth.rows[0]!.auth_user_id, randomUUID()],
        );
        await rejected(
          client,
          'select * from app.issue_routine_telebirr_paid_lookup_challenge($1::uuid,$2::uuid,$3::uuid)',
          [paidId, paidTrust.enrollmentId, paidTrust.signerId],
        );
        await rejected(client, ISSUE_PAID_POLL, [
          paidTrust.enrollmentId,
          randomUUID(),
          `sha256:${digest()}`,
          new Date(Date.now() + 30_000),
          paidTrust.signerId,
        ]);
        const completedChallenge = await client.query<{
          challenge_digest: string;
          device_public_key_spki_sha256: string;
        }>(
          `select challenge_digest, device_public_key_spki_sha256
             from ${LOOKUP_TABLE} where challenge_id = $1::uuid`,
          [issued.rows[0]!.challenge_id],
        );
        const binding = completedChallenge.rows[0]!;
        const classify = async (challengeDigest: string, deviceKey: string) =>
          client.query<{ terminal: boolean }>(
            `select app.classify_routine_telebirr_paid_upload_terminal(
              $1::uuid,$2::text,$3::text) as terminal`,
            [issued.rows[0]!.challenge_id, challengeDigest, deviceKey],
          );
        expect(
          (await classify(binding.challenge_digest, binding.device_public_key_spki_sha256)).rows,
        ).toEqual([{ terminal: false }]);
        await client.query(
          `insert into app.routine_telebirr_fast_results
            (candidate_id, outcome_code, reason_code)
           values ($1::uuid, 'held_review', 'network_unavailable')`,
          [paidId],
        );
        expect(
          (await classify(binding.challenge_digest, binding.device_public_key_spki_sha256)).rows,
        ).toEqual([{ terminal: true }]);
        expect(
          (await classify(`sha256:${digest()}`, binding.device_public_key_spki_sha256)).rows,
        ).toEqual([{ terminal: false }]);
        expect((await classify(binding.challenge_digest, `sha256:${digest()}`)).rows).toEqual([
          { terminal: false },
        ]);
      });
    });

    it('does not grant the private paid issuer to application runtimes', async () => {
      const client = getClient();
      const access = await client.query<{
        runtime_can_issue: boolean;
        public_can_issue: boolean;
        broker_can_issue: boolean;
        paid_poll_public: boolean;
        paid_poll_no_money_runtime: boolean;
      }>(`select
          has_function_privilege('fetanagent_routine_telebirr_no_money_runtime',
            'app.issue_routine_telebirr_paid_lookup_challenge(uuid,uuid,uuid)',
            'EXECUTE') as runtime_can_issue,
          has_function_privilege('public',
            'app.issue_routine_telebirr_paid_lookup_challenge(uuid,uuid,uuid)',
            'EXECUTE') as public_can_issue,
          has_function_privilege('fetanagent_telebirr_assignment_broker_runtime',
            'app.issue_routine_telebirr_paid_lookup_assignment_material(uuid,uuid,uuid)',
            'EXECUTE') as broker_can_issue,
          has_function_privilege('public',
            'app.issue_routine_telebirr_paid_poll_assignment(uuid,uuid,text,timestamptz,uuid)',
            'EXECUTE') as paid_poll_public,
          has_function_privilege('fetanagent_routine_telebirr_no_money_runtime',
            'app.issue_routine_telebirr_paid_poll_assignment(uuid,uuid,text,timestamptz,uuid)',
            'EXECUTE') as paid_poll_no_money_runtime`);
      expect(access.rows).toEqual([
        {
          runtime_can_issue: false,
          public_can_issue: false,
          broker_can_issue: false,
          paid_poll_public: false,
          paid_poll_no_money_runtime: false,
        },
      ]);
    });
  });
}
