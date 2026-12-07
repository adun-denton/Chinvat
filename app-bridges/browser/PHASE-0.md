# CHINVAT-BROWSER-BRIDGE-01 · Environment preflight

Date: 2026-12-07. Baseline: `4504b118a2cdd259faab625a9c8214cd6067e79d`. These are environment findings, not acceptance of the implementation.

| Question | Evidence and result |
| --- | --- |
| Supported control of Dot's browser | Its managed Chrome exposes documented tab controls, semantic Playwright-style locators and DOM snapshots, accessibility observations, screenshots, and manual takeover. These worked in earlier synthetic Workspace Studio checks. This is a platform-provided control surface, not an externally accessible CDP/WebDriver endpoint or a dependency of the bridge. |
| Inspect the managed browser process or use its profile in an independent service | Not attempted: no supported shell contract or profile export was established. Managed sign-in was usable across observed Dot turns through the managed browser only. Do not copy its cookies, profiles or credentials. |
| Independent runtime on Dot Cloud | Node 24, npm, Python and a bundled Playwright library were present. Dot-side independent Chromium launch failed because the installed wrapper's executable was missing; the standalone Playwright binary was absent and the supported Chromium download returned HTTP 403. No sandbox or egress bypass was attempted. Dot Cloud is not the independent-browser qualification host. |
| Independent runtime on Codex Cloud | A delegated Sol High task verified Linux, Node 24, Chromium 156 and Playwright 1.62, opened a fresh scratch profile, read a synthetic loopback page through Chromium and Node, then closed the listener and browser. A subsequent connection was refused. Public Git read and scratch clone worked; npm registry access worked in the task. |
| Local HTTP or MCP server | A Dot-side synthetic loopback HTTP test returned 401 without a bearer and 200 with a per-run bearer. Codex separately verified its own loopback server and browser. These checks do not qualify the final MCP API or expose a public port. |
| Can a second agent attach? | No live cross-environment route was established in preflight. Distinguish two authorized client identities over a loopback test from two independently scheduled agents with a protected path to a durable host. |
| What survives task termination or reboot? | No deliberate Dot reboot or managed browser restart; no evidence of shared persistent Codex browser profiles. Published environment settings describe setup for new task workspaces, not a general browser session store. Use a user-owned profile directory on a dedicated persistent host, not a task's scratch checkout. |
| GitHub | Public read and feature-branch creation verified. The Codex shell's authenticated GitHub probe returned 401; authorized writes use the GitHub connector, or supply an export for it. No main-branch writes. |
| Persistent deployment target | Infomaniak/Windows deployment, TLS/private networking, secure authentication takeover, restart durability, and cross-agent access remain unverified. No remote service or debug port was exposed. |

## Constraints for the prototype

Use Playwright with isolated owned profiles and a governed HTTP/MCP command surface. Keep controls, artifacts, and approval state outside Git. Tests must use synthetic fixtures unless the owner supplies a separate dedicated test account; Google provider eligibility, login persistence, and Studio behavior are separate acceptance checks. Use deny-by-default origin policy plus host egress controls; browser routing is not a network sandbox.

References: [OpenAI Codex Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments), [OpenAI browser documentation](https://learn.chatgpt.com/docs/browser), [Playwright BrowserType](https://playwright.dev/docs/api/class-browsertype).
