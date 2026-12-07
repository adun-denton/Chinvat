# HTTP and MCP API

Bind is always `127.0.0.1`. The service verifies the literal listener authority in the HTTP Host header and rejects foreign Origin headers. Supply the configured bearer on every request. Its principal, role, and allowed task IDs come from server configuration.

## Transports

- `GET /health` returns `{"ok":true}` to authenticated callers.
- `POST /v1/command` takes `{"operation":"list_sessions","arguments":{"taskId":"synthetic-task"}}`. Send JSON with `Content-Type: application/json`. A successful call returns `{"ok":true,"requestId":"…","result":{…}}`.
- `POST /mcp` is stateless Streamable HTTP in JSON response mode. Use an MCP client to initialize, list tools, and call the same named operations. The TypeScript SDK negotiates the protocol version. The MCP client sends the standard JSON and event-stream Accept values. GET and DELETE on this endpoint return HTTP 405 because this server provides no standalone SSE stream or persistent MCP transport session. The bridge's browser sessions are distinct from the MCP transport. This local prototype uses an operator-provisioned bearer and does not implement OAuth discovery.

MCP tool responses carry the same envelope in `structuredContent` and as JSON text for clients that only support content blocks. A failed tool call sets `isError: true`. Transport and protocol errors use HTTP status and the SDK's JSON-RPC behavior. JSON requests are bounded to 128 KiB. The MCP tool registry exposes machine-readable input schemas.

## Operations

The base argument for controller calls is `taskId`. Session calls also require `sessionId`. Tab calls require `tabId`. All generated IDs are opaque UUIDs. Caller-supplied task IDs are scoped names of up to 64 letters, digits, underscores, or hyphens.

| Operation | Arguments beyond the applicable scope | Result |
| --- | --- | --- |
| `list_sessions` | Task only | Owned live sessions and persistent profile IDs. |
| `create_session` | `persistence?: "isolated" \| "persistent"` | Default isolated is removed on close. Persistent returns a profile ID. Both provide session and primary tab IDs. |
| `attach_session` | Exactly one of `sessionId` or `profileId` | Return an owned live session or start a new session over an owned inactive profile. |
| `list_tabs` | Session only | The primary tab and current origin/path. Popups are closed. |
| `navigate` | `url` | Navigate to an explicit same-origin HTTP URL. Server redirects are rejected. |
| `inspect_page` | Tab only | Bounded title, location, and visible text marked as untrusted webpage data. Query and fragment are omitted from location. |
| `inspect_accessibility_tree` | Tab only | Bounded Playwright ARIA snapshot marked as untrusted webpage data. |
| `issue_snapshot_v1` | Session, `source: "synthetic_issues_v1"`, integer `issueNumber` | Read a typed issue snapshot from the explicitly configured, authenticated synthetic source. [Schema and source errors](ISSUE-SNAPSHOT.md). |
| `locate_element` | `locator`, optional `timeoutMs` | Bounded text and an opaque handle to one matching element. |
| `wait` | `locator`, optional `timeoutMs` and `state` | Wait for `visible` (default) or `hidden`. |
| `click` | `elementId`, optional `approvalId` | Approved click on the verified element. |
| `fill` | `elementId`, `text`, optional `approvalId` | Approved 1,024-character text fill into a permitted input or textarea. |
| `select` | `elementId`, `label`, optional `approvalId` | Approved native select by exact option label. |
| `screenshot` | Tab only | A scoped 800×600 PNG artifact reference. |
| `stage_upload` | Session, `filename`, `base64` | Check and admit an in-memory UTF-8 text artifact up to 64 KiB. |
| `download` | `elementId`, optional `approvalId` | Approved click awaiting a checked text download, returned as an artifact reference. |
| `upload` | `elementId`, `artifactId`, optional `approvalId` | Approved selection of a staged artifact in a file input. Any submit click needs its own approval. |
| `read_artifact` | Session, `artifactId` | Return checked filename, MIME type, and base64 bytes. |
| `visual_click` | `screenshotId`, `x`, `y`, optional `approvalId` | Optional approved click on a matching screenshot. Disabled by default. |
| `close_session` | Session only | Close the browser, release its writer lease, and discard session references and artifacts. |
| `get_approval` | Session, `approvalId` | Approver-only lookup of the proposed operation, bounded arguments, and target context. Treat site-provided details as untrusted. |
| `decide_approval` | Session, `approvalId`, boolean `approve` | Record the scoped operator decision. Execution requires a separate exact replay by the controller. |

Use `{"label":"Task note"}` or `{"role":"button","name":"Save task note"}`. Label and supplied accessible name match exactly. A role-only selection must be unique. Element handles expire on navigation or bounded cache eviction, and stale or changed elements are refused. Waits are bounded to 100–5,000 ms, with a 3,000 ms default. One operation may be in flight per session.

All six input and transfer operations require approval even on the synthetic site. The first invocation returns HTTP 409 with `{"ok":false,"requestId":"…","error":{"code":"APPROVAL_REQUIRED","approvalId":"…"}}`. An authorized operator reviews and decides through the approver interface. Within 60 seconds, repeat the identical command with `approvalId`. The ticket is single use, including when execution fails. Review and execution use the same principal, task, session, and page context. The browser bridge cannot tell whether a generic click is irreversible, so ordinary clicks follow this rule too.

Common codes include `INVALID_INPUT`, `UNAUTHENTICATED`, `FORBIDDEN`, `SCOPE_DENIED`, `NOT_FOUND`, `NAVIGATION_DENIED`, `ELEMENT_UNAVAILABLE`, `APPROVAL_REQUIRED`, `APPROVAL_DENIED`, `APPROVAL_INVALID`, `APPROVAL_USED`, `ARTIFACT_INVALID`, `PROFILE_IN_USE`, `BROWSER_CLOSED`, `BUSY`, `LIMIT_EXCEEDED`, and `SERVICE_ERROR`. A conflicting or stale service-root lease produces `LEASE_EXISTS` at startup. Operations emit metadata-only JSON audit events correlated by `requestId`.
