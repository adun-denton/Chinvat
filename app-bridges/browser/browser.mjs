import { chromium } from 'playwright';
import { isIssueSourcePath, routeIssueRead } from './issue-source.mjs';
import { allowedUrl, BridgeError, digest, newId, requireThat } from './policy.mjs';

const maxBytes = 65_536;
const maxImageBytes = 1_048_576;
const timeout = 5_000;

async function protect(context, tab, origins) {
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const request = route.request();
    let response;
    let privateRead = false;
    try {
      const frame = request.frame();
      const allowed = allowedUrl(request.url(), origins);
      const binding = tab.issueRead;
      privateRead = binding && frame === binding.page.mainFrame();
      if (privateRead) return await routeIssueRead(route, binding, allowed);
      requireThat(frame === tab.page.mainFrame(), 'NAVIGATION_DENIED');
      requireThat(!isIssueSourcePath(allowed.pathname), 'NAVIGATION_DENIED');
      requireThat(['GET', 'HEAD', 'POST'].includes(request.method()), 'NAVIGATION_DENIED');
      response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout });
      const status = response.status();
      requireThat(status < 300 || status >= 400, 'NAVIGATION_DENIED');
      await route.fulfill({ response });
    } catch {
      if (!privateRead && request.isNavigationRequest()) tab.blocked = true;
      await route.abort('blockedbyclient').catch(() => {});
    } finally {
      await response?.dispose().catch(() => {});
    }
  });
}

export async function openBrowser(directory, config) {
  const context = await chromium.launchPersistentContext(directory, {
    executablePath: config.chromiumPath,
    chromiumSandbox: config.chromiumSandbox,
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    viewport: { width: 800, height: 600 },
    deviceScaleFactor: 1,
    acceptDownloads: true,
    serviceWorkers: 'block',
    timeout: 15_000,
    args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server'],
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    const tab = { id: newId(), page, epoch: 0, blocked: false, elements: new Map() };
    context.setDefaultTimeout(timeout);
    context.setDefaultNavigationTimeout(timeout);
    await protect(context, tab, config.origins);
    for (const extra of context.pages().slice(1)) await extra.close();
    page.on('popup', popup => void popup.close().catch(() => {}));
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      tab.epoch += 1;
      for (const element of tab.elements.values()) void element.handle.dispose().catch(() => {});
      tab.elements.clear();
    });
    page.on('dialog', dialog => void dialog.dismiss().catch(() => {}));
    page.on('download', download => {
      if (!tab.expectDownload) void download.cancel().catch(() => {});
    });
    return { context, tab };
  } catch (error) {
    await context.close();
    throw error;
  }
}

export function view(tab, extra = {}) {
  const address = new URL(tab.page.url());
  return {
    tabId: tab.id,
    location: address.protocol === 'http:' ? address.origin + address.pathname.slice(0, 512) : 'about:blank',
    contentTrust: 'untrusted_webpage_data',
    ...extra,
  };
}

export async function navigate(tab, value, origins) {
  const url = allowedUrl(value, origins);
  requireThat(!isIssueSourcePath(url.pathname), 'NAVIGATION_DENIED');
  tab.blocked = false;
  try {
    await tab.page.goto(value, { waitUntil: 'domcontentloaded' });
  } catch {
    throw new BridgeError('NAVIGATION_DENIED');
  }
  requireThat(!tab.blocked, 'NAVIGATION_DENIED');
  allowedUrl(tab.page.url(), origins);
  return view(tab);
}

export function resolveLocator(page, locator) {
  if (locator.label) return page.getByLabel(locator.label, { exact: true });
  return page.getByRole(locator.role, { name: locator.name, exact: true });
}

export async function waitFor(tab, args) {
  const target = resolveLocator(tab.page, args.locator);
  await target.waitFor({ state: args.state ?? 'visible', timeout: args.timeoutMs });
  return { state: args.state ?? 'visible' };
}

const describeElement = element => ({
  tag: element.tagName,
  type: element.getAttribute('type') ?? '',
  name: element.getAttribute('name') ?? '',
  autocomplete: element.getAttribute('autocomplete') ?? '',
  text: (element.innerText ?? '').trim().slice(0, 800),
});

export async function locate(tab, args) {
  const target = resolveLocator(tab.page, args.locator);
  await target.waitFor({ state: 'visible', timeout: args.timeoutMs });
  const epoch = tab.epoch;
  const handle = await target.elementHandle({ timeout: args.timeoutMs });
  try {
    const info = await handle.evaluate(describeElement);
    requireThat(tab.epoch === epoch, 'ELEMENT_UNAVAILABLE');
    if (tab.elements.size >= 64) {
      const first = tab.elements.keys().next().value;
      await tab.elements.get(first).handle.dispose();
      tab.elements.delete(first);
    }
    const elementId = newId();
    tab.elements.set(elementId, { handle, info, locator: args.locator, epoch });
    return { elementId, text: info.text, contentTrust: 'untrusted_webpage_data' };
  } catch (error) {
    await handle.dispose().catch(() => {});
    throw error;
  }
}

export async function verifiedElement(tab, elementId, operation) {
  const entry = tab.elements.get(elementId);
  requireThat(entry && entry.epoch === tab.epoch, 'ELEMENT_UNAVAILABLE');
  const visible = await entry.handle.isVisible();
  const current = await entry.handle.evaluate(describeElement);
  requireThat(visible && JSON.stringify(current) === JSON.stringify(entry.info), 'ELEMENT_UNAVAILABLE');
  const sensitive = /password|passcode|one-time-code|credit.?card|cc-/i.test(
    [current.type, current.name, current.autocomplete, entry.locator.label, entry.locator.name].join(' '),
  );
  requireThat(!sensitive, 'FORBIDDEN');
  if (operation === 'fill') {
    const editable = current.tag === 'TEXTAREA' || (current.tag === 'INPUT' && /^(|text|search)$/i.test(current.type));
    requireThat(editable, 'FORBIDDEN');
  }
  if (operation === 'select') requireThat(current.tag === 'SELECT', 'FORBIDDEN');
  if (operation === 'upload') requireThat(current.tag === 'INPUT' && current.type === 'file', 'FORBIDDEN');
  return entry;
}

export function checkedText(filename, bytes) {
  requireThat(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,72}\.txt$/.test(filename), 'ARTIFACT_INVALID');
  requireThat(bytes.length > 0 && bytes.length <= maxBytes, 'ARTIFACT_INVALID');
  let decoded;
  try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    throw new BridgeError('ARTIFACT_INVALID');
  }
  requireThat(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(decoded), 'ARTIFACT_INVALID');
  return { filename, bytes, mimeType: 'text/plain' };
}

export function stagedUpload(filename, base64) {
  const bytes = Buffer.from(base64, 'base64');
  requireThat(bytes.toString('base64') === base64, 'ARTIFACT_INVALID');
  return checkedText(filename, bytes);
}

export async function downloadText(tab, handle) {
  tab.expectDownload = true;
  let download;
  try {
    const received = tab.page.waitForEvent('download', { timeout });
    [download] = await Promise.all([received, handle.click({ timeout })]);
    const parts = [];
    let size = 0;
    const stream = await download.createReadStream();
    for await (const part of stream) {
      size += part.length;
      requireThat(size <= maxBytes, 'ARTIFACT_INVALID');
      parts.push(part);
    }
    return checkedText(download.suggestedFilename(), Buffer.concat(parts));
  } finally {
    tab.expectDownload = false;
    await download?.cancel().catch(() => {});
    await download?.delete().catch(() => {});
  }
}

export async function screenshot(tab) {
  const bytes = await tab.page.screenshot({ type: 'png', animations: 'disabled', caret: 'hide', timeout });
  requireThat(bytes.length <= maxImageBytes, 'ARTIFACT_INVALID');
  return { filename: 'screenshot.png', bytes, mimeType: 'image/png', epoch: tab.epoch, tabId: tab.id };
}

export async function clickPixel(tab, artifact, x, y) {
  requireThat(tab.id === artifact.tabId && tab.epoch === artifact.epoch, 'ELEMENT_UNAVAILABLE');
  const current = await screenshot(tab);
  requireThat(digest(current.bytes).equals(digest(artifact.bytes)), 'ELEMENT_UNAVAILABLE');
  const safeTarget = await tab.page.locator('body').evaluate((_, point) => {
    const element = document.elementFromPoint(point.x, point.y);
    return !!element && !element.closest('input[type="password"], iframe, frame');
  }, { x, y });
  requireThat(safeTarget, 'FORBIDDEN');
  await tab.page.mouse.click(x, y);
}
