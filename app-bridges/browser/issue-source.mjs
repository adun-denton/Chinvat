import { z } from 'zod';
import { allowedUrl, BridgeError, digest, issueSourceId, requireThat } from './policy.mjs';

const sourcePath = '/__chinvat/issue-snapshot/v1/';
const mediaType = 'application/vnd.chinvat.synthetic-issue+json';
const maxBytes = 8_192;
const timeoutMs = 2_000;
const title = z.string().min(1).max(100);
const body = z.string().min(1).max(400);
const representation = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(/^issue-[1-9]\d{0,5}$/),
  number: z.number().int().min(1).max(999_999),
  title,
  state: z.enum(['open', 'closed']),
  body,
  comments: z.array(z.strictObject({
    id: z.string().regex(/^comment-[1-9]\d{0,5}-[1-9]\d{0,5}$/),
    body,
  })).max(8),
});

export const isIssueSourcePath = pathname => pathname.startsWith(sourcePath);

export async function routeIssueRead(route, binding, allowed) {
  const request = route.request();
  requireThat(request.method() === 'GET', 'NAVIGATION_DENIED');
  if (request.isNavigationRequest() && allowed.href === binding.shellUrl) {
    return route.fulfill({
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; connect-src 'self'; base-uri 'none'",
        'cache-control': 'no-store',
      },
      body: '<!doctype html><meta charset="utf-8"><title>Issue snapshot transport</title>',
    });
  }
  requireThat(!binding.sent && request.resourceType() === 'fetch' && allowed.href === binding.targetUrl, 'NAVIGATION_DENIED');
  binding.sent = true;
  return route.continue();
}

// Runs only in the bridge's blank, script-free page. Credentials stay with Chromium.
async function readInBrowser({ targetUrl, mediaType, maxBytes, timeoutMs }) {
  const cancel = new AbortController();
  const timer = setTimeout(() => cancel.abort(), timeoutMs);
  try {
    const response = await fetch(targetUrl, {
      method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'manual',
      cache: 'no-store', headers: { Accept: mediaType }, signal: cancel.signal,
    });
    if (response.type === 'opaqueredirect' || response.redirected) return { code: 'ISSUE_REDIRECT_DENIED' };
    if (response.status === 401 || response.status === 403) return { code: 'ISSUE_UNAUTHORIZED' };
    if (response.status === 404) return { code: 'ISSUE_NOT_FOUND' };
    if (response.status !== 200) return { code: 'ISSUE_SOURCE_UNAVAILABLE' };
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mediaType || !response.body) {
      return { code: 'ISSUE_RESPONSE_INVALID' };
    }
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize > maxBytes) return { code: 'ISSUE_RESPONSE_TOO_LARGE' };
    const reader = response.body.getReader({ mode: 'byob' });
    const bytes = new Uint8Array(maxBytes);
    let size = 0;
    for (;;) {
      const remaining = maxBytes - size;
      const { value, done } = await reader.read(new Uint8Array(Math.min(4_096, remaining + 1)));
      if (done) break;
      if (value.length > remaining) return { code: 'ISSUE_RESPONSE_TOO_LARGE' };
      bytes.set(value, size);
      size += value.length;
    }
    return { base64: btoa(String.fromCharCode(...bytes.subarray(0, size))) };
  } catch {
    return { code: cancel.signal.aborted ? 'ISSUE_TIMEOUT' : 'ISSUE_SOURCE_UNAVAILABLE' };
  } finally {
    clearTimeout(timer);
    cancel.abort();
  }
}

async function syntheticSnapshot(session, sourceOrigin, origins, issueNumber) {
  const shellUrl = allowedUrl(new URL(sourcePath + 'shell', sourceOrigin).href, origins).href;
  const targetUrl = allowedUrl(new URL(sourcePath + 'issues/' + issueNumber, sourceOrigin).href, origins).href;
  let page;
  try {
    page = await session.context.newPage();
    session.tab.issueRead = { page, shellUrl, targetUrl, sent: false };
    await page.goto(shellUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const response = await page.evaluate(readInBrowser, { targetUrl, mediaType, maxBytes, timeoutMs });
    if (response.code) throw new BridgeError(response.code);
    return Buffer.from(response.base64, 'base64');
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError(error?.name === 'TimeoutError' ? 'ISSUE_TIMEOUT' : 'ISSUE_SOURCE_UNAVAILABLE');
  } finally {
    session.tab.issueRead = undefined;
    await page?.close().catch(() => {});
  }
}

function project(bytes, issueNumber) {
  requireThat(bytes.length <= maxBytes, 'ISSUE_RESPONSE_TOO_LARGE');
  let raw;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new BridgeError('ISSUE_RESPONSE_INVALID');
  }
  const parsed = representation.safeParse(raw);
  requireThat(parsed.success, 'ISSUE_RESPONSE_INVALID');
  const { version, ...issue } = parsed.data;
  const ids = issue.comments.map(comment => comment.id);
  requireThat(issue.number === issueNumber && issue.id === 'issue-' + issueNumber, 'ISSUE_RESPONSE_INVALID');
  requireThat(new Set(ids).size === ids.length && ids.every(id => id.startsWith('comment-' + issueNumber + '-')), 'ISSUE_RESPONSE_INVALID');
  issue.comments.sort((left, right) => Number(left.id.split('-')[2]) - Number(right.id.split('-')[2]));
  return {
    contentTrust: 'untrusted_source_data',
    source: { id: issueSourceId, mediaType, version },
    issue,
    evidence: { responseSha256: digest(bytes).toString('hex'), responseBytes: bytes.length },
  };
}

// Keep source selection explicit. A future provider needs its own sanctioned binding and policy.
export async function issueSnapshot(session, args, config) {
  requireThat(config.issueSource === args.source && args.source === issueSourceId, 'ISSUE_SOURCE_DISABLED');
  const { origin } = allowedUrl(session.tab.page.url(), config.origins);
  const bytes = await syntheticSnapshot(session, origin, config.origins, args.issueNumber);
  return project(bytes, args.issueNumber);
}
