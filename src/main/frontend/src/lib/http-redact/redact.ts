import { maskJson, membersWithString } from '../json-lines';
import { safeDecode } from '../text';

/**
 * Header, query/matrix/form parameter, URL and body credential redaction.
 * Synchronized strictly with EchoResource.java on the server.
 */

/** What cleanRequestBody writes in place of a secret value: it says a value was there, and is never one to send. */
export const PLACEHOLDER = '(hidden)';
const HIDDEN = JSON.stringify(PLACEHOLDER);

const SECRET_WORDS = new Set([
  'secret', 'secrets', 'password', 'passwords', 'passwd', 'pwd',
  'session', 'sessions', 'sessionid',
  'cookie', 'cookie2', 'set-cookie', 'set-cookie2',
  'api-key', 'api-keys', 'apikey', 'apikeys',
  'private-key', 'private-keys', 'privatekey', 'privatekeys',
  'signing-key', 'signing-keys', 'signingkey', 'signingkeys',
  'access-key', 'access-keys', 'accesskey', 'accesskeys',
  'secret-key', 'secret-keys', 'secretkey', 'secretkeys',
  'subscription-key', 'subscription-keys', 'subscriptionkey',
  'functions-key', 'functions-keys', 'functionskey',
  'master-key', 'master-keys', 'masterkey',
  'client-key', 'client-keys', 'clientkey',
  'session-key', 'session-keys', 'sessionkey',
  'auth-key', 'auth-keys', 'authkey',
  'encryption-key', 'encryption-keys', 'encryptionkey',
  'passkey', 'passkeys', 'hmac-key',
  'token', 'tokens', 'credential', 'credentials',
  'jwt', 'assertion', 'assertions', 'signature', 'signatures',
  'auth', 'authz', 'authorization', 'authn', 'authentication', 'bearer',
  'passphrase', 'passphrases', 'hmac', 'digest', 'otp', 'mfa',
  'cert', 'certs', 'certificate', 'certificates',
  'oidc', 'sso', 'saml', 'principal', 'jsessionid', 'oauth', 'csrf', 'xsrf',
]);

const SECRET_ENDINGS = [
  'token', 'tokens', 'secret', 'secrets', 'password', 'passwords', 'passwd',
  'apikey', 'apikeys', 'privatekey', 'signingkey', 'accesskey', 'secretkey',
  'subscriptionkey', 'functionskey', 'masterkey', 'clientkey', 'sessionkey', 'authkey',
  'passkey', 'credential', 'credentials', 'sessionid', 'signature', 'cookie', 'cookies',
  'bearer', 'passphrase', 'certificate', 'certificates',
];

const SECRET_COMPOUND_STEMS = [
  'token', 'secret', 'password', 'passwd', 'apikey', 'privatekey', 'accesskey',
  'signingkey', 'secretkey', 'subscriptionkey', 'functionskey', 'credential',
  'sessionid', 'jsessionid', 'setcookie', 'cookievalue', 'cookiedata', 'bearer', 'passphrase',
  'xsrf', 'csrf', 'saml', 'oidc', 'oauth', 'jwt',
  'authheader', 'webauth', 'clientcert', 'sslcert',
];

/**
 * Whether an HTTP header name identifies a credential or cookie (synchronized with `EchoResource.secret`).
 * `X-Atlassian-Token` is explicitly allowed so requests with `"no-check"` stay reproducible.
 */
export function isCredentialHeader(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
  if (n === 'x-atlassian-token') return false;
  if (n === 'cookie' || n === 'cookie2' || n === 'set-cookie' || n === 'set-cookie2') return true;
  const words = n.split('-');
  return words.some((w, i) =>
    SECRET_WORDS.has(w)
    || (i + 1 < words.length && SECRET_WORDS.has(w + '-' + words[i + 1]))
    || SECRET_ENDINGS.some((e) => w.length > e.length && w.endsWith(e))
    || SECRET_COMPOUND_STEMS.some((stem) => w.includes(stem)),
  );
}

// Normalized parameter names that carry credentials directly.
const SECRET_PARAMS = new Set([
  'password', 'passwd', 'pwd', 'secret', 'token', 'accesstoken', 'refreshtoken', 'idtoken', 'authtoken', 'apikey', 'apitoken',
  'atltoken', 'clientsecret', 'privatekey', 'signingkey', 'authorization', 'authcode', 'jwt', 'sessionid', 'jsessionid',
  'privatetoken', 'oauthtoken', 'xapikey', 'csrftoken', 'xsrftoken', 'personalaccesstoken',
]);

/**
 * Whether a query, matrix or path parameter carries a credential by exact normalized name (`private_token`,
 * `oauth_token`, `x-api-key`, `personal_access_token`) or `"*password"` / `"*secret"` suffix. Keeps benign
 * pagination/metadata names such as `author`, `pageToken`, `syncToken`, `os_username` visible.
 */
export function isCredentialParam(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  return SECRET_PARAMS.has(n) || n.endsWith('password') || n.endsWith('passwd') || n.endsWith('pwd') || n.endsWith('secret');
}

const SECRET_MEMBER_STEM = /(?:password|passwd|secret|token|apikey|credential|privatekey|signingkey|accesskey|subscriptionkey|functionskey|masterkey|clientkey|sessionkey|authkey|encryptionkey|passkey|bearer|cookie|session|jwt|passphrase|xsrf|csrf|authorization|authcode|authz|authn)/;
const SECRET_ANY_ENDING = /(?:password|passwords|passwd|pwd|secret|secrets|token|tokens|apikey|apikeys|credential|credentials|privatekey|privatekeys|signingkey|signingkeys|accesskey|accesskeys|authkey|authkeys|bearer|cookie|cookies|sessionid|sessionids|jsessionid|jwt|jwts|passphrase|passphrases|authorization|authcode)$/;

/** JSON/form body member whose scalar value should be redacted (`"password"`, `"myApiKey"`, `"bearer"`, `"myJwt"`, etc.). */
export function isSecretMember(name: string): boolean {
  if (isCredentialParam(name)) return true;
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  return SECRET_MEMBER_STEM.test(n);
}

/** JSON member whose non-string value (numbers, arrays, objects) should be replaced (`"passwords"`, `"apiKeys"`, `"tokens"`, etc., but NOT `"tokenCount"`). */
export function isSecretAny(name: string): boolean {
  if (isCredentialParam(name)) return true;
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  return SECRET_ANY_ENDING.test(n);
}

/** Patterns indicating plain-text (non-JSON, non-form) request body likely contains secrets. */
const SECRET_TEXT = /password|passwd|(?:^|[^a-z])pass\b|secret|token|api[-_]?key|private[-_]?key|credential|authorization|bearer\s+\S|cookie|sessionid|jsessionid|\bjwt\b/i;


/** Sanitizes a request body for client history persistence; never touches HTTP response payloads. */
export function cleanRequestBody(body: string, contentType: string | undefined): { body: string | undefined; redacted: boolean } {
  const trimmed = body.trimStart();
  const masked = (trimmed.startsWith('{') || trimmed.startsWith('['))
    ? maskJson(body, isSecretMember, HIDDEN, isSecretAny)
    : null;
  if (masked) {
    if (masked.masked) return { body: masked.text, redacted: true };
    if (trimmed.startsWith('[') && SECRET_TEXT.test(body)) return { body: undefined, redacted: true };
    return { body, redacted: false };
  }
  if (/x-www-form-urlencoded/i.test(contentType ?? '')) {
    let redacted = false;
    const pairs = body.split('&').map((pair) => {
      const eq = pair.indexOf('=');
      const n = safeDecode(eq < 0 ? pair : pair.slice(0, eq), true);
      if (eq < 0 || !isSecretMember(n) || !safeDecode(pair.slice(eq + 1), true).trim()) return pair;
      redacted = true;
      return pair.slice(0, eq + 1) + encodeURIComponent(PLACEHOLDER);
    });
    return { body: pairs.join('&'), redacted };
  }
  return SECRET_TEXT.test(body) ? { body: undefined, redacted: true } : { body, redacted: false };
}

// A member whose value is the placeholder, in a JSON text that cannot be read as a whole; its name as written.
const PLACEHOLDER_MEMBER = /"((?:[^"\\]|\\.)*)"\s*:\s*"\(hidden\)"/g;

/**
 * The names of the members of a body that hold the placeholder cleanRequestBody writes, each once: the members of a
 * JSON body at any depth, or the fields of a form body. JSON that cannot be read (history cut it at its length limit,
 * or it is being edited) is searched as text, so that a placeholder still in it is found.
 */
export function placeholderMembers(body: string): string[] {
  const trimmed = body.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return membersWithString(body, PLACEHOLDER) ?? [...new Set([...body.matchAll(PLACEHOLDER_MEMBER)].map((m) => {
      try {
        return JSON.parse(`"${m[1]}"`) as string;
      } catch {
        return m[1];
      }
    }))];
  }
  const names = new Set<string>();
  for (const pair of body.split('&')) {
    const eq = pair.indexOf('=');
    if (eq >= 0 && safeDecode(pair.slice(eq + 1), true) === PLACEHOLDER) names.add(safeDecode(pair.slice(0, eq), true));
  }
  return [...names];
}

// A URL's user info ("user:password@"), after its scheme: up to the last @ before the first /, ? or #, where the
// authority ends. A password may have an @ of its own ("user:p@ss@host").
const USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)@/i;
// A ";name=value" matrix parameter (the value may be missing).
const MATRIX = /;([^;/?#=]*)(?:=([^;/?#]*))?/g;

/**
 * The URL without its credentials: the user info, and the credential parameters (isCredentialParam) of the path's
 * matrix parameters, the query and a fragment written as a query ("#access_token=…", as OAuth's implicit flow
 * answers). With `mask`, a value is replaced by it and the names stay (what the page shows); without, the parameter
 * is left out (what is kept or exported). Path values are not seen here: they are values of a template (see
 * core/requestview.ts).
 */
export function redactUrl(url: string, mask?: string): { url: string; redacted: boolean } {
  let redacted = false;
  const user = USERINFO.exec(url);
  if (user) {
    redacted = true;
    const colon = user[2].indexOf(':');
    const info = mask === undefined ? '' : (colon < 0 ? mask : user[2].slice(0, colon + 1) + mask) + '@';
    url = user[1] + info + url.slice(user[0].length);
  }
  const q = url.search(/[?#]/);
  const path = (q < 0 ? url : url.slice(0, q)).replace(MATRIX, (m, name: string, value: string | undefined) => {
    if (!isCredentialParam(safeDecode(name))) return m;
    if (mask === undefined) {
      redacted = true;
      return '';
    }
    if (value === undefined || !safeDecode(value, true).trim()) return m;
    redacted = true;
    return `;${name}=${mask}`;
  });
  // the query, then the fragment: pairs separated by "&"
  const pairs = (text: string): string => text.split('&').flatMap((pair) => {
    const eq = pair.indexOf('=');
    if (!isCredentialParam(safeDecode(eq < 0 ? pair : pair.slice(0, eq), true))) return [pair];
    if (mask === undefined) {
      redacted = true;
      return [];
    }
    if (eq < 0 || !safeDecode(pair.slice(eq + 1), true).trim()) return [pair];
    redacted = true;
    return [pair.slice(0, eq + 1) + mask];
  }).join('&');
  if (q < 0) return { url: path, redacted };
  const hash = url.indexOf('#', q);
  const query = url[q] === '?' ? pairs(url.slice(q + 1, hash < 0 ? undefined : hash)) : undefined;
  const fragment = hash < 0 ? undefined : pairs(url.slice(hash + 1));
  return {
    url: path + (query ? '?' + query : '') + (fragment !== undefined ? '#' + fragment : ''),
    redacted,
  };
}

/** The URL with its credential parameters and user info left out (see redactUrl): for history and exports. */
export const cleanUrlSecrets = (url: string): { url: string; redacted: boolean } => redactUrl(url);

/** The URL with the values of its credential parameters and user info replaced by `mask` (see redactUrl). */
export const maskUrlSecrets = (url: string, mask: string): string => redactUrl(url, mask).url;
