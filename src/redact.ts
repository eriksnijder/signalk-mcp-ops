// Best-effort secret removal for free-form server text (log lines, plugin
// status messages). This reduces accidental disclosure; it cannot prove that
// arbitrary text is safe, so callers must still treat the output as sensitive.
const R = '[REDACTED]'
const sensitiveKey = String.raw`(?:pass(?:word|wd|phrase)?|pwd|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|apikey|auth(?:orization)?|credentials?|private[_-]?key|session(?:[_-]?id)?|cookie|signature|sig)`
type Replacer = (match: string, ...rest: any[]) => string
// Web asset requests (GET /assets/vendor-BxY12abc.js) contain long mixed or hex
// runs that are content hashes, not credentials. A run inside the path part of
// a whitespace-delimited token that ends in a static file extension is kept;
// the query string after `?` is still checked by every rule.
const staticFile = /\.(?:m?js|css|map|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|ico|html?|json)$/i
// Tokens end at whitespace, quotes, commas and brackets, so JSON log fields
// ("url":"/a/b.js") are recognised as well as plain access-log lines.
const boundary = /[\s"',()[\]{}<>]/
function inStaticFilePath(source: string, offset: number): boolean {
  let start = offset
  while (start > 0 && !boundary.test(source[start - 1])) start--
  const rest = source.slice(start).search(boundary)
  const token = source.slice(start, rest < 0 ? undefined : start + rest)
  const path = token.split('?')[0]
  return staticFile.test(path) && offset < start + path.length
}
const keyLike = (test: (m: string) => boolean): Replacer => (m, ...rest) => {
  const offset = rest[rest.length - 2] as number, source = rest[rest.length - 1] as string
  return test(m) && !inStaticFilePath(source, offset) ? R : m
}
const rules: [RegExp, string | Replacer][] = [
  // PEM blocks first, before line-oriented rules touch their contents.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED PRIVATE KEY]'],
  // HTTP authorization schemes.
  [/\b(Bearer|Basic|Digest|JWT)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${R}`],
  // JSON Web Tokens anywhere.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, R],
  // Credentials embedded in URLs: scheme://user:pass@host or scheme://token@host.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, `$1${R}@`],
  // key=value, key: value, "key": "value", ?key=value for sensitive key names.
  [new RegExp(String.raw`((?:^|[^A-Za-z0-9])["']?${sensitiveKey}["']?\s*[:=]\s*)(["']?)(?!\[REDACTED)[^\s"',;&}\]]+`, 'gi'), `$1$2${R}`],
  // Long hex or base64-like runs typical of keys and tokens.
  [/\b[A-Fa-f0-9]{32,}\b/g, keyLike(() => true)],
  // The run itself must mix upper case, lower case and digits.
  [/(?<![A-Za-z0-9+/])[A-Za-z0-9+/_-]{40,}={0,2}/g, keyLike(m => /[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9]/.test(m))]
]
// Terminal colour codes and other control characters (keep tab and newline,
// so multi-line chunks can be split after redaction).
const ansi = /\x1b\[[0-9;?]*[A-Za-z]/g
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g

export function cleanText(text: string, knownSecrets: readonly string[] = []): string {
  let out = text.replace(ansi, '').replace(control, ' ')
  for (const secret of knownSecrets) if (secret.length >= 8) out = out.split(secret).join(R)
  for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement as any)
  return out
}

export function truncate(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max ? { text: text.slice(0, max) + '…', truncated: true } : { text, truncated: false }
}
