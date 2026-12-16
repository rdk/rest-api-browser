import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanRequestBody, cleanUrlSecrets, isCredentialHeader, isCredentialParam, isSecretAny, isSecretMember, maskUrlSecrets, PLACEHOLDER, placeholderMembers,
} from './redact';

describe('http-redact', () => {
  it('agrees with the server on every header name in the shared fixture', () => {
    const names = JSON.parse(readFileSync(new URL('../../../../../test/resources/redaction/headers.json', import.meta.url), 'utf8')) as {
      secret: string[];
      visible: string[];
    };
    for (const h of names.secret) expect(isCredentialHeader(h), h).toBe(true);
    for (const h of names.visible) expect(isCredentialHeader(h), h).toBe(false);
  });

  it('detects credential headers while keeping safe headers visible', () => {
    for (const h of ['Authorization', 'Proxy-Authorization', 'Cookie', 'Set-Cookie2', 'X-Api-Key', 'X-MyCookies', 'X-CSRF-Token']) {
      expect(isCredentialHeader(h), h).toBe(true);
    }
    for (const h of ['X-Atlassian-Token', 'Accept', 'Content-Type', 'X-Author-Id', 'X-Request-Id']) {
      expect(isCredentialHeader(h), h).toBe(false);
    }
  });

  it('detects credential parameters without flagging benign pagination names', () => {
    for (const p of ['password', 'os_password', 'userPasswd', 'adminPwd', 'clientSecret', 'access_token', 'auth_code', 'authorization',
      'private_token', 'oauth_token', 'x-api-key', 'csrf_token', 'xsrf_token', 'personal_access_token']) {
      expect(isCredentialParam(p), p).toBe(true);
    }
    for (const p of ['pageToken', 'syncToken', 'author', 'os_username', 'session']) {
      expect(isCredentialParam(p), p).toBe(false);
    }
  });

  it('classifies secret JSON/form members and non-scalar containers', () => {
    for (const m of ['password', 'proxyAuthorization', 'authCode', 'authKey', 'apiToken', 'bearer']) {
      expect(isSecretMember(m), m).toBe(true);
    }
    expect(isSecretMember('tokenCount')).toBe(true); // member stem matches, filtered at scalar vs non-scalar check
    expect(isSecretAny('tokenCount')).toBe(false);
    for (const a of ['passwords', 'tokens', 'apiKeys', 'authKey', 'authKeys', 'authorization']) {
      expect(isSecretAny(a), a).toBe(true);
    }
  });

  it('redacts JSON objects/arrays, form payloads, text secrets, and quoted JSON strings without modifying benign payloads', () => {
    expect(cleanRequestBody('{"password":"abc","authKey":"xyz","tokenCount":3}', 'application/json')).toEqual({
      body: '{"password":"(hidden)","authKey":"(hidden)","tokenCount":3}',
      redacted: true,
    });
    expect(cleanRequestBody('"os_password=hunter2"', 'application/json')).toEqual({
      body: undefined,
      redacted: true,
    });
    expect(cleanRequestBody('"userPassword: foo"', 'text/plain')).toEqual({
      body: undefined,
      redacted: true,
    });
    expect(cleanRequestBody('["Bearer eyJhbGciOi...", "password=secret"]', 'application/json')).toEqual({
      body: undefined,
      redacted: true,
    });
    expect(cleanRequestBody('["item1", "item2"]', 'application/json')).toEqual({
      body: '["item1", "item2"]',
      redacted: false,
    });
    expect(cleanRequestBody('bypass=true&compass=north', 'text/plain')).toEqual({
      body: 'bypass=true&compass=north',
      redacted: false,
    });
    expect(cleanRequestBody('user=alice&authKey=k1&os_password=pw', 'application/x-www-form-urlencoded')).toEqual({
      body: 'user=alice&authKey=(hidden)&os_password=(hidden)',
      redacted: true,
    });
  });

  it('names the members of a stored body that hold the placeholder: JSON at any depth, a form body, JSON that was cut', () => {
    expect(PLACEHOLDER).toBe('(hidden)');
    const json = cleanRequestBody('{"name":"fred","password":"pw","nested":{"apiToken":"t","n":1},"requirePassword":true}', 'application/json').body!;
    expect(placeholderMembers(json)).toEqual(['password', 'apiToken', 'requirePassword']);
    const form = cleanRequestBody('os_username=fred&os_password=pw', 'application/x-www-form-urlencoded').body!;
    expect(form).toBe('os_username=fred&os_password=(hidden)');
    expect(placeholderMembers(form)).toEqual(['os_password']);
    expect(placeholderMembers('a=%28hidden%29&b=(hidden)x&c')).toEqual(['a']);
    // a body history cut at its length limit, or one being edited, is not JSON any more: its members are still found
    expect(placeholderMembers('{"password" : "(hidden)", "n\\"x":"(hidden)", "filler":"xxx')).toEqual(['password', 'n"x']);
    for (const none of ['', '{"a":1}', '{"note":"it says (hidden)"}', 'plain (hidden) text', 'a=1&b=2']) expect(placeholderMembers(none), none).toEqual([]);
  });

  it('strips secret matrix and query parameters while preserving hashes and safe parameters', () => {
    expect(cleanUrlSecrets('/rest/x;token=1;ok=2/y?os_password=pw&pageToken=next&secret=s#frag')).toEqual({
      url: '/rest/x;ok=2/y?pageToken=next#frag',
      redacted: true,
    });
    expect(cleanUrlSecrets('/rest/x?pageToken=next&author=alice%ZZ')).toEqual({
      url: '/rest/x?pageToken=next&author=alice%ZZ',
      redacted: false,
    });
  });

  it('leaves out or masks the user info, and credential parameters in a fragment written as a query', () => {
    expect(cleanUrlSecrets('https://admin:pw@h/x?a=1')).toEqual({ url: 'https://h/x?a=1', redacted: true });
    expect(cleanUrlSecrets('https://tok@h/x')).toEqual({ url: 'https://h/x', redacted: true });
    expect(maskUrlSecrets('https://admin:pw@h/x', 'M')).toBe('https://admin:M@h/x');
    expect(maskUrlSecrets('https://tok@h/x', 'M')).toBe('https://M@h/x');
    expect(cleanUrlSecrets('/cb#access_token=abc&state=s')).toEqual({ url: '/cb#state=s', redacted: true });
    expect(maskUrlSecrets('/cb?private_token=p&x=1#oauth_token=o', 'M')).toBe('/cb?private_token=M&x=1#oauth_token=M');
    // an @ after the authority is not user info
    expect(cleanUrlSecrets('/x/a@b?q=1')).toEqual({ url: '/x/a@b?q=1', redacted: false });
  });

  it('takes the user info up to the last @ of the authority: a password with an @ in it is hidden whole', () => {
    expect(cleanUrlSecrets('https://user:p@ss@host/x')).toEqual({ url: 'https://host/x', redacted: true });
    expect(maskUrlSecrets('https://user:p@ss@host/x', 'M')).toBe('https://user:M@host/x');
    expect(maskUrlSecrets('https://p@ss@host:8443?a=1', 'M')).toBe('https://M@host:8443?a=1');
    // the authority ends at the first /, ? or #: an @ after it belongs to the path, the query or the fragment
    expect(cleanUrlSecrets('https://u:p@host/a@b?c=d@e#f@g')).toEqual({ url: 'https://host/a@b?c=d@e#f@g', redacted: true });
    for (const none of ['https://host/a@b', 'https://host?mail=a@b', 'https://host#a@b']) {
      expect(cleanUrlSecrets(none), none).toEqual({ url: none, redacted: false });
    }
  });

  it('masks only filled values, keeping names; leaves out a credential parameter whatever its value', () => {
    expect(maskUrlSecrets('/x;token=;jsessionid=abc?password=&token=%20&q=1', 'M')).toBe('/x;token=;jsessionid=M?password=&token=%20&q=1');
    expect(cleanUrlSecrets('/x;token;ok=1?password&q=1')).toEqual({ url: '/x;ok=1?q=1', redacted: true });
  });
});
