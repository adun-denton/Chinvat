# OP-DIVAR-01 offline resale pilot

Chinvat loads this provider-neutral drop-in module as `divar`. It starts disabled at the `approve` tier. Use a disposable Chinvat data directory with the module enabled for the synthetic tenant `fx-tenant-demo`, or run the test harness below. The fixture provider is `fixture-v1`, the category schema is `fixture-category-v1`, and simulated effects carry mode `sandbox_simulated`. The schema describes the test data only. It carries no Divar certification.

## Operations and approvals

Use the existing MCP tools `capabilities_describe`, `tasks_submit`, and `tasks_result`. Every data operation takes the configured synthetic `tenant`. Use asynchronous mode for acts which may wait for operator approval.

| Operation | Risk | Contract |
| --- | --- | --- |
| `fixture_schema` | read | Return the versioned category schema and accepted price units. |
| `inventory_intake` | act | Append allowed synthetic `evidenceRefs` for `itemId` at `expectedGeneration`. Start at 0. |
| `inventory_get` | read | Return a stable item ID, generation, evidence state, reservation, disposition, price and sale eligibility. |
| `inventory_set_disposition` | act | Set `disposition`, `reservation` and `price` at the expected generation. Use null for an unpriced item. |
| `ad_draft` | read | Build a deterministic Persian title and body from known fields and the recorded price. Omit unknown or conflicting fields, evidence references and buyer details. |
| `fixture_authorize` | act | Require a positive decision in Chinvat's approval ledger for this exact job and canonical sale intent. An autonomous job cannot create this authorization. |
| `fixture_submit` | act | Check exact authorization and current eligibility and record a simulated receipt or hold. |
| `fixture_status` | read | Look up the historical receipt or hold using the scoped `intentKey`. |
| `fixture_inbound_event` | act | Use `listingRef` and a `price` or `availability` selector to generate a synthetic inquiry in-process. |
| `buyer_get` | read | Read inquiry and buyer metadata through an opaque `eventRef`. |
| `buyer_reply_draft` | read | Render a Persian draft using the recorded topic and current known information. Return `draft_only`. |

Chinvat's normal tier rules apply to acts and reads. The sale flow has an additional gate. Route `fixture_authorize` through the hub's `approve` tier so the operator can approve a concrete intent. Submit with the same tenant, item, current generation, schema version, sale disposition, price amount, price unit, idempotency key and scenario. For example, this is a synthetic intent after setting the matching item price.

```json
{
  "tenant": "fx-tenant-demo",
  "itemId": "fx-item-audio",
  "expectedGeneration": 2,
  "schemaVersion": "fixture-category-v1",
  "disposition": "sale",
  "price": { "amount": 1200, "unit": "toman" },
  "intentKey": "fx-intent-demo",
  "scenario": "complete"
}
```

Price units are `IRR` for rials and `toman` for toman. The recorded amount and unit travel together through authorization, submission and drafts. The fixture does no conversion. Setting the disposition to `sale` leaves the operator authorization step pending. Changes to evidence, price, disposition or reservation create a new generation. An item is ineligible when reserved, unpriced, lacking required known facts, or assigned a disposition other than `sale`.

A receipt and its canonical intent are committed in one shared SQLite transaction. An exact replay returns the original historical receipt, including after a restart or subsequent change to the item. Reusing the key for different contents is a conflict. The fixture allows one submitted or held effect per scoped item. The explicit `ambiguous` scenario records a durable hold, without a listing reference, and `fixture_status` exposes that reconciliation is required. A held item stays blocked from new submissions and should be reviewed by an operator. The pilot has no release or override operation for a held effect.

## Synthetic observations and review

| Item | Evidence references |
| --- | --- |
| `fx-item-audio` | `fx-evidence-audio-label`, `fx-evidence-audio-inspection` |
| `fx-item-keyboard` | `fx-evidence-keyboard-label`, `fx-evidence-keyboard-note` |
| `fx-item-component` | `fx-evidence-component-placeholder` |

The fixture manifest makes evidence provenance explicit. A field is `known` with a value supported by one or more agreeing fixture references, `unknown` without an observation, or `conflicting` with references that disagree. The mock audio label observation was authored alongside the image. The mock keyboard intentionally disagrees on layout. The component placeholder has no hardware facts.

A separate visual reviewer should open the actual [mock-audio-label.svg](fixtures/mock-audio-label.svg) and return only the fixture evidence reference, visible label transcription, confidence (high, low, or unreadable), and any ambiguity. Record the reviewer identity and result privately with the evidence reference. Treat the label as a transcription task. Power, function, condition, ownership, specifications and compatibility require their own evidence. A generated manifest entry does not establish that a model inspected the image.

## PC retention checklist

Pending, provisional and confirmed reservations all block sale. The fixture always reserves its unverified PC component. A separate Council and human decision is required before clearing a real component for sale. Use these checks to assemble the decision record.

- Confirm exact CPU, motherboard revision and CPU support against the installed BIOS. Record the BIOS evidence and the boot result.
- Verify RAM type, DIMMs, supported speeds and slots. Confirm usable capacity and stability on the proposed retained build.
- Check GPU length, slot thickness, bracket, case clearances and display support. Verify PSU rating, usable headroom, power connectors and cable clearance for the actual load.
- Use an actual Garry's Mod run as the performance proxy. Record a repeatable map and scene, add-ons, resolution and settings, elapsed run time, frame rate or frame times, and any stutter or instability. Agree on the acceptance threshold before interpreting the measurement. No run or inventory check is part of this synthetic pilot.
- Bring the evidence, gaps, and performance outcome to the Council. Require a human to explicitly release a specific evidenced item and authorize its precise disposition and price. Leave every unresolved item on hold.

## Inbound simulation and data handling

The in-process simulator accepts a POST envelope with JSON UTF-8 bytes up to 2,048 bytes and a configured exact shared authorization value. It compares that value in constant time over fixed-size buffers. The value is a shared secret, not an HMAC. The helper has no public listener. Put only a generated fixture value in the private `fixtureAuthorization` module setting.

The allowlist covers the fixture tenant, provider, event type, topic, and opaque event, message, buyer and listing refs. The listing must have a completed receipt in the same scope. The event and message records commit together before acknowledgement. Identical deliveries are replays, and differing contents under a reused event or message ID cause a conflict. Buyer drafts omit identities and original message text. A generation change or reservation suppresses previously available price information.

Chinvat records submitted job arguments before adapter validation. Use only fixture selectors, typed synthetic values and opaque references in jobs. Keep raw webhook envelopes, secrets, photos, OAuth or email data, real seller data, buyer identities and message bodies outside job arguments, artifacts, audit logs and MSB. The raw simulation helper is intended for a trusted in-process caller and the disposable test harness.

## Provider API stubs and onboarding gate

The names below describe deferred contracts. The pilot implements their local fixture counterparts only.

| Future contract | Fixture counterpart |
| --- | --- |
| Obtain category capabilities and validation rules | `fixture_schema` |
| Create a listing from a versioned, explicitly approved intent | `fixture_authorize`, `fixture_submit` |
| Resolve or check the status of an effect | `fixture_status` |
| Receive an authorized event and resolve its opaque references | `fixture_inbound_event`, `buyer_get` |
| Prepare a reply for human review | `buyer_reply_draft` |

Official Kenar integration is blocked pending prior developer or support consultation and written confirmation of the required account grants. Confirm which use cases and business prerequisites apply to experimental access. Public documentation does not establish personal publishing eligibility. Exact account grants, production access and costs are unknown. Live drafting, publishing, sending, sign-in and enrollment are outside the fixture.

## Verification

Run from the repository root with Chinvat's project dependencies installed. The pilot harness uses real external loading, in-memory MCP, hub job policy and a disposable shared SQLite file. It exercises multiple categories, denial and explicit approval, stale versions, holds, unpriced items, concurrent duplicates, restart recovery, scoped inbound validation and deduplication, and both Persian buyer templates.

```powershell
npm run build
npm run smoke
npm test -w hub
node --test modules/highlevel/smoke.test.mjs
node --test modules/divar/smoke.test.mjs
```
