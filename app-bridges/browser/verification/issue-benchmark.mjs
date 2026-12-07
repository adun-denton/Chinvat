import assert from 'node:assert/strict';
import { approvedClick, expectedIssues, issueHarness, signIn, source, taskId } from './issue-harness.mjs';

function fromDom(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const field = name => {
    const prefix = name + ': ';
    const matches = lines.filter(line => line.startsWith(prefix));
    assert.equal(matches.length, 1);
    return matches[0].slice(prefix.length);
  };
  const comments = [];
  const commentPrefix = 'Comment ID: ';
  const bodyPrefix = 'Comment body: ';
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith(commentPrefix)) continue;
    assert.ok(lines[index + 1]?.startsWith(bodyPrefix));
    comments.push({ id: line.slice(commentPrefix.length), body: lines[index + 1].slice(bodyPrefix.length) });
  }
  comments.sort((left, right) => Number(left.id.split('-')[2]) - Number(right.id.split('-')[2]));
  return { id: field('Issue ID'), number: Number(field('Issue number')), title: field('Title'), state: field('State'), body: field('Issue body'), comments };
}

function countCalls(client, measurements) {
  return {
    async call(operation, args) {
      measurements.calls += 1;
      const { envelope, responseBytes } = await client.exchange(operation, args);
      assert.equal(typeof responseBytes, 'number');
      measurements.responseBytes += responseBytes;
      if (envelope.ok) return envelope.result;
      throw Object.assign(new Error(envelope.error.code), { code: envelope.error.code, ticket: envelope.error.approvalId });
    },
  };
}

async function domRead(control, review, scope, origin, job) {
  const query = new URLSearchParams({ layout: job.layout, order: job.order });
  await control.call('navigate', { ...scope, url: origin + '/issues?' + query });
  await approvedClick(control, review, scope, { role: 'link', name: 'Open issue #' + job.issueNumber });
  return fromDom((await control.call('inspect_page', scope)).text);
}

const harness = await issueHarness();
try {
  const control = await harness.connect('alpha');
  const review = await harness.connect('review');
  const { sessionId, tabId } = await control.call('create_session', { taskId });
  const scope = { taskId, sessionId, tabId };
  const origin = harness.fixture.origin;
  await signIn(control, review, origin, scope);

  async function trial(mode, job) {
    await control.call('navigate', { ...scope, url: origin + '/account' });
    const base = harness.fixture.issueEvidence();
    const measurements = { calls: 0, responseBytes: 0 };
    const countedControl = countCalls(control, measurements);
    const countedReview = countCalls(review, measurements);
    const start = performance.now();
    try {
      const issue = mode === 'response'
        ? (await countedControl.call('issue_snapshot_v1', { taskId, sessionId, source, issueNumber: job.issueNumber })).issue
        : await domRead(countedControl, countedReview, scope, origin, job);
      const elapsedMs = Number((performance.now() - start).toFixed(3));
      assert.deepEqual(issue, expectedIssues.get(job.issueNumber));
      const after = harness.fixture.issueEvidence();
      assert.equal(after.apiReads - base.apiReads, mode === 'response' ? 1 : 0);
      assert.equal(after.domReads - base.domReads, mode === 'dom' ? 2 : 0);
      return { mode, elapsedMs, ...measurements, correct: true, issueId: issue.id, commentIds: issue.comments.map(comment => comment.id) };
    } catch (error) {
      const elapsedMs = Number((performance.now() - start).toFixed(3));
      return { mode, elapsedMs, ...measurements, correct: false, failure: error.code ?? error.name };
    }
  }

  const warmup = { issueNumber: 101, layout: 'list', order: 'asc' };
  for (const mode of ['response', 'dom']) assert.equal((await trial(mode, warmup)).correct, true);

  let pair = 0;
  for (let round = 1; round <= 2; round += 1) {
    for (const layout of ['list', 'cards']) {
      for (const order of ['asc', 'desc']) {
        for (const issueNumber of expectedIssues.keys()) {
          pair += 1;
          const job = { round, layout, order, issueNumber };
          const modes = pair % 2 ? ['response', 'dom'] : ['dom', 'response'];
          for (const mode of modes) {
            const result = await trial(mode, job);
            if (!result.correct) process.exitCode = 1;
            process.stdout.write(JSON.stringify({ pair, ...job, ...result }) + '\n');
          }
        }
      }
    }
  }
} finally {
  await harness.close();
}
