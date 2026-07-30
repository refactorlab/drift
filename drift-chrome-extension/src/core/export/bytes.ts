// Getting bytes out of a Blob, and getting them into a shape pdf-lib will accept.
//
// Both helpers exist because of the same class of problem: the byte containers a
// browser hands you are not as uniform as they look.
//
// `blobBytes` — `Blob.arrayBuffer()` is not universally present (jsdom lacks it,
// and so do older engines), so it falls back through `Response` to `FileReader`.
//
// `pdfBytes` — pdf-lib validates its input with `instanceof Uint8Array`, which is
// FALSE for a typed array created in a different JavaScript realm even though it
// is a perfectly good Uint8Array. A worker, an iframe, or a test environment can
// all produce one, and the resulting error ("must be of type Uint8Array, but was
// actually of type NaN") gives no hint what is wrong. Re-wrapping over the same
// buffer costs nothing and makes the realm irrelevant.

/**
 * Read a Blob's bytes, whatever the environment offers to do it with.
 *
 * The strategies are ordered by trustworthiness, and each result is CHECKED
 * against `blob.size` before it is accepted. That check is not paranoia: wrapping
 * a foreign Blob implementation in `new Response(blob)` does not fail — it
 * stringifies the object and hands back the 13 bytes of "[object Blob]". A video
 * attachment silently replaced by a 13-byte string is precisely the kind of
 * corruption that survives every test that only asserts "an attachment exists".
 */
export async function blobBytes(blob: Blob): Promise<Uint8Array> {
  const expected = typeof blob.size === 'number' ? blob.size : null;
  const accept = (bytes: Uint8Array): Uint8Array | null =>
    expected === null || bytes.length === expected ? bytes : null;

  if (typeof blob.arrayBuffer === 'function') {
    const bytes = accept(new Uint8Array(await blob.arrayBuffer()));
    if (bytes) return bytes;
  }

  if (typeof FileReader === 'function') {
    const bytes = accept(await readViaFileReader(blob));
    if (bytes) return bytes;
  }

  if (typeof Response === 'function') {
    const bytes = accept(new Uint8Array(await new Response(blob).arrayBuffer()));
    if (bytes) return bytes;
  }

  throw new Error(`Could not read ${expected ?? 'unknown'} bytes from this blob.`);
}

function readViaFileReader(blob: Blob): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read blob'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * A Uint8Array pdf-lib will recognise.
 *
 * Views the SAME memory when the realm already matches, so the common path does
 * not copy — which matters when the payload is a video measured in tens of
 * megabytes.
 */
export function pdfBytes(bytes: Uint8Array): Uint8Array {
  if (bytes instanceof Uint8Array) return bytes;
  const source = bytes as unknown as { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
  return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
}
