import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { expectedIssues, hasCode, issueHarness, otherTask, signIn, source, taskId } from './issue-harness.mjs';

const operation = 'issue_snapshot_v1';
const input = sessionId => ({ taskId, sessionId, source, issueNumber: 102 });

for (const transport of ['http', 'mcp']) {
  test(transport + ' reads the typed issue export with browser-session authorization and stable evidence', { timeout: 30_000 }, async t => {
    const harness = await issueHarness({ transport });
    t.after(() => harness.close());
    const control = await harness.connect('alpha');
    const review = await harness.connect('review');
    const beta = await harness.connect('beta');
    const betaReview = await harness.connect('betaReview');
    const { sessionId, tabId } = await control.call('create_session', { taskId });
    const args = input(sessionId);
    const scope = { taskId, sessionId, tabId };
    await control.call('navigate', { ...scope, url: harness.fixture.origin + '/account' });
    await assert.rejects(() => control.call(operation, args), hasCode('ISSUE_UNAUTHORIZED'));
    assert.deepEqual(harness.fixture.issueEvidence(), { apiReads: 1, domReads: 0 });
    await signIn(control, review, harness.fixture.origin, scope);
    const other = await beta.call('create_session', { taskId });
    await signIn(beta, betaReview, harness.fixture.origin, { taskId, sessionId: other.sessionId, tabId: other.tabId }, 'Beta');
    await assert.rejects(() => beta.call(operation, input(other.sessionId)), hasCode('ISSUE_UNAUTHORIZED'));
    await assert.rejects(() => beta.call(operation, args), hasCode('NOT_FOUND'));
    await assert.rejects(() => control.call(operation, { ...args, taskId: otherTask }), hasCode('NOT_FOUND'));
    await assert.rejects(() => review.call(operation, args), hasCode('FORBIDDEN'));

    const { envelope } = await control.exchange(operation, args);
    assert.equal(envelope.ok, true);
    const issue = expectedIssues.get(102);
    const sourceBytes = Buffer.from(JSON.stringify({
      version: 1, ...issue, comments: [issue.comments[2], issue.comments[0], issue.comments[1]],
    }));
    assert.deepEqual(envelope.result, {
      contentTrust: 'untrusted_source_data',
      source: { id: source, mediaType: 'application/vnd.chinvat.synthetic-issue+json', version: 1 },
      issue,
      evidence: { responseBytes: sourceBytes.length, responseSha256: createHash('sha256').update(sourceBytes).digest('hex') },
    });
    assert.deepEqual(harness.events.find(event => event.requestId === envelope.requestId), {
      requestId: envelope.requestId, operation, outcome: 'ok',
    });
    const tabs = await control.call('list_tabs', { taskId, sessionId });
    assert.equal(tabs.tabs.length, 1);
    assert.equal(tabs.tabs[0].location, harness.fixture.origin + '/account');
    assert.deepEqual(harness.fixture.issueEvidence(), { apiReads: 3, domReads: 0 });
  });
}

test('the fixture-only source rejects unknown input, reserved routes and response failures without fallback', { timeout: 30_000 }, async t => {
  const harness = await issueHarness();
  t.after(() => harness.close());
  const control = await harness.connect('alpha');
  const review = await harness.connect('review');
  const { sessionId, tabId } = await control.call('create_session', { taskId });
  const args = input(sessionId);
  const scope = { taskId, sessionId, tabId };
  await assert.rejects(() => control.call(operation, args), hasCode('NAVIGATION_DENIED'));
  await signIn(control, review, harness.fixture.origin, scope);
  for (const field of [
    { url: harness.fixture.deniedOrigin }, { headers: {} }, { selector: '#issue' }, { script: '1' },
    { source: 'unknown' }, { issueNumber: 1_000_000 }, { issueNumber: '102' }, { limit: 9 },
  ]) {
    await assert.rejects(() => control.call(operation, { ...args, ...field }), hasCode('INVALID_INPUT'));
  }
  await assert.rejects(() => control.call('navigate', {
    ...scope, url: harness.fixture.origin + '/__chinvat/issue-snapshot/v1/issues/102',
  }), hasCode('NAVIGATION_DENIED'));
  assert.deepEqual(harness.fixture.issueEvidence(), { apiReads: 0, domReads: 0 });
  await control.call('navigate', { ...scope, url: harness.fixture.origin + '/account' });

  const cases = [
    ['normal', 'ISSUE_NOT_FOUND', { issueNumber: 999_999 }],
    ['extra', 'ISSUE_RESPONSE_INVALID'],
    ['wrong-id', 'ISSUE_RESPONSE_INVALID'],
    ['duplicate', 'ISSUE_RESPONSE_INVALID'],
    ['overflow', 'ISSUE_RESPONSE_INVALID'],
    ['wrong-media', 'ISSUE_RESPONSE_INVALID'],
    ['malformed', 'ISSUE_RESPONSE_INVALID'],
    ['encoding', 'ISSUE_RESPONSE_INVALID'],
    ['oversize', 'ISSUE_RESPONSE_TOO_LARGE'],
    ['redirect', 'ISSUE_REDIRECT_DENIED'],
    ['same-origin-redirect', 'ISSUE_REDIRECT_DENIED'],
    ['unavailable', 'ISSUE_SOURCE_UNAVAILABLE'],
    ['slow', 'ISSUE_TIMEOUT'],
  ];
  for (const [mode, code, overrides] of cases) {
    harness.fixture.setIssueMode(mode);
    const before = harness.fixture.issueEvidence().apiReads;
    await assert.rejects(() => control.call(operation, { ...args, ...overrides }), hasCode(code));
    assert.deepEqual(harness.fixture.issueEvidence(), { apiReads: before + 1, domReads: 0 });
    assert.equal(harness.fixture.readCounters().deniedRequests, 0);
  }
  harness.fixture.setIssueMode('normal');
  assert.deepEqual((await control.call(operation, args)).issue, expectedIssues.get(102));
  const audit = JSON.stringify(harness.events);
  for (const forbidden of ['Synthetic duplicate-title item.', 'schema drift', 'fixture-alpha-cookie-canary', harness.fixture.origin]) {
    assert.equal(audit.includes(forbidden), false);
  }
});

test('disabled source does not contact the fixture', async t => {
  const harness = await issueHarness({ enabled: false });
  t.after(() => harness.close());
  const control = await harness.connect('alpha');
  const { sessionId } = await control.call('create_session', { taskId });
  await assert.rejects(() => control.call(operation, input(sessionId)), hasCode('ISSUE_SOURCE_DISABLED'));
  assert.deepEqual(harness.fixture.issueEvidence(), { apiReads: 0, domReads: 0 });
});

test('a clean restart reattaches the owned profile for the named read with a new session', { timeout: 30_000 }, async t => {
  const harness = await issueHarness();
  t.after(() => harness.close());
  let control = await harness.connect('alpha');
  const review = await harness.connect('review');
  const original = await control.call('create_session', { taskId, persistence: 'persistent' });
  await signIn(control, review, harness.fixture.origin, { taskId, sessionId: original.sessionId, tabId: original.tabId });
  const before = await control.call(operation, input(original.sessionId));

  await harness.restart();
  control = await harness.connect('alpha');
  await assert.rejects(() => control.call(operation, input(original.sessionId)), hasCode('NOT_FOUND'));
  const resumed = await control.call('attach_session', { taskId, profileId: original.profileId });
  assert.notEqual(resumed.sessionId, original.sessionId);
  await control.call('navigate', { taskId, sessionId: resumed.sessionId, tabId: resumed.tabId, url: harness.fixture.origin + '/account' });
  assert.deepEqual(await control.call(operation, input(resumed.sessionId)), before);
});
