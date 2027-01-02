import { BOT_PUBLIC_SUPPORT_CONTACT_URL } from '@fetanagent/config/bot';
import { describe, expect, it, vi } from 'vitest';

import {
  loadTelegramKemerbetAvailability,
  loadTelegramOnewinAvailability,
  loadTelegramPaymentMethods,
} from './telegram-payment-methods.js';

const endpoint = 'https://owner.fetanagent.com/v1/public/payment-methods';
const catalogEndpoint = 'https://owner.fetanagent.com/v1/public/deposit-catalog';
const on = { methods: { telebirr: true, cbe_birr: true } };
const catalog = {
  version: 1,
  platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: true }],
  methods: [
    { code: 'cbe_birr', displayName: 'CBE Birr', accepting: true, implemented: true },
    { code: 'telebirr', displayName: 'TeleBirr', accepting: true, implemented: true },
  ],
};

describe('Telegram payment-method availability', () => {
  it('reads the validated catalog and respects the CBE candidate switch', async () => {
    const fetchMethods = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(catalog))
      .mockResolvedValueOnce(Response.json(catalog));
    expect(
      await loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).toEqual({ telebirr: true, cbe_birr: true });
    expect(
      await loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, false, fetchMethods),
    ).toEqual({ telebirr: true, cbe_birr: false });
    expect(fetchMethods).toHaveBeenCalledWith(
      catalogEndpoint,
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
      }),
    );
    expect(fetchMethods).toHaveBeenCalledTimes(2);
  });

  it('shows CBE Bank only when the catalog accepts it and the bot route is enabled', async () => {
    const bankCatalog = {
      ...catalog,
      methods: [
        ...catalog.methods,
        { code: 'cbe_bank', displayName: 'CBE Bank', accepting: true, implemented: true },
      ],
    };
    const fetchMethods = vi.fn<typeof fetch>(async () => Response.json(bankCatalog));
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods, true),
    ).resolves.toEqual({ telebirr: true, cbe_birr: true, cbe_bank: true });
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods, false),
    ).resolves.toEqual({ telebirr: true, cbe_birr: true });
  });

  it('uses the current availability endpoint while the catalog is unavailable', async () => {
    const fetchMethods = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json(on));
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).resolves.toEqual({ telebirr: true, cbe_birr: true });
    expect(fetchMethods.mock.calls.map(([url]) => url)).toEqual([catalogEndpoint, endpoint]);
  });

  it('does not expose an unimplemented method or trust an inconsistent catalog', async () => {
    const future = {
      code: 'future_bank',
      displayName: 'Future Bank',
      accepting: false,
      implemented: false,
    };
    const fetchMethods = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        ...catalog,
        methods: [...catalog.methods, future],
      }),
    );
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).resolves.toEqual({ telebirr: true, cbe_birr: true });
    expect(fetchMethods).toHaveBeenCalledTimes(1);

    const malformed = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          ...catalog,
          methods: [...catalog.methods, { ...future, accepting: true }],
        }),
      )
      .mockResolvedValueOnce(Response.json({ methods: { telebirr: false, cbe_birr: false } }));
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, malformed),
    ).resolves.toEqual({ telebirr: false, cbe_birr: false });
  });

  it('rejects a catalog that advertises an unimplemented credit platform', async () => {
    const fetchMethods = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          ...catalog,
          platforms: [
            ...catalog.platforms,
            { code: 'future_platform', displayName: 'Future Platform', available: true },
          ],
        }),
      )
      .mockResolvedValueOnce(Response.json({ methods: { telebirr: false, cbe_birr: false } }));
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).resolves.toEqual({ telebirr: false, cbe_birr: false });
    expect(fetchMethods.mock.calls.map(([url]) => url)).toEqual([catalogEndpoint, endpoint]);
  });

  it('accepts either 1win catalog state without changing KemerBet method flags', async () => {
    for (const available of [false, true]) {
      const fetchMethods = vi.fn<typeof fetch>(async () =>
        Response.json({
          ...catalog,
          platforms: [...catalog.platforms, { code: 'onewin', displayName: '1win', available }],
        }),
      );
      await expect(
        loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
      ).resolves.toEqual({ telebirr: true, cbe_birr: true });
      expect(fetchMethods).toHaveBeenCalledTimes(1);
    }
  });

  it('shows 1win only when the exact approved catalog says its route is available', async () => {
    for (const available of [false, true]) {
      const fetchCatalog = vi.fn<typeof fetch>(async () =>
        Response.json({
          ...catalog,
          platforms: [...catalog.platforms, { code: 'onewin', displayName: '1win', available }],
        }),
      );
      await expect(
        loadTelegramOnewinAvailability(BOT_PUBLIC_SUPPORT_CONTACT_URL, fetchCatalog),
      ).resolves.toBe(available);
      expect(fetchCatalog).toHaveBeenCalledWith(
        catalogEndpoint,
        expect.objectContaining({ redirect: 'error', credentials: 'omit', cache: 'no-store' }),
      );
    }
    const fetchCatalog = vi.fn<typeof fetch>();
    await expect(loadTelegramOnewinAvailability(undefined, fetchCatalog)).resolves.toBe(false);
    await expect(
      loadTelegramOnewinAvailability('https://other.example/support', fetchCatalog),
    ).resolves.toBe(false);
    expect(fetchCatalog).not.toHaveBeenCalled();
  });

  it('keeps KemerBet Off even when individual methods are On', async () => {
    const offCatalog = {
      ...catalog,
      platforms: [{ code: 'kemerbet', displayName: 'KemerBet', available: false }],
    };
    const fetchCatalog = vi.fn<typeof fetch>(async () => Response.json(offCatalog));
    await expect(
      loadTelegramKemerbetAvailability(BOT_PUBLIC_SUPPORT_CONTACT_URL, fetchCatalog),
    ).resolves.toBe(false);
    await expect(
      loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchCatalog),
    ).resolves.toEqual({ telebirr: false, cbe_birr: false });
  });

  it('uses the legacy method status during a staged rollout of the KemerBet catalog', async () => {
    const fetchCatalog = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json(on));
    await expect(
      loadTelegramKemerbetAvailability(BOT_PUBLIC_SUPPORT_CONTACT_URL, fetchCatalog),
    ).resolves.toBe(true);
    expect(fetchCatalog.mock.calls.map(([url]) => url)).toEqual([catalogEndpoint, endpoint]);
    const methodsOff = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ methods: { telebirr: false, cbe_birr: false } }));
    await expect(
      loadTelegramKemerbetAvailability(BOT_PUBLIC_SUPPORT_CONTACT_URL, methodsOff),
    ).resolves.toBe(true);
  });

  it('keeps 1win hidden when the catalog is missing, malformed or unavailable', async () => {
    for (const response of [
      Response.json(catalog),
      Response.json({
        ...catalog,
        platforms: [{ code: 'onewin', displayName: '1win', available: true }],
      }),
      Response.json({ ...catalog, version: 2 }),
      Response.json({ error: 'unavailable' }, { status: 503 }),
    ]) {
      const fetchCatalog = vi.fn<typeof fetch>(async () => response);
      await expect(
        loadTelegramOnewinAvailability(BOT_PUBLIC_SUPPORT_CONTACT_URL, fetchCatalog),
      ).resolves.toBe(false);
    }
  });

  it('hides methods when the owner endpoint is unavailable or malformed', async () => {
    for (const response of [
      Response.json({ methods: { telebirr: true } }),
      Response.json({ methods: { telebirr: true, cbe_birr: true, extra: true } }),
      Response.json(on, { status: 503 }),
      new Response('not JSON', { headers: { 'content-type': 'text/plain' } }),
    ]) {
      const fetchMethods = vi.fn<typeof fetch>().mockResolvedValue(response);
      expect(
        await loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
      ).toEqual({ telebirr: false, cbe_birr: false });
    }
    const fetchMethods = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    expect(
      await loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).toEqual({ telebirr: false, cbe_birr: false });
  });

  it('does not call an unapproved address', async () => {
    const fetchMethods = vi.fn<typeof fetch>();
    expect(
      await loadTelegramPaymentMethods('https://other.example/support', true, fetchMethods),
    ).toEqual({ telebirr: false, cbe_birr: false });
    expect(fetchMethods).not.toHaveBeenCalled();
  });

  it('bounds a response even when the server omits content-length', async () => {
    const fetchMethods = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(' '.repeat(513), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      await loadTelegramPaymentMethods(BOT_PUBLIC_SUPPORT_CONTACT_URL, true, fetchMethods),
    ).toEqual({ telebirr: false, cbe_birr: false });
  });
});
