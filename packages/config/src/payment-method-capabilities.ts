import { isCreditPlatformCatalogReady } from './credit-platform-capabilities.js';

/**
 * Code-owned capabilities for implemented payment edges. Registry rows and Owner switches
 * remain separate: neither one can activate an unimplemented source or credit route.
 * A new route belongs here only after its source, receiver binding, and settlement path exist.
 * Owner method and receiver controls are provider-wide; platform x method financial admission
 * remains a separate check at the deposit boundary.
 */
export type ImplementedPaymentMethodCode = 'telebirr' | 'cbe_birr' | 'cbe_bank';

export type PaymentSourceKind = 'receiver_sms' | 'provider_receipt_lookup';
export type ReceiverReferenceFormat = 'mobile_digits' | 'cbe_birr_phone' | 'cbe_bank_account';

export interface ImplementedPaymentMethodCapability {
  readonly code: ImplementedPaymentMethodCode;
  readonly adapterKey: string;
  readonly sourceKind: PaymentSourceKind;
  readonly receiverReferenceFormat: ReceiverReferenceFormat;
  readonly supportedPlatformCodes: readonly string[];
  /** The bank name distinguishes this method from the legacy CBE Birr wallet. */
  readonly exactCatalogDisplayName?: string;
}

const KEMERBET_AND_ONEWIN = Object.freeze(['kemerbet', 'onewin']);

export const IMPLEMENTED_PAYMENT_METHOD_CAPABILITIES: Readonly<
  Record<ImplementedPaymentMethodCode, ImplementedPaymentMethodCapability>
> = Object.freeze({
  telebirr: Object.freeze({
    code: 'telebirr',
    adapterKey: 'telebirr',
    sourceKind: 'receiver_sms',
    receiverReferenceFormat: 'mobile_digits',
    supportedPlatformCodes: KEMERBET_AND_ONEWIN,
  }),
  cbe_birr: Object.freeze({
    code: 'cbe_birr',
    adapterKey: 'cbe_birr',
    sourceKind: 'receiver_sms',
    receiverReferenceFormat: 'cbe_birr_phone',
    supportedPlatformCodes: KEMERBET_AND_ONEWIN,
  }),
  cbe_bank: Object.freeze({
    code: 'cbe_bank',
    adapterKey: 'cbe-bank-vat-receipt-v1',
    sourceKind: 'provider_receipt_lookup',
    receiverReferenceFormat: 'cbe_bank_account',
    supportedPlatformCodes: KEMERBET_AND_ONEWIN,
    exactCatalogDisplayName: 'CBE Bank',
  }),
});

export function isImplementedPaymentMethodCode(
  value: unknown,
): value is ImplementedPaymentMethodCode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(IMPLEMENTED_PAYMENT_METHOD_CAPABILITIES, value)
  );
}

export function implementedPaymentMethodCapability(
  code: unknown,
): ImplementedPaymentMethodCapability | null {
  return isImplementedPaymentMethodCode(code)
    ? IMPLEMENTED_PAYMENT_METHOD_CAPABILITIES[code]
    : null;
}

/** Explicit platform x source support; an active registry row cannot add a route. */
export function isImplementedDepositRoute(platformCode: unknown, methodCode: unknown): boolean {
  const capability = implementedPaymentMethodCapability(methodCode);
  return (
    isCreditPlatformCatalogReady(platformCode) &&
    capability !== null &&
    capability.supportedPlatformCodes.includes(platformCode)
  );
}

export function hasImplementedPaymentSource(
  methodCode: unknown,
  adapterKey: unknown,
  displayName: unknown,
): boolean {
  const capability = implementedPaymentMethodCapability(methodCode);
  return (
    capability !== null &&
    adapterKey === capability.adapterKey &&
    (capability.exactCatalogDisplayName === undefined ||
      displayName === capability.exactCatalogDisplayName)
  );
}

export function validImplementedReceiverReference(
  methodCode: unknown,
  reference: unknown,
): boolean {
  const capability = implementedPaymentMethodCapability(methodCode);
  if (capability === null || typeof reference !== 'string') return false;
  switch (capability.receiverReferenceFormat) {
    case 'mobile_digits':
      return /^[0-9]{9,24}$/u.test(reference);
    case 'cbe_birr_phone':
      return /^251[0-9]{9}$/u.test(reference);
    case 'cbe_bank_account':
      return /^1000[0-9]{9}$/u.test(reference);
  }
}
