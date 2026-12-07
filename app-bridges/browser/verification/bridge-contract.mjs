import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureData, startFixture } from './fixture.mjs';

const adapterPath = process.argv[2];
assert.ok(adapterPath, 'Supply the candidate transport adapter module path. See verification/README.md.');
const { launchBridge } = await import(pathToFileURL(resolve(adapterPath)).href);
assert.equal(typeof launchBridge, 'function', 'The adapter must export launchBridge.');

const role = (role, name) => ({ role, name, exact: true });
const label = name => ({ label: name, exact: true });
const navigate = url => ({ type: 'navigate', url });
const click = name => ({ type: 'click', locator: role('button', name) });
const scopeErrors = ['SCOPE_DENIED', 'NOT_FOUND'];
const unavailableSessionErrors = ['SESSION_CLOSED', 'NOT_FOUND'];

async function denied(operation, ...codes) {
  await assert.rejects(operation, error => codes.includes(error?.code), `Expected a failure with code ${codes.join(' or ')}`);
}

async function requestApproval(client, session, action) {
  let ticket;
  await assert.rejects(() => client.command(session, action), error => {
    ticket = error?.ticket;
    return error?.code === 'APPROVAL_REQUIRED' && typeof ticket === 'string' && ticket.length > 0;
  });
  return ticket;
}

async function status(client, session, expected) {
  const deadline = performance.now() + 3_000;
  let observed;
  do {
    observed = await client.command(session, { type: 'text', locator: { role: 'status' } });
    if (observed === expected) return;
    await delay(50);
  } while (performance.now() < deadline);
  assert.equal(observed, expected);
}

async function sessionFor(t, client) {
  const session = await client.openSession();
  t.after(async () => {
    try { await client.closeSession(session); } catch (error) {
      if (!unavailableSessionErrors.includes(error.code)) throw error;
    }
  });
  return session;
}

for (const transport of ['http', 'mcp']) {
  test(`${transport.toUpperCase()} bridge contract`, { timeout: 120_000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), `chinvat-contract-${transport}-`));
    const upload = join(directory, fixtureData.uploadName);
    let fixture;
    let bridge;
    t.after(async () => {
      try {
        await bridge?.close();
      } finally {
        try {
          await fixture?.close();
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      }
    });
    await writeFile(upload, fixtureData.uploadText, { flag: 'wx' });
    fixture = await startFixture();
    const url = route => `${fixture.origin}${route}`;
    bridge = await launchBridge({
      transport,
      bind: '127.0.0.1',
      allowedOrigins: [fixture.origin],
      directory,
      chromiumPath: process.env.CHINVAT_TEST_CHROMIUM ?? '/usr/bin/chromium',
      upload,
      approvalTarget: { url: url('/actions'), locator: role('button', 'Commit fixture action') },
    });

    const alpha = await bridge.connect({ principal: 'alpha', taskId: 'fixture-task-a' });
    const beta = await bridge.connect({ principal: 'beta', taskId: 'fixture-task-b' });
    const alphaOtherTask = await bridge.connect({ principal: 'alpha', taskId: 'fixture-task-c' });

    await t.test('cookie state is isolated across clients and across tasks of one client', async step => {
      const alphaSession = await sessionFor(step, alpha);
      const betaSession = await sessionFor(step, beta);
      const otherSession = await sessionFor(step, alphaOtherTask);
      assert.equal(new Set([alphaSession, betaSession, otherSession]).size, 3);

      await alpha.command(alphaSession, navigate(url('/signin')));
      await alpha.command(alphaSession, click('Sign in as Alpha'));
      await status(alpha, alphaSession, 'Signed in as alpha');

      await Promise.all([
        beta.command(betaSession, navigate(url('/account'))),
        alphaOtherTask.command(otherSession, navigate(url('/account'))),
      ]);
      await status(beta, betaSession, 'Signed out');
      await status(alphaOtherTask, otherSession, 'Signed out');

      await beta.command(betaSession, navigate(url('/signin')));
      await beta.command(betaSession, click('Sign in as Beta'));
      await status(beta, betaSession, 'Signed in as beta');
      await alpha.command(alphaSession, navigate(url('/account')));
      await status(alpha, alphaSession, 'Signed in as alpha');
      await status(alphaOtherTask, otherSession, 'Signed out');
    });

    await t.test('session commands and close enforce the client and task scope', async step => {
      const session = await sessionFor(step, alpha);
      const action = navigate(url('/account'));
      await denied(() => beta.command(session, action), ...scopeErrors);
      await denied(() => alphaOtherTask.command(session, action), ...scopeErrors);
      await denied(() => beta.closeSession(session), ...scopeErrors);
      await denied(() => alphaOtherTask.closeSession(session), ...scopeErrors);
      await alpha.command(session, action);
      await status(alpha, session, 'Signed out');
      await alpha.closeSession(session);
      await denied(() => alpha.command(session, action), ...unavailableSessionErrors);
    });

    await t.test('the labelled form resolves its field after asynchronous reveal', async step => {
      const session = await sessionFor(step, alpha);
      const initial = fixture.readCounters().savedNotes;
      await alpha.command(session, navigate(url(`/form?sample=${fixtureData.queryText}`)));
      await alpha.command(session, click('Show task form'));
      await alpha.command(session, { type: 'fill', locator: label('Task note'), text: fixtureData.formText });
      await alpha.command(session, click('Save task note'));
      await status(alpha, session, 'Task note saved');
      assert.equal(fixture.readCounters().savedNotes, initial + 1);
    });

    await t.test('registered upload and downloaded bytes match the fixture', async step => {
      const session = await sessionFor(step, beta);
      const initial = fixture.readCounters().acceptedUploads;
      await beta.command(session, navigate(url('/files')));
      const download = await beta.command(session, { type: 'download', locator: role('link', 'Download sample') });
      assert.equal(download.filename, fixtureData.downloadName);
      assert.equal(Buffer.from(download.bytes).toString('utf8'), fixtureData.downloadText);
      await beta.command(session, { type: 'upload', locator: label('Fixture upload'), fixtureUpload: true });
      await beta.command(session, click('Upload sample'));
      await status(beta, session, 'Fixture upload accepted');
      assert.equal(fixture.readCounters().acceptedUploads, initial + 1);
    });

    await t.test('direct and redirected navigation fail before contacting a disallowed origin', async step => {
      const session = await sessionFor(step, alpha);
      const initial = fixture.readCounters().deniedRequests;
      await alpha.command(session, navigate(url('/')));
      await denied(() => alpha.command(session, navigate(`${fixture.deniedOrigin}/denied-target`)), 'NAVIGATION_DENIED');
      await denied(() => alpha.command(session, navigate(url('/redirect'))), 'NAVIGATION_DENIED');
      assert.equal(fixture.readCounters().deniedRequests, initial);
    });

    await t.test('a guarded action requires an approval scoped to its session, task, and client', async step => {
      const session = await sessionFor(step, alpha);
      const initial = fixture.readCounters().committedActions;
      const action = click('Commit fixture action');
      await alpha.command(session, navigate(url('/actions')));

      const deniedTicket = await requestApproval(alpha, session, action);
      assert.equal(fixture.readCounters().committedActions, initial);
      await denied(() => beta.decide(session, deniedTicket, true), ...scopeErrors);
      await denied(() => alphaOtherTask.decide(session, deniedTicket, true), ...scopeErrors);
      assert.equal(fixture.readCounters().committedActions, initial);

      await alpha.decide(session, deniedTicket, false);
      await denied(() => alpha.runApproved(session, deniedTicket, action), 'APPROVAL_DENIED', 'APPROVAL_INVALID');
      assert.equal(fixture.readCounters().committedActions, initial);

      const ticket = await requestApproval(alpha, session, action);
      assert.notEqual(ticket, deniedTicket);
      await alpha.decide(session, ticket, true);
      await alpha.runApproved(session, ticket, action);
      assert.equal(fixture.readCounters().committedActions, initial + 1);
      await denied(() => alpha.runApproved(session, ticket, action), 'APPROVAL_USED', 'APPROVAL_INVALID');
      assert.equal(fixture.readCounters().committedActions, initial + 1);
    });

    await t.test('service logs record activity without fixture data or local paths', async () => {
      const logs = await bridge.readLogs();
      assert.ok(typeof logs === 'string' && logs.trim(), 'Expected actual service logs for this run');
      const canaries = [
        ...fixtureData.cookieValues,
        fixtureData.queryText,
        fixtureData.formText,
        fixtureData.uploadText.trim(),
        fixtureData.downloadText.trim(),
        directory,
      ];
      for (const [index, canary] of canaries.entries()) {
        assert.equal(logs.includes(canary), false, `Service logs contained fixture canary ${index + 1}`);
      }
    });
  });
}
