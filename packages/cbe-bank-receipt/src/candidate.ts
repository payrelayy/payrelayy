/** Customer-supplied text nominates a reference; it is never bank evidence. */
export type CbeBankCandidate =
  | { readonly kind: 'reference'; readonly reference: string }
  | { readonly kind: 'ask_ft' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'invalid' };

const FT = /^FT[A-Z0-9]{10}$/u;
const TOKEN = /(?<![A-Z0-9])FT[A-Z0-9]{10}(?![A-Z0-9])/gu;
const V2_LINK = /https:\/\/mbreciept\.cbe\.com\.et\/v2-[A-Za-z0-9_-]+/iu;
const LINK = /https?:\/\/[^\s<>"']+/giu;

function legacyLinkReferences(text: string): string[] | 'invalid' {
  const references: string[] = [];
  for (const match of text.matchAll(LINK)) {
    const raw = match[0]!.replace(/[.,;)]+$/u, '');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return 'invalid';
    }
    if (url.hostname !== 'apps.cbe.com.et') continue;
    const ids = url.searchParams.getAll('id');
    if (
      url.protocol !== 'https:' ||
      url.port !== '100' ||
      url.pathname !== '/' ||
      ids.length !== 1 ||
      url.searchParams.size !== 1 ||
      !/^FT[A-Za-z0-9]{10}[0-9]{8}$/u.test(ids[0] ?? '')
    )
      return 'invalid';
    references.push(ids[0]!.slice(0, 12).toUpperCase());
  }
  return references;
}

export function isCbeBankReference(value: string): boolean {
  return FT.test(value.toUpperCase());
}

export function extractCbeBankCandidate(text: string): CbeBankCandidate {
  if (
    typeof text !== 'string' ||
    text.length > 8_192 ||
    Buffer.byteLength(text, 'utf8') > 8_192 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)
  )
    return { kind: 'invalid' };
  const upper = text.toUpperCase();
  const references = new Set(upper.match(TOKEN) ?? []);
  const fromLinks = legacyLinkReferences(text);
  if (fromLinks === 'invalid') return { kind: 'invalid' };
  for (const reference of fromLinks) references.add(reference);
  if (references.size > 1) return { kind: 'ambiguous' };
  if (references.size === 1) return { kind: 'reference', reference: [...references][0]! };
  // A v2 link or pasted bank SMS with no FT cannot nominate the legacy lookup key.
  if (V2_LINK.test(text) || /(?:received\s+ETB|thanks\s+for\s+banking\s+with\s+CBE)/iu.test(text))
    return { kind: 'ask_ft' };
  return { kind: 'invalid' };
}
