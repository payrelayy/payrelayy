import { parentPort, workerData } from 'node:worker_threads';

import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

async function extract(bytes: Uint8Array): Promise<string> {
  const task = getDocument({
    data: bytes,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    maxImageSize: 4_000_000,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableXfa: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    useWorkerFetch: false,
    useWasm: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const document = await task.promise;
    if (
      document.numPages !== 1 ||
      (await document.getAttachments()) ||
      (await document.getJSActions())
    )
      throw new Error('Unsupported receipt PDF');
    const page = await document.getPage(1);
    const content = await page.getTextContent({ disableNormalization: true });
    if (content.items.length > 512) throw new Error('Receipt PDF is too complex');
    const rows = new Map<number, Array<{ x: number; text: string }>>();
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const text = item.str.trim();
      if (!text) continue;
      const x = item.transform[4] ?? 0;
      const y = Math.round((item.transform[5] ?? 0) * 2) / 2;
      const row = rows.get(y) ?? [];
      row.push({ x, text });
      rows.set(y, row);
    }
    const result = [...rows.entries()]
      .sort((left, right) => right[0] - left[0])
      .map(([, row]) =>
        row
          .sort((left, right) => left.x - right.x)
          .map((item) => item.text)
          .join(' '),
      )
      .join('\n');
    if (result.length > 32_768) throw new Error('Receipt PDF text is too long');
    return result;
  } finally {
    await task.destroy();
  }
}

void extract(new Uint8Array(workerData as ArrayBuffer)).then(
  (text) => parentPort?.postMessage({ kind: 'text', text }),
  () => parentPort?.postMessage({ kind: 'unavailable' }),
);
