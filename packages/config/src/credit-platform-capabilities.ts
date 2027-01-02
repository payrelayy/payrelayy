/**
 * Code-owned customer catalog capability for credit platforms. A registry row alone does not
 * expose a route, and this declaration does not grant payment claims or execution authority.
 * Keep catalogReady false until the bot, account boundary, and credit adapter are implemented.
 */
export type ImplementedCreditPlatformCode = 'kemerbet' | 'onewin';

export interface ImplementedCreditPlatformCapability {
  readonly code: ImplementedCreditPlatformCode;
  readonly catalogReady: boolean;
}

export const IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES: Readonly<
  Record<ImplementedCreditPlatformCode, ImplementedCreditPlatformCapability>
> = Object.freeze({
  kemerbet: Object.freeze({ code: 'kemerbet', catalogReady: true }),
  onewin: Object.freeze({ code: 'onewin', catalogReady: true }),
});

export function isImplementedCreditPlatformCode(
  value: unknown,
): value is ImplementedCreditPlatformCode {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES, value)
  );
}

/** Catalog visibility only; the database still decides payment and execution admission. */
export function isCreditPlatformCatalogReady(
  value: unknown,
): value is ImplementedCreditPlatformCode {
  return (
    isImplementedCreditPlatformCode(value) &&
    IMPLEMENTED_CREDIT_PLATFORM_CAPABILITIES[value].catalogReady === true
  );
}
