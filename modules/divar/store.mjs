import { randomUUID } from 'node:crypto';
import { MODE, PROVIDER, SCHEMA_VERSION, blockers, check, fixtureIds, generation, observe, price, ref, scopedTenant, shape } from './model.mjs';

export function scope(ctx) {
  check(ctx.db?.open, 'fixture_database_unavailable');
  return { db: ctx.db, tenant: scopedTenant(ctx.config.tenant ?? 'fx-tenant-demo'), provider: PROVIDER };
}

export function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS divar_fixture_items (
      tenant TEXT NOT NULL, provider TEXT NOT NULL, item_id TEXT NOT NULL,
      snapshot TEXT NOT NULL, PRIMARY KEY (tenant, provider, item_id)
    );
    CREATE TABLE IF NOT EXISTS divar_fixture_authorizations (
      tenant TEXT NOT NULL, provider TEXT NOT NULL, intent_key TEXT NOT NULL,
      intent TEXT NOT NULL, approval_id TEXT NOT NULL,
      PRIMARY KEY (tenant, provider, intent_key)
    );
    CREATE TABLE IF NOT EXISTS divar_fixture_submissions (
      tenant TEXT NOT NULL, provider TEXT NOT NULL, intent_key TEXT NOT NULL,
      item_id TEXT NOT NULL, intent TEXT NOT NULL, state TEXT NOT NULL, listing_ref TEXT,
      CHECK ((state = 'held' AND listing_ref IS NULL) OR (state = 'completed' AND listing_ref IS NOT NULL)),
      PRIMARY KEY (tenant, provider, intent_key), UNIQUE (tenant, provider, item_id),
      UNIQUE (tenant, provider, listing_ref)
    );
    CREATE TABLE IF NOT EXISTS divar_fixture_messages (
      tenant TEXT NOT NULL, provider TEXT NOT NULL, message_ref TEXT NOT NULL,
      listing_ref TEXT NOT NULL, buyer_ref TEXT NOT NULL, topic TEXT NOT NULL,
      PRIMARY KEY (tenant, provider, message_ref),
      FOREIGN KEY (tenant, provider, listing_ref)
        REFERENCES divar_fixture_submissions (tenant, provider, listing_ref)
    );
    CREATE TABLE IF NOT EXISTS divar_fixture_events (
      tenant TEXT NOT NULL, provider TEXT NOT NULL, event_ref TEXT NOT NULL, message_ref TEXT NOT NULL,
      PRIMARY KEY (tenant, provider, event_ref),
      FOREIGN KEY (tenant, provider, message_ref)
        REFERENCES divar_fixture_messages (tenant, provider, message_ref)
    );
  `);
}

function ready(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'divar_fixture_events'").get());
}

export function transaction({ db }, work) {
  return db.transaction(() => {
    if (!ready(db)) init(db);
    return work();
  }).immediate();
}

export function readItem({ db, tenant, provider }, itemId) {
  const row = ready(db) && db.prepare(`
    SELECT snapshot FROM divar_fixture_items WHERE tenant = ? AND provider = ? AND item_id = ?
  `).get(tenant, provider, itemId);
  return row ? JSON.parse(row.snapshot) : null;
}

export function requireItem(store, itemId) {
  ref(itemId, fixtureIds.item, 'invalid_item_id');
  const item = readItem(store, itemId);
  check(item, 'unknown_item');
  return item;
}

function saveItem({ db, tenant, provider }, item) {
  db.prepare(`
    INSERT INTO divar_fixture_items (tenant, provider, item_id, snapshot) VALUES (?, ?, ?, ?)
    ON CONFLICT (tenant, provider, item_id) DO UPDATE SET snapshot = excluded.snapshot
  `).run(tenant, provider, item.itemId, JSON.stringify(item));
  return item;
}

export function intake(store, { itemId, expectedGeneration, evidenceRefs }) {
  ref(itemId, fixtureIds.item, 'invalid_item_id');
  generation(expectedGeneration, 0);
  observe(itemId, evidenceRefs);
  return transaction(store, () => {
    const current = readItem(store, itemId);
    check((current?.generation ?? 0) === expectedGeneration, 'stale_generation');
    const allRefs = [...new Set([...(current?.evidenceRefs ?? []), ...evidenceRefs])];
    const observed = observe(itemId, allRefs);
    if (current && allRefs.length === current.evidenceRefs.length) return current;
    return saveItem(store, {
      itemId, generation: expectedGeneration + 1, ...observed,
      disposition: current?.disposition ?? 'undecided',
      reservation: current?.reservation ?? (observed.category === 'pc_component' ? 'pending' : 'none'),
      price: current?.price ?? null,
    });
  });
}

export function dispositionSet(store, { itemId, expectedGeneration, disposition, reservation, price: inputPrice }) {
  generation(expectedGeneration);
  check(['undecided', 'keep', 'sale'].includes(disposition), 'invalid_disposition');
  check(['none', 'pending', 'provisional', 'confirmed'].includes(reservation), 'invalid_reservation');
  const nextPrice = price(inputPrice, true);
  return transaction(store, () => {
    const item = requireItem(store, itemId);
    check(item.generation === expectedGeneration, 'stale_generation');
    check(item.category !== 'pc_component' || reservation !== 'none', 'hardware_review_required');
    if (item.disposition === disposition && item.reservation === reservation &&
      JSON.stringify(item.price) === JSON.stringify(nextPrice)) return item;
    return saveItem(store, { ...item, generation: expectedGeneration + 1, disposition, reservation, price: nextPrice });
  });
}

export function prepareIntent(args) {
  const { tenant, intentKey, itemId, expectedGeneration, schemaVersion, disposition, price: proposedPrice, scenario } = args;
  scopedTenant(tenant);
  ref(intentKey, fixtureIds.key, 'invalid_intent_key');
  ref(itemId, fixtureIds.item, 'invalid_item_id');
  generation(expectedGeneration);
  check(schemaVersion === SCHEMA_VERSION, 'unsupported_schema_version');
  check(disposition === 'sale', 'disposition_not_sale');
  check(['complete', 'ambiguous'].includes(scenario), 'invalid_fixture_scenario');
  return { tenant, intentKey, itemId, expectedGeneration, schemaVersion, disposition, price: price(proposedPrice, true), scenario };
}

function verifyCurrent(store, intent) {
  check(intent.tenant === store.tenant, 'fixture_scope_mismatch');
  const item = requireItem(store, intent.itemId);
  check(item.generation === intent.expectedGeneration, 'stale_generation');
  check(item.schemaVersion === intent.schemaVersion, 'stale_schema');
  const reasons = blockers(item);
  check(reasons.length === 0, reasons[0]);
  check(JSON.stringify(item.price) === JSON.stringify(intent.price), 'price_mismatch');
}

function authorization({ db, tenant, provider }, key) {
  return db.prepare(`
    SELECT intent FROM divar_fixture_authorizations WHERE tenant = ? AND provider = ? AND intent_key = ?
  `).get(tenant, provider, key);
}

export function authorize(store, intent, ctx) {
  const serialized = JSON.stringify(intent);
  return transaction(store, () => {
    // An autonomous job has no approval row, even if the caller names this operation.
    const approved = store.db.prepare(`
      SELECT a.id, j.args_json FROM approvals a JOIN jobs j ON j.id = a.job_id
      WHERE j.id = ? AND j.module = 'divar' AND j.operation = 'fixture_authorize'
        AND j.status = 'running' AND a.decision = 'approved'
    `).get(ctx.jobId ?? null);
    check(approved && JSON.stringify(prepareIntent(JSON.parse(approved.args_json))) === serialized, 'explicit_hub_approval_required');
    verifyCurrent(store, intent);
    const previous = authorization(store, intent.intentKey);
    check(!previous || previous.intent === serialized, 'intent_conflict');
    if (!previous) {
      store.db.prepare(`
        INSERT INTO divar_fixture_authorizations (tenant, provider, intent_key, intent, approval_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(store.tenant, store.provider, intent.intentKey, serialized, approved.id);
    }
    return { mode: MODE, intentKey: intent.intentKey, state: 'authorized' };
  });
}

function submission({ db, tenant, provider }, key) {
  return ready(db) && db.prepare(`
    SELECT intent_key, item_id, intent, state, listing_ref FROM divar_fixture_submissions
    WHERE tenant = ? AND provider = ? AND intent_key = ?
  `).get(tenant, provider, key);
}

function receipt(row) {
  return {
    mode: MODE, intentKey: row.intent_key, state: row.state, listingRef: row.listing_ref,
    reconciliationRequired: row.state === 'held',
  };
}

export function submit(store, intent) {
  const serialized = JSON.stringify(intent);
  const { db, tenant, provider } = store;
  return transaction(store, () => {
    const prior = submission(store, intent.intentKey);
    if (prior) {
      check(prior.intent === serialized, 'intent_conflict');
      return receipt(prior);
    }
    const grant = authorization(store, intent.intentKey);
    check(!grant || grant.intent === serialized, 'intent_conflict');
    verifyCurrent(store, intent);
    check(grant, 'explicit_intent_authorization_required');
    const priorItem = db.prepare(`
      SELECT 1 FROM divar_fixture_submissions WHERE tenant = ? AND provider = ? AND item_id = ?
    `).get(tenant, provider, intent.itemId);
    check(!priorItem, 'item_has_prior_fixture_effect');
    const held = intent.scenario === 'ambiguous';
    const row = {
      intent_key: intent.intentKey, item_id: intent.itemId, intent: serialized,
      state: held ? 'held' : 'completed',
      listing_ref: held ? null : `fx-listing-${randomUUID().replaceAll('-', '')}`,
    };
    db.prepare(`
      INSERT INTO divar_fixture_submissions (tenant, provider, intent_key, item_id, intent, state, listing_ref)
      VALUES (?, ?, @intent_key, @item_id, @intent, @state, @listing_ref)
    `).run(tenant, provider, row);
    return receipt(row);
  });
}

export function fixtureStatus(store, intentKey) {
  ref(intentKey, fixtureIds.key, 'invalid_intent_key');
  const row = submission(store, intentKey);
  return row ? receipt(row) : { mode: MODE, intentKey, state: 'unknown' };
}

export function findListing({ db, tenant, provider }, listingRef) {
  const row = ready(db) && db.prepare(`
    SELECT item_id, intent FROM divar_fixture_submissions
    WHERE tenant = ? AND provider = ? AND listing_ref = ? AND state = 'completed'
  `).get(tenant, provider, listingRef);
  return row ? { itemId: row.item_id, generation: JSON.parse(row.intent).expectedGeneration } : null;
}
