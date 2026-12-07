const categorySchema = {
  audio: {
    label: 'تجهیزات صوتی',
    fields: { model: 'مدل', condition: 'وضعیت', connection: 'اتصال' },
    required: ['model'],
  },
  peripheral: {
    label: 'لوازم جانبی رایانه',
    fields: { model: 'مدل', condition: 'وضعیت', layout: 'چیدمان' },
    required: ['model'],
  },
  pc_component: {
    label: 'قطعهٔ رایانه',
    fields: { model: 'مدل', condition: 'وضعیت' },
    required: ['model'],
  },
};

export const SCHEMA_VERSION = 'fixture-category-v1';
export const PROVIDER = 'fixture-v1';
export const MODE = 'sandbox_simulated';
export const MAX_PRICE = 1_000_000_000;
export const categories = Object.fromEntries(Object.entries(categorySchema).map(([key, value]) => [
  key, Object.freeze({ ...value, fields: Object.freeze(value.fields), required: Object.freeze(value.required) }),
]));
Object.freeze(categories);

const evidence = {
  'fx-evidence-audio-label': {
    itemId: 'fx-item-audio', category: 'audio', fields: { model: 'MOCK-AUDIO-17' },
  },
  'fx-evidence-audio-inspection': {
    itemId: 'fx-item-audio', category: 'audio',
    fields: { connection: 'سیمی', condition: 'خط‌وخش ظاهری در نمونهٔ آزمایشی' },
  },
  'fx-evidence-keyboard-label': {
    itemId: 'fx-item-keyboard', category: 'peripheral', fields: { model: 'MOCK-KEYS-21', layout: 'انگلیسی' },
  },
  'fx-evidence-keyboard-note': {
    itemId: 'fx-item-keyboard', category: 'peripheral', fields: { layout: 'فارسی' },
  },
  'fx-evidence-component-placeholder': {
    itemId: 'fx-item-component', category: 'pc_component', fields: {},
  },
};

export function check(condition, code) {
  if (!condition) throw new Error(code);
}

export function shape(value, keys) {
  check(value && typeof value === 'object' && !Array.isArray(value), 'invalid_fields');
  check(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)), 'invalid_fields');
}

export function scopedTenant(value) {
  check(typeof value === 'string' && /^fx-tenant-[a-z0-9]{1,24}$/.test(value), 'invalid_fixture_tenant');
  return value;
}

export function ref(value, pattern, code) {
  check(typeof value === 'string' && pattern.test(value), code);
  return value;
}

export const fixtureIds = Object.freeze({
  item: /^fx-item-(audio|keyboard|component)$/,
  key: /^fx-intent-[a-z0-9]{1,32}$/,
  listing: /^fx-listing-[a-f0-9]{32}$/,
  event: /^fx-event-[a-f0-9]{24}$/,
  message: /^fx-message-[a-f0-9]{24}$/,
  buyer: /^fx-buyer-[a-f0-9]{24}$/,
});

export function generation(value, min = 1) {
  check(Number.isSafeInteger(value) && value >= min, 'invalid_generation');
  return value;
}

export function price(value, nullable = false) {
  if (value === null && nullable) return null;
  shape(value, ['amount', 'unit']);
  check(Number.isSafeInteger(value.amount) && value.amount > 0 && value.amount <= MAX_PRICE, 'invalid_price_amount');
  check(['IRR', 'toman'].includes(value.unit), 'invalid_price_unit');
  return { amount: value.amount, unit: value.unit };
}

export function observe(itemId, refs) {
  check(Array.isArray(refs) && refs.length > 0 && refs.length <= Object.keys(evidence).length &&
    new Set(refs).size === refs.length, 'invalid_evidence_refs');
  for (const key of refs) {
    check(typeof key === 'string' && Object.hasOwn(evidence, key) && evidence[key].itemId === itemId, 'invalid_evidence_ref');
  }
  const category = evidence[refs[0]].category;
  const fields = Object.entries(categories[category].fields).map(([name]) => {
    const supporting = refs.filter((key) => Object.hasOwn(evidence[key].fields, name)).sort();
    const values = [...new Set(supporting.map((key) => evidence[key].fields[name]))].sort();
    if (values.length === 0) return [name, { state: 'unknown' }];
    if (values.length === 1) return [name, { state: 'known', value: values[0], evidenceRefs: supporting }];
    return [name, { state: 'conflicting', evidenceRefs: supporting }];
  });
  return { category, schemaVersion: SCHEMA_VERSION, evidenceRefs: [...refs].sort(), fields: Object.fromEntries(fields) };
}

export function blockers(item) {
  const reasons = [];
  if (item.reservation !== 'none') reasons.push('reserved');
  if (item.disposition !== 'sale') reasons.push('disposition_not_sale');
  if (item.price === null) reasons.push('unpriced');
  if (categories[item.category].required.some((key) => item.fields[key].state !== 'known')) reasons.push('required_evidence_missing');
  return reasons;
}

export function formatPrice({ amount, unit }) {
  const digits = String(amount).replace(/[0-9]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
  return `${digits} ${unit === 'IRR' ? 'ریال (IRR)' : 'تومان'}`;
}

export function adDraft(item) {
  const schema = categories[item.category];
  const model = item.fields.model.state === 'known' ? item.fields.model.value : null;
  const lines = ['پیش‌نویس آزمایشی'];
  for (const [name, label] of Object.entries(schema.fields)) {
    const field = item.fields[name];
    if (field.state === 'known') lines.push(`${label}: ${field.value}`);
  }
  if (item.price) lines.push(`قیمت: ${formatPrice(item.price)}`);
  return {
    mode: MODE,
    itemId: item.itemId,
    generation: item.generation,
    schemaVersion: item.schemaVersion,
    title: model ? `${schema.label} — ${model}` : schema.label,
    body: lines.join('\n'),
  };
}

export function replyDraft(record, item) {
  const lines = ['سلام، سپاس از پرسش شما.'];
  if (item.generation !== record.generation || blockers(item).length) {
    lines.push('در حال حاضر امکان تأیید وضعیت این مورد را ندارم.');
  } else if (record.topic === 'price') {
    lines.push(`قیمت ثبت‌شده در نمونهٔ آزمایشی ${formatPrice(item.price)} است.`);
  } else {
    lines.push('لطفاً جزئیات مورد نیاز را بفرمایید.');
  }
  return { mode: MODE, eventRef: record.eventRef, text: lines.join(' '), delivery: 'draft_only' };
}
