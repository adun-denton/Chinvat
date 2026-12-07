import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Hub } from '../../hub/dist/hub.js';
import { createMcpServer } from '../../hub/dist/mcp.js';

const MODULE = 'android-fixture';
const OPERATION = 'fixture_snapshot';
const args = {
  principal: 'mock-fixture-reader', tenant: 'mock-tenant', device: 'mock-device',
  fixture: 'mock-status-v1', nonce: '1'.repeat(32),
};

test('external MOCK fixture over Chinvat MCP and dashboard approval records', async (t) => {
  const attempts = [];
  function block(target, method) {
    t.mock.method(target, method, () => {
      attempts.push(method);
      throw new Error(`Unexpected external I/O: ${method}`);
    });
  }
  block(globalThis, 'fetch');
  block(net.Socket.prototype, 'connect');
  block(net.Server.prototype, 'listen');
  block(dgram, 'createSocket');
  block(childProcess.ChildProcess.prototype, 'spawn');
  for (const method of ['spawnSync', 'execSync', 'execFileSync']) block(childProcess, method);
  syncBuiltinESMExports();

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chinvat-android-fixture-'));
  const modulesDir = path.join(dir, 'modules');
  const fixtureDir = path.join(modulesDir, MODULE);
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.copyFileSync(new URL('./index.mjs', import.meta.url), path.join(fixtureDir, 'index.mjs'));
  let hub;
  let server;
  let client;
  async function close() {
    try {
      await client?.close();
      await server?.close();
    } finally {
      hub?.shutdown();
      client = server = hub = undefined;
    }
  }
  t.after(async () => {
    try {
      await close();
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function boot() {
    hub = new Hub(path.join(dir, 'data'));
    for (const info of hub.registry.list()) {
      if (info.enabled) hub.config.updateModule(info.name, { enabled: false });
    }
    await hub.start(modulesDir);
    server = createMcpServer(hub);
    client = new Client({ name: 'mock-fixture-test', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
  }

  async function call(name, input) {
    const reply = await client.callTool({ name, arguments: input });
    if (reply.isError) return { rejected: reply.content[0].text };
    return JSON.parse(reply.content[0].text);
  }
  function submit(request = args, operation = OPERATION) {
    return call('tasks_submit', { module: MODULE, operation, args: request, mode: 'async' });
  }
  function result(jobId) {
    return call('tasks_result', { job_id: jobId });
  }
  async function decide(job, decision = 'approved', via = 'dashboard') {
    assert.equal(job.status, 'waiting_approval');
    const approval = hub.jobs.listPendingApprovals().find((entry) => entry.job_id === job.job_id);
    assert.ok(approval);
    assert.equal(hub.jobs.resolveApproval(approval.id, decision, via), true);
    await hub.jobs.waitFor(job.job_id, 3000);
    return result(job.job_id);
  }
  async function approved(request = args) {
    return decide(await submit(request));
  }
  function configure(config = {}, tier = 'approve') {
    return hub.config.updateModule(MODULE, { enabled: true, tier, config });
  }
  function failed(receipt, code) {
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.result, null);
    assert.match(receipt.error, new RegExp(`^${code}:`));
    assert.deepEqual(receipt.artifacts, []);
  }

  await boot();
  await t.test('loads externally, defaults disabled and exposes one capability', async () => {
    const module = hub.registry.list().find((entry) => entry.name === MODULE);
    assert.equal(module.external, true);
    assert.equal(module.enabled, false);
    assert.equal(module.tier, 'approve');
    assert.match((await submit()).rejected, /disabled/);
    const capability = await call('capabilities_describe', { module: MODULE });
    assert.deepEqual(capability.operations.map(({ name, risk }) => [name, risk]), [[OPERATION, 'act']]);
    assert.deepEqual(Object.keys(capability.operations[0].params), Object.keys(args));
  });

  const config = {
    principal: args.principal, tenant: args.tenant, device: args.device, role: 'fixture_reader',
    connected: true, sessionNonce: args.nonce, sessionExpiresAt: Date.now() + 300_000,
  };

  await t.test('fails closed for policy, missing grants, wrong scope and input drift', async () => {
    configure({}, 'observe');
    assert.match((await result((await submit()).job_id)).error, /policy_rejected/);
    configure();
    failed(await approved(), 'MOCK_UNAUTHORIZED');
    configure({ ...config, role: 'wrong-role' });
    failed(await approved(), 'MOCK_UNAUTHORIZED');
    configure({ ...config, tenant: null });
    failed(await approved(), 'MOCK_UNAUTHORIZED');
    configure(config);
    for (const key of ['tenant', 'device', 'fixture', 'principal']) {
      failed(await approved({ ...args, [key]: 'mock-other' }), 'MOCK_UNAUTHORIZED');
    }
    for (const drift of [
      { ...args, role: 'fixture_reader' }, { ...args, device: 'mock-' + 'a'.repeat(1024) },
      { ...args, device: 'mock-device\n' }, { ...args, nonce: ['1'] },
      { ...args, tenant: '' }, { nonce: args.nonce },
    ]) failed(await approved(drift), 'MOCK_INVALID_INPUT');
    assert.match((await submit(args, 'fixture_reset')).rejected, /unknown operation/);
    const held = await submit();
    configure({ sessionExpiresAt: 1 });
    failed(await decide(held), 'MOCK_STALE_SESSION');
    configure(config);
    failed(await approved({ ...args, nonce: '0'.repeat(32) }), 'MOCK_STALE_SESSION');
  });

  await t.test('requires dashboard approval and blocks ephemeral invocation', async () => {
    configure({}, 'autonomous');
    const job = await submit();
    await hub.jobs.waitFor(job.job_id, 3000);
    failed(await result(job.job_id), 'MOCK_UNAUTHORIZED');
    configure();
    failed(await decide(await submit(), 'approved', 'mock-other-channel'), 'MOCK_UNAUTHORIZED');
    const waiting = await submit();
    assert.equal((await result(waiting.job_id)).result, null);
    const denial = await decide(waiting, 'denied');
    assert.equal(denial.status, 'cancelled');
    assert.equal(denial.result, null);
    hub.config.get().ephemeralModules = [MODULE];
    const direct = await call('adapter_invoke', { module: MODULE, operation: OPERATION, args, ephemeral: true });
    assert.match(direct.rejected, /limited to read-risk operations/);
  });

  await t.test('returns the exact read-only receipt and claims the nonce once across jobs and restart', async (subtest) => {
    const queued = await Promise.all([submit(), submit()]);
    const results = await Promise.all(queued.map((job) => decide(job)));
    const passed = results.filter((entry) => entry.status === 'succeeded');
    assert.equal(passed.length, 1);
    const [receipt] = passed;
    assert.deepEqual(receipt.result, {
      output: {
        mode: 'MOCK', readOnly: true, fixture: args.fixture, correlationId: receipt.id,
        nonce: args.nonce, snapshot: { status: 'ready', revision: 1 },
      },
    });
    assert.match(receipt.id, /^[a-f0-9-]{36}$/);
    assert.equal(receipt.error, null);
    assert.deepEqual(receipt.artifacts, []);
    failed(results.find((entry) => entry.status === 'failed'), 'MOCK_REPLAY');
    subtest.diagnostic(JSON.stringify(receipt.result.output));
    await close();
    await boot();
    assert.deepEqual(await result(receipt.id), receipt);
    failed(await approved(), 'MOCK_REPLAY');
  });

  await t.test('denies loss deterministically and recovers only under a fresh nonce', async (subtest) => {
    const lost = { ...args, nonce: '2'.repeat(32) };
    configure({ connected: null, sessionNonce: lost.nonce });
    failed(await approved(lost), 'MOCK_TRANSPORT');
    configure({ connected: false });
    const loss = await approved(lost);
    failed(loss, 'MOCK_DISCONNECTED');
    assert.equal((await approved(lost)).error, loss.error);
    configure({ connected: true });
    failed(await approved(lost), 'MOCK_REPLAY');
    const fresh = { ...args, nonce: '3'.repeat(32) };
    configure({ sessionNonce: fresh.nonce });
    failed(await approved(lost), 'MOCK_STALE_SESSION');
    const recovered = await approved(fresh);
    assert.equal(recovered.status, 'succeeded');
    assert.equal(recovered.result.output.nonce, fresh.nonce);
    subtest.diagnostic(loss.error);
  });

  await t.test('makes zero external I/O attempts and uses no enabled model workers', () => {
    assert.deepEqual(attempts, []);
    assert.deepEqual(hub.registry.list().filter((entry) => entry.enabled).map((entry) => entry.name), [MODULE]);
    assert.deepEqual([...new Set(hub.jobs.list().map((job) => job.module))], [MODULE]);
  });
});
