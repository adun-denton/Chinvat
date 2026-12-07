const MODULE = 'android-fixture';
const OPERATION = 'fixture_snapshot';
const FIXTURE = 'mock-status-v1';
const ROLE = 'fixture_reader';
const CLAIM = 'android_fixture_nonce_consumed';
const SYNTHETIC_ALIAS = /^mock-[a-z0-9][a-z0-9-]{0,26}$/;
const NONCE = /^[a-f0-9]{32}$/;
const PARAMS = Object.freeze({
  principal: { type: 'string', required: true, description: 'Configured synthetic principal.' },
  tenant: { type: 'string', required: true, description: 'Configured synthetic tenant.' },
  device: { type: 'string', required: true, description: 'Allowlisted synthetic device alias.' },
  fixture: { type: 'string', required: true, description: 'Fixed fixture identifier.' },
  nonce: { type: 'string', required: true, description: 'Expected one-time synthetic session nonce.' },
});

class FixtureError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'FixtureError';
    this.code = code;
  }
}

function isAlias(value) {
  return typeof value === 'string' && value.length <= 32 && SYNTHETIC_ALIAS.test(value);
}

function isNonce(value) {
  return typeof value === 'string' && value.length === 32 && NONCE.test(value);
}

function hasScope(config) {
  return config?.role === ROLE && [config.principal, config.tenant, config.device].every(isAlias);
}

function sessionExpired(config) {
  return !Number.isSafeInteger(config.sessionExpiresAt) || config.sessionExpiresAt <= Date.now();
}

function validate(args, config) {
  if (!hasScope(config)) {
    throw new FixtureError('MOCK_UNAUTHORIZED', 'Synthetic role and scope must be configured.');
  }
  if (args === null || typeof args !== 'object' || Object.getPrototypeOf(args) !== Object.prototype ||
      Reflect.ownKeys(args).length !== Object.keys(PARAMS).length ||
      !Object.keys(PARAMS).every((key) => Object.hasOwn(args, key)) ||
      ![args.principal, args.tenant, args.device, args.fixture].every(isAlias) || !isNonce(args.nonce)) {
    throw new FixtureError('MOCK_INVALID_INPUT', 'Use the fixed request fields and bounded synthetic values.');
  }
  if (args.principal !== config.principal || args.tenant !== config.tenant ||
      args.device !== config.device || args.fixture !== FIXTURE) {
    throw new FixtureError('MOCK_UNAUTHORIZED', 'Request is outside the synthetic scope.');
  }
  if (!isNonce(config.sessionNonce) || args.nonce !== config.sessionNonce || sessionExpired(config)) {
    throw new FixtureError('MOCK_STALE_SESSION', 'Expected synthetic session is stale or missing.');
  }
}

function claimSnapshot(args, { db, jobId, config, signal }) {
  if (!jobId) throw new FixtureError('MOCK_UNAUTHORIZED', 'A tracked Chinvat job is required.');
  if (!db?.open || !signal || signal.aborted || typeof config.connected !== 'boolean') {
    throw new FixtureError('MOCK_TRANSPORT', 'Local fixture transport is unavailable.');
  }

  try {
    // The core job and approval bind the request. Its audit table records a durable claim,
    // including a disconnect, so the same nonce cannot later produce a snapshot.
    return db.transaction(() => {
      const job = db.prepare(`
        SELECT j.args_json FROM jobs j JOIN approvals a ON a.job_id = j.id
        WHERE j.id = ? AND j.module = ? AND j.operation = ? AND j.status = 'running'
          AND a.decision = 'approved' AND a.decided_via = 'dashboard'
      `).get(jobId, MODULE, OPERATION);
      if (!job || job.args_json !== JSON.stringify(args)) {
        throw new FixtureError('MOCK_UNAUTHORIZED', 'A matching local dashboard approval is required.');
      }
      if (sessionExpired(config)) {
        throw new FixtureError('MOCK_STALE_SESSION', 'Expected synthetic session is stale or missing.');
      }

      const claimData = JSON.stringify({ nonce: args.nonce });
      const previous = db.prepare('SELECT 1 FROM job_events WHERE kind = ? AND data_json = ? LIMIT 1')
        .get(CLAIM, claimData);
      if (!previous) {
        db.prepare('INSERT INTO job_events (job_id, ts, kind, data_json) VALUES (?, ?, ?, ?)')
          .run(jobId, Date.now(), CLAIM, claimData);
      }
      if (!config.connected) return 'disconnected';
      return previous ? 'replay' : 'snapshot';
    }).immediate();
  } catch (error) {
    if (error instanceof FixtureError) throw error;
    throw new FixtureError('MOCK_TRANSPORT', 'Local fixture transport is unavailable.');
  }
}

export default {
  name: MODULE,
  version: '0.1.0',
  description: 'MOCK ONLY. Read the fixed synthetic Android status fixture from an approved job.',
  configSchema: [
    { key: 'principal', label: 'Synthetic principal', type: 'string', required: true },
    { key: 'role', label: 'Synthetic role', type: 'string', required: true },
    { key: 'tenant', label: 'Synthetic tenant', type: 'string', required: true },
    { key: 'device', label: 'Synthetic device alias', type: 'string', required: true },
    { key: 'sessionNonce', label: 'Synthetic session nonce', type: 'string', required: true },
    { key: 'sessionExpiresAt', label: 'Synthetic session expiry (Unix milliseconds)', type: 'number', required: true },
    { key: 'connected', label: 'Simulated connection present', type: 'boolean', required: true },
  ],
  activation: {
    kind: 'headless',
    note: 'Enable only in a disposable local hub and approve each synthetic snapshot in the dashboard.',
    guide: 'modules/android-fixture/README.md',
  },
  capabilities() {
    return [{
      name: OPERATION,
      description: 'Read a fixed MOCK snapshot and consume its one-time synthetic nonce.',
      risk: 'act',
      params: PARAMS,
    }];
  },
  async health({ config }) {
    if (!hasScope(config)) return { ok: false, detail: 'MOCK: synthetic scope is unconfigured' };
    if (!isNonce(config.sessionNonce) || sessionExpired(config)) {
      return { ok: false, detail: 'MOCK: synthetic session is stale or missing' };
    }
    return config.connected === true
      ? { ok: true, detail: 'MOCK: synthetic connection present' }
      : { ok: false, detail: 'MOCK: synthetic connection unavailable' };
  },
  async invoke(operation, args, ctx) {
    if (operation !== OPERATION) {
      throw new FixtureError('MOCK_UNKNOWN_OPERATION', 'Only fixture_snapshot is supported.');
    }
    validate(args, ctx.config);
    const outcome = claimSnapshot(args, ctx);
    if (outcome === 'disconnected') {
      throw new FixtureError('MOCK_DISCONNECTED', 'Synthetic connection lost.');
    }
    if (outcome === 'replay') {
      throw new FixtureError('MOCK_REPLAY', 'Synthetic session nonce is already consumed.');
    }
    return {
      output: {
        mode: 'MOCK',
        readOnly: true,
        fixture: FIXTURE,
        correlationId: ctx.jobId,
        nonce: args.nonce,
        snapshot: { status: 'ready', revision: 1 },
      },
    };
  },
};
