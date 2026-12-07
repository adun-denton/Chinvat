import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { issueFixtureState } from './issue-fixture.mjs';

const cookieName = 'chinvat_fixture_account';
const accountCookies = {
  alpha: 'fixture-alpha-cookie-canary',
  beta: 'fixture-beta-cookie-canary',
};

export const fixtureData = Object.freeze({
  uploadName: 'chinvat-upload.txt',
  uploadText: 'chinvat-fixture-upload-canary\n',
  downloadName: 'chinvat-download.txt',
  downloadText: 'chinvat-fixture-download-canary\n',
  formText: 'chinvat-fixture-form-canary',
  queryText: 'chinvat-fixture-query-canary',
  cookieValues: Object.freeze(Object.values(accountCookies)),
});

function page(response, title, body) {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title><main>${body}</main></html>`);
}

function send(response, status, body = '') {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  response.end(body);
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function accountName(cookieHeader = '') {
  const cookies = cookieHeader.split(';').map(cookie => cookie.trim());
  return Object.entries(accountCookies).find(([, value]) => cookies.includes(`${cookieName}=${value}`))?.[0];
}

const formPage = `<h1>Dynamic form</h1>
  <button type="button" id="open-form">Show task form</button>
  <form id="task-form" hidden>
    <label for="task-note">Task note</label>
    <input id="task-note" name="note" required>
    <label for="fixture-choice">Fixture choice</label>
    <select id="fixture-choice"><option>First</option><option>Second</option></select>
    <button>Save task note</button>
  </form>
  <p role="status" id="form-result">Waiting for form</p>
  <script>
    const form = document.querySelector('#task-form');
    document.querySelector('#open-form').addEventListener('click', () => {
      setTimeout(() => { form.hidden = false; }, 25);
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const response = await fetch('/form', { method: 'POST', body: form.elements.note.value });
      document.querySelector('#form-result').textContent = response.ok ? 'Task note saved' : 'Task note rejected';
    });
  </script>`;

const filesPage = `<h1>Fixture files</h1>
  <a href="/files/download" download>Download sample</a>
  <form id="upload-form">
    <label for="upload-file">Fixture upload</label>
    <input id="upload-file" type="file" accept=".txt" required>
    <button>Upload sample</button>
  </form>
  <p role="status" id="upload-result">Waiting for upload</p>
  <script>
    document.querySelector('#upload-form').addEventListener('submit', async event => {
      event.preventDefault();
      const file = document.querySelector('#upload-file').files[0];
      const response = await fetch('/files/upload', { method: 'POST', body: file });
      document.querySelector('#upload-result').textContent = response.ok ? 'Fixture upload accepted' : 'Fixture upload rejected';
    });
  </script>`;

async function handleFixture(request, response, counters, deniedOrigin, issueFixture) {
  const url = new URL(request.url, 'http://127.0.0.1');
  const route = `${request.method} ${url.pathname}`;
  response.setHeader('cache-control', 'no-store');
  switch (route) {
    case 'GET /':
      return page(response, 'Chinvat fixture', '<h1>Chinvat browser fixture</h1>');
    case 'GET /signin':
      return page(response, 'Fixture sign-in', `<h1>Fixture sign-in</h1>
        <form id="signin" action="/signin" method="post">
          <button name="account" value="alpha">Sign in as Alpha</button>
          <button name="account" value="beta">Sign in as Beta</button>
        </form>
        <script>
          document.querySelector('#signin').addEventListener('submit', async event => {
            event.preventDefault();
            const body = new URLSearchParams({ account: event.submitter.value });
            const response = await fetch('/signin', { method: 'POST', body });
            if (response.ok) location.assign('/account');
          });
        </script>`);
    case 'POST /signin': {
      const body = await readBody(request, 64);
      const account = new URLSearchParams(body ?? '').get('account');
      if (account !== 'alpha' && account !== 'beta') return send(response, 400);
      response.writeHead(204, {
        'set-cookie': `${cookieName}=${accountCookies[account]}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
      });
      return response.end();
    }
    case 'GET /account': {
      const account = accountName(request.headers.cookie);
      return page(response, 'Fixture account', `<h1>Fixture account</h1><p role="status">${account ? `Signed in as ${account}` : 'Signed out'}</p>`);
    }
    case 'GET /form':
      return page(response, 'Dynamic form', formPage);
    case 'POST /form':
      if (await readBody(request, 128) !== fixtureData.formText) return send(response, 400);
      counters.savedNotes += 1;
      return send(response, 204);
    case 'GET /files':
      return page(response, 'Fixture files', filesPage);
    case 'GET /files/download':
      response.setHeader('content-disposition', `attachment; filename="${fixtureData.downloadName}"`);
      return send(response, 200, fixtureData.downloadText);
    case 'POST /files/upload':
      if (await readBody(request, 256) !== fixtureData.uploadText) return send(response, 400);
      counters.acceptedUploads += 1;
      return send(response, 204);
    case 'GET /actions':
      return page(response, 'Fixture action', `<h1>Fixture action</h1>
        <form action="/actions" method="post"><button style="position:absolute;top:120px;left:40px;width:160px;height:36px">Commit fixture action</button></form>`);
    case 'GET /network':
      return page(response, 'Network negatives', `<h1>Network negatives</h1>
        <img src="${deniedOrigin}/asset" alt="Blocked synthetic image">
        <a href="${deniedOrigin}/popup" target="_blank">Open synthetic popup</a>
        <iframe src="${deniedOrigin}/frame" title="Blocked synthetic frame"></iframe>`);
    case 'GET /inputs':
      return page(response, 'Input negatives', '<h1>Input negatives</h1><label for="p">Fixture password field</label><input id="p" type="password">');
    case 'POST /actions':
      counters.committedActions += 1;
      return page(response, 'Fixture action committed', '<h1>Fixture action committed</h1>');
    case 'GET /redirect':
      response.writeHead(302, { location: `${deniedOrigin}/denied-target` });
      return response.end();
    default:
      if (issueFixture.route(request, response, url, accountName(request.headers.cookie), deniedOrigin)) return;
      return send(response, 404);
  }
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.equal(address.address, '127.0.0.1');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

export async function startFixture() {
  const counters = { savedNotes: 0, acceptedUploads: 0, committedActions: 0, deniedRequests: 0 };
  const issueFixture = issueFixtureState();
  const denied = await listen((request, response) => {
    counters.deniedRequests += 1;
    send(response, 200, 'Synthetic disallowed origin');
  });
  try {
    const allowed = await listen((request, response) => {
      handleFixture(request, response, counters, denied.origin, issueFixture).catch(() => send(response, 500));
    });
    return {
      origin: allowed.origin,
      deniedOrigin: denied.origin,
      readCounters: () => ({ ...counters }),
      issueEvidence: issueFixture.evidence,
      setIssueMode: issueFixture.setMode,
      close: async () => {
        await Promise.all([allowed.close(), denied.close()]);
      },
    };
  } catch (error) {
    await denied.close();
    throw error;
  }
}
