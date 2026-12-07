import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseConfig } from '../policy.mjs';
import { startServer } from '../server.mjs';

export function actor(principal, role, taskIds) {
  return { principal, role, taskIds, token: randomBytes(32).toString('base64url') };
}

export async function connectWire(transport, origin, token) {
  const headers = { authorization: 'Bearer ' + token };
  let client;
  let call;
  if (transport === 'http') {
    call = async (operation, args) => {
      const response = await fetch(origin + '/v1/command', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ operation, arguments: args }),
      });
      const body = Buffer.from(await response.arrayBuffer());
      return { envelope: JSON.parse(body), responseBytes: body.length };
    };
  } else {
    const wire = new StreamableHTTPClientTransport(new URL(origin + '/mcp'), { requestInit: { headers } });
    client = new Client({ name: 'chinvat-verification', version: '0.1.0' });
    await client.connect(wire);
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'create_session'));
    call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, !response.structuredContent?.ok);
      return { envelope: response.structuredContent };
    };
  }
  return {
    exchange: call,
    async call(operation, args) {
      const { envelope: response } = await call(operation, args);
      if (response.ok) return response.result;
      throw Object.assign(new Error(response.error.code), { code: response.error.code, ticket: response.error.approvalId });
    },
    async close() { await client?.close(); },
  };
}

export async function launchBridge(options) {
  const taskIds = { alpha: ['fixture-task-a', 'fixture-task-c'], beta: ['fixture-task-b'] };
  const principals = Object.fromEntries(Object.entries(taskIds).map(([name, tasks]) => [
    name, { controller: actor(name, 'controller', tasks), approver: actor(name, 'approver', tasks) },
  ]));
  const logs = [];
  const running = await startServer(parseConfig({
    port: 0,
    dataDir: join(options.directory, 'bridge'),
    chromiumPath: options.chromiumPath,
    origins: options.allowedOrigins,
    chromiumSandbox: false,
    clients: Object.values(principals).flatMap(entry => Object.values(entry)),
  }), event => logs.push(JSON.stringify(event)));
  const wires = [];
  const tabs = new Map();
  const uploadBytes = await readFile(options.upload);
  const tickets = new Map();
  return {
    async connect({ principal, taskId }) {
      const identity = principals[principal];
      const control = await connectWire(options.transport, running.origin, identity.controller.token);
      wires.push(control);
      const review = await connectWire(options.transport, running.origin, identity.approver.token);
      wires.push(review);
      const scope = sessionId => ({ taskId, sessionId });
      const within = sessionId => ({ ...scope(sessionId), tabId: tabs.get(sessionId) });
      const decide = (sessionId, approvalId, approve) => review.call('decide_approval', { ...scope(sessionId), approvalId, approve });

      return {
        async openSession() {
          const result = await control.call('create_session', { taskId });
          tabs.set(result.sessionId, result.tabId);
          return result.sessionId;
        },
        closeSession: sessionId => control.call('close_session', scope(sessionId)),
        decide,
        runApproved(sessionId, approvalId, action) {
          return control.call(action.type, { ...within(sessionId), ...tickets.get(approvalId), approvalId });
        },
        async command(sessionId, action) {
          const args = within(sessionId);
          if (action.type === 'navigate') return control.call('navigate', { ...args, url: action.url });
          const { exact: _exact, ...locator } = action.locator;
          const element = await control.call('locate_element', { ...args, locator });
          if (action.type === 'text') return element.text;
          const parameters = { elementId: element.elementId };
          if (action.type === 'fill') parameters.text = action.text;
          if (action.type === 'upload') {
            const staged = await control.call('stage_upload', {
              ...scope(sessionId), filename: 'chinvat-upload.txt', base64: uploadBytes.toString('base64'),
            });
            parameters.artifactId = staged.artifactId;
          }
          try {
            return await control.call(action.type, { ...args, ...parameters });
          } catch (error) {
            if (error.code !== 'APPROVAL_REQUIRED') throw error;
            if (action.type === 'click' && locator.name === options.approvalTarget.locator.name) {
              tickets.set(error.ticket, parameters);
              throw error;
            }
            await decide(sessionId, error.ticket, true);
            const result = await control.call(action.type, { ...args, ...parameters, approvalId: error.ticket });
            if (action.type !== 'download') return result;
            const artifact = await control.call('read_artifact', { ...scope(sessionId), artifactId: result.artifactId });
            return { filename: artifact.filename, bytes: Buffer.from(artifact.base64, 'base64') };
          }
        },
      };
    },
    readLogs: () => logs.join('\n'),
    async close() {
      await Promise.allSettled(wires.map(wire => wire.close()));
      await running.close();
    },
  };
}
