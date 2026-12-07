import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';

export class BridgeError extends Error {
  constructor(code, details) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

export function requireThat(condition, code) {
  if (!condition) throw new BridgeError(code);
}

export const newId = randomUUID;
export const digest = value => createHash('sha256').update(value).digest();
export const issueSourceId = 'synthetic_issues_v1';
const id = z.uuid();
const name = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const display = z.string().min(1).max(120);
const text = z.string().max(1024);
const session = { taskId: name, sessionId: id };
const tab = { ...session, tabId: id };
const approval = { approvalId: id.optional() };
const timeoutMs = z.number().int().min(100).max(5_000).default(3_000);
const element = { ...tab, elementId: id };
const locator = z.union([
  z.strictObject({ label: display }),
  z.strictObject({
    role: z.enum(['button', 'link', 'textbox', 'checkbox', 'radio', 'combobox', 'option', 'heading', 'status']),
    name: display.optional(),
  }),
]);

export const commands = {
  list_sessions: z.strictObject({ taskId: name }),
  create_session: z.strictObject({ taskId: name, persistence: z.enum(['isolated', 'persistent']).default('isolated') }),
  attach_session: z.strictObject({ taskId: name, sessionId: id.optional(), profileId: id.optional() })
    .refine(args => Boolean(args.sessionId) !== Boolean(args.profileId)),
  list_tabs: z.strictObject(session),
  navigate: z.strictObject({ ...tab, url: z.url().max(1024) }),
  inspect_page: z.strictObject(tab),
  inspect_accessibility_tree: z.strictObject(tab),
  issue_snapshot_v1: z.strictObject({
    ...session, source: z.literal(issueSourceId), issueNumber: z.number().int().min(1).max(999_999),
  }),
  locate_element: z.strictObject({ ...tab, locator, timeoutMs }),
  click: z.strictObject({ ...element, ...approval }),
  fill: z.strictObject({ ...element, ...approval, text }),
  select: z.strictObject({ ...element, ...approval, label: display }),
  wait: z.strictObject({ ...tab, locator, timeoutMs, state: z.enum(['visible', 'hidden']).default('visible') }),
  screenshot: z.strictObject(tab),
  download: z.strictObject({ ...element, ...approval }),
  upload: z.strictObject({ ...element, ...approval, artifactId: id }),
  stage_upload: z.strictObject({ ...session, filename: z.string().max(80), base64: z.string().max(87_384) }),
  read_artifact: z.strictObject({ ...session, artifactId: id }),
  close_session: z.strictObject(session),
  visual_click: z.strictObject({
    ...tab, ...approval, screenshotId: id, x: z.number().int().min(0).max(799), y: z.number().int().min(0).max(599),
  }),
  get_approval: z.strictObject({ ...session, approvalId: id }),
  decide_approval: z.strictObject({ ...session, approvalId: id, approve: z.boolean() }),
};

const configuredClient = z.strictObject({
  principal: name,
  role: z.enum(['controller', 'approver']),
  taskIds: z.array(name).min(1).max(16),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
});
const configuration = z.strictObject({
  port: z.number().int().min(0).max(65_535).default(7778),
  dataDir: z.string().refine(isAbsolute),
  chromiumPath: z.string().refine(isAbsolute),
  origins: z.array(z.string()).length(1),
  clients: z.array(configuredClient).min(1).max(32),
  enableVisual: z.boolean().default(false),
  chromiumSandbox: z.boolean().default(true),
  issueSource: z.literal(issueSourceId).optional(),
});

export const statusFor = {
  INVALID_INPUT: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, SCOPE_DENIED: 403,
  NOT_FOUND: 404, APPROVAL_REQUIRED: 409, APPROVAL_DENIED: 403, APPROVAL_INVALID: 409,
  APPROVAL_USED: 409, NAVIGATION_DENIED: 403, BUSY: 409, PROFILE_IN_USE: 409,
  BROWSER_CLOSED: 409, ELEMENT_UNAVAILABLE: 409, ARTIFACT_INVALID: 400,
  LIMIT_EXCEEDED: 429, BODY_TOO_LARGE: 413, SERVICE_ERROR: 500, LEASE_EXISTS: 503,
  ISSUE_SOURCE_DISABLED: 403, ISSUE_UNAUTHORIZED: 403, ISSUE_NOT_FOUND: 404,
  ISSUE_REDIRECT_DENIED: 403, ISSUE_RESPONSE_INVALID: 502, ISSUE_RESPONSE_TOO_LARGE: 502,
  ISSUE_SOURCE_UNAVAILABLE: 502, ISSUE_TIMEOUT: 504,
};

export function allowedUrl(value, origins) {
  let url;
  try { url = new URL(value); } catch { throw new BridgeError('NAVIGATION_DENIED'); }
  const parseable = url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    && !url.username && !url.password;
  requireThat(parseable && origins.has(url.origin), 'NAVIGATION_DENIED');
  return url;
}

export async function loadConfig(path) {
  return parseConfig(JSON.parse(await readFile(path, 'utf8')));
}

export function parseConfig(raw) {
  const result = configuration.safeParse(raw);
  requireThat(result.success, 'INVALID_INPUT');
  const config = result.data;
  const origins = new Set(config.origins);
  for (const origin of origins) {
    const url = allowedUrl(origin, origins);
    requireThat(url.origin === origin && Number(url.port) !== config.port, 'INVALID_INPUT');
  }
  const tokens = new Set(config.clients.map(client => client.token));
  requireThat(tokens.size === config.clients.length, 'INVALID_INPUT');
  return {
    ...config,
    dataDir: resolve(config.dataDir),
    origins,
    clients: config.clients.map(({ token, ...actor }) => ({ ...actor, tokenHash: digest(token) })),
  };
}

export function authenticate(header, clients) {
  const token = typeof header === 'string' && /^Bearer ([A-Za-z0-9_-]{32,128})$/i.exec(header)?.[1];
  requireThat(token, 'UNAUTHENTICATED');
  const hash = digest(token);
  const actor = clients.find(client => timingSafeEqual(hash, client.tokenHash));
  requireThat(actor, 'UNAUTHENTICATED');
  return actor;
}

export function asError(error) {
  return error instanceof BridgeError ? error : new BridgeError('SERVICE_ERROR');
}
