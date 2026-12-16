/**
 * Domains that must never appear as a source, an archive target, or a link in
 * prose: a link to a leak forum, a paste, or a raw dump republishes the leak.
 *
 * Entry forms:
 * - "pastebin.com": that domain and every subdomain.
 * - "breachforums.*": that name under any top-level domain, with subdomains.
 * - "onion": a bare label blocks the whole top-level domain.
 */
export const BLOCKED_DOMAINS: readonly string[] = [
  // Leak and breach forums
  'breachforums.*',
  'raidforums.*',
  'leakbase.*',
  'xss.is',
  'exploit.in',
  'cracked.*',
  'nulled.*',
  'doxbin.*',
  'ddosecrets.com',
  // Tor hidden services
  'onion',
  // Paste sites
  'pastebin.com',
  'rentry.*',
  'justpaste.it',
  'ghostbin.*',
  'paste.ee',
  // File hosts
  'mega.nz',
  'anonfiles.*',
  'gofile.io',
  'mediafire.com',
  'drive.google.com',
  'dropbox.com',
  // Telegram
  't.me',
  'telegram.me',
  // Breach search engines
  'dehashed.com',
  'intelx.io',
  'snusbase.com',
  'leakcheck.io',
];

function matchesEntry(host: string, entry: string): boolean {
  if (entry.endsWith('.*')) {
    // "name.*": `name` under a single TLD (name.st) or a two-label ccTLD (name.co.uk).
    const stem = entry.slice(0, -2);
    const labels = host.split('.');
    const count = labels.length;
    if (count >= 2 && labels[count - 2] === stem) return true;
    if (count >= 3 && labels[count - 1]!.length === 2 && labels[count - 2]!.length <= 3 && labels[count - 3] === stem) {
      return true;
    }
    return false;
  }
  return host === entry || host.endsWith(`.${entry}`);
}

/**
 * Returns the blocked-list entry that covers `hostname`, or undefined when the
 * host is allowed. Matching is case-insensitive, ignores a trailing dot, and
 * only happens on label boundaries ("notpastebin.com" is not "pastebin.com").
 */
export function findBlockedDomain(hostname: string): string | undefined {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  return BLOCKED_DOMAINS.find((entry) => matchesEntry(host, entry));
}
