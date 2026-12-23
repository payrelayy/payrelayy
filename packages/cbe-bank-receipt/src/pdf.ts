import { Worker } from 'node:worker_threads';

const MAX_PDF_BYTES = 1_048_576;

/** Untrusted bank PDF parsing runs with a wall-clock and memory bound off the request thread. */
export async function extractCbeBankPdfText(bytes: Uint8Array): Promise<string | undefined> {
  if (
    bytes.length < 128 ||
    bytes.length > MAX_PDF_BYTES ||
    Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
  )
    return undefined;
  const copy = Uint8Array.from(bytes);
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./pdf-worker.js', import.meta.url), {
      workerData: copy.buffer,
      transferList: [copy.buffer],
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
    });
    let settled = false;
    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(value);
    };
    const timer = setTimeout(() => finish(undefined), 3_000);
    worker.on('message', (message: unknown) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'kind' in message &&
        message.kind === 'text' &&
        'text' in message &&
        typeof message.text === 'string' &&
        message.text.length <= 32_768
      )
        finish(message.text);
      else finish(undefined);
    });
    worker.on('error', () => finish(undefined));
    worker.on('exit', () => finish(undefined));
  });
}
