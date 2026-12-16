import { describe, expect, it, vi } from 'vitest';

import { createScreenshotVisionCircuit } from './screenshot-vision-circuit.js';

const image = Buffer.from([0xff, 0xd8, 0xff]);

describe('Screenshot model outage circuit', () => {
  it('skips repeated failed calls and probes again after a minute', async () => {
    let currentTime = 1_000;
    const read = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({
        kind: 'candidate',
        reference: 'DL0S5A1234',
        inputTokens: 20,
        outputTokens: 4,
      });
    const circuit = createScreenshotVisionCircuit(read, () => currentTime);
    expect((await circuit(image, 'image/jpeg')).kind).toBe('unavailable');
    expect((await circuit(image, 'image/jpeg')).kind).toBe('unavailable');
    expect((await circuit(image, 'image/jpeg')).kind).toBe('unavailable');
    expect(read).toHaveBeenCalledTimes(2);
    currentTime += 60_000;
    expect((await circuit(image, 'image/jpeg')).kind).toBe('candidate');
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('keeps a single recovery probe in flight and resumes on success', async () => {
    let currentTime = 1_000;
    let finishProbe!: (value: {
      kind: 'candidate';
      reference: string;
      inputTokens: null;
      outputTokens: null;
    }) => void;
    const read = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishProbe = resolve;
          }),
      )
      .mockResolvedValue({ kind: 'unreadable', inputTokens: null, outputTokens: null });
    const circuit = createScreenshotVisionCircuit(read, () => currentTime);
    await circuit(image, 'image/jpeg');
    await circuit(image, 'image/jpeg');
    currentTime += 60_000;
    const probe = circuit(image, 'image/jpeg');
    expect((await circuit(image, 'image/jpeg')).kind).toBe('unavailable');
    expect(read).toHaveBeenCalledTimes(3);
    finishProbe({
      kind: 'candidate',
      reference: 'DL0S5A1234',
      inputTokens: null,
      outputTokens: null,
    });
    expect((await probe).kind).toBe('candidate');
    expect((await circuit(image, 'image/jpeg')).kind).toBe('unreadable');
    expect(read).toHaveBeenCalledTimes(4);
  });
});
