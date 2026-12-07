# Browser bridge measurements and benchmark plan

## Measured fixture comparison

Run `node verification/benchmark.mjs` from the package directory. Measured on Codex Cloud Default, Debian 13 x86-64, Node v24.22.3, Playwright 1.62.1 and standalone headless Chromium 156.0.8078.79. One warm-up trial per mode preceded six measured trials per mode, alternating order. All measured trials committed exactly one fixture action. No trial submitted the action before approval.

The timer covers fixture target identification through completion of the approved action on the loopback HTTP surface. It excludes creating the session, navigating to the fixture, verifying the final page and closing the session. Semantic trials counted four HTTP commands: locate, click proposal, synthetic approval, and approved click. Coordinate trials counted five: screenshot, artifact retrieval, visual click proposal, synthetic approval, and approved visual click. The coordinate was fixed from the fixture's known layout. The bridge retrieved a 7,778-byte PNG in each coordinate trial and checked the pixels again before clicking.

| Trial | Semantic ms | Semantic calls | Coordinate ms | Coordinate calls |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 305.123 | 4 | 200.303 | 5 |
| 2 | 231.367 | 4 | 211.146 | 5 |
| 3 | 227.343 | 4 | 243.671 | 5 |
| 4 | 263.853 | 4 | 219.934 | 5 |
| 5 | 212.130 | 4 | 258.628 | 5 |
| 6 | 231.388 | 4 | 228.732 | 5 |

This comparison measures a single predetermined button and automated synthetic review on one host. It provides no estimate of inference tokens, human review time, or success or latency across other pages.

## Follow-up benchmark plan

Use the same standalone Chromium executable, synthetic fixture, bridge commit, lockfile, and host for the HTTP and MCP runs. Record the host or Cloud runtime, CPU and memory allocation if available, Node and Chromium versions, the Playwright package version, and headed or headless mode. Record the same identifiers when repeating the benchmark on a durable host.

1. For each transport, measure 10 cold trials from service launch to candidate readiness and then from the first session request to a visible fixture page. Start a fresh service and test-owned profile in each trial. Report both intervals.
2. Run five unmeasured warm-up iterations per transport. In one running service, measure 50 successful samples for each operation: opening a session, same-origin navigation, labelled form reveal and fill, download receipt and verification, upload submission and confirmation, and closing a session. Take start and end times in the transport client with `performance.now()`. Give each synthetic run its own session and record failures and timeouts separately from successful latency samples.
3. Repeat the warm workload with two concurrent clients and separately measure a blocked redirect and the time to refuse an unapproved action. Start the approval continuation timer only after submitting the synthetic decision. Record requests received at the denied origin and committed action count alongside latency. Both are correctness controls.
4. Alternate HTTP and MCP run order. Report sample count, error count, p50, and p95 in milliseconds for each operation and transport. Compute percentiles by nearest rank from sorted successful samples. Record errors separately and retain their count when reporting the rate. Report raw samples with only timings, operation names, synthetic run IDs, and outcomes.

No acceptance thresholds have been established. Use a dedicated benchmark run for the broader workloads above.
