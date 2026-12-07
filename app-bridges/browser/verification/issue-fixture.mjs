const issues = new Map([
  [101, {
    id: 'issue-101', number: 101, title: 'Fixture backlog', state: 'open', body: 'Synthetic backlog item.',
    comments: [
      { id: 'comment-101-7', body: 'Synthetic follow-up.' },
      { id: 'comment-101-2', body: 'Synthetic first note.' },
    ],
  }],
  [102, {
    id: 'issue-102', number: 102, title: 'Fixture backlog', state: 'closed', body: 'Synthetic duplicate-title item.',
    comments: [
      { id: 'comment-102-28', body: 'Synthetic final note.' },
      { id: 'comment-102-3', body: 'Synthetic review note.' },
      { id: 'comment-102-12', body: 'Synthetic decision note.' },
    ],
  }],
  [103, {
    id: 'issue-103', number: 103, title: 'Fixture checklist', state: 'open', body: 'Synthetic item with no comments.',
    comments: [],
  }],
]);

const apiRoute = /^\/__chinvat\/issue-snapshot\/v1\/issues\/([1-9]\d{0,5})$/;
const domRoute = /^\/issues(?:\/([1-9]\d{0,5}))?$/;
const mediaType = 'application/vnd.chinvat.synthetic-issue+json';

function write(response, status, type, value) {
  response.writeHead(status, { 'content-type': type });
  response.end(value);
}

function renderDom(response, issueNumber, url) {
  const layout = url.searchParams.get('layout') === 'cards' ? 'cards' : 'list';
  const order = url.searchParams.get('order') === 'desc' ? 'desc' : 'asc';
  const outer = layout === 'cards' ? 'article' : 'section';
  const compare = (a, b) => order === 'asc' ? a - b : b - a;
  const issue = issues.get(issueNumber);
  let markup;
  if (!issueNumber) {
    const entries = [...issues.values()].sort((a, b) => compare(a.number, b.number));
    markup = entries.map(entry => `<${outer}><h2>${entry.title}</h2>
      <a href="/issues/${entry.number}?layout=${layout}&order=${order}">Open issue #${entry.number}</a></${outer}>`).join('');
  } else if (issue) {
    const comments = [...issue.comments].sort((a, b) => compare(Number(a.id.split('-')[2]), Number(b.id.split('-')[2])));
    const rows = comments.map(comment => `<${outer}><p>Comment ID: ${comment.id}</p><p>Comment body: ${comment.body}</p></${outer}>`).join('');
    markup = `<h2>Title: ${issue.title}</h2><p>Issue ID: ${issue.id}</p><p>Issue number: ${issue.number}</p>
      <p>State: ${issue.state}</p><p>Issue body: ${issue.body}</p>${rows}`;
  } else {
    return write(response, 404, 'text/plain', 'Synthetic issue missing');
  }
  const css = layout === 'cards' ? 'article{border:1px solid #999; margin:1em; padding:1em;}' : 'section{border-bottom:1px solid #999;}';
  return write(response, 200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><meta charset="utf-8">
    <title>Synthetic issues</title><style>${css}</style><main><h1>Synthetic issues</h1>${markup}</main></html>`);
}

export function issueFixtureState() {
  const evidence = { apiReads: 0, domReads: 0 };
  let mode = 'normal';
  return {
    evidence: () => ({ ...evidence }),
    setMode: value => { mode = value; },
    route(request, response, url, account, deniedOrigin) {
      const api = apiRoute.exec(url.pathname);
      const dom = domRoute.exec(url.pathname);
      if (!api && !dom) return false;
      evidence[api ? 'apiReads' : 'domReads'] += 1;
      if (request.method !== 'GET') {
        write(response, 405, 'text/plain', 'Read-only fixture');
      } else if (account !== 'alpha') {
        write(response, account ? 403 : 401, 'text/plain', 'Synthetic authorization required');
      } else if (dom) {
        renderDom(response, Number(dom[1] ?? 0), url);
      } else {
        renderExport(response, Number(api[1]), mode, deniedOrigin);
      }
      return true;
    },
  };
}

function renderExport(response, issueNumber, mode, deniedOrigin) {
  const issue = issues.get(issueNumber);
  if (!issue) return write(response, 404, 'text/plain', 'Synthetic issue missing');
  if (mode === 'unavailable') return write(response, 503, 'text/plain', 'Synthetic unavailable source');
  if (mode === 'redirect' || mode === 'same-origin-redirect') {
    response.writeHead(302, { location: mode === 'redirect' ? deniedOrigin + '/issue-redirect' : '/issues' });
    return response.end();
  }
  if (mode === 'oversize') {
    response.writeHead(200, { 'content-type': mediaType });
    response.write('x'.repeat(4_096));
    response.write('y'.repeat(4_096));
    return response.end('z');
  }
  if (mode === 'slow') {
    response.writeHead(200, { 'content-type': mediaType });
    response.write('{');
    const timer = setTimeout(() => {
      if (!response.destroyed) response.end('}');
    }, 3_500);
    response.once('close', () => clearTimeout(timer));
    return;
  }
  const value = { version: 1, ...issue };
  switch (mode) {
    case 'extra': value.unexpected = 'schema drift'; break;
    case 'wrong-id': value.id = 'issue-999'; break;
    case 'overflow':
      value.comments = Array.from({ length: 9 }, (_, index) => ({
        id: 'comment-' + issueNumber + '-' + (index + 1), body: 'Synthetic overflow row.',
      }));
      break;
    case 'duplicate': value.comments = [issue.comments[0], issue.comments[0]]; break;
    case 'malformed': return write(response, 200, mediaType, '{"broken":');
    case 'encoding': return write(response, 200, mediaType, Buffer.from([0xff]));
  }
  return write(response, 200, mode === 'wrong-media' ? 'application/json' : mediaType, JSON.stringify(value));
}
