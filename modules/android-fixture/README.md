# Android status fixture (MOCK ONLY)

`android-fixture` is a drop-in Chinvat module for testing the job and approval path that could support Divar. Its only operation, `fixture_snapshot`, reads a fixed synthetic status panel in process. The module is disabled by default. Use a disposable local hub and synthetic values exclusively.

## Request and approval

Enable `android-fixture` with tier `approve` in the disposable hub. Its module configuration takes exactly one synthetic `principal`, `tenant`, and `device` alias, plus `role: "fixture_reader"`, `sessionNonce`, `sessionExpiresAt` (Unix milliseconds in the future), and `connected` (boolean). Select a fresh 32-character lowercase hex nonce for each synthetic session. Keep instance aliases local. Aliases are lowercase ASCII, begin with `mock-`, and are at most 32 characters long. The fixture is fixed at `mock-status-v1`.

Submit through MCP `tasks_submit` in async mode. These values are synthetic examples.

```json
{
  "module": "android-fixture",
  "operation": "fixture_snapshot",
  "mode": "async",
  "args": {
    "principal": "mock-fixture-reader",
    "tenant": "mock-tenant",
    "device": "mock-device",
    "fixture": "mock-status-v1",
    "nonce": "11111111111111111111111111111111"
  }
}
```

The job starts at `waiting_approval`. Match the exact arguments in the local dashboard approval and then retrieve `tasks_result` with the returned job ID. The core records the approval for that job. The module checks that approval and the local role, scope, and nonce before claiming the event. The capability has `act` risk because it consumes a synthetic nonce in the core job audit. Its returned snapshot is read-only.

`result.output` has six allowed fields. This receipt was observed in the Windows integration run.

```json
{
  "mode": "MOCK",
  "readOnly": true,
  "fixture": "mock-status-v1",
  "correlationId": "af924a00-78ea-4cd3-8dba-a3647cb9aafc",
  "nonce": "11111111111111111111111111111111",
  "snapshot": { "status": "ready", "revision": 1 }
}
```

`correlationId` is the Chinvat job ID, and `nonce` echoes the expected session nonce. Adapter failures surface as a stable code at the start of the core job's `error` string, with a null result. `MOCK_INVALID_INPUT` covers shape and size, `MOCK_UNAUTHORIZED` covers the local grant, scope and approval, `MOCK_STALE_SESSION` covers expired or mismatched sessions, `MOCK_REPLAY` covers a consumed nonce, `MOCK_DISCONNECTED` covers simulated link loss, and `MOCK_TRANSPORT` covers unavailable local state. The core rejects unknown operations before dispatch. The adapter also rejects them if invoked directly.

The audit on the same SQLite database preserves the one-time claim across restarts and competing jobs. An approved call that observes `connected: false` records the loss and returns `MOCK_DISCONNECTED`. Recovery requires a fresh nonce and expiry, `connected: true`, and fresh approval. If the hub stops after consuming a nonce and before recording the job result, use a fresh synthetic session. The core stores submitted arguments before dispatch. Use synthetic inputs even for rejected jobs. The role is a trusted local fixture grant. Chinvat's shared hub authorization supplies no individual caller identity, so this module is scoped to a disposable hub operated by one local approver.

## Verification and gate status

From the repository root with the existing Chinvat dependencies available, run these commands. The fixture suite boots the real Hub against temporary data, loads just the external fixture through the registry, uses the in-memory MCP transport, and applies approval through the core job engine with the dashboard approval channel. It checks zero subprocess or network attempts and runs with every other worker disabled. No HTTP listener or model is involved.

```powershell
npm run build
node --test modules/android-fixture/smoke.test.mjs
node --test hub/dist/tests/auth.test.js hub/dist/tests/jobs-claim.test.js modules/highlevel/smoke.test.mjs
```

| Gate | Scope and observed result |
| --- | --- |
| 0 | Windows tool presence only. The requested Windows Home PC reported Windows 11 Pro, build 26300, Node v24.16.0 and Git 2.54.0.windows.1. ADB, scrcpy, and Appium did not resolve on `PATH` or at the standard locations checked. Presence checks were file and command lookups. |
| 1 | Local MOCK run on that PC. Hub and dashboard built. The fixture suite, run with `--test-isolation=none`, reported `tests 7`, `pass 7`, `fail 0`. Core auth and job claim plus the neighboring drop-in suite reported `tests 24`, `pass 24`, `fail 0`. The simulated loss returned `MOCK_DISCONNECTED: Synthetic connection lost.` and a freshly approved nonce then succeeded. The repo-wide smoke script was skipped because its built-in probes contact local Ollama and run shell commands. |
| 2 | Deferred behind separate approval. USB-only evaluation of an isolated test app on supported stock Android or POCO, with native authorization and scope guards. scrcpy may be considered separately for optional human-only viewing. |
| 3 | Deferred behind separate approval. App-specific capabilities with their own guards and evidence. |

The Windows run used existing dependencies copied into the isolated checkout. Phone actions, APK and device inventory, and the structured-versus-visual benchmark are deferred. The fixture has no visual path. `MOCK` receipts describe only the fixed in-process fixture, including when it simulates connection loss.
