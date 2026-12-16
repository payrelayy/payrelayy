import type { ScreenshotReferenceResult } from './digitalocean-screenshot-reference.js';

type ImageMimeType = 'image/jpeg' | 'image/png';
type Reader = (image: Buffer, mimeType: ImageMimeType) => Promise<ScreenshotReferenceResult>;

/** Avoid repeatedly waiting on a failed model while still probing for recovery. */
export function createScreenshotVisionCircuit(read: Reader, now: () => number = Date.now): Reader {
  let consecutiveFailures = 0;
  let retryAt = 0;
  return async (image, mimeType) => {
    const currentTime = now();
    if (retryAt > currentTime) return { kind: 'unavailable' };
    // Allow one recovery probe after the cooldown, even if multiple receipts arrive together.
    if (retryAt !== 0) retryAt = currentTime + 60_000;
    let result: ScreenshotReferenceResult;
    try {
      result = await read(image, mimeType);
    } catch {
      result = { kind: 'unavailable' };
    }
    if (result.kind === 'unavailable') {
      consecutiveFailures += 1;
      if (consecutiveFailures >= 2) retryAt = now() + 60_000;
    } else {
      consecutiveFailures = 0;
      retryAt = 0;
    }
    return result;
  };
}
