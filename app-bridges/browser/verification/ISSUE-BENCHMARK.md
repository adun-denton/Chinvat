# Response-first issue snapshot measurement

Run `node verification/issue-benchmark.mjs` from the browser package. The checked-in [raw samples](issue-benchmark-samples.jsonl) were collected on Codex Cloud Default with Debian 13 x86-64, Node v24.22.3, Playwright 1.62.1, and standalone headless Chromium 156.0.8078.79.

The job was to read one complete issue and its comments on the same authorized fixture. Three issue numbers, including two with the exact same title and one with no comments, ran across both list and card layouts, both ascending and descending issue/comment order, and two rounds. This produced 24 paired jobs. Within each pair the harness alternated which method ran first. One warm-up per method was excluded.

Each timed run started with the same authenticated session and the primary tab at the neutral fixture account page. The timer covers public HTTP command marshaling, transport, bridge processing, and client decoding or deterministic DOM parsing. Fixture startup, synthetic sign-in, navigation back to the neutral page, cleanup, and final expected-output assertions are outside the timer.

- The response-first run used one `issue_snapshot_v1` HTTP command. It made one named fixture GET and no DOM fixture reads.
- The DOM baseline used six governed HTTP commands: navigate the issue index, locate an exact link by issue number, propose the click, approve it with the synthetic reviewer, execute it, and inspect the issue page. It made two fixture UI reads and no fixture export calls. The client parsed the displayed identifiers and comment pairs, then sorted by numeric comment ID. Both methods had to match independent expected issue IDs, comment IDs, and field values.
- Returned bytes count the actual HTTP response bodies for all timed commands, including the DOM approval-required response. They exclude request bodies and HTTP headers. Response-first bytes include the provenance and evidence envelope. Percentiles use nearest rank on successful times.

Both paths execute deterministic local code with no model credentials or inference adapters. Zero model calls were made. These measurements cover one fixture, one host, pre-authorized sessions, and automated synthetic review. They do not estimate model token savings, human time, or live provider behavior.

## Results

| Method | Correct / measured | Failed | p50 (ms) | p95 (ms) | Commands per run | Returned bytes per run | Total returned bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Response-first | 24 / 24 | 0 | 87.795 | 101.194 | 1 | 477–643 | 13,536 |
| Deterministic DOM | 24 / 24 | 0 | 182.477 | 208.000 | 6 | 1,119–1,328 | 29,520 |

All 24 pairs matched the expected issue and comment IDs. The two methods issued 24 and 144 timed public commands respectively.

## Qualification boundaries

The regression run passed 10 fixture, lifecycle, and issue-snapshot test entries and 16 HTTP and MCP contract entries. It checks authorization and ownership denial, source opt-in, schema drift, wrong identity, duplicate and excessive comments, reserved-route denial, response limits, same- and cross-origin redirects, clean profile reattachment, and absence of DOM fallback on failure. A live sanctioned provider read, provider permissions and rate limits, host egress enforcement, and live operating costs remain unqualified.
