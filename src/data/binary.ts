/**
 * Fetches a binary asset. Hosts that cannot serve unfamiliar file types (the artifact preview) ship the same bytes as
 * base64 inside a .json file; `npm run pack-preview` makes those, and this reads either form.
 */
export async function loadBinary(url: string, what: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load the ${what} file (${res.status}).`);
  if (!url.endsWith('.json')) return res.arrayBuffer();
  const { base64 } = (await res.json()) as { base64: string };
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  return bytes.buffer;
}
