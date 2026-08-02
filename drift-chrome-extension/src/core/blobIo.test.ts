// @vitest-environment jsdom
//
// THE BUG THIS FILE EXISTS FOR, because it failed silently and would have shipped corrupt
// course files:
//
// The first version of `blobText` fell back to `new Response(blob).text()`. That looks
// obviously correct — the fetch Response constructor takes a Blob. But `Response` and `Blob`
// can come from DIFFERENT implementations (here: undici's fetch beside jsdom's Blob), and a
// Response handed an object it does not recognise as a Blob does not throw. It calls
// `String()` on it. So `blobText` returned the literal `"[object Blob]"` — 13 characters —
// and `blobChunks` reported a 234-byte archive as 13 bytes.
//
// Nothing errored. A manifest would have been written containing that string, and the
// package would have been unreadable with no clue why. Hence: assert the CONTENT, never just
// that a call resolved.

import { describe, expect, it } from 'vitest';
import { blobBytes, blobChunks, blobText } from './blobIo';

function bytes(...values: number[]): Blob {
  return new Blob([new Uint8Array(values)]);
}

describe('blobBytes', () => {
  it('returns the actual bytes', async () => {
    expect(await blobBytes(bytes(1, 2, 3, 250))).toEqual(new Uint8Array([1, 2, 3, 250]));
  });

  it('handles an empty Blob', async () => {
    expect(await blobBytes(new Blob([]))).toEqual(new Uint8Array([]));
  });

  it('handles a large Blob without truncating', async () => {
    const size = 200_000;
    const source = new Uint8Array(size);
    for (let i = 0; i < size; i++) source[i] = (i * 31) % 256;
    const read = await blobBytes(new Blob([source]));
    expect(read.byteLength).toBe(size);
    expect(read).toEqual(source);
  });

  it('prefers a native arrayBuffer when the Blob has one', async () => {
    let used = false;
    const fake = {
      size: 3,
      type: '',
      arrayBuffer: async () => {
        used = true;
        return new Uint8Array([9, 9, 9]).buffer;
      },
    } as unknown as Blob;
    expect(await blobBytes(fake)).toEqual(new Uint8Array([9, 9, 9]));
    expect(used).toBe(true);
  });
});

describe('blobText', () => {
  it('returns the TEXT, not the Blob stringified', async () => {
    // The exact failure that shipped nothing but would have shipped corruption.
    const text = await blobText(new Blob(['{"format":"drift.course"}']));
    expect(text).toBe('{"format":"drift.course"}');
    expect(text).not.toBe('[object Blob]');
  });

  it('round-trips JSON', async () => {
    const value = { units: [{ prompt: 'Where is it based?' }], n: 3 };
    expect(JSON.parse(await blobText(new Blob([JSON.stringify(value)])))).toEqual(value);
  });

  it('decodes UTF-8 rather than guessing an encoding', async () => {
    // Stated as ours, not left to FileReader's locale/BOM sniffing.
    const source = 'Wpłynąłem — Flamingo+ · 日本語';
    expect(await blobText(new Blob([new TextEncoder().encode(source)]))).toBe(source);
  });

  it('is empty for an empty Blob', async () => {
    expect(await blobText(new Blob([]))).toBe('');
  });
});

describe('blobChunks', () => {
  it('yields all the bytes, in order', async () => {
    const size = 100_000;
    const source = new Uint8Array(size);
    for (let i = 0; i < size; i++) source[i] = i % 256;

    const collected: number[] = [];
    let chunks = 0;
    for await (const chunk of blobChunks(new Blob([source]))) {
      chunks++;
      collected.push(...chunk);
    }
    expect(chunks).toBeGreaterThan(0);
    // The count that caught it: a wrong reader reported 13 bytes for a 234-byte archive.
    expect(collected.length).toBe(size);
    expect(new Uint8Array(collected)).toEqual(source);
  });

  it('yields nothing for an empty Blob rather than one empty chunk', async () => {
    const seen: Uint8Array[] = [];
    for await (const chunk of blobChunks(new Blob([]))) seen.push(chunk);
    expect(seen).toEqual([]);
  });

  it('uses a real stream when the Blob has one', async () => {
    let streamed = false;
    const fake = {
      size: 4,
      type: '',
      stream: () => {
        streamed = true;
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            controller.enqueue(new Uint8Array([3, 4]));
            controller.close();
          },
        });
      },
    } as unknown as Blob;

    const seen: number[] = [];
    let chunks = 0;
    for await (const chunk of blobChunks(fake)) {
      chunks++;
      seen.push(...chunk);
    }
    expect(streamed).toBe(true);
    // Two chunks, not one buffer: this is the path that keeps a 2 GB video out of memory.
    expect(chunks).toBe(2);
    expect(seen).toEqual([1, 2, 3, 4]);
  });
});
