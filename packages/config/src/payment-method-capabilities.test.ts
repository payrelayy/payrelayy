import { describe, expect, it } from 'vitest';

import {
  hasImplementedPaymentSource,
  implementedPaymentMethodCapability,
  isImplementedDepositRoute,
  validImplementedReceiverReference,
} from './payment-method-capabilities.js';

describe('implemented payment method capabilities', () => {
  it('declares the three implemented sources for KemerBet and 1win', () => {
    for (const method of ['telebirr', 'cbe_birr', 'cbe_bank']) {
      expect(isImplementedDepositRoute('kemerbet', method)).toBe(true);
      expect(isImplementedDepositRoute('onewin', method)).toBe(true);
    }
    expect(isImplementedDepositRoute('kemerbet', 'future_bank')).toBe(false);
    expect(isImplementedDepositRoute('onewin', 'future_bank')).toBe(false);
    expect(implementedPaymentMethodCapability('__proto__')).toBeNull();
  });

  it('requires the source adapter key and preserves the distinct CBE Bank label', () => {
    expect(hasImplementedPaymentSource('telebirr', 'telebirr', 'TeleBirr')).toBe(true);
    expect(hasImplementedPaymentSource('cbe_birr', 'cbe_birr', 'CBE Birr')).toBe(true);
    expect(hasImplementedPaymentSource('cbe_bank', 'cbe-bank-vat-receipt-v1', 'CBE Bank')).toBe(
      true,
    );
    expect(hasImplementedPaymentSource('cbe_bank', 'cbe-bank-vat-receipt-v1', 'CBE Birr')).toBe(
      false,
    );
    expect(hasImplementedPaymentSource('future_bank', 'future_bank', 'Future Bank')).toBe(false);
  });

  it('keeps each existing receiver reference format', () => {
    expect(validImplementedReceiverReference('telebirr', '0912345678')).toBe(true);
    expect(validImplementedReceiverReference('cbe_birr', '251912345678')).toBe(true);
    expect(validImplementedReceiverReference('cbe_bank', '1000123456789')).toBe(true);
    expect(validImplementedReceiverReference('cbe_birr', '0912345678')).toBe(false);
    expect(validImplementedReceiverReference('cbe_bank', '251912345678')).toBe(false);
    expect(validImplementedReceiverReference('future_bank', '1000123456789')).toBe(false);
  });
});
