import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../policy.mjs';
import { startServer } from '../server.mjs';
import { actor, connectWire } from './candidate-adapter.mjs';
import { startFixture } from './fixture.mjs';

export const taskId = 'synthetic-issue-task';
export const otherTask = 'other-synthetic-task';
export const source = 'synthetic_issues_v1';
export const expectedIssues = new Map([
  [101, {
    id: 'issue-101', number: 101, title: 'Fixture backlog', state: 'open', body: 'Synthetic backlog item.',
    comments: [
      { id: 'comment-101-2', body: 'Synthetic first note.' },
      { id: 'comment-101-7', body: 'Synthetic follow-up.' },
    ],
  }],
  [102, {
    id: 'issue-102', number: 102, title: 'Fixture backlog', state: 'closed', body: 'Synthetic duplicate-title item.',
    comments: [
      { id: 'comment-102-3', body: 'Synthetic review note.' },
      { id: 'comment-102-12', body: 'Synthetic decision note.' },
      { id: 'comment-102-28', body: 'Synthetic final note.' },
    ],
  }],
  [103, {
    id: 'issue-103', number: 103, title: 'Fixture checklist', state: 'open', body: 'Synthetic item with no comments.',
    comments: [],
  }],
]);

export async function issueHarness({ transport = 'http', enabled = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'chinvat-issue-harness-'));
  const fixture = await startFixture();
  const identities = {
    alpha: actor('alpha', 'controller', [taskId, otherTask]),
    review: actor('alpha', 'approver', [taskId]),
    beta: actor('beta', 'controller', [taskId]),
    betaReview: actor('beta', 'approver', [taskId]),
  };
  const config = parseConfig({
    port: 0, origins: [fixture.origin], dataDir: join(directory, 'browser'),
    chromiumPath: process.env.CHINVAT_TEST_CHROMIUM ?? '/usr/bin/chromium',
    chromiumSandbox: false, clients: Object.values(identities),
    ...(enabled ? { issueSource: source } : {}),
  });
  const events = [];
  const wires = new Set();
  let running;
  async function start() {
    running = await startServer(config, event => events.push(event));
  }
  async function stop() {
    await Promise.allSettled([...wires].map(wire => wire.close()));
    wires.clear();
    const active = running;
    running = undefined;
    await active?.close();
  }
  async function close() {
    try { await stop(); } finally {
      await fixture.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
  try {
    await start();
  } catch (error) {
    await close();
    throw error;
  }
  return {
    fixture,
    events,
    async connect(identity) {
      const wire = await connectWire(transport, running.origin, identities[identity].token);
      wires.add(wire);
      return wire;
    },
    async restart() {
      await stop();
      await start();
    },
    close,
  };
}

export const hasCode = code => error => error?.code === code;

export async function approvedClick(control, review, scope, locator) {
  const { elementId } = await control.call('locate_element', { ...scope, locator });
  const args = { ...scope, elementId };
  let approvalId;
  await assert.rejects(() => control.call('click', args), error => {
    approvalId = error.ticket;
    return error.code === 'APPROVAL_REQUIRED' && Boolean(approvalId);
  });
  await review.call('decide_approval', { taskId: scope.taskId, sessionId: scope.sessionId, approvalId, approve: true });
  return control.call('click', { ...args, approvalId });
}

export async function signIn(control, review, origin, scope, account = 'Alpha') {
  await control.call('navigate', { ...scope, url: origin + '/signin' });
  await approvedClick(control, review, scope, { role: 'button', name: 'Sign in as ' + account });
  await control.call('wait', { ...scope, locator: { role: 'status' } });
  const status = await control.call('locate_element', { ...scope, locator: { role: 'status' } });
  assert.equal(status.text, 'Signed in as ' + account.toLowerCase());
}
