import { describe, expect, it } from 'vitest';

import {
  boundedPlayerPollRequestIdMatchesIssuedAt,
  encodeBoundedPlayerPollRequestId,
} from './bounded-player-poll-request-id.js';

const issuedAt = '2026-12-30T11:30:00.000Z';
const entropy = new Uint8Array(16);

describe('candidate bounded Player poll request ID', () => {
  it('binds 128 bits of entropy to the exact signed issuance instant', () => {
    const id = encodeBoundedPlayerPollRequestId(issuedAt, entropy);
    expect(id).toMatch(/^pv2_[0-9]{13}_[A-Za-z0-9_-]{22}$/u);
    expect(boundedPlayerPollRequestIdMatchesIssuedAt(id!, issuedAt)).toBe(true);
  });

  it('rejects an old request ID re-signed with a fresh issuedAt', () => {
    const id = encodeBoundedPlayerPollRequestId(issuedAt, entropy)!;
    expect(boundedPlayerPollRequestIdMatchesIssuedAt(id, '2026-12-30T11:31:00.000Z')).toBe(false);
  });

  it('rejects forged timestamps, noncanonical timestamps, and malformed entropy', () => {
    const id = encodeBoundedPlayerPollRequestId(issuedAt, entropy)!;
    expect(
      boundedPlayerPollRequestIdMatchesIssuedAt(`pv2_0000000000000_${id.slice(-22)}`, issuedAt),
    ).toBe(false);
    expect(boundedPlayerPollRequestIdMatchesIssuedAt(id, '2026-12-30T11:30:00Z')).toBe(false);
    expect(boundedPlayerPollRequestIdMatchesIssuedAt(`${id.slice(0, -1)}B`, issuedAt)).toBe(false);
    expect(encodeBoundedPlayerPollRequestId(issuedAt, new Uint8Array(15))).toBeUndefined();
  });
});
