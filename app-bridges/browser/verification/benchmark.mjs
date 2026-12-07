import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../policy.mjs';
import { startServer } from '../server.mjs';
import { actor, connectWire } from './candidate-adapter.mjs';
import { startFixture } from './fixture.mjs';

const directory = await mkdtemp(join(tmpdir(), 'chinvat-benchmark-'));
const taskId = 'fixture-benchmark';
let fixture;
let server;
try {
  fixture = await startFixture();
  const controller = actor('benchmark', 'controller', [taskId]);
  const approver = actor('benchmark', 'approver', [taskId]);
  server = await startServer(parseConfig({
    port: 0, origins: [fixture.origin], clients: [controller, approver],
    dataDir: join(directory, 'bridge'),
    chromiumPath: process.env.CHINVAT_TEST_CHROMIUM ?? '/usr/bin/chromium',
    chromiumSandbox: false, enableVisual: true,
  }), () => {});
  const control = await connectWire('http', server.origin, controller.token);
  const review = await connectWire('http', server.origin, approver.token);

  async function trial(mode) {
    const { sessionId, tabId } = await control.call('create_session', { taskId });
    const scope = { taskId, sessionId };
    const page = { ...scope, tabId };
    try {
      await control.call('navigate', { ...page, url: fixture.origin + '/actions' });
      const initial = fixture.readCounters().committedActions;
      let calls = 0;
      const request = (client, name, args) => {
        calls += 1;
        return client.call(name, args);
      };
      const start = performance.now();
      let operation;
      let action;
      let screenshotBytes;
      if (mode === 'semantic') {
        const { elementId } = await request(control, 'locate_element', {
          ...page, locator: { role: 'button', name: 'Commit fixture action' },
        });
        operation = 'click';
        action = { ...page, elementId };
      } else {
        const { artifactId } = await request(control, 'screenshot', page);
        const image = await request(control, 'read_artifact', { ...scope, artifactId });
        const bytes = Buffer.from(image.base64, 'base64');
        screenshotBytes = bytes.length;
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        operation = 'visual_click';
        // The fixture places its one action button at a fixed 800×600 viewport position.
        action = { ...page, screenshotId: artifactId, x: 120, y: 138 };
      }
      let ticket;
      await assert.rejects(() => request(control, operation, action), error => {
        ticket = error.ticket;
        return error.code === 'APPROVAL_REQUIRED' && Boolean(ticket);
      });
      assert.equal(fixture.readCounters().committedActions, initial);
      await request(review, 'decide_approval', { ...scope, approvalId: ticket, approve: true });
      await request(control, operation, { ...action, approvalId: ticket });
      const elapsedMs = Number((performance.now() - start).toFixed(3));
      const final = await control.call('inspect_page', page);
      assert.match(final.text, /Fixture action committed/);
      assert.equal(fixture.readCounters().committedActions, initial + 1);
      return { mode, elapsedMs, calls, committedActions: 1, screenshotBytes };
    } finally {
      await control.call('close_session', scope);
    }
  }

  await trial('semantic');
  await trial('coordinate');
  for (let trialNumber = 1; trialNumber <= 6; trialNumber += 1) {
    const order = trialNumber % 2 ? ['semantic', 'coordinate'] : ['coordinate', 'semantic'];
    for (const mode of order) {
      const result = await trial(mode);
      process.stdout.write(JSON.stringify({ trial: trialNumber, ...result }) + '\n');
    }
  }
} finally {
  try {
    await server?.close();
  } finally {
    await fixture?.close();
    await rm(directory, { recursive: true, force: true });
  }
}
