import { describe, expect, it } from 'vitest';

import {
  KEMERBET_ACCOUNT_INPUT_POLICY,
  ONEWIN_ACCOUNT_INPUT_POLICY,
  parseStandalonePlatformAccountId,
  type PlatformAccountInputPolicy,
} from './platform-account-input.js';

const SAMPLE_ACCOUNT_POLICY: PlatformAccountInputPolicy = Object.freeze({
  platformCode: 'sample_platform',
  accountLabel: 'user',
  minimumDigits: 6,
  maximumDigits: 12,
});

describe('platform account input', () => {
  it.each([
    ['123456', '123456'],
    [' 001234567890 ', '001234567890'],
    ['My User ID: `1234567`', '1234567'],
    ['Please add my deposit.\nUser ID: 123456789', '123456789'],
  ])('accepts a bounded numeric ID only with its selected platform policy: %s', (text, id) => {
    expect(parseStandalonePlatformAccountId(text, 'sample_platform', SAMPLE_ACCOUNT_POLICY)).toBe(
      id,
    );
    expect(
      parseStandalonePlatformAccountId(text, 'kemerbet', SAMPLE_ACCOUNT_POLICY),
    ).toBeUndefined();
  });

  it.each([
    '12345',
    '1234567890123',
    'User ID: 123456 paid',
    'Player ID: 123456',
    'User ID: 123456\nUser ID: 654321',
    'Receipt: https://example.invalid/123\nUser ID: 123456',
    '１２３４５６',
    '123456\u0000',
  ])('rejects invalid or payment-like input: %s', (text) => {
    expect(
      parseStandalonePlatformAccountId(text, 'sample_platform', SAMPLE_ACCOUNT_POLICY),
    ).toBeUndefined();
  });

  it('keeps KemerBet on exactly eight digits and its existing Player ID wording', () => {
    expect(
      parseStandalonePlatformAccountId('12345678', 'kemerbet', KEMERBET_ACCOUNT_INPUT_POLICY),
    ).toBe('12345678');
    expect(
      parseStandalonePlatformAccountId(
        'My Player ID: `12345678`',
        'kemerbet',
        KEMERBET_ACCOUNT_INPUT_POLICY,
      ),
    ).toBe('12345678');
    expect(
      parseStandalonePlatformAccountId('1234567', 'kemerbet', KEMERBET_ACCOUNT_INPUT_POLICY),
    ).toBeUndefined();
    expect(
      parseStandalonePlatformAccountId(
        'User ID: 12345678',
        'kemerbet',
        KEMERBET_ACCOUNT_INPUT_POLICY,
      ),
    ).toBeUndefined();
  });

  it('accepts one to fifteen nonzero-leading ASCII digits only under the selected 1win policy', () => {
    for (const id of ['1', '12345678', '123456789', '123456789012345']) {
      expect(parseStandalonePlatformAccountId(id, 'onewin', ONEWIN_ACCOUNT_INPUT_POLICY)).toBe(id);
      expect(
        parseStandalonePlatformAccountId(id, 'kemerbet', ONEWIN_ACCOUNT_INPUT_POLICY),
      ).toBeUndefined();
    }
    expect(
      parseStandalonePlatformAccountId('1234567890123456', 'onewin', ONEWIN_ACCOUNT_INPUT_POLICY),
    ).toBeUndefined();
    for (const id of ['0', '01234567', '１２３４５６７８'])
      expect(
        parseStandalonePlatformAccountId(id, 'onewin', ONEWIN_ACCOUNT_INPUT_POLICY),
      ).toBeUndefined();
  });

  it('fails closed for absent or invalid platform policy', () => {
    expect(
      parseStandalonePlatformAccountId('12345678', '', KEMERBET_ACCOUNT_INPUT_POLICY),
    ).toBeUndefined();
    expect(
      parseStandalonePlatformAccountId('123456', 'sample_platform', {
        ...SAMPLE_ACCOUNT_POLICY,
        maximumDigits: 65,
      }),
    ).toBeUndefined();
    expect(
      parseStandalonePlatformAccountId('123456', 'sample_platform', {
        ...SAMPLE_ACCOUNT_POLICY,
        minimumDigits: 13,
      }),
    ).toBeUndefined();
  });
});
