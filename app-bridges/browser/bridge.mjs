import { mkdir, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  clickPixel, downloadText, locate, navigate, openBrowser, screenshot, stagedUpload, verifiedElement, view, waitFor,
} from './browser.mjs';
import { issueSnapshot } from './issue-source.mjs';
import { allowedUrl, asError, BridgeError, commands, digest, newId, requireThat } from './policy.mjs';

const governed = new Set(['click', 'fill', 'select', 'download', 'upload', 'visual_click']);
const approvalOnly = new Set(['get_approval', 'decide_approval']);
const maxSessions = 4;

async function directory(path) {
  await mkdir(path, { mode: 0o700, recursive: true });
  requireThat(await realpath(path) === path, 'INVALID_INPUT');
  return path;
}

const scoped = (actor, task, owner) => owner?.principal === actor.principal && owner.taskId === task;

async function browserAction(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof BridgeError) throw error;
    throw new BridgeError('ELEMENT_UNAVAILABLE');
  }
}

export class Bridge {
  sessions = new Map();
  loading = new Set();
  pending = new Set();
  stopping = false;

  static async open(config, audit) {
    const bridge = new Bridge(config, audit);
    await directory(config.dataDir);
    try {
      const file = await open(bridge.lease, 'wx', 0o600);
      try { await file.writeFile(newId()); } finally { await file.close(); }
    } catch (error) {
      if (error.code === 'EEXIST') throw new BridgeError('LEASE_EXISTS');
      throw error;
    }
    try {
      await directory(bridge.profiles);
      await directory(bridge.ephemeral);
    } catch (error) {
      await rm(bridge.lease);
      throw error;
    }
    return bridge;
  }

  constructor(config, audit) {
    this.config = config;
    this.audit = audit;
    this.lease = join(config.dataDir, '.bridge-lease');
    this.profiles = join(config.dataDir, 'profiles');
    this.ephemeral = join(config.dataDir, 'isolated');
  }

  async dispatch(actor, command, raw) {
    const requestId = newId();
    const known = typeof command === 'string' && Object.hasOwn(commands, command);
    let work;
    try {
      requireThat(!this.stopping, 'BUSY');
      requireThat(known, 'INVALID_INPUT');
      const parsed = commands[command].safeParse(raw);
      requireThat(parsed.success, 'INVALID_INPUT');
      const args = parsed.data;
      requireThat(actor.taskIds.includes(args.taskId), 'SCOPE_DENIED');
      requireThat(actor.role === (approvalOnly.has(command) ? 'approver' : 'controller'), 'FORBIDDEN');
      work = this.run(actor, command, args);
      this.pending.add(work);
      const result = await work;
      this.audit({ requestId, operation: command, outcome: 'ok' });
      return { ok: true, requestId, result };
    } catch (error) {
      const { code, details } = asError(error);
      this.audit({ requestId, operation: known ? command : 'unknown', outcome: 'error', code });
      return { ok: false, requestId, error: { code, ...details } };
    } finally {
      this.pending.delete(work);
    }
  }

  async run(actor, command, args) {
    const { taskId, sessionId } = args;
    if (command === 'list_sessions') return this.list(actor, taskId);
    if (command === 'create_session') return this.start(actor, taskId, args.persistence);
    if (command === 'attach_session' && args.profileId) return this.start(actor, taskId, 'persistent', args.profileId);

    const session = this.sessions.get(sessionId);
    requireThat(scoped(actor, taskId, session), 'NOT_FOUND');
    requireThat(!session.busy, 'BUSY');
    if (command === 'attach_session') {
      requireThat(!session.tab.page.isClosed(), 'BROWSER_CLOSED');
      return this.summary(session);
    }
    session.busy = true;
    try {
      if (command === 'close_session') {
        await this.closeSession(session);
        return { closed: true };
      }
      requireThat(!session.tab.page.isClosed(), 'BROWSER_CLOSED');
      return await this.sessionCommand(session, command, args);
    } finally {
      session.busy = false;
    }
  }

  summary(session) {
    return {
      sessionId: session.id,
      profileId: session.persistent ? session.profileId : null,
      persistence: session.persistent ? 'persistent' : 'isolated',
      tabId: session.tab.id,
      state: session.tab.page.isClosed() ? 'browser_closed' : 'open',
    };
  }

  async owner(profileId) {
    const path = join(this.profiles, profileId);
    try {
      requireThat(await realpath(path) === path, 'NOT_FOUND');
      const info = await readFile(join(path, 'owner.json'), 'utf8');
      return JSON.parse(info);
    } catch {
      throw new BridgeError('NOT_FOUND');
    }
  }

  async list(actor, taskId) {
    const sessions = [...this.sessions.values()].filter(item => scoped(actor, taskId, item)).map(item => this.summary(item));
    const profiles = [];
    for (const entry of await readdir(this.profiles, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
      const owner = await this.owner(entry.name).catch(() => null);
      if (scoped(actor, taskId, owner)) profiles.push({ profileId: entry.name });
    }
    return { sessions, profiles };
  }

  async start(actor, taskId, persistence, oldProfile) {
    const profileId = oldProfile ?? newId();
    const persistent = persistence === 'persistent';
    if (oldProfile) requireThat(scoped(actor, taskId, await this.owner(oldProfile)), 'NOT_FOUND');
    requireThat(!this.loading.has(profileId), 'PROFILE_IN_USE');
    requireThat(![...this.sessions.values()].some(item => item.profileId === profileId), 'PROFILE_IN_USE');
    requireThat(this.sessions.size + this.loading.size < maxSessions, 'LIMIT_EXCEEDED');
    this.loading.add(profileId);
    const root = join(persistent ? this.profiles : this.ephemeral, profileId);
    let created = false;
    try {
      if (!oldProfile) {
        if (persistent) {
          requireThat((await readdir(this.profiles)).length + this.loading.size <= 32, 'LIMIT_EXCEEDED');
        }
        await mkdir(root, { mode: 0o700 });
        created = true;
        if (persistent) {
          await writeFile(join(root, 'owner.json'), JSON.stringify({ principal: actor.principal, taskId }), { flag: 'wx', mode: 0o600 });
        }
      }
      const browser = await directory(join(root, 'chromium'));
      const started = await openBrowser(browser, this.config).catch(() => { throw new BridgeError('BROWSER_CLOSED'); });
      const session = {
        ...started, id: newId(), principal: actor.principal, taskId, profileId, root, persistent,
        approvals: new Map(), artifacts: new Map(), busy: false,
      };
      this.sessions.set(session.id, session);
      return this.summary(session);
    } catch (error) {
      if (created) await rm(root, { force: true, recursive: true });
      throw error;
    } finally {
      this.loading.delete(profileId);
    }
  }

  async closeSession(session) {
    await session.context.close();
    if (!session.persistent) await rm(session.root, { force: true, recursive: true });
    this.sessions.delete(session.id);
  }

  async stop() {
    this.stopping = true;
    await Promise.allSettled(this.pending);
    await Promise.all([...this.sessions.values()].map(session => this.closeSession(session)));
    await rm(this.lease);
  }

  artifact(session, id, kind) {
    const stored = session.artifacts.get(id);
    requireThat(stored && (!kind || stored.kind === kind), 'NOT_FOUND');
    return stored;
  }

  store(session, artifact, kind) {
    const artifactId = newId();
    if (session.artifacts.size >= 12) session.artifacts.delete(session.artifacts.keys().next().value);
    session.artifacts.set(artifactId, { ...artifact, kind });
    return { artifactId, mimeType: artifact.mimeType, filename: artifact.filename, size: artifact.bytes.length };
  }

  getApproval(session, id) {
    const approval = session.approvals.get(id);
    requireThat(approval && Date.now() < approval.expires, 'APPROVAL_INVALID');
    return approval;
  }

  authorize(session, command, args) {
    const { tab } = session;
    const { approvalId, ...requested } = args;
    const signature = digest(JSON.stringify([command, requested, tab.epoch, tab.page.url()]));
    if (approvalId) {
      const approval = this.getApproval(session, approvalId);
      requireThat(approval.signature.equals(signature), 'APPROVAL_INVALID');
      requireThat(approval.state !== 'used', 'APPROVAL_USED');
      requireThat(approval.state === 'approved', 'APPROVAL_DENIED');
      approval.state = 'used';
      return;
    }
    const now = Date.now();
    for (const [id, approval] of session.approvals) {
      if (approval.expires <= now || approval.state === 'used') session.approvals.delete(id);
    }
    requireThat(session.approvals.size < 16, 'LIMIT_EXCEEDED');
    const id = newId();
    const target = tab.elements.get(args.elementId)?.locator;
    const details = { operation: command, request: requested, target, ...view(tab) };
    session.approvals.set(id, { signature, details, state: 'pending', expires: now + 60_000 });
    throw new BridgeError('APPROVAL_REQUIRED', { approvalId: id });
  }

  async sessionCommand(session, command, args) {
    const { tab } = session;
    if (args.tabId) requireThat(args.tabId === tab.id, 'NOT_FOUND');
    switch (command) {
      case 'list_tabs': return { tabs: [view(tab)] };
      case 'navigate': return navigate(tab, args.url, this.config.origins);
      case 'inspect_page': return view(tab, {
        title: (await tab.page.title()).slice(0, 160),
        text: await tab.page.locator('body').evaluate(element => element.innerText.slice(0, 6_000)),
      });
      case 'inspect_accessibility_tree': return view(tab, {
        snapshot: (await tab.page.locator('body').ariaSnapshot({ timeout: 3_000 })).slice(0, 8_000),
      });
      case 'issue_snapshot_v1': return issueSnapshot(session, args, this.config);
      case 'locate_element': return browserAction(() => locate(tab, args));
      case 'wait': return browserAction(() => waitFor(tab, args));
      case 'screenshot': return this.store(session, await browserAction(() => screenshot(tab)), 'screenshot');
      case 'stage_upload': return this.store(session, stagedUpload(args.filename, args.base64), 'upload');
      case 'read_artifact': {
        const artifact = this.artifact(session, args.artifactId);
        return { filename: artifact.filename, mimeType: artifact.mimeType, base64: artifact.bytes.toString('base64') };
      }
      case 'get_approval': return this.getApproval(session, args.approvalId).details;
      case 'decide_approval': {
        const approval = this.getApproval(session, args.approvalId);
        requireThat(approval.state === 'pending', 'APPROVAL_INVALID');
        approval.state = args.approve ? 'approved' : 'denied';
        return { state: approval.state };
      }
      default:
        requireThat(governed.has(command), 'INVALID_INPUT');
        return browserAction(() => this.governedAction(session, command, args));
    }
  }

  async governedAction(session, command, args) {
    const { tab } = session;
    allowedUrl(tab.page.url(), this.config.origins);
    if (command === 'visual_click') {
      requireThat(this.config.enableVisual, 'FORBIDDEN');
      const image = this.artifact(session, args.screenshotId, 'screenshot');
      this.authorize(session, command, args);
      await clickPixel(tab, image, args.x, args.y);
      return { completed: true };
    }

    // Verify the binding or refuse replay even if a prior click changed the document.
    if (args.approvalId) this.authorize(session, command, args);
    const { handle } = await verifiedElement(tab, args.elementId, command);
    const upload = command === 'upload' ? this.artifact(session, args.artifactId, 'upload') : undefined;
    if (!args.approvalId) this.authorize(session, command, args);
    switch (command) {
      case 'click': await handle.click(); break;
      case 'fill': await handle.fill(args.text); break;
      case 'select': await handle.selectOption({ label: args.label }); break;
      case 'upload': await handle.setInputFiles({ name: upload.filename, mimeType: upload.mimeType, buffer: upload.bytes }); break;
      case 'download': return this.store(session, await downloadText(tab, handle), 'download');
    }
    return { completed: true };
  }
}
