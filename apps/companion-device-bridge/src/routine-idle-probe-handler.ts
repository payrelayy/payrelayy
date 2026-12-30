import {
  AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
  decodeSignedCompanionEnrollmentCertificate,
  decodeSignedCompanionHttpRequest,
  deriveCompanionHttpRequestReplayIdentity,
  verifySignedCompanionEnrollmentCertificate,
  verifySignedCompanionHttpRequest,
  type SignedCompanionEnrollmentCertificate,
  type SignedCompanionHttpRequest,
} from '@fetanagent/agent-platform-companion-contracts';
import {
  ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
  ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
  ROUTINE_DEPOSIT_IDLE_PROBE_PATH,
  ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
  canonicalRoutineDepositIdleProbeResponseSignatureBytes,
  decodeRoutineDepositIdleProbe,
  decodeSignedRoutineDepositIdleProbeResponse,
  digestRoutineDepositIdleProbe,
  digestRoutineDepositIdleProbeResponseBody,
  type RoutineDepositIdleProbe,
} from '@fetanagent/agent-platform-companion-execution-contracts';

import type {
  CompanionBridgeHttpRequest,
  CompanionBridgeHttpResponse,
  CompanionBridgeSigner,
} from './pairing-handler.js';

const headers = Object.freeze({
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'content-type': AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
});

export interface RoutineIdleProbeHandlerDependencies {
  readonly noMoneySigner: CompanionBridgeSigner;
  readonly executionSigner: CompanionBridgeSigner;
  readonly now: () => Date;
  probe(
    certificate: SignedCompanionEnrollmentCertificate,
    httpRequest: SignedCompanionHttpRequest,
    httpReplayIdentity: string,
    probe: RoutineDepositIdleProbe,
    assessedAt: string,
  ): Promise<'idle' | 'work_possible' | undefined>;
}

function result(statusCode: number, body: unknown): CompanionBridgeHttpResponse {
  return Object.freeze({
    statusCode,
    headers,
    body: Buffer.from(JSON.stringify(body), 'utf8'),
  });
}

function error(statusCode: 400 | 401 | 413 | 503): CompanionBridgeHttpResponse {
  return result(statusCode, {
    code: statusCode === 503 ? 'temporarily_unavailable' : 'invalid_request',
  });
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function exactKeys(value: Record<string, unknown>, names: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === names.length &&
    keys.every((key) => typeof key === 'string' && names.includes(key)) &&
    names.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    })
  );
}

function oneHeader(
  headers: readonly (readonly [string, string])[],
  name: string,
): string | undefined {
  const values = headers.filter(([key]) => key.toLowerCase() === name);
  return values.length === 1 ? values[0]?.[1] : undefined;
}

export function createRoutineIdleProbeHandler(
  dependencies: RoutineIdleProbeHandlerDependencies,
): (request: CompanionBridgeHttpRequest) => Promise<CompanionBridgeHttpResponse> {
  return async (request) => {
    try {
      if (request.body.byteLength > 128 * 1024) return error(413);
      if (
        request.method !== 'POST' ||
        request.path !== ROUTINE_DEPOSIT_IDLE_PROBE_PATH ||
        oneHeader(request.headers, 'content-type') !==
          AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE ||
        oneHeader(request.headers, 'accept') !== AGENT_PLATFORM_COMPANION_PAIRING_CONTENT_TYPE
      ) {
        return error(400);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.from(request.body).toString('utf8')) as unknown;
      } catch {
        return error(400);
      }
      if (!plainRecord(raw) || !exactKeys(raw, ['certificate', 'httpRequest', 'probe']))
        return error(400);
      const now = dependencies.now();
      if (!Number.isFinite(now.getTime())) return error(503);
      const assessedAt = new Date(Math.floor(now.getTime())).toISOString();
      const certificate = decodeSignedCompanionEnrollmentCertificate(raw.certificate);
      const httpRequest = decodeSignedCompanionHttpRequest(raw.httpRequest);
      const probe = decodeRoutineDepositIdleProbe(raw.probe, httpRequest?.body.issuedAt ?? '');
      const digest = digestRoutineDepositIdleProbe(probe, httpRequest?.body.issuedAt ?? '');
      if (
        !certificate ||
        !httpRequest ||
        !probe ||
        !digest ||
        certificate.signerKeyId !== dependencies.noMoneySigner.keyId ||
        httpRequest.body.method !== 'POST' ||
        httpRequest.body.canonicalPath !== ROUTINE_DEPOSIT_IDLE_PROBE_PATH ||
        httpRequest.body.contentDigest !== digest ||
        httpRequest.body.certificateId !== certificate.body.certificateId ||
        httpRequest.body.deviceId !== certificate.body.deviceId ||
        httpRequest.body.deviceKeyId !== certificate.body.deviceKeyId ||
        !verifySignedCompanionEnrollmentCertificate(
          certificate,
          dependencies.noMoneySigner.publicKeySpkiDer,
        ) ||
        !verifySignedCompanionHttpRequest(
          httpRequest,
          certificate,
          dependencies.noMoneySigner.publicKeySpkiDer,
          assessedAt,
        )
      ) {
        return error(401);
      }
      const replayIdentity = deriveCompanionHttpRequestReplayIdentity(httpRequest);
      if (!replayIdentity) return error(401);
      const state = await dependencies.probe(
        certificate,
        httpRequest,
        replayIdentity,
        probe,
        assessedAt,
      );
      if (state !== 'idle' && state !== 'work_possible') return error(503);
      const body = {
        contractVersion: 2,
        protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
        capability: ROUTINE_DEPOSIT_IDLE_PROBE_CAPABILITY,
        requestId: probe.requestId,
        requestContentDigest: digest,
        serverIssuedAt: assessedAt,
        result: state,
      } as const;
      const bodyDigest = digestRoutineDepositIdleProbeResponseBody(body);
      const transcript = canonicalRoutineDepositIdleProbeResponseSignatureBytes(body);
      if (!bodyDigest || !transcript) return error(503);
      const signed = decodeSignedRoutineDepositIdleProbeResponse({
        contractVersion: 2,
        protocolMode: ROUTINE_DEPOSIT_IDLE_PROBE_MODE,
        transcriptVersion: ROUTINE_DEPOSIT_IDLE_PROBE_RESPONSE_TRANSCRIPT,
        bodyDigest,
        signatureAlgorithm: 'ecdsa-p256-sha256',
        signatureEncoding: 'ieee-p1363-base64url',
        signerKeyId: dependencies.executionSigner.keyId,
        body,
        signature: await dependencies.executionSigner.signP1363(transcript),
      });
      return signed ? result(200, { response: signed }) : error(503);
    } catch {
      return error(503);
    }
  };
}

export function createDormantRoutineIdleProbeHandler(): (
  request: CompanionBridgeHttpRequest,
) => Promise<CompanionBridgeHttpResponse> {
  return async () => error(503);
}
