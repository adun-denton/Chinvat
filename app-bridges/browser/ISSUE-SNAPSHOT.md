# Synthetic issue snapshot

The council chose a typed, response-first read from a documented representation. Stable identifiers and a closed schema make the result independent of presentation and let the bridge refuse unexpected responses. Existing semantic and visual commands remain available for separately governed observation and manual fallback. This operation has no automatic fallback.

## Usage

Start the [owned loopback fixture](verification/README.md) through the test harness and set `"issueSource": "synthetic_issues_v1"` alongside its origin in the bridge config. The source is disabled by default. Create or attach an owned session and navigate its primary tab to the configured fixture origin. Use the fixture's synthetic sign-in flow with the existing approval policy. The issue fixture authorizes only its Alpha test account.

For a separate manual fixture process, run this from the browser package and use the printed origin. Stop it with Ctrl-C after the check.

```sh
node --input-type=module -e 'import { startFixture } from "./verification/fixture.mjs"; const fixture = await startFixture(); console.log(fixture.origin)'
```

Send the following JSON with the existing controller bearer to `POST /v1/command`. Replace the sample session UUID with the returned session ID.

```json
{
  "operation": "issue_snapshot_v1",
  "arguments": {
    "taskId": "synthetic-issue-task",
    "sessionId": "00000000-0000-4000-8000-000000000000",
    "source": "synthetic_issues_v1",
    "issueNumber": 102
  }
}
```

MCP clients call the `issue_snapshot_v1` tool with the same arguments. Its schemas reject unknown fields. The task and session must belong to the controller. Issue numbers are integers from 1 through 999,999. The client cannot choose destinations, methods, headers, locators, scripts, or timeouts.

## Capability and limits

The registered binding makes one GET to `/__chinvat/issue-snapshot/v1/issues/{issueNumber}`, a fixture-owned representation with media type `application/vnd.chinvat.synthetic-issue+json` and body version `1`. The bridge serves a script-free internal page in the existing Chromium context. The same outbound route guard allows the exact matching fetch only from that private page. Chromium applies its existing same-origin credential rules. The adapter neither reads nor exports the browser's credentials. The public navigation path also rejects the reserved fixture prefix.

Success returns only `contentTrust`, `source`, `issue`, and `evidence` within the existing result envelope. The issue projection contains `id`, `number`, `title`, `state`, `body`, and `comments`. Comments have an `id` and `body`, are unique and bound to the requested issue, and sort by numeric comment ID. Bodies are capped at 400 characters and titles at 100. This is a single complete page with at most eight comments. The bridge rejects overflow instead of returning a partial snapshot. The response digest covers received representation bytes. It supports correlation through the envelope's audit `requestId` and does not attest to the source's truthfulness. Titles and bodies are untrusted data.

The fetch refuses redirects and uses a two-second response deadline. The internal page navigation has a separate two-second deadline. The adapter accepts at most 8,192 decoded response bytes and reads at most one extra byte to detect overflow. Chromium and the OS may buffer network chunks before delivery. Raw responses, cookies, headers, and fields outside the closed schema are absent from the result and audit. A schema mismatch, authorization failure, missing issue, redirect or limit failure ends the operation. The bridge does not retry or switch to DOM.

| Source result | Command code | HTTP |
| --- | --- | ---: |
| Disabled source | `ISSUE_SOURCE_DISABLED` | 403 |
| Source 401 or 403 | `ISSUE_UNAUTHORIZED` | 403 |
| Source 404 | `ISSUE_NOT_FOUND` | 404 |
| Redirect | `ISSUE_REDIRECT_DENIED` | 403 |
| Wrong media type, invalid schema, overflow of comment count or mismatched identity | `ISSUE_RESPONSE_INVALID` | 502 |
| Response exceeds the byte ceiling | `ISSUE_RESPONSE_TOO_LARGE` | 502 |
| Transport failure or unexpected source status | `ISSUE_SOURCE_UNAVAILABLE` | 502 |
| Shell or fetch deadline expires | `ISSUE_TIMEOUT` | 504 |

Existing transport and scope failures keep their existing codes. MCP exposes command errors through `isError` and the same result envelope.

## Permission and operational posture

This binding is qualified for a synthetic local origin only. Register the owned fixture explicitly and retain the bridge's loopback and native sandbox defaults where supported. Browser origin and route checks do not replace OS egress controls. The benchmark uses an already-authorized synthetic session and calls deterministic code without model adapters or credentials. The approved fixture sign-in is setup and is outside the timed comparison. See the [measurement report](verification/ISSUE-BENCHMARK.md).

Chinvat owns mission identity, durable state, retry, deduplication, approval policy and acceptance. The bridge owns the registered source binding, browser session and per-call evidence. This slice does not add a job engine or resolve broader architecture acceptance.

A live read-only qualification needs separate repo consent, a vetted transport and test identity, an approved origin and egress policy, and captured permission and cost evidence. Build a separate sanctioned adapter using GitHub's documented issue and comment reads. Verify the repository scope, supported permissions, returned identity, pagination, rate limits and authorization-denial behavior on that repo. Do not treat the synthetic run as proof of provider eligibility, operational cost or permission. [GitHub issue read](https://docs.github.com/en/rest/issues/issues#get-an-issue), [GitHub comment list](https://docs.github.com/en/rest/issues/comments#list-issue-comments).
