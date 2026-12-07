import { createHash, timingSafeEqual } from 'node:crypto';
import { MODE, check, fixtureIds, ref, shape } from './model.mjs';
import { findListing, scope, transaction } from './store.mjs';

export const MAX_EVENT_BYTES = 2048;
const topics = ['price', 'availability'];
const eventFields = ['tenant', 'provider', 'type', 'eventRef', 'messageRef', 'listingRef', 'buyerRef', 'topic'];

function secretBuffer(value) {
  if (typeof value !== 'string' || !/^[!-~][ -~]{22,254}[!-~]$/.test(value)) return null;
  const padded = Buffer.alloc(258);
  padded.writeUInt16BE(value.length);
  padded.write(value, 2, 'ascii');
  return padded;
}

function response(status, details) {
  return { status, mode: MODE, ...details };
}

function messageByEvent({ db, tenant, provider }, eventRef) {
  return db.prepare(`
    SELECT e.event_ref AS eventRef, m.message_ref AS messageRef, m.listing_ref AS listingRef,
      m.buyer_ref AS buyerRef, m.topic
    FROM divar_fixture_events e JOIN divar_fixture_messages m USING (tenant, provider, message_ref)
    WHERE e.tenant = ? AND e.provider = ? AND e.event_ref = ?
  `).get(tenant, provider, eventRef);
}

function messageByRef({ db, tenant, provider }, messageRef) {
  return db.prepare(`
    SELECT message_ref AS messageRef, listing_ref AS listingRef, buyer_ref AS buyerRef, topic
    FROM divar_fixture_messages WHERE tenant = ? AND provider = ? AND message_ref = ?
  `).get(tenant, provider, messageRef);
}

function matches(saved, incoming) {
  return ['messageRef', 'listingRef', 'buyerRef', 'topic'].every((key) => saved[key] === incoming[key]);
}

function persist(store, event) {
  const { db, tenant, provider } = store;
  return transaction(store, () => {
    const previousEvent = messageByEvent(store, event.eventRef);
    if (previousEvent) {
      return matches(previousEvent, event)
        ? response(200, { state: 'replay', eventRef: event.eventRef })
        : response(409, { error: 'event_id_conflict' });
    }
    const previousMessage = messageByRef(store, event.messageRef);
    if (previousMessage && !matches(previousMessage, event)) return response(409, { error: 'message_id_conflict' });
    if (!findListing(store, event.listingRef)) return response(404, { error: 'unknown_fixture_listing' });
    if (!previousMessage) {
      db.prepare(`
        INSERT INTO divar_fixture_messages (tenant, provider, message_ref, listing_ref, buyer_ref, topic)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(tenant, provider, event.messageRef, event.listingRef, event.buyerRef, event.topic);
    }
    db.prepare(`
      INSERT INTO divar_fixture_events (tenant, provider, event_ref, message_ref) VALUES (?, ?, ?, ?)
    `).run(tenant, provider, event.eventRef, event.messageRef);
    return response(previousMessage ? 200 : 201, { state: previousMessage ? 'replay' : 'accepted', eventRef: event.eventRef });
  });
}

/** In-process fixture validator. Its request envelope never enters Chinvat jobs or a listener. */
export function receiveFixtureEvent(request, ctx) {
  if (request?.method !== 'POST') return response(405, { error: 'method_not_allowed' });
  const expected = secretBuffer(ctx.config.fixtureAuthorization);
  if (!expected) return response(503, { error: 'fixture_authorization_unconfigured' });
  const supplied = secretBuffer(request.authorization);
  if (!supplied || !timingSafeEqual(expected, supplied)) return response(401, { error: 'invalid_authorization' });
  if (typeof request.contentType !== 'string' || !/^application\/json(?:; charset=utf-8)?$/i.test(request.contentType)) {
    return response(415, { error: 'unsupported_content_type' });
  }
  const body = request.body;
  if (!Buffer.isBuffer(body)) return response(400, { error: 'invalid_fixture_payload' });
  if (body.length > MAX_EVENT_BYTES) return response(413, { error: 'fixture_payload_too_large' });

  let event;
  try {
    event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    shape(event, eventFields);
    check(event.type === 'buyer_inquiry' && topics.includes(event.topic), 'invalid_fixture_event_type');
    ref(event.eventRef, fixtureIds.event, 'invalid_event_ref');
    ref(event.messageRef, fixtureIds.message, 'invalid_message_ref');
    ref(event.buyerRef, fixtureIds.buyer, 'invalid_buyer_ref');
    ref(event.listingRef, fixtureIds.listing, 'invalid_listing_ref');
  } catch {
    return response(400, { error: 'invalid_fixture_payload' });
  }
  try {
    const store = scope(ctx);
    if (event.tenant !== store.tenant || event.provider !== store.provider) {
      return response(403, { error: 'fixture_scope_mismatch' });
    }
    return persist(store, event);
  } catch {
    return response(503, { error: 'fixture_inbound_unavailable' });
  }
}

function generatedRef(kind, seed) {
  return `fx-${kind}-${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`;
}

export function inboundFixture({ tenant, provider }, listingRef, topic, ctx) {
  ref(listingRef, fixtureIds.listing, 'invalid_listing_ref');
  check(topics.includes(topic), 'unknown_inbound_fixture');
  const seed = JSON.stringify([tenant, provider, listingRef, topic]);
  const result = receiveFixtureEvent({
    method: 'POST', contentType: 'application/json', authorization: ctx.config.fixtureAuthorization,
    body: Buffer.from(JSON.stringify({
      tenant, provider, type: 'buyer_inquiry', listingRef, topic,
      eventRef: generatedRef('event', seed),
      messageRef: generatedRef('message', seed),
      buyerRef: generatedRef('buyer', JSON.stringify([tenant, provider, listingRef])),
    })),
  }, ctx);
  check(result.status < 400, result.error);
  return result;
}

export function buyerRecord(store, eventRef) {
  ref(eventRef, fixtureIds.event, 'invalid_event_ref');
  const exists = store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'divar_fixture_events'").get();
  const record = exists && messageByEvent(store, eventRef);
  check(record, 'unknown_fixture_event');
  return { mode: MODE, ...record, ...findListing(store, record.listingRef) };
}
