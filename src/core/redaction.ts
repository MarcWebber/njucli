const SENSITIVE_KEY = /(?:cookie|authorization|password|passwd|secret|token|ticket|captcha|jwt|sessionid)|^(?:sid|pgt|pgtId|pgtIou)$/i;
const COOKIE_VALUE = /(?<![A-Za-z0-9_])(?:CASTGC|JSESSIONID|SESSION|MOD_AUTH_CAS|happyVoyage|sid|token|jwt|password|passwd|secret)=[^;\s&"']+/gi;
const BEARER_VALUE = /Bearer\s+[A-Za-z0-9._~+\-/]+=*/gi;
const PRIVATE_HEADER = /(\b(?:cookie|set-cookie|authorization|jwtopacauth|cgauthorization)\s*:\s*)[^\r\n]+/gi;
const JWT_VALUE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g;
const AUTH_QUERY_VALUE = /([?&](?:ticket|pgt|pgtId|pgtIou|code|state|sesskey|oauth_token|access_token|refresh_token|id_token|sid|x-amz-[\w-]+)=)[^&#\s"']+/gi;
const CAS_CREDENTIAL = /(?:MOD_AUTH_ST|\b(?:PGTIOU|PGT|TGT|PT|ST))-[A-Za-z0-9._~-]+/g;

export function redactText(value: string): string {
  return value.replace(PRIVATE_HEADER, "$1[REDACTED]")
    .replace(JWT_VALUE, "[REDACTED]")
    .replace(COOKIE_VALUE, (entry) => `${entry.split("=")[0]}=[REDACTED]`)
    .replace(BEARER_VALUE, "Bearer [REDACTED]")
    .replace(AUTH_QUERY_VALUE, "$1[REDACTED]")
    .replace(CAS_CREDENTIAL, "[REDACTED]");
}

export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") return redactText(value);
  if (value instanceof Date) return value.toISOString();
  if (value instanceof URL) return redactText(value.href);
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    return value.map((entry) => redact(entry, seen));
  }
  if (value && typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        SENSITIVE_KEY.test(key) ? "[REDACTED]" : redact(entry, seen),
      ]),
    );
  }
  return value;
}
