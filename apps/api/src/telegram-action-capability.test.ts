import {
  DEPOSIT_PROOF_REFERENCE_KEY_VERSION,
  DEPOSIT_PROOF_REFERENCE_PROFILE_VERSION,
} from '@fetanagent/deposit-reference-protection';
import { describe, expect, it } from 'vitest';

import {
  createTelegramActionSemanticHmac,
  decodePlayerRegistrationCapabilityCallback,
  decodeTelegramCapabilityId,
  derivePlayerRegistrationCapabilityPresentation,
  deriveTelegramPlayerRegistrationCapabilityId,
  encodeTelegramCapabilityId,
} from './telegram-action-capability.js';

const originInboundEventId = '64b27169-c249-4d2e-b312-d2ed9d6661ea';
const keys = {
  capabilityHmacSecret: 'a'.repeat(64),
  semanticHmacSecret: 'b'.repeat(64),
} as const;
describe('Telegram Player ID capability protection', () => {
  it('derives one canonical opaque capability ID per recorded inbound event', () => {
    const first = deriveTelegramPlayerRegistrationCapabilityId(
      originInboundEventId,
      keys.capabilityHmacSecret,
    );
    const retry = deriveTelegramPlayerRegistrationCapabilityId(
      originInboundEventId,
      keys.capabilityHmacSecret,
    );
    const different = deriveTelegramPlayerRegistrationCapabilityId(
      '58eeef22-21eb-4fe6-9f64-8637daed6874',
      keys.capabilityHmacSecret,
    );

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(retry).toBe(first);
    expect(different).not.toBe(first);
  });

  it('round-trips the compact canonical capability identifier', () => {
    const capabilityId = deriveTelegramPlayerRegistrationCapabilityId(
      originInboundEventId,
      keys.capabilityHmacSecret,
    );
    const compact = encodeTelegramCapabilityId(capabilityId);

    expect(compact).toHaveLength(22);
    expect(decodeTelegramCapabilityId(compact)).toBe(capabilityId);
    expect(decodeTelegramCapabilityId(`${compact}=`)).toBeUndefined();
    expect(decodeTelegramCapabilityId('not-a-compact-capability')).toBeUndefined();
  });

  it('derives a deterministic opaque callback and independently blinded values', () => {
    const first = derivePlayerRegistrationCapabilityPresentation({
      originInboundEventId,
      keys,
    });
    const retry = derivePlayerRegistrationCapabilityPresentation({
      originInboundEventId,
      keys,
    });
    const differentCapability = derivePlayerRegistrationCapabilityPresentation({
      originInboundEventId: '58eeef22-21eb-4fe6-9f64-8637daed6874',
      keys,
    });

    expect(retry).toEqual(first);
    expect(first.callbackData).toHaveLength(50);
    expect(first.tokenFingerprint).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(first.issueSemanticInputHmac).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(first.callbackData).not.toContain(keys.capabilityHmacSecret);
    expect(first.callbackData).not.toContain(keys.semanticHmacSecret);
    expect(differentCapability.callbackData).not.toBe(first.callbackData);
    expect(differentCapability.tokenFingerprint).not.toBe(first.tokenFingerprint);
  });

  it('converts a customer callback to only a capability UUID and blinded token fingerprint', () => {
    const presentation = derivePlayerRegistrationCapabilityPresentation({
      originInboundEventId,
      keys,
    });

    expect(
      decodePlayerRegistrationCapabilityCallback(
        presentation.callbackData,
        keys.capabilityHmacSecret,
      ),
    ).toEqual({
      capabilityId: presentation.capabilityId,
      tokenFingerprint: presentation.tokenFingerprint,
    });
    const tamperedCallback = `${presentation.callbackData.slice(0, -1)}${
      presentation.callbackData.endsWith('A') ? 'B' : 'A'
    }`;
    expect(
      decodePlayerRegistrationCapabilityCallback(tamperedCallback, keys.capabilityHmacSecret),
    ).not.toEqual({
      capabilityId: presentation.capabilityId,
      tokenFingerprint: presentation.tokenFingerprint,
    });
  });

  it('domain-separates start semantics from capability issuance', () => {
    const presentation = derivePlayerRegistrationCapabilityPresentation({
      originInboundEventId,
      keys,
    });
    const startSemanticHmac = createTelegramActionSemanticHmac({
      consumer: 'start_player_registration',
      originInboundEventId,
      capabilityId: presentation.capabilityId,
      tokenFingerprint: presentation.tokenFingerprint,
      semanticHmacSecret: keys.semanticHmacSecret,
    });

    expect(startSemanticHmac).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(startSemanticHmac).not.toBe(presentation.issueSemanticInputHmac);
  });

  it('binds a 1win candidate to its exact payment session and method', () => {
    const input = {
      consumer: 'capture_telegram_onewin_payment_candidate' as const,
      originInboundEventId,
      paymentSessionId: '58eeef22-21eb-4fe6-9f64-8637daed6874',
      providerCode: 'telebirr' as const,
      referenceFingerprint: 'c'.repeat(64),
      referenceMasked: '***1234',
      keyVersion: DEPOSIT_PROOF_REFERENCE_KEY_VERSION,
      profileVersion: DEPOSIT_PROOF_REFERENCE_PROFILE_VERSION,
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const first = createTelegramActionSemanticHmac(input);
    expect(first).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(first).toBe(createTelegramActionSemanticHmac(input));
    expect(first).not.toBe(
      createTelegramActionSemanticHmac({
        ...input,
        paymentSessionId: '6ced797e-7155-4537-b527-cfc969b721f0',
      }),
    );
    expect(first).not.toBe(
      createTelegramActionSemanticHmac({ ...input, providerCode: 'cbe_birr' }),
    );
    expect(() =>
      createTelegramActionSemanticHmac({ ...input, v2TokenFingerprint: 'd'.repeat(64) }),
    ).toThrow();
    expect(first).not.toBe(
      createTelegramActionSemanticHmac({
        ...input,
        providerCode: 'cbe_bank',
        v2TokenFingerprint: 'd'.repeat(64),
      }),
    );
  });

  it('binds the recorded origin, operation, platform, and HMAC-only Player ID normalization', () => {
    const first = createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId,
      playerId: '  28379330  ',
      semanticHmacSecret: keys.semanticHmacSecret,
    });
    const retry = createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId,
      playerId: '28379330',
      semanticHmacSecret: keys.semanticHmacSecret,
    });
    const expiry = createTelegramActionSemanticHmac({
      consumer: 'expire_player_registration_action',
      originInboundEventId,
      semanticHmacSecret: keys.semanticHmacSecret,
    });

    expect(first).toBe(retry);
    expect(expiry).not.toBe(first);
    expect(first).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/);
    expect(
      createTelegramActionSemanticHmac({
        consumer: 'submit_player_registration_input',
        originInboundEventId,
        playerId: 'player id',
        semanticHmacSecret: keys.semanticHmacSecret,
      }),
    ).not.toBe(first);

    const differentOrigin = createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId: '58eeef22-21eb-4fe6-9f64-8637daed6874',
      playerId: '28379330',
      semanticHmacSecret: keys.semanticHmacSecret,
    });
    const nonAsciiWhitespace = createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId,
      playerId: '\u00a028379330\u00a0',
      semanticHmacSecret: keys.semanticHmacSecret,
    });

    expect(differentOrigin).not.toBe(first);
    expect(nonAsciiWhitespace).not.toBe(first);
    expect(() =>
      createTelegramActionSemanticHmac({
        consumer: 'expire_player_registration_action',
        originInboundEventId: originInboundEventId.toUpperCase(),
        semanticHmacSecret: keys.semanticHmacSecret,
      }),
    ).toThrow('canonical lowercase UUID');
    expect(() =>
      createTelegramActionSemanticHmac({
        consumer: 'unknown_consumer',
        originInboundEventId,
        semanticHmacSecret: keys.semanticHmacSecret,
      } as unknown as Parameters<typeof createTelegramActionSemanticHmac>[0]),
    ).toThrow('semantic consumer is invalid');
  });

  it('domain-separates a TeleBirr destination lookup from Player-ID registration', () => {
    const destination = createTelegramActionSemanticHmac({
      consumer: 'prepare_telegram_telebirr_destination',
      originInboundEventId,
      playerId: ' PLAYER-DEMO-42 ',
      semanticHmacSecret: keys.semanticHmacSecret,
    });
    const retry = createTelegramActionSemanticHmac({
      consumer: 'prepare_telegram_telebirr_destination',
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      semanticHmacSecret: keys.semanticHmacSecret,
    });
    const registration = createTelegramActionSemanticHmac({
      consumer: 'submit_player_registration_input',
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      semanticHmacSecret: keys.semanticHmacSecret,
    });

    expect(destination).toBe(retry);
    expect(destination).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(destination).not.toBe(registration);
  });

  it('binds provisional 1win confirmation to the exact User ID and inbound event', () => {
    const base = {
      consumer: 'submit_telegram_onewin_user_id' as const,
      originInboundEventId,
      userId: '123456789',
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const first = createTelegramActionSemanticHmac(base);
    expect(first).toBe(createTelegramActionSemanticHmac(base));
    expect(first).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(first).not.toBe(createTelegramActionSemanticHmac({ ...base, userId: '123456788' }));
    expect(first).not.toBe(
      createTelegramActionSemanticHmac({
        ...base,
        originInboundEventId: '58eeef22-21eb-4fe6-9f64-8637daed6874',
      }),
    );
    expect(() => createTelegramActionSemanticHmac({ ...base, userId: '012345678' })).toThrow();
    expect(createTelegramActionSemanticHmac({ ...base, userId: '12345678' })).toMatch(
      /^hmac-sha256-v1:[0-9a-f]{64}$/u,
    );
    expect(createTelegramActionSemanticHmac({ ...base, userId: '123456789012345' })).toMatch(
      /^hmac-sha256-v1:[0-9a-f]{64}$/u,
    );
    expect(() =>
      createTelegramActionSemanticHmac({ ...base, userId: '1234567890123456' }),
    ).toThrow();
  });

  it('binds amount-free proof semantics to the provider, destination, and v2 protected reference', () => {
    const base = {
      consumer: 'capture_dry_run_deposit_proof' as const,
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      providerCode: 'telebirr' as const,
      referenceFingerprint: 'd'.repeat(64),
      referenceMasked: '***7890',
      keyVersion: DEPOSIT_PROOF_REFERENCE_KEY_VERSION,
      profileVersion: DEPOSIT_PROOF_REFERENCE_PROFILE_VERSION,
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const protectedSemanticHmac = createTelegramActionSemanticHmac(base);

    expect(protectedSemanticHmac).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(createTelegramActionSemanticHmac({ ...base, providerCode: 'cbe_birr' })).not.toBe(
      protectedSemanticHmac,
    );
    expect(createTelegramActionSemanticHmac({ ...base, playerId: 'PLAYER-DEMO-43' })).not.toBe(
      protectedSemanticHmac,
    );
    expect(
      createTelegramActionSemanticHmac({ ...base, referenceFingerprint: 'e'.repeat(64) }),
    ).not.toBe(protectedSemanticHmac);
    expect(() =>
      createTelegramActionSemanticHmac({
        ...base,
        keyVersion: 1,
      } as unknown as Parameters<typeof createTelegramActionSemanticHmac>[0]),
    ).toThrow('protected deposit-proof semantics');
    expect(() =>
      createTelegramActionSemanticHmac({
        ...base,
        profileVersion: 1,
      } as unknown as Parameters<typeof createTelegramActionSemanticHmac>[0]),
    ).toThrow('protected deposit-proof semantics');
  });

  it('domain-separates no-money TeleBirr shadow intake from the legacy dry-run proof lane', () => {
    const shared = {
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      providerCode: 'telebirr' as const,
      referenceFingerprint: 'd'.repeat(64),
      referenceMasked: '***7890',
      keyVersion: DEPOSIT_PROOF_REFERENCE_KEY_VERSION,
      profileVersion: DEPOSIT_PROOF_REFERENCE_PROFILE_VERSION,
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const shadow = createTelegramActionSemanticHmac({
      ...shared,
      consumer: 'capture_telegram_telebirr_shadow_proof',
    });
    const legacyDryRun = createTelegramActionSemanticHmac({
      ...shared,
      consumer: 'capture_dry_run_deposit_proof',
    });

    expect(shadow).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(shadow).not.toBe(legacyDryRun);
    expect(() =>
      createTelegramActionSemanticHmac({
        ...shared,
        consumer: 'capture_telegram_telebirr_shadow_proof',
        providerCode: 'cbe_birr',
      }),
    ).toThrow('protected deposit-proof semantics');
  });

  it('binds the dormant CBE Birr proof HMAC to one exact instruction ID', () => {
    const shared = {
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      providerCode: 'cbe_birr' as const,
      referenceFingerprint: 'd'.repeat(64),
      referenceMasked: '***7890',
      keyVersion: DEPOSIT_PROOF_REFERENCE_KEY_VERSION,
      profileVersion: DEPOSIT_PROOF_REFERENCE_PROFILE_VERSION,
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const first = createTelegramActionSemanticHmac({
      ...shared,
      consumer: 'capture_telegram_cbe_birr_bound_dry_run_proof',
      instructionId: '17830f40-ef8f-4fe4-ab6b-57187c93e81e',
    });
    expect(first).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(
      createTelegramActionSemanticHmac({
        ...shared,
        consumer: 'capture_telegram_cbe_birr_bound_dry_run_proof',
        instructionId: 'b82a68d6-b8f7-4ed3-9981-98631206c10e',
      }),
    ).not.toBe(first);
    expect(
      createTelegramActionSemanticHmac({
        ...shared,
        consumer: 'capture_dry_run_deposit_proof',
      }),
    ).not.toBe(first);
    expect(() =>
      createTelegramActionSemanticHmac({
        ...shared,
        consumer: 'capture_telegram_cbe_birr_bound_dry_run_proof',
        instructionId: 'not-an-instruction',
      }),
    ).toThrow('instruction ID');
  });

  it('separates CBE Birr dry-run instruction issuance from other Telegram actions', () => {
    const shared = {
      originInboundEventId,
      playerId: 'PLAYER-DEMO-42',
      semanticHmacSecret: keys.semanticHmacSecret,
    };
    const issued = createTelegramActionSemanticHmac({
      ...shared,
      consumer: 'issue_telegram_cbe_birr_dry_run_instruction',
    });
    expect(issued).toMatch(/^hmac-sha256-v1:[0-9a-f]{64}$/u);
    expect(issued).not.toBe(
      createTelegramActionSemanticHmac({
        ...shared,
        consumer: 'prepare_telegram_telebirr_destination',
      }),
    );
    expect(issued).not.toBe(
      createTelegramActionSemanticHmac({
        ...shared,
        playerId: 'DIFFERENT-PLAYER',
        consumer: 'issue_telegram_cbe_birr_dry_run_instruction',
      }),
    );
  });

  it('fails closed on malformed internal identifiers or secrets', () => {
    expect(() =>
      derivePlayerRegistrationCapabilityPresentation({
        originInboundEventId: originInboundEventId.toUpperCase(),
        keys,
      }),
    ).toThrow('canonical lowercase UUID');
    expect(() =>
      derivePlayerRegistrationCapabilityPresentation({
        originInboundEventId,
        keys: { ...keys, capabilityHmacSecret: 'not-a-secret' },
      }),
    ).toThrow('capability HMAC secret');
  });
});
