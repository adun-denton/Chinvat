import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../policy.mjs';
import { startServer } from '../server.mjs';
import { actor, connectWire } from './candidate-adapter.mjs';
import { fixtureData, startFixture } from './fixture.mjs';

const entry = fileURLToPath(new URL('../server.mjs', import.meta.url));
const taskId = 'synthetic-task';
const target = name => ({ role: 'button', name });
const chromiumPath = process.env.CHINVAT_TEST_CHROMIUM ?? '/usr/bin/chromium';
const errorCode = code => error => error?.code === code;

async function resources(t) {
  const directory = await mkdtemp(join(tmpdir(), 'chinvat-lifecycle-'));
  let fixture;
  t.after(async () => {
    await fixture?.close();
    await rm(directory, { recursive: true, force: true });
  });
  fixture = await startFixture();
  const controller = actor('alpha', 'controller', [taskId]);
  const approver = actor('alpha', 'approver', [taskId]);
  const other = actor('beta', 'controller', [taskId]);
  const config = {
    port: 0, origins: [fixture.origin], chromiumPath, chromiumSandbox: false,
    dataDir: join(directory, 'bridge'), clients: [controller, approver, other],
  };
  return { directory, fixture, config, controller, approver, other };
}

function processBridge(configPath) {
  const child = spawn(process.execPath, [entry, configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const exit = once(child, 'exit');
  const ready = once(lines, 'line', { signal: AbortSignal.timeout(10_000) }).then(([line]) => JSON.parse(line));
  return { child, exit, ready };
}

async function approved(control, review, operation, args) {
  let ticket;
  await assert.rejects(() => control.call(operation, args), error => {
    ticket = error.ticket;
    return error.code === 'APPROVAL_REQUIRED' && Boolean(ticket);
  });
  const { taskId, sessionId } = args;
  await review.call('decide_approval', { taskId, sessionId, approvalId: ticket, approve: true });
  return control.call(operation, { ...args, approvalId: ticket });
}

test('a clean process restart preserves the owned Chromium profile and invalidates session handles', { timeout: 60_000 }, async t => {
  const setup = await resources(t);
  const path = join(setup.directory, 'config.json');
  await writeFile(path, JSON.stringify(setup.config), { mode: 0o600 });
  let running = processBridge(path);
  let stopped = false;
  t.after(async () => {
    if (!stopped) {
      running.child.kill('SIGTERM');
      await running.exit;
    }
  });
  let { origin } = await running.ready;
  assert.ok(origin?.startsWith('http://127.0.0.1:'));
  let control = await connectWire('http', origin, setup.controller.token);
  const review = await connectWire('http', origin, setup.approver.token);
  const { sessionId, tabId, profileId } = await control.call('create_session', { taskId, persistence: 'persistent' });
  const scope = { taskId, sessionId, tabId };
  await assert.rejects(() => control.call('attach_session', { taskId, profileId }), errorCode('PROFILE_IN_USE'));
  await control.call('navigate', { ...scope, url: setup.fixture.origin + '/signin' });
  const { elementId } = await control.call('locate_element', { ...scope, locator: target('Sign in as Alpha') });
  await approved(control, review, 'click', { ...scope, elementId });
  const signIn = await control.call('locate_element', { ...scope, locator: { role: 'status' } });
  assert.equal(signIn.text, 'Signed in as alpha');

  running.child.kill('SIGTERM');
  assert.deepEqual(await running.exit, [0, null]);
  stopped = true;
  await assert.rejects(() => fetch(origin + '/health'), TypeError);
  running = processBridge(path);
  stopped = false;
  ({ origin } = await running.ready);
  control = await connectWire('http', origin, setup.controller.token);
  const other = await connectWire('http', origin, setup.other.token);
  const listed = await control.call('list_sessions', { taskId });
  assert.deepEqual(listed, { sessions: [], profiles: [{ profileId }] });
  await assert.rejects(() => other.call('attach_session', { taskId, profileId }), errorCode('NOT_FOUND'));
  await assert.rejects(() => control.call('attach_session', { taskId, sessionId }), errorCode('NOT_FOUND'));
  const resumed = await control.call('attach_session', { taskId, profileId });
  assert.notEqual(resumed.sessionId, sessionId);
  const reopened = { taskId, sessionId: resumed.sessionId, tabId: resumed.tabId };
  await control.call('navigate', { ...reopened, url: setup.fixture.origin + '/account' });
  const account = await control.call('locate_element', { ...reopened, locator: { role: 'status' } });
  assert.equal(account.text, 'Signed in as alpha');
  running.child.kill('SIGTERM');
  assert.deepEqual(await running.exit, [0, null]);
  stopped = true;
});

test('forced service death leaves a fail-closed stale lease until offline recovery', { skip: process.platform === 'win32' }, async t => {
  const setup = await resources(t);
  const path = join(setup.directory, 'config.json');
  await writeFile(path, JSON.stringify(setup.config), { mode: 0o600 });
  const running = processBridge(path);
  t.after(() => {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill('SIGKILL');
  });
  assert.equal((await running.ready).event, 'ready');
  const competing = processBridge(path);
  assert.equal((await competing.ready).code, 'LEASE_EXISTS');
  assert.deepEqual(await competing.exit, [1, null]);
  assert.equal(running.child.kill('SIGKILL'), true);
  assert.deepEqual(await running.exit, [null, 'SIGKILL']);
  const blocked = processBridge(path);
  assert.equal((await blocked.ready).code, 'LEASE_EXISTS');
  assert.deepEqual(await blocked.exit, [1, null]);

  // This isolated process was killed before opening a browser.
  await rm(join(setup.config.dataDir, '.bridge-lease'));
  const recovered = await startServer(parseConfig(setup.config), () => {});
  await recovered.close();
});

test('origin checks, bounded actions, artifact isolation, and screenshots exercise the real HTTP path', { timeout: 60_000 }, async t => {
  const setup = await resources(t);
  const logs = [];
  const running = await startServer(parseConfig(setup.config), event => logs.push(event));
  try {
    for (const path of ['/health', '/mcp']) {
      assert.equal((await fetch(running.origin + path)).status, 401);
    }
    const headers = { authorization: 'Bearer ' + setup.controller.token, origin: setup.fixture.deniedOrigin };
    assert.equal((await fetch(running.origin + '/health', { headers })).status, 403);
    const control = await connectWire('http', running.origin, setup.controller.token);
    const review = await connectWire('http', running.origin, setup.approver.token);
    const other = await connectWire('http', running.origin, setup.other.token);
    const { sessionId, tabId } = await control.call('create_session', { taskId });
    const scope = { taskId, sessionId, tabId };
    const root = { taskId, sessionId };
    assert.equal((await control.call('attach_session', root)).tabId, tabId);
    for (const url of ['file:///synthetic-denied.txt', 'data:text/plain,fixture', 'javascript:void(0)']) {
      await assert.rejects(() => control.call('navigate', { ...scope, url }), errorCode('NAVIGATION_DENIED'));
    }
    await assert.rejects(() => control.call('stage_upload', { ...root, filename: '../outside.txt', base64: 'Zml4dHVyZQ==' }), errorCode('ARTIFACT_INVALID'));
    await assert.rejects(() => control.call('stage_upload', { ...root, filename: 'inside.txt', base64: '/w==' }), errorCode('ARTIFACT_INVALID'));
    await control.call('navigate', { ...scope, url: setup.fixture.origin + '/inputs' });
    const password = await control.call('locate_element', { ...scope, locator: { label: 'Fixture password field' } });
    await assert.rejects(() => control.call('fill', { ...scope, elementId: password.elementId, text: fixtureData.formText }), errorCode('FORBIDDEN'));
    assert.match((await control.call('inspect_page', scope)).text, /Input negatives/);
    assert.match((await control.call('inspect_accessibility_tree', scope)).snapshot, /Fixture password field/);

    await control.call('navigate', { ...scope, url: setup.fixture.origin + '/form' });
    const show = await control.call('locate_element', { ...scope, locator: target('Show task form') });
    await approved(control, review, 'click', { ...scope, elementId: show.elementId });
    const locator = { label: 'Fixture choice' };
    assert.equal((await control.call('wait', { ...scope, locator })).state, 'visible');
    const choice = await control.call('locate_element', { ...scope, locator });
    const option = { ...scope, elementId: choice.elementId, label: 'Second' };
    let ticket;
    await assert.rejects(() => control.call('select', option), error => {
      ticket = error.ticket;
      return error.code === 'APPROVAL_REQUIRED';
    });
    await assert.rejects(() => control.call('decide_approval', { ...root, approvalId: ticket, approve: true }), errorCode('FORBIDDEN'));
    await review.call('decide_approval', { ...root, approvalId: ticket, approve: true });
    await assert.rejects(() => control.call('select', { ...option, label: 'First', approvalId: ticket }), errorCode('APPROVAL_INVALID'));
    await control.call('select', { ...option, approvalId: ticket });
    await assert.rejects(() => control.call('select', { ...option, approvalId: ticket }), errorCode('APPROVAL_USED'));

    const image = await control.call('screenshot', scope);
    const bytes = (await control.call('read_artifact', { ...root, artifactId: image.artifactId })).base64;
    assert.equal(Buffer.from(bytes, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    await assert.rejects(() => other.call('read_artifact', { ...root, artifactId: image.artifactId }), errorCode('NOT_FOUND'));
    await assert.rejects(() => control.call('visual_click', { ...scope, screenshotId: image.artifactId, x: 100, y: 100 }), errorCode('FORBIDDEN'));

    try { await control.call('navigate', { ...scope, url: setup.fixture.origin + '/network' }); } catch (error) {
      assert.equal(error.code, 'NAVIGATION_DENIED');
    }
    const popup = await control.call('locate_element', { ...scope, locator: { role: 'link', name: 'Open synthetic popup' } });
    await approved(control, review, 'click', { ...scope, elementId: popup.elementId });
    assert.equal((await control.call('list_tabs', root)).tabs.length, 1);
    assert.equal(setup.fixture.readCounters().deniedRequests, 0);
    const serialized = JSON.stringify(logs);
    for (const value of [setup.controller.token, fixtureData.formText, setup.fixture.deniedOrigin, setup.config.dataDir]) {
      assert.equal(serialized.includes(value), false);
    }
  } finally {
    await running.close();
  }
});
