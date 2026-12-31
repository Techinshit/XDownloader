const LINK_PATTERN =
  /(?:https?:\/\/)?(?:[\w-]+\.)*(?:x\.com|twitter\.com|t\.co)\/[^\s<>"']+/gi;

/** Extracts one or more X/Twitter links from pasted or shared text. */
export function parseLinks(raw: string): string[] {
  const text = raw.trim();
  if (!text) return [];

  const matches = text.match(LINK_PATTERN) ?? [];
  const candidates = matches.length > 0 ? matches : text.split(/\s+/);
  const seen = new Set<string>();
  const links: string[] = [];
  for (const rawCandidate of candidates) {
    const candidate = rawCandidate.replace(/[),.;!?]+$/g, "");
    if (candidate.length < 8 || seen.has(candidate)) continue;
    seen.add(candidate);
    links.push(candidate);
  }
  return links;
}
