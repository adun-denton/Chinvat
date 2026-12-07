# Durable host notes

Run this prototype on an operator-approved host that can supervise a long-running Node process and standalone Chromium. Verify the candidate's Node and Playwright versions and Chromium compatibility from the exact feature commit and lockfile on that host. The current Default Cloud task can run loopback tests. The deployment host and durable storage need a separate check on the intended machine.

## Infomaniak Linux

On a separately approved Infomaniak Linux host, place the release checkout and state on operator-owned storage that survives an ordinary service restart. Install compatible Node.js and Chromium using approved package sources. Create a dedicated unprivileged service account and restrict the config and state directories to it. Point the local service manager at `node server.mjs /absolute/private/config.local.json` in the package directory with a graceful SIGTERM timeout. Keep Chromium sandboxing enabled and verify it under the service user. Establish a default-deny egress boundary for that service process tree, with the synthetic endpoint explicitly permitted. Keep the bridge listener on loopback and run qualification on the host itself. No Infomaniak instance, storage volume, network policy or runtime credentials were provisioned or verified.

## Windows

Use a dedicated Windows service account and a standalone Chromium executable in an operator-approved installation. Set `chromiumPath` and `dataDir` to absolute paths under that account's permissions, escaping backslashes in JSON. Put private config and state under restrictive NTFS permissions. Run the package with a Windows process supervisor that can stop the service and its owned Chromium process tree cleanly. Verify graceful stop and profile reopening on Windows before enabling auto-start. The Linux SIGKILL test is skipped on Windows and does not establish Windows crash behavior.

```powershell
Set-Location app-bridges/browser
$env:CHINVAT_TEST_CHROMIUM = 'C:\approved\chromium\chrome.exe'
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

## Local Codex fallback

For synthetic testing in Codex Cloud, use the feature checkout, private temporary directories and the verified standalone `/usr/bin/chromium`. Run `npm test` in the package. The suite binds loopback ports and does not open a preview. This checkout survived a follow-up on the same task. A fresh task may have a different workspace, so restore the commit or portable patch there and start with fresh profiles. A published Codex environment can reproduce setup when available. It does not establish cross-task browser profile persistence.

## Build and start

1. Check out the approved feature commit under a dedicated, unprivileged service account. Use the candidate's lockfile and documented install and startup commands. Record the commit, package versions, and Chromium executable path with the release record.
2. Give the service its own restrictive state and artifact directories. Create new Chromium profiles from that directory and dispose of them when their test task ends. If an explicitly authorized later workflow needs profile retention, provision dedicated private storage, document the profile owner and lifetime, and verify recovery after a restart on that host.
3. Configure explicit loopback binds for the bridge surfaces and explicit origin allowlists. Provision distinct client identities and task scope through the candidate's config. Store any runtime tokens in the host's protected configuration mechanism. Configure audit output to omit credentials, cookies, payloads, URL queries, and file paths.
4. Run under the host's process supervisor. Set a bounded restart policy and shutdown timeout. On termination, the bridge should stop accepting commands, close its sessions and Chromium children, and remove temporary profiles or artifacts as documented.

## Verify on the actual host

- Verify package registry and approved repository access during setup. Separately verify runtime allowlist enforcement against the two loopback origins. Check GitHub write permission independently if the branch handoff uses GitHub.
- Run the fixture smoke and candidate contract checks on both transports with a fresh profile. Require zero network requests to the denied origin and zero effects from any refused approval. Confirm that shutdown releases the loopback listener and restart creates fresh test sessions.
- Confirm file permissions, metadata-only logs, and supervisor health on the host. Apply the benchmark plan on this machine before setting performance expectations.
- Keep the bridge on loopback for this prototype. Record the last known working commit and configuration. To roll back an approved install, restore that revision and configuration, restart, and run the same loopback smoke test.
