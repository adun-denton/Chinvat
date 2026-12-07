# Chinvat browser bridge

This standalone prototype lets explicitly authorized local clients operate a service-owned Chromium session through HTTP or MCP. It uses Playwright and a synthetic loopback website. Its scope is independent of the Chinvat Hub and any managed browser or signed-in profile.

## Install and run

Use Node.js 22 or later and a compatible standalone Chromium executable. From this directory:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm start -- /absolute/path/to/config.local.json
```

The test suite defaults to `/usr/bin/chromium`. Set `CHINVAT_TEST_CHROMIUM` to the standalone executable on another installation. The tests generate temporary credentials and fresh profiles, start two loopback fixture listeners and launch the service themselves. `npm start` requires an explicit configuration.

```json
{
  "port": 7778,
  "dataDir": "/absolute/private/chinvat-browser-data",
  "chromiumPath": "/usr/bin/chromium",
  "origins": ["http://127.0.0.1:34971"],
  "clients": [
    {
      "principal": "operator",
      "role": "controller",
      "taskIds": ["synthetic-task"],
      "token": "<private-random-controller-token>"
    },
    {
      "principal": "operator",
      "role": "approver",
      "taskIds": ["synthetic-task"],
      "token": "<different-private-random-approver-token>"
    }
  ]
}
```

Replace the placeholders with distinct, locally generated, high-entropy base64url values of 32–128 characters and restrict the file to the service account. Give the controller and the reviewing operator only their own bearer. The origin must belong to the synthetic site you intend to control. Use one origin per bridge instance because browser cookies are scoped by host across ports.

The service binds `127.0.0.1`. Send `Authorization: Bearer <controller token>` with a call to `POST /v1/command`, or point a local MCP client that supports request headers at `http://127.0.0.1:7778/mcp`. The reviewer uses the independent approver bearer. Use `Ctrl-C` or the supervisor's graceful termination to release the listener and profiles.

- [HTTP, MCP, operations, and errors](API.md)
- [Response-first synthetic issue snapshot](ISSUE-SNAPSHOT.md)
- [Architecture, policy, and limitations](SECURITY.md)
- [Verification suite](verification/README.md)
- [Measured comparison and benchmark plan](verification/BENCHMARK.md)
- [Durable host and Codex fallback](verification/DEPLOYMENT.md)
