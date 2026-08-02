// Reading a Blob, portably.
//
// WHY THIS EXISTS AND IS NOT JUST `blob.arrayBuffer()`. The Blob methods everyone reaches
// for — `arrayBuffer()`, `text()`, `stream()` — are comparatively recent additions, and they
// are absent in environments this code legitimately runs in: jsdom's Blob (which the test
// suite uses) implements `slice()` and nothing else. Scattering `typeof blob.x === 'function'`
// checks through the transfer layer would put three fallbacks at every call site and
// guarantee they drift.
//
// ── THE ORDERING IS BY RELIABILITY, AND IT WAS LEARNED THE HARD WAY ─────────
// The obvious fallback is `new Response(blob)`, because the fetch Response constructor
// accepts a Blob and exposes `arrayBuffer()`/`text()`. It is the WRONG second choice, and
// silently so: `Response` and `Blob` can come from different implementations (undici's fetch
// alongside jsdom's Blob is exactly this case), and a Response handed an object it does not
// recognise as a Blob does not throw — it STRINGIFIES it. `blobText` returned the literal
// string "[object Blob]", which would have been written into a manifest and read back as a
// corrupt package with no error anywhere.
//
// So: the native method first (fastest, no wrapper), then FileReader — which is as old as
// Blob itself and always understands the same Blob — and Response only as a last resort.
//
// Pure except for the platform APIs it wraps.

/** All of a Blob's bytes. */
export async function blobBytes(blob: Blob): Promise<Uint8Array> {
  const native = (blob as Blob & { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer;
  if (typeof native === 'function') return new Uint8Array(await native.call(blob));
  if (typeof FileReader === 'function') return new Uint8Array(await viaFileReader(blob));
  if (typeof Response === 'function') return new Uint8Array(await new Response(blob).arrayBuffer());
  throw new Error('This browser cannot read file contents.');
}

/** A Blob decoded as UTF-8 text. */
export async function blobText(blob: Blob): Promise<string> {
  const native = (blob as Blob & { text?: () => Promise<string> }).text;
  if (typeof native === 'function') return native.call(blob);
  // Decoded from the bytes rather than via `FileReader.readAsText`, so the encoding is ours
  // to state (UTF-8) instead of the reader's to guess from a BOM or a locale.
  return new TextDecoder().decode(await blobBytes(blob));
}

/**
 * A Blob's bytes, in chunks.
 *
 * STREAMING IS THE POINT: a 2 GB video must never exist as one buffer. `blob.stream()` is
 * the real path in a browser and yields whatever slices the platform chooses.
 *
 * Where it is missing this yields the whole thing as ONE chunk rather than pretending. A
 * caller that awaits between chunks still behaves correctly — it just has nothing to
 * interleave — and the environments without `stream()` are the ones handling test-sized
 * inputs. Deliberately NOT a `Response.body` fallback (see the header) and not a `slice()`
 * loop, because reading each slice needs the very methods that were missing.
 */
export async function* blobChunks(blob: Blob): AsyncGenerator<Uint8Array> {
  const stream = (blob as Blob & { stream?: () => ReadableStream<Uint8Array> }).stream;
  if (typeof stream !== 'function') {
    const all = await blobBytes(blob);
    if (all.byteLength) yield all;
    return;
  }
  const reader = stream.call(blob).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value?.byteLength) yield value instanceof Uint8Array ? value : new Uint8Array(value);
  }
}

function viaFileReader(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(new Error('unexpected read result')));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsArrayBuffer(blob);
  });
}
