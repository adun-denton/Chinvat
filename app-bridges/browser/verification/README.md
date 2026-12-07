# Browser bridge verification

Run from the Chinvat checkout root. The fixture and runner are standalone and use fresh temporary directories. A reachable Playwright installation and the standalone Chromium executable are required for the fixture smoke test. `CHINVAT_TEST_CHROMIUM` overrides the default executable path, `/usr/bin/chromium`.

```sh
node --test app-bridges/browser/verification/fixture.test.mjs
node app-bridges/browser/verification/bridge-contract.mjs app-bridges/browser/verification/candidate-adapter.mjs
```

The first command opens two fresh Chromium profiles and exercises the fixture directly through Playwright. It verifies cookie isolation, the asynchronously revealed labelled form, known upload and download bytes, and the fixture's counters. The second command checks the bridge's HTTP and MCP transports independently. The supplied adapter uses HTTP requests and the official MCP client through actual loopback sockets. Passing the fixture test establishes the test site's behavior. `npm test` in the browser package also runs `lifecycle.test.mjs`.

The suite binds two ephemeral ports on `127.0.0.1`. The allowed origin serves synthetic content and records successful form, upload, and guarded-action submissions. The second origin counts requests to a disallowed target and discards all request data. It is used for both direct navigation and a redirect from the allowed origin. Both servers close at the end of each run.

## Candidate adapter

Export an asynchronous `launchBridge(options)` function. It must start the actual candidate service, keep it on the supplied `bind` address, use the supplied test-owned `directory` for all temporary state, and select `chromiumPath`. Configure exactly the supplied `allowedOrigins`. Register the supplied `upload` as the only harness upload. Use the service's real approval policy to gate the action described by `approvalTarget`, which contains the fixture URL and the `Commit fixture action` locator. The adapter receives `transport` as `http` or `mcp`, including when a single underlying process supports both.

The returned bridge exposes these methods.

| Method | Expected behavior |
|---|---|
| `connect({principal, taskId})` | Return a client with real candidate credentials and task scope. Reuse the principal identity for `alpha` on both of its tasks. |
| `readLogs()` | Return uncensored service logs from the run as a string. Capture the candidate's actual operational output. |
| `close()` | Close all client connections and stop the service and its test-owned Chromium processes. |

A client exposes these methods.

| Method | Expected behavior |
|---|---|
| `openSession()` | Return the server-issued session ID as a string. |
| `closeSession(session)` | Request session closure on the native transport. |
| `command(session, action)` | Send an action on the native transport. Return visible text for `text`, and `{filename, bytes}` for `download`, with bytes as a `Buffer` or `Uint8Array`. |
| `decide(session, ticket, approve)` | Submit the actual decision through the candidate's approval surface. |
| `runApproved(session, ticket, action)` | Exercise the actual continuation or replay mechanism with that ticket. If deciding executes the pending action atomically, adapt the successful continuation and ensure that denial and replay checks still make real service requests. |

Command types are `navigate` with `url`, `click` and `text` with `locator`, `fill` with `locator` and `text`, `download` with `locator`, and `upload` with `locator` and `fixtureUpload: true`. A locator specifies a role and optional accessible name, or a label. The adapter can translate field names and decode native artifacts. It must pass the supplied session IDs through, use candidate decisions for policy and isolation, and make the requested calls even when a test expects rejection.

Normalize only observed service errors to `SCOPE_DENIED`, `NOT_FOUND`, `SESSION_CLOSED`, `NAVIGATION_DENIED`, `APPROVAL_REQUIRED`, `APPROVAL_DENIED`, `APPROVAL_INVALID`, or `APPROVAL_USED`. `APPROVAL_REQUIRED` must carry the native approval `ticket`. Preserve unexpected errors. Label an unsupported capability as such when reporting the result. The adapter is a test interface and does not define the bridge's public wire protocol.

The adapter uses distinct synthetic controller and approver credentials. It explicitly approves ordinary fixture writes through the real service, and exposes the guarded action's approval to the independent contract assertions. The suite does not test an actual human review interface, host egress enforcement, durable-host installation, or a live account.
