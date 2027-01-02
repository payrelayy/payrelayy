import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BOT_PUBLIC_SUPPORT_CONTACT_URL, loadBotConfig, redactedBotConfigForLog } from './bot.js';

const temporaryDirectories: string[] = [];

describe('public bot support-contact configuration', () => {
  it.each([undefined, ''])('is optional without supplying a fake contact URL: %s', (value) => {
    const config = loadBotConfig({ NODE_ENV: 'test', BOT_SUPPORT_CONTACT_URL: value });
    expect(config.supportContactUrl).toBeUndefined();
    expect(redactedBotConfigForLog(config).supportContactConfigured).toBe(false);
  });

  it.each(['test', 'production'])('accepts only the public production URL in %s', (nodeEnv) => {
    const config = loadBotConfig({
      NODE_ENV: nodeEnv,
      BOT_SUPPORT_CONTACT_URL: BOT_PUBLIC_SUPPORT_CONTACT_URL,
    });
    expect(config.supportContactUrl).toBe(BOT_PUBLIC_SUPPORT_CONTACT_URL);
    expect(redactedBotConfigForLog(config).supportContactConfigured).toBe(true);
    expect(JSON.stringify(redactedBotConfigForLog(config))).not.toContain(
      BOT_PUBLIC_SUPPORT_CONTACT_URL,
    );
  });

  it.each([
    'http://owner.fetanagent.com/v1/public/support-contact',
    'https://owner.fetanagent.com.evil.example/v1/public/support-contact',
    'https://secret@owner.fetanagent.com/v1/public/support-contact',
    'https://owner.fetanagent.com:443/v1/public/support-contact',
    `${BOT_PUBLIC_SUPPORT_CONTACT_URL}/`,
    `${BOT_PUBLIC_SUPPORT_CONTACT_URL}?secret=private`,
    `${BOT_PUBLIC_SUPPORT_CONTACT_URL}#fragment`,
    ` ${BOT_PUBLIC_SUPPORT_CONTACT_URL}`,
    'http://127.0.0.1/',
  ])('rejects unapproved URLs without reflecting their values: %#', (value) => {
    expect(() => loadBotConfig({ NODE_ENV: 'test', BOT_SUPPORT_CONTACT_URL: value })).toThrow(
      'BOT_SUPPORT_CONTACT_URL must be the approved public support-contact URL.',
    );
  });
});

describe('Screenshot reference reader configuration', () => {
  const enabledBot = {
    NODE_ENV: 'test',
    TELEGRAM_BOT_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: '123456:test-token',
    BOT_TO_API_INGRESS_ENABLED: 'false',
    INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
    BOT_TO_API_ACTION_BASE_URL: 'http://api:3000/',
    BOT_TO_API_ACTION_HMAC_SECRET: 'c'.repeat(64),
    BOT_RECEIVER_SMS_CANDIDATE_ENABLED: 'true',
  };

  it('remains disabled unless explicitly configured and never logs its key', () => {
    expect(loadBotConfig(enabledBot).screenshotReferenceReader).toEqual({
      enabled: false,
      modelAccessKey: undefined,
      backupModelEnabled: false,
    });
    const config = loadBotConfig({
      ...enabledBot,
      BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true',
      BOT_SCREENSHOT_REFERENCE_MODEL_ACCESS_KEY: 'synthetic-model-key',
    });
    expect(config.screenshotReferenceReader).toEqual({
      enabled: true,
      modelAccessKey: 'synthetic-model-key',
      backupModelEnabled: false,
    });
    expect(redactedBotConfigForLog(config).screenshotReferenceReader).toEqual({
      enabled: true,
      keyConfigured: true,
      backupModelEnabled: false,
    });
    expect(JSON.stringify(redactedBotConfigForLog(config))).not.toContain('synthetic-model-key');
  });

  it('enables the scoped backup model only with the image reader', () => {
    expect(() =>
      loadBotConfig({ ...enabledBot, BOT_SCREENSHOT_REFERENCE_BACKUP_MODEL_ENABLED: 'true' }),
    ).toThrow('The screenshot backup model requires the screenshot reference reader.');
    const config = loadBotConfig({
      ...enabledBot,
      BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true',
      BOT_SCREENSHOT_REFERENCE_MODEL_ACCESS_KEY: 'synthetic-model-key',
      BOT_SCREENSHOT_REFERENCE_BACKUP_MODEL_ENABLED: 'true',
    });
    expect(config.screenshotReferenceReader.backupModelEnabled).toBe(true);
    expect(redactedBotConfigForLog(config).screenshotReferenceReader.backupModelEnabled).toBe(true);
  });

  it('requires a key and the signed receiver SMS candidate route', () => {
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true',
      }),
    ).toThrow('Screenshot reference reader requires its model access key.');
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        BOT_RECEIVER_SMS_CANDIDATE_ENABLED: 'false',
        BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true',
        BOT_SCREENSHOT_REFERENCE_MODEL_ACCESS_KEY: 'synthetic-model-key',
      }),
    ).toThrow('Screenshot reference reading requires the live receiver SMS candidate route.');
  });

  it('keeps SMS correction off until the image reader and route are enabled', () => {
    expect(loadBotConfig(enabledBot).screenshotReferenceSmsCorrectionEnabled).toBe(false);
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        BOT_SCREENSHOT_REFERENCE_SMS_CORRECTION_ENABLED: 'true',
      }),
    ).toThrow('Screenshot SMS correction requires the live image reader and SMS route.');
    const config = loadBotConfig({
      ...enabledBot,
      BOT_SCREENSHOT_REFERENCE_READER_ENABLED: 'true',
      BOT_SCREENSHOT_REFERENCE_MODEL_ACCESS_KEY: 'synthetic-model-key',
      BOT_SCREENSHOT_REFERENCE_SMS_CORRECTION_ENABLED: 'true',
    });
    expect(config.screenshotReferenceSmsCorrectionEnabled).toBe(true);
    expect(redactedBotConfigForLog(config).screenshotReferenceSmsCorrectionEnabled).toBe(true);
  });
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function writeSecretFile(name: string, value: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'fetanagent-bot-config-'));
  temporaryDirectories.push(directory);
  const path = join(directory, name);
  writeFileSync(path, `${value}\n`, { encoding: 'utf8', mode: 0o400 });
  return path;
}

describe('Telegram beta admission bot configuration', () => {
  it('defaults the beta mode to disabled without reading its URL or secret', () => {
    const environment = new Proxy(
      { NODE_ENV: 'test', TELEGRAM_BOT_ENABLED: 'false' },
      {
        get(target, property, receiver) {
          if (
            property === 'BOT_TO_BETA_ADMISSION_BASE_URL' ||
            property === 'BOT_TO_BETA_ADMISSION_HMAC_SECRET' ||
            property === 'BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE'
          ) {
            throw new Error(`disabled beta mode must not read ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    ) as NodeJS.ProcessEnv;

    expect(loadBotConfig(environment).telegramBetaAdmission).toEqual({
      enabled: false,
      baseUrl: undefined,
      transportHmacSecret: undefined,
    });
  });

  it('loads only the isolated beta transport and never reads historical ingress credentials', () => {
    const transportHmacSecret = 'b'.repeat(64);
    const environment = new Proxy(
      {
        NODE_ENV: 'test',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: '123456:test-token',
        TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
        BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
        BOT_TO_BETA_ADMISSION_HMAC_SECRET: transportHmacSecret,
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'false',
      },
      {
        get(target, property, receiver) {
          if (
            property === 'BOT_TO_API_INGRESS_BASE_URL' ||
            property === 'BOT_TO_API_INGRESS_HMAC_SECRET' ||
            property === 'BOT_TO_API_ACTION_BASE_URL' ||
            property === 'BOT_TO_API_ACTION_HMAC_SECRET'
          ) {
            throw new Error(`beta mode must not read ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    ) as NodeJS.ProcessEnv;

    const config = loadBotConfig(environment);
    expect(config.telegramBetaAdmission).toEqual({
      enabled: true,
      baseUrl: 'http://beta-admission:3001/',
      transportHmacSecret,
    });
    expect(config.apiIngress).toEqual({
      enabled: false,
      baseUrl: undefined,
      transportHmacSecret: undefined,
    });
    expect(config.telegramActionChannel).toEqual({
      enabled: false,
      baseUrl: undefined,
      transportHmacSecret: undefined,
    });

    const redacted = redactedBotConfigForLog(config);
    expect(redacted.telegramBetaAdmission).toEqual({
      enabled: true,
      secretsConfigured: true,
    });
    expect(JSON.stringify(redacted)).not.toContain(transportHmacSecret);
    expect(JSON.stringify(redacted)).not.toContain('123456:test-token');
  });

  it('requires polling and permits only the separate action channel alongside beta admission', () => {
    expect(() =>
      loadBotConfig({
        NODE_ENV: 'test',
        TELEGRAM_BOT_ENABLED: 'false',
        TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
      }),
    ).toThrow('requires TELEGRAM_BOT_ENABLED=true');

    const config = loadBotConfig({
      NODE_ENV: 'test',
      TELEGRAM_BOT_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
      BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
      BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'a'.repeat(64),
      INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
      BOT_TO_API_ACTION_BASE_URL: 'http://api:3000/',
      BOT_TO_API_ACTION_HMAC_SECRET: 'b'.repeat(64),
    });
    expect(config.apiIngress.enabled).toBe(false);
    expect(config.telegramBetaAdmission.enabled).toBe(true);
    expect(config.telegramActionChannel).toMatchObject({
      enabled: true,
      baseUrl: 'http://api:3000/',
    });
  });

  it('pins the production admission service to its private container origin', () => {
    const common = {
      NODE_ENV: 'production',
      TELEGRAM_BOT_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN: '123456:test-token',
      TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
      BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'b'.repeat(64),
    } as const;

    expect(() =>
      loadBotConfig({
        ...common,
        BOT_TO_BETA_ADMISSION_BASE_URL: 'https://beta-admission.example.test/',
      }),
    ).toThrow('private Docker beta-admission origin');
    expect(
      loadBotConfig({
        ...common,
        BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
      }).telegramBetaAdmission,
    ).toMatchObject({ enabled: true, baseUrl: 'http://beta-admission:3001/' });
  });

  it('loads token and beta HMAC from separate private files without retaining file paths', () => {
    const token = '123456:file-token';
    const transportHmacSecret = 'c'.repeat(64);
    const tokenFile = writeSecretFile('telegram-token', token);
    const hmacFile = writeSecretFile('beta-hmac', transportHmacSecret);
    const config = loadBotConfig({
      NODE_ENV: 'test',
      TELEGRAM_BOT_ENABLED: 'true',
      TELEGRAM_BOT_TOKEN_FILE: tokenFile,
      TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
      BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
      BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE: hmacFile,
    });

    expect(config.telegram).toEqual({ enabled: true, token });
    expect(config.telegramBetaAdmission).toMatchObject({
      enabled: true,
      transportHmacSecret,
    });
    expect(JSON.stringify(config)).not.toContain(tokenFile);
    expect(JSON.stringify(config)).not.toContain(hmacFile);
  });

  it('rejects direct-plus-file duplicates and unsafe production secret paths', () => {
    const tokenFile = writeSecretFile('telegram-token', '123456:file-token');
    const hmacFile = writeSecretFile('beta-hmac', 'c'.repeat(64));

    expect(() =>
      loadBotConfig({
        NODE_ENV: 'test',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: '123456:direct-token',
        TELEGRAM_BOT_TOKEN_FILE: tokenFile,
      }),
    ).toThrow('TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_TOKEN_FILE are mutually exclusive');

    expect(() =>
      loadBotConfig({
        NODE_ENV: 'test',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: '123456:direct-token',
        TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
        BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
        BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'b'.repeat(64),
        BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE: hmacFile,
      }),
    ).toThrow(
      'BOT_TO_BETA_ADMISSION_HMAC_SECRET and BOT_TO_BETA_ADMISSION_HMAC_SECRET_FILE are mutually exclusive',
    );

    expect(() =>
      loadBotConfig({
        NODE_ENV: 'production',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN_FILE: tokenFile,
      }),
    ).toThrow('TELEGRAM_BOT_TOKEN_FILE must use the approved private runtime secret path');
  });

  it('rejects empty, embedded-newline, and extra-newline secret files', () => {
    for (const value of ['', 'first\nsecond', '123456:test-token\n']) {
      const tokenFile = writeSecretFile('malformed-token', value);
      expect(() =>
        loadBotConfig({
          NODE_ENV: 'test',
          TELEGRAM_BOT_ENABLED: 'true',
          TELEGRAM_BOT_TOKEN_FILE: tokenFile,
        }),
      ).toThrow('TELEGRAM_BOT_TOKEN_FILE must contain exactly one non-empty secret value');
    }
  });
});

describe('Telegram admission and action transport composition', () => {
  it('starts the production action channel without beta admission or legacy API ingress secrets', () => {
    const environment = new Proxy(
      {
        NODE_ENV: 'production',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: '12345678:synthetic-test-token',
        TELEGRAM_BETA_ADMISSION_ENABLED: 'false',
        BOT_TO_API_INGRESS_ENABLED: 'false',
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
        INTERNAL_TELEGRAM_PLAYER_VALIDATION_INTAKE_ENABLED: 'true',
        BOT_TO_API_ACTION_BASE_URL: 'http://api:3000/',
        BOT_TO_API_ACTION_HMAC_SECRET: 'a'.repeat(64),
      },
      {
        get(target, property, receiver) {
          if (
            property === 'BOT_TO_API_INGRESS_BASE_URL' ||
            property === 'BOT_TO_API_INGRESS_HMAC_SECRET'
          ) {
            throw new Error(`disabled legacy ingress must not read ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    ) as NodeJS.ProcessEnv;

    const config = loadBotConfig(environment);
    expect(config.telegram.enabled).toBe(true);
    expect(config.telegramBetaAdmission.enabled).toBe(false);
    expect(config.apiIngress).toEqual({
      enabled: false,
      baseUrl: undefined,
      transportHmacSecret: undefined,
    });
    expect(config.telegramActionChannel.enabled).toBe(true);
    expect(config.playerValidationIntakeEnabled).toBe(true);
  });

  it.each([
    { betaAdmissionEnabled: false, actionChannelEnabled: false },
    { betaAdmissionEnabled: true, actionChannelEnabled: false },
    { betaAdmissionEnabled: false, actionChannelEnabled: true },
    { betaAdmissionEnabled: true, actionChannelEnabled: true },
  ])(
    'loads beta=$betaAdmissionEnabled and action=$actionChannelEnabled independently',
    ({ betaAdmissionEnabled, actionChannelEnabled }) => {
      const environment: NodeJS.ProcessEnv = {
        NODE_ENV: 'test',
        TELEGRAM_BOT_ENABLED: 'true',
        TELEGRAM_BOT_TOKEN: '123456:test-token',
        TELEGRAM_BETA_ADMISSION_ENABLED: String(betaAdmissionEnabled),
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: String(actionChannelEnabled),
      };

      if (betaAdmissionEnabled) {
        environment.BOT_TO_BETA_ADMISSION_BASE_URL = 'http://beta-admission:3001/';
        environment.BOT_TO_BETA_ADMISSION_HMAC_SECRET = 'b'.repeat(64);
      } else {
        environment.BOT_TO_API_INGRESS_BASE_URL = 'http://api:3000/';
        environment.BOT_TO_API_INGRESS_HMAC_SECRET = 'a'.repeat(64);
      }
      if (actionChannelEnabled) {
        environment.BOT_TO_API_ACTION_BASE_URL = 'http://api:3000/';
        environment.BOT_TO_API_ACTION_HMAC_SECRET = 'c'.repeat(64);
      }

      const config = loadBotConfig(environment);
      expect(config.telegramBetaAdmission.enabled).toBe(betaAdmissionEnabled);
      expect(config.telegramActionChannel.enabled).toBe(actionChannelEnabled);
      expect(config.apiIngress.enabled).toBe(!betaAdmissionEnabled);
    },
  );
});

describe('Player-ID Find intake cutover', () => {
  const enabledBot: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    TELEGRAM_BOT_ENABLED: 'true',
    TELEGRAM_BOT_TOKEN: '123456:test-token',
    TELEGRAM_BETA_ADMISSION_ENABLED: 'true',
    BOT_TO_BETA_ADMISSION_BASE_URL: 'http://beta-admission:3001/',
    BOT_TO_BETA_ADMISSION_HMAC_SECRET: 'b'.repeat(64),
    INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'true',
    BOT_TO_API_ACTION_BASE_URL: 'http://api:3000/',
    BOT_TO_API_ACTION_HMAC_SECRET: 'c'.repeat(64),
  };

  it('defaults off and reports only its non-secret state', () => {
    const config = loadBotConfig(enabledBot);
    expect(config.playerValidationIntakeEnabled).toBe(false);
    expect(redactedBotConfigForLog(config).playerValidationIntakeEnabled).toBe(false);
    expect(config.onewinCustomerFlowEnabled).toBe(false);
    expect(redactedBotConfigForLog(config).onewinCustomerFlowEnabled).toBe(false);
    expect(config.onewinDiscoveryEnabled).toBe(false);
    expect(redactedBotConfigForLog(config).onewinDiscoveryEnabled).toBe(false);
    expect(config.onewinOutcomeNotifierEnabled).toBe(false);
    expect(redactedBotConfigForLog(config).onewinOutcomeNotifierEnabled).toBe(false);
  });

  it('can deliver existing 1win outcomes while new customer flow is disabled', () => {
    const config = loadBotConfig({
      ...enabledBot,
      INTERNAL_TELEGRAM_ONEWIN_OUTCOME_NOTIFIER_ENABLED: 'true',
    });
    expect(config.onewinCustomerFlowEnabled).toBe(false);
    expect(config.onewinOutcomeNotifierEnabled).toBe(true);
    expect(redactedBotConfigForLog(config).onewinOutcomeNotifierEnabled).toBe(true);
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'false',
        INTERNAL_TELEGRAM_ONEWIN_OUTCOME_NOTIFIER_ENABLED: 'true',
      }),
    ).toThrow('1win outcome notifier requires the private Telegram action channel.');
  });

  it('requires the private action channel before enabling the 1win customer flow', () => {
    expect(
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED: 'true',
      }).onewinCustomerFlowEnabled,
    ).toBe(true);
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'false',
        INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED: 'true',
      }),
    ).toThrow('1win customer flow requires the private Telegram action channel.');
  });

  it('requires a separate explicit opt-in before exposing 1win discovery', () => {
    expect(
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED: 'true',
      }).onewinDiscoveryEnabled,
    ).toBe(false);
    const config = loadBotConfig({
      ...enabledBot,
      INTERNAL_TELEGRAM_ONEWIN_CUSTOMER_FLOW_ENABLED: 'true',
      INTERNAL_TELEGRAM_ONEWIN_DISCOVERY_ENABLED: 'true',
    });
    expect(config.onewinDiscoveryEnabled).toBe(true);
    expect(redactedBotConfigForLog(config).onewinDiscoveryEnabled).toBe(true);
  });

  it('requires the exact opt-in and an enabled private action channel', () => {
    const config = loadBotConfig({
      ...enabledBot,
      INTERNAL_TELEGRAM_PLAYER_VALIDATION_INTAKE_ENABLED: 'true',
    });
    expect(config.playerValidationIntakeEnabled).toBe(true);
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_PLAYER_VALIDATION_INTAKE_ENABLED: 'yes',
      }),
    ).toThrow();
    expect(() =>
      loadBotConfig({
        ...enabledBot,
        INTERNAL_TELEGRAM_ACTION_CHANNEL_ENABLED: 'false',
        INTERNAL_TELEGRAM_PLAYER_VALIDATION_INTAKE_ENABLED: 'true',
      }),
    ).toThrow('Player validation intake requires the private Telegram action channel.');
    expect(() =>
      loadBotConfig({
        NODE_ENV: 'test',
        INTERNAL_TELEGRAM_PLAYER_VALIDATION_INTAKE_ENABLED: 'true',
      }),
    ).toThrow('Player validation intake requires the private Telegram action channel.');
  });
});
