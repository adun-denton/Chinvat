import { MODE, PROVIDER, SCHEMA_VERSION, adDraft, blockers, categories, check, replyDraft, scopedTenant, shape } from './model.mjs';
import { authorize, dispositionSet, fixtureStatus, intake, prepareIntent, requireItem, scope, submit } from './store.mjs';
import { buyerRecord, inboundFixture } from './ingress.mjs';

const required = (type, description) => ({ type, description, required: true });
const tenant = required('string', 'Configured synthetic scope, such as fx-tenant-demo.');
const itemId = required('string', 'Stable synthetic item identifier.');
const expectedGeneration = required('number', 'Current item generation, or 0 for its first intake.');
const intentKey = required('string', 'Stable scoped idempotency key beginning fx-intent-.');
const price = required('object', 'Explicit { amount, unit } with unit IRR or toman. Null clears a disposition price.');
const eventRef = required('string', 'Opaque synthetic event reference.');
const intentParams = {
  tenant, intentKey, itemId, expectedGeneration, price,
  schemaVersion: required('string', 'Exact synthetic category schema version.'),
  disposition: required('string', 'Must explicitly authorize sale.'),
  scenario: required('string', 'complete or ambiguous.'),
};

function operation(description, risk, params, run) {
  return { description, risk, params, run };
}

function inventoryView(item) {
  const reasons = blockers(item);
  return { mode: MODE, ...item, saleEligible: reasons.length === 0, blockers: reasons };
}

const operations = {
  fixture_schema: operation('Read the versioned synthetic category and price schema.', 'read', {},
    () => ({ mode: MODE, provider: PROVIDER, schemaVersion: SCHEMA_VERSION, categories, priceUnits: ['IRR', 'toman'] })),
  inventory_intake: operation('Add curated evidence references to a synthetic item generation.', 'act',
    { tenant, itemId, expectedGeneration, evidenceRefs: required('array', 'Opaque curated fixture evidence references.') },
    (store, args) => inventoryView(intake(store, args))),
  inventory_get: operation('Read synthetic evidence states and sale eligibility.', 'read',
    { tenant, itemId }, (store, args) => inventoryView(requireItem(store, args.itemId))),
  inventory_set_disposition: operation('Version a synthetic item disposition, reservation and explicit price.', 'act', {
    tenant, itemId, expectedGeneration, price,
    disposition: required('string', 'undecided, keep or sale.'),
    reservation: required('string', 'none, pending, provisional or confirmed.'),
  }, (store, args) => inventoryView(dispositionSet(store, args))),
  ad_draft: operation('Generate an offline Persian ad from known fixture evidence.', 'read', { tenant, itemId },
    (store, args) => adDraft(requireItem(store, args.itemId))),
  fixture_authorize: operation('Record explicit Chinvat approval of an exact synthetic sale intent.', 'act', intentParams,
    (store, args, ctx) => authorize(store, prepareIntent(args), ctx)),
  fixture_submit: operation('Record a simulated listing receipt or a reconciliation hold.', 'act', intentParams,
    (store, args) => submit(store, prepareIntent(args))),
  fixture_status: operation('Read the durable simulated receipt or reconciliation state.', 'read', { tenant, intentKey },
    (store, args) => fixtureStatus(store, args.intentKey)),
  fixture_inbound_event: operation('Run an in-process synthetic buyer inquiry fixture by selector.', 'act', {
    tenant, listingRef: required('string', 'Opaque completed fixture listing reference.'),
    topic: required('string', 'Fixture selector: price or availability.'),
  }, (store, args, ctx) => inboundFixture(store, args.listingRef, args.topic, ctx)),
  buyer_get: operation('Read scoped buyer inquiry metadata by opaque event reference.', 'read', { tenant, eventRef },
    (store, args) => buyerRecord(store, args.eventRef)),
  buyer_reply_draft: operation('Generate a Persian draft response in the fixture without delivery.', 'read', { tenant, eventRef },
    (store, args) => {
      const record = buyerRecord(store, args.eventRef);
      return replyDraft(record, requireItem(store, record.itemId));
    }),
};

const adapter = {
  name: 'divar',
  version: '0.1.0',
  description: 'Offline, provider-neutral resale fixture with evidence, human authorization and simulated receipts.',
  configSchema: [
    { key: 'tenant', label: 'Synthetic tenant', type: 'string', default: 'fx-tenant-demo' },
    { key: 'fixtureAuthorization', label: 'Local fixture authorization header', type: 'secret',
      help: 'Optional exact shared header value for local inbound fixture simulation. Supply only a synthetic value.' },
  ],
  activation: {
    kind: 'headless', note: 'Enable in a disposable Chinvat data directory at approve tier.',
    guide: 'modules/divar/README.md',
  },
  capabilities: () => Object.entries(operations).map(([name, { description, risk, params }]) => ({
    name, description, risk, params,
  })),
  async health(ctx) {
    scopedTenant(ctx.config.tenant ?? 'fx-tenant-demo');
    return ctx.db?.open
      ? { ok: true, detail: 'Offline synthetic fixture and shared SQLite available' }
      : { ok: false, detail: 'Shared SQLite unavailable' };
  },
  async invoke(name, args, ctx) {
    check(Object.hasOwn(operations, name), 'unknown_fixture_operation');
    const { params, run } = operations[name];
    shape(args, Object.keys(params));
    if (name === 'fixture_schema') return { output: run() };
    const store = scope(ctx);
    check(args.tenant === store.tenant, 'fixture_scope_mismatch');
    return { output: run(store, args, ctx) };
  },
};

export default adapter;
