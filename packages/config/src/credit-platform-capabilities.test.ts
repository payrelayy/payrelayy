import { describe, expect, it } from 'vitest';

import {
  IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES,
  isCreditPlatformCatalogReady,
  isImplementedCreditPlatformCode,
} from './credit-platform-capabilities.js';

describe('implemented credit platform capabilities', () => {
  it('recognizes only the existing KemerBet credit route', () => {
    expect(isImplementedCreditPlatformCode('kemerbet')).toBe(true);
    expect(isCreditPlatformCatalogReady('kemerbet')).toBe(true);
    for (const code of ['onewin', 'future_platform', '__proto__', '', null]) {
      expect(isImplementedCreditPlatformCode(code)).toBe(false);
      expect(isCreditPlatformCatalogReady(code)).toBe(false);
    }
  });

  it('cannot be changed by mutating the exported manifest', () => {
    expect(Object.isFrozen(IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES)).toBe(true);
    expect(Object.isFrozen(IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES.kemerbet)).toBe(true);
  });
});
