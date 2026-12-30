import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';

import type { Client, QueryResultRow } from 'pg';
import { describe, expect, it } from 'vitest';

const ownerGroupRole = 'fetanagent_owner_control';
const bridgeGroupRole = 'fetanagent_companion_device_bridge';
const signerKeyIdPrefix = 'sql-lookup-signer';
const newTables = [
  'agent_platform_companion_http_request_replays',
  'agent_platform_companion_lookup_assignments',
  'agent_platform_companion_lookup_members',
  'agent_platform_companion_lookup_results',
] as const;
const ownerFunctions = [
  'app.get_owner_companion_connection_status(uuid)',
  'app.issue_agent_platform_companion_exact_five_lookup(uuid,uuid,text)',
  'app.get_agent_platform_companion_exact_five_lookup_status(uuid)',
] as const;
const bridgeFunctions = [
  'app.claim_agent_platform_companion_lookup_assignment(text,text,text,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,text)',
  'app.complete_agent_platform_companion_lookup_assignment(text,text,text,jsonb)',
  'app.release_agent_platform_companion_lookup_assignment(text)',
  'app.accept_agent_platform_companion_lookup_result(text,text,text,text,text,text,text,text,text,text,text,timestamp with time zone,timestamp with time zone,timestamp with time zone,jsonb,jsonb)',
] as const;

type SqlValue = boolean | Date | number | string | null | Record<string, unknown>;

type PairingIssueRow = {
  readonly expires_at: Date;
  readonly issued_at: Date;
  readonly pairing_id: string;
  readonly pairing_nonce_digest: string;
};

type PairingClaimRow = {
  readonly certificate_body: Record<string, unknown>;
  readonly claim_state: 'claimed';
};

type LookupIssueRow = {
  readonly assignment_id: string;
  readonly assignment_state: string;
  readonly completed_at: Date | null;
  readonly expires_at: Date;
  readonly found_count: number | null;
  readonly issued_at: Date;
  readonly not_found_count: number | null;
  readonly replayed: boolean;
  readonly review_required_count: number | null;
};

type LookupClaimRow = {
  readonly assignment_body: Record<string, unknown> | null;
  readonly claim_state: 'claimed' | 'completed' | 'in_progress' | 'none';
  readonly signed_assignment: Record<string, unknown> | null;
};

const sha = (value: string | Uint8Array): string =>
  `sha256:${createHash('sha256').update(value).digest('hex')}`;

function signature(byte: number): string {
  const bytes = Buffer.alloc(64, byte);
  try {
    return bytes.toString('base64url');
  } finally {
    bytes.fill(0);
  }
}

function canonicalNow(): Date {
  const value = new Date();
  value.setMilliseconds(Math.floor(value.getMilliseconds()));
  return value;
}

function timestamp(value: Date): string {
  return value.toISOString();
}

async function queryAsOwnerControl<T extends QueryResultRow>(
  client: Client,
  query: string,
  values: readonly SqlValue[] = [],
): Promise<readonly T[]> {
  const savepoint = `companion_lookup_owner_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  await client.query(`savepoint ${savepoint}`);
  try {
    await client.query(`set local role ${ownerGroupRole}`);
    const result = await client.query<T>(query, [...values]);
    await client.query('reset role');
    await client.query(`release savepoint ${savepoint}`);
    return result.rows;
  } catch (error) {
    await client.query(`rollback to savepoint ${savepoint}`);
    await client.query(`release savepoint ${savepoint}`);
    throw error;
  }
}

async function deactivateExistingAssociatedKemerBetCustomers(client: Client): Promise<void> {
  await client.query(`
    update app.customers customer
       set status = 'inactive'
     where customer.status = 'active'
       and exists (
         select 1
           from app.player_registration_request_associations association
           join app.customer_platform_players player
             on player.id = association.player_account_id
           join app.platforms platform on platform.id = player.platform_id
          where player.customer_id = customer.id
            and platform.code = 'kemerbet'
       )
  `);
}

async function createEligibleAssociatedPlayer(
  client: Client,
  ownerAuthUserId: string,
  ordinal: number,
): Promise<void> {
  const customer = await client.query<{ readonly id: string }>(
    'insert into app.customers default values returning id::text',
  );
  const registration = await client.query<{ readonly id: string }>(
    `insert into app.player_registration_requests (customer_id, platform_id, player_id)
     select $1::uuid, platform.id, $2::text
       from app.platforms platform
      where platform.code = 'kemerbet'
     returning id::text`,
    [customer.rows[0]!.id, `LOOKUP_SQL_${ordinal}_${randomUUID().slice(0, 8)}`],
  );
  const registrationId = registration.rows[0]!.id;
  await queryAsOwnerControl(
    client,
    `select * from app.review_owner_player_registration_request(
       $1::uuid, $2::uuid, 'exists', 'owner_platform_lookup'
     )`,
    [ownerAuthUserId, registrationId],
  );
  const association = await queryAsOwnerControl<{
    readonly associated_player_account_id: string;
  }>(
    client,
    `select associated_player_account_id::text
       from app.associate_owner_validated_player_registration_request(
         $1::uuid, $2::uuid, 'owner_verified_platform_ownership'
       )`,
    [ownerAuthUserId, registrationId],
  );
  expect(association).toHaveLength(1);
  await queryAsOwnerControl(
    client,
    `select * from app.decide_owner_player_deposit_eligibility(
       $1::uuid, $2::uuid, 'eligible', 'financial_eligibility_approved'
     )`,
    [ownerAuthUserId, association[0]!.associated_player_account_id],
  );
}

type ExactFivePlayers = {
  readonly ownerCustomerId: string;
  readonly playerIds: readonly string[];
};

async function createExactFivePlayers(
  client: Client,
  ownerAuthUserId: string,
): Promise<ExactFivePlayers> {
  const activeProfile = await client.query<{ readonly count: number }>(`
    select count(*)::integer
      from app.private_owner_kemerbet_agent_profile_revisions profile
      join app.platform_agent_accounts agent on agent.id = profile.platform_agent_account_id
      join app.platforms platform on platform.id = profile.platform_id
     where platform.code = 'kemerbet'
       and platform.status = 'active'
       and agent.status = 'active'
       and profile.retired_at is null
       and profile.profile_contract_version = 1
  `);
  if (activeProfile.rows[0]?.count === 0) {
    await queryAsOwnerControl(
      client,
      `select * from app.prepare_owner_kemerbet_agent_profile(
         $1::uuid, $2::uuid, 'initial_configuration'
       )`,
      [ownerAuthUserId, randomUUID()],
    );
  } else {
    expect(activeProfile.rows).toEqual([{ count: 1 }]);
  }
  await deactivateExistingAssociatedKemerBetCustomers(client);
  for (let ordinal = 1; ordinal <= 5; ordinal += 1) {
    await createEligibleAssociatedPlayer(client, ownerAuthUserId, ordinal);
  }
  const players = await client.query<{
    readonly customer_id: string;
    readonly player_id: string;
  }>(`
    select player.customer_id::text, eligible.player_id
      from app.agent_platform_companion_current_exact_five_players() eligible
      join app.customer_platform_players player on player.id = eligible.player_account_id
     order by eligible.player_account_id
  `);
  expect(players.rows).toHaveLength(5);
  return {
    ownerCustomerId: players.rows[0]!.customer_id,
    playerIds: players.rows.map((player) => player.player_id),
  };
}

export async function createPairedDevice(
  client: Client,
  ownerAdminId: string,
): Promise<{
  readonly certificateBody: Record<string, unknown>;
  readonly signerId: string;
  readonly signerKeyId: string;
}> {
  const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signerPublicKey = Buffer.from(signer.publicKey.export({ format: 'der', type: 'spki' }));
  const signerId = randomUUID();
  const signerKeyId = `${signerKeyIdPrefix}-${randomUUID().slice(0, 8)}`;
  const signerPublicKeySpki = signerPublicKey.toString('base64url');
  const signerPublicKeyDigest = sha(signerPublicKey);
  signerPublicKey.fill(0);
  await client.query(
    `insert into app.agent_platform_companion_server_signers (
       id, signer_key_id, public_key_spki, public_key_spki_sha256,
       signature_algorithm, signature_encoding, valid_from, valid_until
     ) values (
       $1::uuid, $2::text, $3::text, $4::text,
       'ecdsa-p256-sha256', 'ieee-p1363-base64url',
       clock_timestamp() - interval '5 minutes', clock_timestamp() + interval '730 days'
     )`,
    [signerId, signerKeyId, signerPublicKeySpki, signerPublicKeyDigest],
  );

  const issued = await client.query<PairingIssueRow>(
    `select * from app.issue_agent_platform_companion_pairing(
       $1::uuid, $2::uuid, $3::text, '0.1.10'
     )`,
    [ownerAdminId, randomUUID(), signerKeyId],
  );
  expect(issued.rows).toHaveLength(1);
  const device = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const devicePublicKey = Buffer.from(device.publicKey.export({ format: 'der', type: 'spki' }));
  const deviceId = `sql-device-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
  const deviceKeyId = `sql-device-key-${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const assessedAt = canonicalNow();
  const pairingBodyDigest = sha(`pairing-body:${randomUUID()}`);
  const claimed = await client.query<PairingClaimRow>(
    `select claim_state, certificate_body
       from app.claim_agent_platform_companion_pairing(
         $1::uuid, $2::text, $3::text, $4::text, $5::text, $6::text,
         $7::text, '0.1.10', $8::timestamptz, $9::timestamptz,
         $10::timestamptz, $11::text
       )`,
    [
      issued.rows[0]!.pairing_id,
      issued.rows[0]!.pairing_nonce_digest,
      pairingBodyDigest,
      deviceId,
      deviceKeyId,
      devicePublicKey.toString('base64url'),
      sha(devicePublicKey),
      issued.rows[0]!.issued_at,
      issued.rows[0]!.expires_at,
      assessedAt,
      signerKeyId,
    ],
  );
  devicePublicKey.fill(0);
  expect(claimed.rows).toHaveLength(1);
  expect(claimed.rows[0]!.claim_state).toBe('claimed');
  const certificateBody = claimed.rows[0]!.certificate_body;
  const certificateBodyDigest = sha(JSON.stringify(certificateBody));
  const certificateSignature = signature(0x31);
  const certificate = {
    contractVersion: 1,
    protocolMode: 'local_companion_no_transfer_v1',
    transcriptVersion: 'agent-platform-companion-certificate-transcript-v1',
    bodyDigestAlgorithm: 'sha256',
    bodyDigest: certificateBodyDigest,
    signatureAlgorithm: 'ecdsa-p256-sha256',
    signatureEncoding: 'ieee-p1363-base64url',
    signerKeyId,
    body: certificateBody,
    signature: certificateSignature,
  };
  const completed = await client.query<{ readonly completed: boolean }>(
    `select app.complete_agent_platform_companion_pairing(
       $1::text, $2::text, $3::text, $4::text, $5::jsonb
     ) as completed`,
    [pairingBodyDigest, certificateBodyDigest, signerKeyId, certificateSignature, certificate],
  );
  expect(completed.rows).toEqual([{ completed: true }]);
  return { certificateBody, signerId, signerKeyId };
}

function assignmentEnvelope(
  assignmentBody: Record<string, unknown>,
  signerKeyId: string,
): Record<string, unknown> {
  return {
    contractVersion: 1,
    protocolMode: 'local_companion_no_transfer_v1',
    transcriptVersion: 'agent-platform-companion-lookup-assignment-transcript-v1',
    bodyDigestAlgorithm: 'sha256',
    bodyDigest: sha(JSON.stringify(assignmentBody)),
    signatureAlgorithm: 'ecdsa-p256-sha256',
    signatureEncoding: 'ieee-p1363-base64url',
    signerKeyId,
    body: assignmentBody,
    signature: signature(0x41),
  };
}

function resultEnvelope(
  assignment: Record<string, unknown>,
  observedAt: Date,
  allFound = false,
): Record<string, unknown> {
  const assignmentBody = assignment.body as Record<string, unknown>;
  const items = Array.from({ length: 5 }, (_, playerIndex) => ({
    playerIndex,
    playerIdDigest: sha(`redacted-player-${playerIndex}-${randomUUID()}`),
    outcome: !allFound && playerIndex === 4 ? 'review_required' : 'found',
  }));
  const body = {
    contractVersion: 1,
    protocolMode: 'local_companion_no_transfer_v1',
    resultId: `lookup-result-${randomUUID().replaceAll('-', '')}`,
    assignmentId: assignmentBody.assignmentId,
    assignmentBodyDigest: assignment.bodyDigest,
    requestId: assignmentBody.requestId,
    certificateId: assignmentBody.certificateId,
    deviceId: assignmentBody.deviceId,
    deviceKeyId: assignmentBody.deviceKeyId,
    platformCode: 'kemerbet',
    assignmentKind: 'exact_five_player_lookup',
    lookupMode: 'find_only',
    currencyCode: 'ETB',
    items,
    foundCount: allFound ? 5 : 4,
    notFoundCount: 0,
    reviewRequiredCount: allFound ? 0 : 1,
    observedAt: timestamp(observedAt),
    accountMutationAllowed: false,
    balanceMutationAllowed: false,
    providerMutationAllowed: false,
    paymentAllowed: false,
    depositAllowed: false,
    withdrawAllowed: false,
    transferAllowed: false,
    settlementAllowed: false,
    finalActionAllowed: false,
    financialActionAllowed: false,
    moneyMovementAllowed: false,
    transferDisabled: true,
    identifiersRedacted: true,
    moneyMoved: false,
  };
  return {
    contractVersion: 1,
    protocolMode: 'local_companion_no_transfer_v1',
    transcriptVersion: 'agent-platform-companion-lookup-result-transcript-v1',
    bodyDigestAlgorithm: 'sha256',
    bodyDigest: sha(JSON.stringify(body)),
    signatureAlgorithm: 'ecdsa-p256-sha256',
    signatureEncoding: 'ieee-p1363-base64url',
    deviceKeyId: assignmentBody.deviceKeyId,
    body,
    signature: signature(0x51),
  };
}

export const claimSql = `
  select * from app.claim_agent_platform_companion_lookup_assignment(
    $1::text, $2::text, $3::text, $4::text, $5::text, $6::text,
    $7::timestamptz, $8::timestamptz, $9::timestamptz, $10::text
  )
`;

const acceptSql = `
  select * from app.accept_agent_platform_companion_lookup_result(
    $1::text, $2::text, $3::text, $4::text, $5::text, $6::text,
    $7::text, $8::text, $9::text, $10::text, $11::text,
    $12::timestamptz, $13::timestamptz, $14::timestamptz, $15::jsonb, $16::jsonb
  )
`;

export async function retireLegacyProfiles(client: Client): Promise<void> {
  await client.query(`
    update app.private_owner_kemerbet_agent_profile_revisions profile
       set retired_at = clock_timestamp()
      from app.platforms platform
     where platform.id = profile.platform_id
       and platform.code = 'kemerbet' and profile.retired_at is null
  `);
  await client.query(`
    update app.platform_agent_accounts agent set status = 'inactive'
      from app.platforms platform
     where platform.id = agent.platform_id
       and platform.code = 'kemerbet' and agent.status = 'active'
  `);
}

export function idlePollValues(paired: Awaited<ReturnType<typeof createPairedDevice>>): SqlValue[] {
  const assessedAt = canonicalNow();
  return [
    sha(`idle-replay:${randomUUID()}`),
    sha(`idle-body:${randomUUID()}`),
    `idle-request-${randomUUID().replaceAll('-', '')}`,
    String(paired.certificateBody.certificateId),
    String(paired.certificateBody.deviceId),
    String(paired.certificateBody.deviceKeyId),
    assessedAt,
    new Date(assessedAt.getTime() + 60_000),
    assessedAt,
    paired.signerKeyId,
  ];
}

async function installArmedDryRunPilot(client: Client, ownerAdminId: string): Promise<string> {
  const configurationDigest = sha(`pilot-configuration:${randomUUID()}`);
  const requestDigest = sha(`pilot-request:${randomUUID()}`);
  // This disposable fixture bypasses the normal arming trigger only while
  // constructing the exact already-armed state. The function under test runs
  // with normal triggers and privileges restored.
  await client.query("set local session_replication_role = 'replica'");
  let pilotId: string;
  try {
    const inserted = await client.query<{ readonly id: string }>(
      `insert into app.private_live_deposit_pilot_revisions (
         prepare_request_key, prepare_request_digest, configuration_digest,
         status, platform_id, platform_agent_account_id,
         platform_agent_label_snapshot, platform_agent_updated_at_snapshot,
         minimum_amount_minor, maximum_per_deposit_minor,
         maximum_per_player_minor, maximum_aggregate_minor,
         maximum_reservation_count, active_from, expires_at,
         created_by_admin_id, armed_by_admin_id, armed_at
       )
       select $1::uuid, $2::text, $3::text,
              'armed', platform.id, agent.id, agent.label, agent.updated_at,
              2500, 2500, 2500, 12500, 5,
              clock_timestamp() - interval '1 minute',
              clock_timestamp() + interval '12 hours',
              $4::uuid, $4::uuid, clock_timestamp()
         from app.platforms platform
         join app.platform_agent_accounts agent on agent.platform_id = platform.id
        where platform.code = 'kemerbet'
          and platform.status = 'active'
          and agent.status = 'active'
       returning id::text`,
      [randomUUID(), requestDigest, configurationDigest, ownerAdminId],
    );
    expect(inserted.rows).toHaveLength(1);
    pilotId = inserted.rows[0]!.id;
  } finally {
    await client.query("set local session_replication_role = 'origin'");
  }
  await client.query(
    `update app.feature_switches
        set mode = 'dry_run',
            settings = jsonb_build_object(
              'contract_version', 1,
              'pilot_revision_id', $1::uuid,
              'configuration_digest', $2::text
            )
      where feature_key = 'private_live_deposit_pilot'`,
    [pilotId, configurationDigest],
  );
  return pilotId;
}

export async function createAcceptedExactFiveCompanionEvidence(
  client: Client,
  ownerAdminId: string,
  ownerAuthUserId: string,
): Promise<ExactFivePlayers & { readonly assignmentId: string }> {
  const players = await createExactFivePlayers(client, ownerAuthUserId);
  const paired = await createPairedDevice(client, ownerAdminId);
  const issued = await queryAsOwnerControl<LookupIssueRow>(
    client,
    `select * from app.issue_agent_platform_companion_exact_five_lookup(
       $1::uuid, $2::uuid, $3::text
     )`,
    [ownerAuthUserId, randomUUID(), paired.signerKeyId],
  );
  expect(issued).toHaveLength(1);

  const certificateBody = paired.certificateBody;
  const pollAssessedAt = canonicalNow();
  const claimed = await client.query<LookupClaimRow>(claimSql, [
    sha(`pilot-evidence-poll-replay:${randomUUID()}`),
    sha(`pilot-evidence-poll-body:${randomUUID()}`),
    `pilot-evidence-poll-${randomUUID().replaceAll('-', '')}`,
    String(certificateBody.certificateId),
    String(certificateBody.deviceId),
    String(certificateBody.deviceKeyId),
    pollAssessedAt,
    new Date(pollAssessedAt.getTime() + 60_000),
    pollAssessedAt,
    paired.signerKeyId,
  ]);
  expect(claimed.rows).toHaveLength(1);
  expect(claimed.rows[0]!.claim_state).toBe('claimed');

  const assignment = assignmentEnvelope(claimed.rows[0]!.assignment_body!, paired.signerKeyId);
  const completed = await client.query<{ readonly completed: boolean }>(
    `select app.complete_agent_platform_companion_lookup_assignment(
       $1::text, $2::text, $3::text, $4::jsonb
     ) as completed`,
    [assignment.bodyDigest, paired.signerKeyId, assignment.signature, assignment],
  );
  expect(completed.rows).toEqual([{ completed: true }]);

  const resultAssessedAt = canonicalNow();
  const result = resultEnvelope(assignment, resultAssessedAt, true);
  const resultBody = result.body as Record<string, unknown>;
  const accepted = await client.query<{ readonly accepted: boolean; readonly replayed: boolean }>(
    acceptSql,
    [
      sha(`pilot-evidence-result-http-replay:${randomUUID()}`),
      sha(`pilot-evidence-result-http-body:${randomUUID()}`),
      `pilot-evidence-result-request-${randomUUID().replaceAll('-', '')}`,
      sha(`pilot-evidence-result-replay:${randomUUID()}`),
      String((assignment.body as Record<string, unknown>).assignmentId),
      String(assignment.bodyDigest),
      String(resultBody.resultId),
      String(result.bodyDigest),
      String(certificateBody.certificateId),
      String(certificateBody.deviceId),
      String(certificateBody.deviceKeyId),
      resultAssessedAt,
      new Date(resultAssessedAt.getTime() + 60_000),
      resultAssessedAt,
      assignment,
      result,
    ],
  );
  expect(accepted.rows).toEqual([{ accepted: true, replayed: false }]);
  return { ...players, assignmentId: issued[0]!.assignment_id };
}

export function registerCompanionExactFiveLookupSqlTests(
  getClient: () => Client,
  getOwnerAdminId: () => string,
): void {
  describe('signed exact-five companion lookup database boundary', () => {
    it('reports paired, never-seen, stale, and connected devices without exposing identities or issuing commands', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const owner = await client.query<{ auth_user_id: string }>(
          'select auth_user_id::text from app.admin_users where id = $1::uuid',
          [getOwnerAdminId()],
        );
        const status = () =>
          queryAsOwnerControl(
            client,
            'select * from app.get_owner_companion_connection_status($1::uuid)',
            [owner.rows[0]!.auth_user_id],
          );
        expect((await status())[0]).toMatchObject({
          paired_device_count: 0,
          valid_device_count: 0,
          connected_device_count: 0,
          last_seen_at: null,
        });
        const paired = await createPairedDevice(client, getOwnerAdminId());
        expect((await status())[0]).toMatchObject({
          paired_device_count: 1,
          valid_device_count: 1,
          connected_device_count: 0,
          last_seen_at: null,
        });
        for (const [secondsAgo, path] of [
          [120, '/v1/companion/device/lookup-assignments:poll'],
          [-120, '/v1/companion/device/lookup-assignments:poll'],
          [0, '/v1/companion/device/lookup-results:submit'],
        ] as const) {
          await client.query(
            `insert into app.agent_platform_companion_http_request_replays
            (replay_identity, http_request_body_digest, request_id, certificate_id, canonical_path, issued_at, expires_at, received_at)
            select $1, $2, $3, $4::uuid, $5, moment, moment + interval '1 minute', moment
            from (select date_trunc('milliseconds', clock_timestamp()) - $6::integer * interval '1 second' as moment) times`,
            [
              sha(randomUUID()),
              sha(randomUUID()),
              randomUUID(),
              paired.certificateBody.certificateId,
              path,
              secondsAgo,
            ],
          );
        }
        expect((await status())[0]).toMatchObject({
          paired_device_count: 1,
          valid_device_count: 1,
          connected_device_count: 0,
        });
        await retireLegacyProfiles(client);
        expect((await client.query(claimSql, idlePollValues(paired))).rows[0]).toMatchObject({
          claim_state: 'none',
        });
        const connected = (await status())[0]!;
        expect(connected).toMatchObject({
          paired_device_count: 1,
          valid_device_count: 1,
          connected_device_count: 1,
        });
        expect(Object.keys(connected).sort()).toEqual([
          'checked_at',
          'connected_device_count',
          'last_seen_at',
          'paired_device_count',
          'valid_device_count',
        ]);
        expect(
          (connected.checked_at as Date).getTime() - (connected.last_seen_at as Date).getTime(),
        ).toBeLessThan(60_000);
        const commands = await client.query(
          'select count(*)::integer as count from app.agent_platform_companion_lookup_assignments',
        );
        expect(commands.rows).toEqual([{ count: 0 }]);
        await expect(
          queryAsOwnerControl(
            client,
            'select * from app.get_owner_companion_connection_status($1::uuid)',
            [randomUUID()],
          ),
        ).rejects.toThrow('active Owner');
        await expect(
          queryAsOwnerControl(
            client,
            'select * from app.get_owner_companion_connection_status(null)',
          ),
        ).rejects.toThrow('active Owner');
      } finally {
        await client.query('rollback');
      }
    });

    it.each(['device', 'signer'] as const)(
      'never reports a revoked %s as connected despite a recent accepted poll',
      async (kind) => {
        const client = getClient();
        await client.query('begin');
        try {
          const paired = await createPairedDevice(client, getOwnerAdminId());
          await retireLegacyProfiles(client);
          await client.query(claimSql, idlePollValues(paired));
          if (kind === 'device') {
            await client.query(
              `insert into app.agent_platform_companion_device_revocations
            (certificate_id, revocation_request_key, revoked_by_admin_id, revoked_at, reason)
            values ($1::uuid, $2::uuid, $3::uuid, clock_timestamp(), 'owner_requested')`,
              [paired.certificateBody.certificateId, randomUUID(), getOwnerAdminId()],
            );
          } else {
            await client.query(
              `insert into app.agent_platform_companion_server_signer_revocations
            (server_signer_id, revoked_at, reason) values ($1::uuid, clock_timestamp(), 'operator_revocation')`,
              [paired.signerId],
            );
          }
          const owner = await client.query<{ auth_user_id: string }>(
            'select auth_user_id::text from app.admin_users where id = $1::uuid',
            [getOwnerAdminId()],
          );
          const result = await queryAsOwnerControl(
            client,
            'select * from app.get_owner_companion_connection_status($1::uuid)',
            [owner.rows[0]!.auth_user_id],
          );
          expect(result[0]).toMatchObject({
            paired_device_count: 1,
            valid_device_count: 0,
            connected_device_count: 0,
          });
          expect(result[0]!.last_seen_at).toBeInstanceOf(Date);
        } finally {
          await client.query('rollback');
        }
      },
    );

    it('accepts an idle paired device without a legacy profile but rejects replay, wrong identity, expiry, and revocation', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const paired = await createPairedDevice(client, getOwnerAdminId());
        await retireLegacyProfiles(client);
        const values = idlePollValues(paired);
        const accepted = await client.query<LookupClaimRow>(claimSql, values);
        expect(accepted.rows).toEqual([
          { claim_state: 'none', assignment_body: null, signed_assignment: null },
        ]);
        expect((await client.query(claimSql, values)).rows).toEqual([]);

        const wrongIdentity = idlePollValues(paired);
        wrongIdentity[4] = `wrong-device-${randomUUID()}`;
        expect((await client.query(claimSql, wrongIdentity)).rows).toEqual([]);
        const expired = idlePollValues(paired);
        expired[6] = new Date(Date.now() - 120_000);
        expired[7] = new Date(Date.now() - 60_000);
        expect((await client.query(claimSql, expired)).rows).toEqual([]);

        await client.query(
          `insert into app.agent_platform_companion_device_revocations (
             certificate_id, revocation_request_key, revoked_by_admin_id, revoked_at, reason
           ) values ($1::uuid, $2::uuid, $3::uuid, clock_timestamp(), 'owner_requested')`,
          [paired.certificateBody.certificateId, randomUUID(), getOwnerAdminId()],
        );
        expect((await client.query(claimSql, idlePollValues(paired))).rows).toEqual([]);
        const counts = await client.query(
          `select
             (select count(*)::integer from app.agent_platform_companion_http_request_replays
               where certificate_id = $1::uuid) as accepted_polls,
             (select count(*)::integer from app.agent_platform_companion_lookup_assignments
               where certificate_id = $1::uuid) as assignments,
             (select count(*)::integer from app.agent_platform_companion_lookup_results
               where certificate_id = $1::uuid) as results`,
          [paired.certificateBody.certificateId],
        );
        expect(counts.rows).toEqual([{ accepted_polls: 1, assignments: 0, results: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it.each([
      'cbe_birr_authoritative_verification',
      'deposit_execution',
      'payment_verification',
      'telebirr_authoritative_verification',
    ])('still rejects an idle poll when %s is not disabled', async (featureKey) => {
      const client = getClient();
      await client.query('begin');
      try {
        const paired = await createPairedDevice(client, getOwnerAdminId());
        await retireLegacyProfiles(client);
        await client.query(
          "update app.feature_switches set mode = 'dry_run' where feature_key = $1::text",
          [featureKey],
        );
        await expect(client.query(claimSql, idlePollValues(paired))).rejects.toThrow(
          'The companion idle poll requires every money switch to be disabled.',
        );
      } finally {
        await client.query('rollback');
      }
    });

    it('accepts only an empty authenticated check-in during one unreserved armed dry-run pilot', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const paired = await createPairedDevice(client, getOwnerAdminId());
        await installArmedDryRunPilot(client, getOwnerAdminId());
        await retireLegacyProfiles(client);
        const poll = idlePollValues(paired);
        expect((await client.query<LookupClaimRow>(claimSql, poll)).rows).toEqual([
          { claim_state: 'none', assignment_body: null, signed_assignment: null },
        ]);
        expect((await client.query(claimSql, poll)).rows).toEqual([]);
        const counts = await client.query(
          `select
             (select count(*)::integer from app.agent_platform_companion_http_request_replays
               where certificate_id = $1::uuid) as accepted_polls,
             (select count(*)::integer from app.agent_platform_companion_lookup_assignments
               where certificate_id = $1::uuid) as assignments,
             (select count(*)::integer from app.private_live_deposit_pilot_reservations)
               as reservations`,
          [paired.certificateBody.certificateId],
        );
        expect(counts.rows).toEqual([{ accepted_polls: 1, assignments: 0, reservations: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('rejects a dry-run switch without its exact armed pilot or with drifted binding', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const paired = await createPairedDevice(client, getOwnerAdminId());
        await client.query(
          "update app.feature_switches set mode = 'dry_run' where feature_key = 'private_live_deposit_pilot'",
        );
        await client.query('savepoint missing_pilot');
        await expect(client.query(claimSql, idlePollValues(paired))).rejects.toThrow(
          'The companion idle poll requires one unreserved armed dry-run pilot.',
        );
        await client.query('rollback to savepoint missing_pilot');
        await installArmedDryRunPilot(client, getOwnerAdminId());
        await client.query(
          "update app.feature_switches set settings = '{}'::jsonb where feature_key = 'private_live_deposit_pilot'",
        );
        await client.query('savepoint drifted_binding');
        await expect(client.query(claimSql, idlePollValues(paired))).rejects.toThrow(
          'The companion idle poll requires one unreserved armed dry-run pilot.',
        );
        await client.query('rollback to savepoint drifted_binding');
        const replays = await client.query(
          `select count(*)::integer as count from app.agent_platform_companion_http_request_replays
            where certificate_id = $1::uuid`,
          [paired.certificateBody.certificateId],
        );
        expect(replays.rows).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('never delivers a pre-existing Find-only assignment across the armed pilot boundary', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const owner = await client.query<{ readonly auth_user_id: string }>(
          'select auth_user_id::text from app.admin_users where id = $1::uuid',
          [getOwnerAdminId()],
        );
        await createExactFivePlayers(client, owner.rows[0]!.auth_user_id);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const issued = await queryAsOwnerControl<LookupIssueRow>(
          client,
          `select * from app.issue_agent_platform_companion_exact_five_lookup(
             $1::uuid, $2::uuid, $3::text
           )`,
          [owner.rows[0]!.auth_user_id, randomUUID(), paired.signerKeyId],
        );
        expect(issued).toHaveLength(1);
        await installArmedDryRunPilot(client, getOwnerAdminId());
        await client.query('savepoint pending_assignment');
        await expect(client.query(claimSql, idlePollValues(paired))).rejects.toThrow(
          'The companion idle poll cannot deliver an assignment during a dry-run pilot.',
        );
        await client.query('rollback to savepoint pending_assignment');
        const state = await client.query(
          `select state, first_claimed_at from app.agent_platform_companion_lookup_assignments
            where assignment_id = $1::uuid`,
          [issued[0]!.assignment_id],
        );
        expect(state.rows).toEqual([{ state: 'pending', first_claimed_at: null }]);
        const replays = await client.query(
          `select count(*)::integer as count from app.agent_platform_companion_http_request_replays
            where certificate_id = $1::uuid`,
          [paired.certificateBody.certificateId],
        );
        expect(replays.rows).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('retains the full legacy-profile boundary before claiming a non-empty assignment', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const owner = await client.query<{ readonly auth_user_id: string }>(
          'select auth_user_id::text from app.admin_users where id = $1::uuid',
          [getOwnerAdminId()],
        );
        const ownerAuthUserId = owner.rows[0]!.auth_user_id;
        await createExactFivePlayers(client, ownerAuthUserId);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const issued = await queryAsOwnerControl<LookupIssueRow>(
          client,
          `select * from app.issue_agent_platform_companion_exact_five_lookup(
             $1::uuid, $2::uuid, $3::text
           )`,
          [ownerAuthUserId, randomUUID(), paired.signerKeyId],
        );
        expect(issued).toHaveLength(1);
        await retireLegacyProfiles(client);
        await client.query('savepoint idle_profile_boundary');
        await expect(client.query(claimSql, idlePollValues(paired))).rejects.toThrow(
          'The KemerBet readiness claim requires one active configured agent profile.',
        );
        await client.query('rollback to savepoint idle_profile_boundary');
        const status = await client.query(
          `select state, first_claimed_at from app.agent_platform_companion_lookup_assignments
            where assignment_id = $1::uuid`,
          [issued[0]!.assignment_id],
        );
        expect(status.rows).toEqual([{ state: 'pending', first_claimed_at: null }]);
        const replay = await client.query(
          `select count(*)::integer as count from app.agent_platform_companion_http_request_replays
            where certificate_id = $1::uuid`,
          [paired.certificateBody.certificateId],
        );
        expect(replay.rows).toEqual([{ count: 0 }]);
      } finally {
        await client.query('rollback');
      }
    });

    it('seals raw lookup state and grants only the reviewed owner and bridge procedures', async () => {
      const client = getClient();
      const tables = await client.query(
        `select relation.relname,
                relation.relrowsecurity,
                relation.relforcerowsecurity,
                has_table_privilege(
                  $1::text, relation.oid,
                  'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'
                ) as bridge_base_access,
                has_table_privilege(
                  $2::text, relation.oid,
                  'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'
                ) as owner_base_access
           from pg_class relation
           join pg_namespace namespace on namespace.oid = relation.relnamespace
          where namespace.nspname = 'app' and relation.relname = any($3::text[])
          order by relation.relname`,
        [bridgeGroupRole, ownerGroupRole, [...newTables]],
      );
      expect(tables.rows).toEqual(
        [...newTables].sort().map((relname) => ({
          relname,
          relrowsecurity: true,
          relforcerowsecurity: true,
          bridge_base_access: false,
          owner_base_access: false,
        })),
      );

      const routines = await client.query<{
        readonly bridge_execute: boolean;
        readonly hardened: boolean;
        readonly owner_execute: boolean;
        readonly public_execute: boolean;
        readonly signature: string;
      }>(
        `select routine.oid::regprocedure::text as signature,
                routine.prosecdef
                  and routine.proowner = 'postgres'::regrole
                  and routine.proconfig = array['search_path=pg_catalog']::text[] as hardened,
                has_function_privilege($1::text, routine.oid, 'EXECUTE') as bridge_execute,
                has_function_privilege($2::text, routine.oid, 'EXECUTE') as owner_execute,
                exists (
                  select 1
                    from aclexplode(coalesce(routine.proacl, acldefault('f', routine.proowner))) acl
                   where acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
                ) as public_execute
           from pg_proc routine
          where routine.oid = any($3::regprocedure[])
          order by signature`,
        [bridgeGroupRole, ownerGroupRole, [...ownerFunctions, ...bridgeFunctions]],
      );
      expect(routines.rows).toHaveLength(7);
      for (const routine of routines.rows) {
        const ownerProcedure = ownerFunctions.includes(
          routine.signature as (typeof ownerFunctions)[number],
        );
        expect(routine).toMatchObject({
          hardened: true,
          public_execute: false,
          owner_execute: ownerProcedure,
          bridge_execute: !ownerProcedure,
        });
      }

      const forbiddenColumns = await client.query<{ readonly count: number }>(
        `select count(*)::integer
           from information_schema.columns
          where table_schema = 'app'
            and table_name = any($1::text[])
            and column_name = any(array[
              'amount', 'amount_minor', 'balance', 'credential', 'notes', 'password',
              'payment_reference', 'settlement_id', 'transfer_id'
            ]::text[])`,
        [[...newTables]],
      );
      expect(forbiddenColumns.rows).toEqual([{ count: 0 }]);
    });

    it('issues, signs, accepts, replays, and redacts one exact-five read-only lookup', async () => {
      const client = getClient();
      await client.query('begin');
      try {
        const owner = await client.query<{ readonly auth_user_id: string }>(
          `select auth_user_id::text
             from app.admin_users
            where id = $1::uuid and role = 'owner' and status = 'active'`,
          [getOwnerAdminId()],
        );
        const ownerAuthUserId = owner.rows[0]!.auth_user_id;
        await createExactFivePlayers(client, ownerAuthUserId);
        const paired = await createPairedDevice(client, getOwnerAdminId());
        const ownerRequestId = randomUUID();
        const issued = await queryAsOwnerControl<LookupIssueRow>(
          client,
          `select * from app.issue_agent_platform_companion_exact_five_lookup(
             $1::uuid, $2::uuid, $3::text
           )`,
          [ownerAuthUserId, ownerRequestId, paired.signerKeyId],
        );
        expect(issued).toHaveLength(1);
        expect(issued[0]).toMatchObject({
          assignment_state: 'pending',
          completed_at: null,
          found_count: null,
          not_found_count: null,
          review_required_count: null,
          replayed: false,
        });
        const replayedIssue = await queryAsOwnerControl<LookupIssueRow>(
          client,
          `select * from app.issue_agent_platform_companion_exact_five_lookup(
             $1::uuid, $2::uuid, $3::text
           )`,
          [ownerAuthUserId, ownerRequestId, paired.signerKeyId],
        );
        expect(replayedIssue[0]).toMatchObject({
          assignment_id: issued[0]!.assignment_id,
          replayed: true,
        });

        const certificateBody = paired.certificateBody;
        const pollAssessedAt = canonicalNow();
        const rejectedPollIssuedAt = new Date(pollAssessedAt.getTime() + 30_001);
        const rejectedPoll = await client.query<LookupClaimRow>(claimSql, [
          sha(`poll-replay-over-skew:${randomUUID()}`),
          sha(`poll-body-over-skew:${randomUUID()}`),
          `poll-request-over-skew-${randomUUID().replaceAll('-', '')}`,
          String(certificateBody.certificateId),
          String(certificateBody.deviceId),
          String(certificateBody.deviceKeyId),
          rejectedPollIssuedAt,
          new Date(rejectedPollIssuedAt.getTime() + 60_000),
          pollAssessedAt,
          paired.signerKeyId,
        ]);
        expect(rejectedPoll.rows).toHaveLength(0);

        const pollIssuedAt = new Date(pollAssessedAt.getTime() + 30_000);
        const pollExpiresAt = new Date(pollIssuedAt.getTime() + 60_000);
        const claimed = await client.query<LookupClaimRow>(claimSql, [
          sha(`poll-replay:${randomUUID()}`),
          sha(`poll-body:${randomUUID()}`),
          `poll-request-${randomUUID().replaceAll('-', '')}`,
          String(certificateBody.certificateId),
          String(certificateBody.deviceId),
          String(certificateBody.deviceKeyId),
          pollIssuedAt,
          pollExpiresAt,
          pollAssessedAt,
          paired.signerKeyId,
        ]);
        expect(claimed.rows).toHaveLength(1);
        expect(claimed.rows[0]!.claim_state).toBe('claimed');
        const assignmentBody = claimed.rows[0]!.assignment_body!;
        expect(assignmentBody).toMatchObject({
          assignmentId: issued[0]!.assignment_id,
          requestId: ownerRequestId,
          assignmentKind: 'exact_five_player_lookup',
          lookupMode: 'find_only',
          currencyCode: 'ETB',
          transferAllowed: false,
          financialActionAllowed: false,
          moneyMovementAllowed: false,
          transferDisabled: true,
          moneyMoved: false,
        });
        expect(assignmentBody.playerIds).toHaveLength(5);
        const assignment = assignmentEnvelope(assignmentBody, paired.signerKeyId);
        const completed = await client.query<{ readonly completed: boolean }>(
          `select app.complete_agent_platform_companion_lookup_assignment(
             $1::text, $2::text, $3::text, $4::jsonb
           ) as completed`,
          [assignment.bodyDigest, paired.signerKeyId, assignment.signature, assignment],
        );
        expect(completed.rows).toEqual([{ completed: true }]);

        const resultAssessedAt = canonicalNow();
        const result = resultEnvelope(assignment, new Date(resultAssessedAt.getTime() + 30_000));
        const resultBody = result.body as Record<string, unknown>;
        const resultIssuedAt = new Date(resultAssessedAt.getTime() + 30_000);
        const resultExpiresAt = new Date(resultIssuedAt.getTime() + 60_000);
        const baseResultValues = [
          sha(`result-http-replay:${randomUUID()}`),
          sha(`result-http-body:${randomUUID()}`),
          `result-request-${randomUUID().replaceAll('-', '')}`,
          sha(`result-replay:${randomUUID()}`),
          String(assignmentBody.assignmentId),
          String(assignment.bodyDigest),
          String(resultBody.resultId),
          String(result.bodyDigest),
          String(certificateBody.certificateId),
          String(certificateBody.deviceId),
          String(certificateBody.deviceKeyId),
          resultIssuedAt,
          resultExpiresAt,
          resultAssessedAt,
          assignment,
          result,
        ] as const;

        const rejectedResultRequestIssuedAt = new Date(resultAssessedAt.getTime() + 30_001);
        expect(
          (
            await client.query(acceptSql, [
              sha(`result-http-replay-over-skew:${randomUUID()}`),
              sha(`result-http-body-over-skew:${randomUUID()}`),
              `result-request-over-skew-${randomUUID().replaceAll('-', '')}`,
              sha(`result-replay-over-skew:${randomUUID()}`),
              ...baseResultValues.slice(4, 11),
              rejectedResultRequestIssuedAt,
              new Date(rejectedResultRequestIssuedAt.getTime() + 60_000),
              resultAssessedAt,
              assignment,
              result,
            ])
          ).rows,
        ).toHaveLength(0);

        const futureObservationResult = resultEnvelope(
          assignment,
          new Date(resultAssessedAt.getTime() + 30_001),
        );
        const futureObservationBody = futureObservationResult.body as Record<string, unknown>;
        expect(
          (
            await client.query(acceptSql, [
              sha(`result-http-replay-future-observation:${randomUUID()}`),
              sha(`result-http-body-future-observation:${randomUUID()}`),
              `result-request-future-observation-${randomUUID().replaceAll('-', '')}`,
              sha(`result-replay-future-observation:${randomUUID()}`),
              String(assignmentBody.assignmentId),
              String(assignment.bodyDigest),
              String(futureObservationBody.resultId),
              String(futureObservationResult.bodyDigest),
              String(certificateBody.certificateId),
              String(certificateBody.deviceId),
              String(certificateBody.deviceKeyId),
              resultIssuedAt,
              resultExpiresAt,
              resultAssessedAt,
              assignment,
              futureObservationResult,
            ])
          ).rows,
        ).toHaveLength(0);

        const replayCountBefore = await client.query<{ readonly count: number }>(
          `select count(*)::integer
             from app.agent_platform_companion_http_request_replays
            where canonical_path = '/v1/companion/device/lookup-results:submit'`,
        );
        const unsafeResult = {
          ...result,
          body: { ...(result.body as Record<string, unknown>), amount: 25 },
        };
        expect(
          (await client.query(acceptSql, [...baseResultValues.slice(0, 15), unsafeResult])).rows,
        ).toHaveLength(0);
        const replayCountAfter = await client.query<{ readonly count: number }>(
          `select count(*)::integer
             from app.agent_platform_companion_http_request_replays
            where canonical_path = '/v1/companion/device/lookup-results:submit'`,
        );
        expect(replayCountAfter.rows).toEqual(replayCountBefore.rows);

        const accepted = await client.query<{
          readonly accepted: boolean;
          readonly replayed: boolean;
        }>(acceptSql, [...baseResultValues]);
        expect(accepted.rows).toEqual([{ accepted: true, replayed: false }]);
        const replayAssessedAt = canonicalNow();
        const replayAccepted = await client.query<{
          readonly accepted: boolean;
          readonly replayed: boolean;
        }>(acceptSql, [
          sha(`result-http-replay:${randomUUID()}`),
          sha(`result-http-body:${randomUUID()}`),
          `result-request-${randomUUID().replaceAll('-', '')}`,
          baseResultValues[3],
          ...baseResultValues.slice(4, 11),
          new Date(replayAssessedAt.getTime() - 100),
          new Date(replayAssessedAt.getTime() + 60_000),
          replayAssessedAt,
          assignment,
          result,
        ]);
        expect(replayAccepted.rows).toEqual([{ accepted: true, replayed: true }]);

        const status = await queryAsOwnerControl<LookupIssueRow>(
          client,
          'select * from app.get_agent_platform_companion_exact_five_lookup_status($1::uuid)',
          [ownerAuthUserId],
        );
        expect(status[0]).toMatchObject({
          assignment_id: issued[0]!.assignment_id,
          assignment_state: 'review_required',
          found_count: 4,
          not_found_count: 0,
          review_required_count: 1,
        });
        const stored = await client.query<{ readonly signed_result: string }>(
          `select signed_result::text
             from app.agent_platform_companion_lookup_results
            where assignment_id = $1::uuid`,
          [issued[0]!.assignment_id],
        );
        expect(stored.rows).toHaveLength(1);
        for (const playerId of assignmentBody.playerIds as string[]) {
          expect(stored.rows[0]!.signed_result).not.toContain(playerId);
        }
        expect(stored.rows[0]!.signed_result).not.toMatch(
          /"amount"|"notes"|"transferAllowed": true/u,
        );
      } finally {
        await client.query('rollback');
      }
    });
  });
}
