import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Hub } from '../../hub/dist/hub.js';
import { createMcpServer } from '../../hub/dist/mcp.js';
import { MAX_EVENT_BYTES, receiveFixtureEvent } from './ingress.mjs';

const MODULES = fileURLToPath(new URL('..', import.meta.url));
const TENANT = 'fx-tenant-demo';
const AUDIO = 'fx-item-audio';
const KEYS = 'fx-item-keyboard';
const PC = 'fx-item-component';
const AUDIO_REFS = ['fx-evidence-audio-label', 'fx-evidence-audio-inspection'];
const KEY_REFS = ['fx-evidence-keyboard-label', 'fx-evidence-keyboard-note'];
const PC_REFS = ['fx-evidence-component-placeholder'];
const TOMAN = { amount: 1200, unit: 'toman' };
const IRR = { amount: 12000, unit: 'IRR' };

async function harness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chinvat-divar-'));
  const secret = randomBytes(24).toString('hex');
  let hub;
  t.after(() => {
    hub?.shutdown();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  async function open() {
    hub = new Hub(dir);
    await hub.registry.loadExternal(MODULES);
    return hub;
  }
  await open();
  const settings = hub.registry.list().find((entry) => entry.name === 'divar');
  assert.equal(settings.external, true);
  assert.equal(settings.enabled, false);
  assert.equal(settings.tier, 'approve');
  hub.config.updateModule('divar', { enabled: true, config: { tenant: TENANT, fixtureAuthorization: secret } });
  return {
    get hub() { return hub; },
    secret,
    tier(tier) { hub.config.updateModule('divar', { tier }); },
    async restart() {
      hub.shutdown();
      hub = undefined;
      await open();
    },
    async job(operation, args = {}, options = {}) {
      const { error, approve = true } = options;
      const job = hub.jobs.submit({ module: 'divar', operation, args });
      if (job.status === 'waiting_approval' && approve) {
        const approval = hub.jobs.listPendingApprovals().find((entry) => entry.job_id === job.id);
        assert.ok(approval);
        assert.equal(hub.jobs.resolveApproval(approval.id, 'approved', 'fixture-test'), true);
      }
      const done = await hub.jobs.waitFor(job.id, 4000);
      if (error) {
        assert.equal(done.status, 'failed', JSON.stringify(done.result));
        assert.match(done.error, error);
        return done;
      }
      assert.equal(done.status, 'succeeded', done.error);
      return done.result.output;
    },
  };
}

function intake(h, itemId, evidenceRefs, expectedGeneration = 0) {
  return h.job('inventory_intake', { tenant: TENANT, itemId, expectedGeneration, evidenceRefs });
}

function disposition(h, itemId, expectedGeneration, price, reservation = 'none', options) {
  return h.job('inventory_set_disposition', {
    tenant: TENANT, itemId, expectedGeneration, disposition: 'sale', reservation, price,
  }, options);
}

function intent(item, intentKey, scenario = 'complete') {
  return {
    tenant: TENANT, itemId: item.itemId, expectedGeneration: item.generation, schemaVersion: item.schemaVersion,
    disposition: 'sale', price: item.price, intentKey: `fx-intent-${intentKey}`, scenario,
  };
}

async function readyAudio(h) {
  const audio = await intake(h, AUDIO, AUDIO_REFS);
  return disposition(h, AUDIO, audio.generation, TOMAN);
}

async function authorizeThenRunAutonomous(h, input) {
  h.tier('approve');
  assert.equal((await h.job('fixture_authorize', input)).state, 'authorized');
  h.tier('autonomous');
}

test('external module, in-memory MCP discovery, known-only Persian drafts and hardware hold', async (t) => {
  const h = await harness(t);
  const server = createMcpServer(h.hub);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'divar-fixture-test', version: '1.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      return JSON.parse(result.content[0].text);
    };
    const capabilities = await call('capabilities_describe', { module: 'divar' });
    assert.equal(capabilities.operations.length, 11);
    assert.equal(capabilities.operations.find((op) => op.name === 'fixture_submit').risk, 'act');
    assert.equal(capabilities.operations.find((op) => op.name === 'buyer_reply_draft').risk, 'read');
    const schema = await call('adapter_invoke', { module: 'divar', operation: 'fixture_schema' });
    assert.deepEqual(schema.output.priceUnits, ['IRR', 'toman']);
    assert.deepEqual(Object.keys(schema.output.categories), ['audio', 'peripheral', 'pc_component']);
  } finally {
    await client.close();
    await server.close();
  }

  const keyboard = await intake(h, KEYS, KEY_REFS);
  assert.equal(keyboard.fields.layout.state, 'conflicting');
  assert.equal(keyboard.fields.condition.state, 'unknown');
  assert.equal(keyboard.fields.model.state, 'known');
  const pricedKeys = await disposition(h, KEYS, keyboard.generation, IRR);
  const keyDraft = await h.job('ad_draft', { tenant: TENANT, itemId: KEYS });
  assert.match(keyDraft.title, /MOCK-KEYS-21/);
  assert.match(keyDraft.body, /۱۲۰۰۰ ریال \(IRR\)/);
  assert.doesNotMatch(keyDraft.body, /چیدمان|وضعیت|انگلیسی|فارسی|fx-evidence/);
  assert.equal(keyDraft.generation, pricedKeys.generation);
  assert.deepEqual(await h.job('ad_draft', { tenant: TENANT, itemId: KEYS }), keyDraft);

  const audio = await intake(h, AUDIO, [AUDIO_REFS[0]]);
  assert.equal(audio.fields.connection.state, 'unknown');
  const extended = await intake(h, AUDIO, [AUDIO_REFS[1]], audio.generation);
  assert.equal(extended.generation, audio.generation + 1);
  assert.equal(extended.fields.connection.value, 'سیمی');
  await h.job('inventory_intake', {
    tenant: TENANT, itemId: AUDIO, expectedGeneration: audio.generation, evidenceRefs: [AUDIO_REFS[0]],
  }, { error: /stale_generation/ });
  await h.job('inventory_intake', {
    tenant: TENANT, itemId: AUDIO, expectedGeneration: extended.generation, evidenceRefs: KEY_REFS,
  }, { error: /invalid_evidence_ref/ });
  const repeated = await intake(h, AUDIO, AUDIO_REFS, extended.generation);
  assert.deepEqual(repeated, extended);
  const pc = await intake(h, PC, PC_REFS);
  assert.equal(pc.fields.model.state, 'unknown');
  assert.equal(pc.reservation, 'pending');
  assert.equal(pc.saleEligible, false);
  await disposition(h, PC, pc.generation, TOMAN, 'none', { error: /hardware_review_required/ });
  h.tier('observe');
  await disposition(h, PC, pc.generation, TOMAN, 'confirmed', { error: /policy_rejected/ });
  h.tier('approve');

  let current = pc;
  for (const hold of ['pending', 'provisional', 'confirmed']) {
    current = await disposition(h, PC, current.generation, TOMAN, hold);
    assert.equal(current.saleEligible, false);
    await h.job('fixture_submit', intent(current, hold), { error: /reserved/ });
  }
});

test('sale intent is version-bound under autonomous tier and survives ledger recovery', async (t) => {
  const h = await harness(t);
  const audio = await intake(h, AUDIO, AUDIO_REFS);
  const unpriced = await disposition(h, AUDIO, audio.generation, null);
  h.tier('autonomous');
  await h.job('fixture_submit', intent(unpriced, 'unpriced'), { error: /unpriced/ });
  const priced = await disposition(h, AUDIO, unpriced.generation, TOMAN);
  const draft = await h.job('ad_draft', { tenant: TENANT, itemId: AUDIO });
  assert.match(draft.body, /۱۲۰۰ تومان/);
  assert.match(draft.title, /MOCK-AUDIO-17/);

  const first = intent(priced, 'first');
  await h.job('fixture_submit', first, { error: /explicit_intent_authorization_required/ });
  await h.job('fixture_authorize', first, { error: /explicit_hub_approval_required/ });
  await authorizeThenRunAutonomous(h, first);
  await h.job('fixture_submit', { ...first, price: IRR }, { error: /intent_conflict/ });
  const repriced = await disposition(h, AUDIO, priced.generation, IRR);
  await h.job('fixture_submit', first, { error: /stale_generation/ });

  const next = intent(repriced, 'next');
  await authorizeThenRunAutonomous(h, next);
  const firstJob = h.hub.jobs.submit({ module: 'divar', operation: 'fixture_submit', args: next });
  const results = await Promise.all([
    h.hub.jobs.waitFor(firstJob.id, 4000),
    h.job('fixture_submit', { ...next, price: { unit: 'IRR', amount: 12000 } }),
  ]);
  assert.equal(results[0].status, 'succeeded', results[0].error);
  const receipt = results[0].result.output;
  assert.deepEqual(results[1], receipt);
  assert.equal(receipt.mode, 'sandbox_simulated');
  assert.equal(receipt.state, 'completed');
  assert.match(receipt.listingRef, /^fx-listing-[0-9a-f]{32}$/);
  await h.job('fixture_submit', { ...next, price: TOMAN }, { error: /intent_conflict/ });
  const differentKey = intent(repriced, 'different');
  await authorizeThenRunAutonomous(h, differentKey);
  await h.job('fixture_submit', differentKey, { error: /item_has_prior_fixture_effect/ });

  h.hub.db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(firstJob.id);
  await h.restart();
  assert.equal(h.hub.jobs.get(firstJob.id).error, 'interrupted by hub restart');
  assert.deepEqual(await h.job('fixture_status', { tenant: TENANT, intentKey: next.intentKey }), receipt);
  assert.deepEqual(await h.job('fixture_submit', next), receipt);
  const reserved = await disposition(h, AUDIO, repriced.generation, IRR, 'confirmed');
  await h.job('fixture_submit', intent(reserved, 'reserved'), { error: /reserved/ });
  assert.deepEqual(await h.job('fixture_submit', next), receipt);
  assert.equal(h.hub.db.prepare('SELECT count(*) AS n FROM divar_fixture_submissions').get().n, 1);
});

test('explicit denial, scoped approvals and ambiguous effects fail closed across restart', async (t) => {
  const h = await harness(t);
  const audio = await readyAudio(h);
  const keys = await intake(h, KEYS, KEY_REFS);
  const priced = await disposition(h, KEYS, keys.generation, IRR);
  const input = intent(priced, 'held', 'ambiguous');
  const denied = h.hub.jobs.submit({ module: 'divar', operation: 'fixture_authorize', args: input });
  assert.equal(denied.status, 'waiting_approval');
  assert.equal(h.hub.jobs.resolveApproval(h.hub.jobs.listPendingApprovals()[0].id, 'denied', 'fixture-test'), true);
  assert.equal(h.hub.jobs.get(denied.id).status, 'cancelled');
  h.tier('autonomous');
  await h.job('fixture_submit', input, { error: /explicit_intent_authorization_required/ });

  h.tier('approve');
  const pending = h.hub.jobs.submit({ module: 'divar', operation: 'fixture_authorize', args: intent(audio, 'scope') });
  const approval = h.hub.jobs.listPendingApprovals().find((entry) => entry.job_id === pending.id);
  h.hub.config.updateModule('divar', { config: { tenant: 'fx-tenant-other' } });
  assert.equal(h.hub.jobs.resolveApproval(approval.id, 'approved', 'fixture-test'), true);
  assert.equal((await h.hub.jobs.waitFor(pending.id, 4000)).error, 'fixture_scope_mismatch');
  h.hub.config.updateModule('divar', { config: { tenant: TENANT } });

  await authorizeThenRunAutonomous(h, input);
  const held = await h.job('fixture_submit', input);
  assert.deepEqual(held, {
    mode: 'sandbox_simulated', intentKey: input.intentKey, state: 'held',
    listingRef: null, reconciliationRequired: true,
  });
  await h.restart();
  assert.deepEqual(await h.job('fixture_submit', input), held);
  assert.deepEqual(await h.job('fixture_status', { tenant: TENANT, intentKey: input.intentKey }), held);
  await h.job('fixture_submit', { ...input, scenario: 'complete' }, { error: /intent_conflict/ });
  const other = intent(priced, 'new');
  await authorizeThenRunAutonomous(h, other);
  await h.job('fixture_submit', other, { error: /item_has_prior_fixture_effect/ });
});

test('inbound validates the synthetic envelope, acks committed dedup and drafts without buyer content', async (t) => {
  const h = await harness(t);
  const item = await readyAudio(h);
  const input = intent(item, 'incoming');
  await authorizeThenRunAutonomous(h, input);
  const { listingRef } = await h.job('fixture_submit', input);
  const event = {
    tenant: TENANT, provider: 'fixture-v1', type: 'buyer_inquiry', topic: 'price', listingRef,
    eventRef: `fx-event-${'a'.repeat(24)}`, messageRef: `fx-message-${'b'.repeat(24)}`,
    buyerRef: `fx-buyer-${'c'.repeat(24)}`,
  };
  const invoke = (body = event, overrides = {}) => receiveFixtureEvent({
    method: 'POST', contentType: 'application/json', authorization: h.secret,
    body: Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)), ...overrides,
  }, h.hub.registry.makeCtx('divar'));

  assert.equal(invoke(event, { method: 'GET' }).status, 405);
  assert.equal(invoke(event, { authorization: ` ${h.secret}` }).status, 401);
  assert.equal(invoke(event, { authorization: `x${h.secret.slice(1)}` }).status, 401);
  assert.equal(invoke(event, { contentType: 'text/plain' }).status, 415);
  assert.equal(invoke(Buffer.alloc(MAX_EVENT_BYTES + 1)).status, 413);
  assert.equal(invoke(event, { body: 'not bytes' }).status, 400);
  assert.equal(invoke(Buffer.from('{')).status, 400);
  assert.equal(invoke(Buffer.from([0xff])).status, 400);
  assert.equal(invoke({ ...event, topic: 'arbitrary' }).status, 400);
  assert.equal(invoke({ ...event, buyerRef: 'synthetic display name' }).status, 400);
  const discarded = 'synthetic-free-text-marker';
  assert.equal(invoke({ ...event, body: discarded }).status, 400);
  assert.equal(invoke({ ...event, listingRef: `fx-listing-${'0'.repeat(32)}` }).status, 404);
  assert.equal(invoke({ ...event, tenant: 'fx-tenant-other' }).status, 403);
  assert.equal(invoke({ ...event, provider: 'other' }).status, 403);
  assert.equal(h.hub.db.prepare('SELECT count(*) AS n FROM divar_fixture_messages').get().n, 0);

  assert.equal(invoke().status, 201);
  assert.equal(h.hub.db.prepare('SELECT count(*) AS n FROM divar_fixture_messages').get().n, 1);
  await h.restart();
  assert.equal(invoke().state, 'replay');
  assert.equal(invoke({ ...event, topic: 'availability' }).error, 'event_id_conflict');
  const alias = { ...event, eventRef: `fx-event-${'d'.repeat(24)}` };
  assert.equal(invoke({ ...alias, topic: 'availability' }).error, 'message_id_conflict');
  assert.equal(invoke(alias).state, 'replay');
  assert.equal(h.hub.db.prepare('SELECT count(*) AS n FROM divar_fixture_messages').get().n, 1);
  assert.equal(h.hub.db.prepare('SELECT count(*) AS n FROM divar_fixture_events').get().n, 2);

  const generated = await h.job('fixture_inbound_event', { tenant: TENANT, listingRef, topic: 'availability' });
  assert.equal(generated.state, 'accepted');
  assert.equal((await h.job('fixture_inbound_event', { tenant: TENANT, listingRef, topic: 'availability' })).state, 'replay');
  const buyer = await h.job('buyer_get', { tenant: TENANT, eventRef: alias.eventRef });
  assert.equal(buyer.buyerRef, event.buyerRef);
  assert.equal(buyer.messageRef, event.messageRef);
  assert.equal(buyer.topic, 'price');
  const draft = await h.job('buyer_reply_draft', { tenant: TENANT, eventRef: event.eventRef });
  assert.equal(draft.delivery, 'draft_only');
  assert.match(draft.text, /۱۲۰۰ تومان/);
  const availability = await h.job('buyer_reply_draft', { tenant: TENANT, eventRef: generated.eventRef });
  assert.match(availability.text, /لطفاً جزئیات/);
  await disposition(h, AUDIO, item.generation, TOMAN, 'pending');
  const heldDraft = await h.job('buyer_reply_draft', { tenant: TENANT, eventRef: event.eventRef });
  assert.doesNotMatch(heldDraft.text, /تومان|MOCK-AUDIO-17/);

  const stored = JSON.stringify(['jobs', 'job_events', 'divar_fixture_events', 'divar_fixture_messages']
    .map((table) => h.hub.db.prepare(`SELECT * FROM ${table}`).all()));
  assert.ok(!stored.includes(h.secret));
  assert.ok(!stored.includes(discarded));
});
