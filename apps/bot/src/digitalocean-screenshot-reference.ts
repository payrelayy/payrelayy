/** Extracts a candidate reference only. The payment source remains authoritative. */
export const DIGITALOCEAN_SCREENSHOT_MODEL = 'glm-5.3-flash';
export const DIGITALOCEAN_BACKUP_SCREENSHOT_MODEL = 'nemotron-3.5-super-vl';
const DIGITALOCEAN_INFERENCE_URL = 'https://inference.do-ai.run/v1/chat/completions';
const MAX_RESPONSE_BYTES = 16 * 1024;
const REFERENCE = /^(?:(?=.*[0-9])[A-Z0-9]{10,11}|FT[A-Z0-9]{10})$/u;

export type ScreenshotReferenceResult =
  | {
      readonly kind: 'candidate';
      readonly reference: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
    }
  | {
      readonly kind: 'unreadable';
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
    }
  | { readonly kind: 'unavailable' };

interface Dependencies {
  readonly modelAccessKey: string;
  readonly model?:
    typeof DIGITALOCEAN_SCREENSHOT_MODEL | typeof DIGITALOCEAN_BACKUP_SCREENSHOT_MODEL;
  readonly fetch?: typeof fetch;
}

function usageTokens(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function boundedResponseText(response: Response): Promise<string | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function readDigitalOceanScreenshotReference(
  image: Buffer,
  mimeType: 'image/jpeg' | 'image/png',
  dependencies: Dependencies,
): Promise<ScreenshotReferenceResult> {
  try {
    const response = await (dependencies.fetch ?? fetch)(DIGITALOCEAN_INFERENCE_URL, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${dependencies.modelAccessKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: dependencies.model ?? DIGITALOCEAN_SCREENSHOT_MODEL,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'Read the transaction reference in this TeleBirr, CBE Birr, or CBE Bank payment screenshot. Return only the exact reference: 10 or 11 alphanumeric characters for the wallet methods, or a 12-character CBE Bank reference beginning FT. Use no punctuation or explanation. If any character is unclear, or there is more than one possible reference, return UNREADABLE. Do not guess or use amounts, phone numbers, dates, or account numbers.',
              },
              {
                type: 'image_url',
                image_url: { url: `data:${mimeType};base64,${image.toString('base64')}` },
              },
            ],
          },
        ],
        // Both models may spend reasoning tokens before final content appears.
        max_tokens: 1024,
        temperature: 0,
      }),
    });
    if (!response.ok) return { kind: 'unavailable' };
    const text = await boundedResponseText(response);
    if (!text) return { kind: 'unavailable' };
    const body: unknown = JSON.parse(text);
    if (typeof body !== 'object' || body === null) return { kind: 'unavailable' };
    const value = body as {
      choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
    };
    const choice = value.choices?.[0];
    const inputTokens = usageTokens(value.usage?.prompt_tokens);
    const outputTokens = usageTokens(value.usage?.completion_tokens);
    if (choice?.finish_reason !== 'stop') return { kind: 'unreadable', inputTokens, outputTokens };
    const content = choice.message?.content;
    if (typeof content !== 'string') return { kind: 'unreadable', inputTokens, outputTokens };
    const candidate = content.trim().toUpperCase();
    if (!REFERENCE.test(candidate)) return { kind: 'unreadable', inputTokens, outputTokens };
    return { kind: 'candidate', reference: candidate, inputTokens, outputTokens };
  } catch {
    // API error bodies and customer image contents must never enter application logs.
    return { kind: 'unavailable' };
  }
}
