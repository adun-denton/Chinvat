import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixtureData, startFixture } from './fixture.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

test('the fixture supports two isolated Chromium profiles and synthetic file transfers', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'chinvat-fixture-'));
  let fixture;
  const contexts = [];
  t.after(async () => {
    try {
      await Promise.all(contexts.map(context => context.close()));
    } finally {
      try {
        await fixture?.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });
  fixture = await startFixture();

  async function openProfile(name) {
    const context = await chromium.launchPersistentContext(join(directory, name), {
      executablePath: process.env.CHINVAT_TEST_CHROMIUM ?? '/usr/bin/chromium',
      headless: true,
      acceptDownloads: true,
      serviceWorkers: 'block',
      args: ['--disable-background-networking', '--disable-component-update', '--no-proxy-server'],
    });
    contexts.push(context);
    await context.route('**/*', route => new URL(route.request().url()).origin === fixture.origin ? route.continue() : route.abort());
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(5_000);
    return page;
  }

  const alpha = await openProfile('alpha');
  const beta = await openProfile('beta');

  await alpha.goto(`${fixture.origin}/signin`);
  await alpha.getByRole('button', { name: 'Sign in as Alpha' }).click();
  await alpha.getByText('Signed in as alpha', { exact: true }).waitFor();

  await beta.goto(`${fixture.origin}/account`);
  await beta.getByText('Signed out', { exact: true }).waitFor();
  await beta.goto(`${fixture.origin}/signin`);
  await beta.getByRole('button', { name: 'Sign in as Beta' }).click();
  await beta.getByText('Signed in as beta', { exact: true }).waitFor();
  await alpha.reload();
  await alpha.getByText('Signed in as alpha', { exact: true }).waitFor();

  await alpha.goto(`${fixture.origin}/form`);
  await alpha.getByRole('button', { name: 'Show task form' }).click();
  await alpha.getByLabel('Task note', { exact: true }).fill(fixtureData.formText);
  await alpha.getByRole('button', { name: 'Save task note' }).click();
  await alpha.getByText('Task note saved', { exact: true }).waitFor();

  await alpha.goto(`${fixture.origin}/files`);
  const [download] = await Promise.all([
    alpha.waitForEvent('download'),
    alpha.getByRole('link', { name: 'Download sample' }).click(),
  ]);
  assert.equal(download.suggestedFilename(), fixtureData.downloadName);
  assert.equal(await readFile(await download.path(), 'utf8'), fixtureData.downloadText);
  const upload = join(directory, fixtureData.uploadName);
  await writeFile(upload, fixtureData.uploadText, { flag: 'wx' });
  await alpha.getByLabel('Fixture upload', { exact: true }).setInputFiles(upload);
  await alpha.getByRole('button', { name: 'Upload sample' }).click();
  await alpha.getByText('Fixture upload accepted', { exact: true }).waitFor();

  assert.deepEqual(fixture.readCounters(), { savedNotes: 1, acceptedUploads: 1, committedActions: 0, deniedRequests: 0 });
});

test('fixture endpoints reject other bytes and count a synthetic redirect and action independently', async t => {
  const fixture = await startFixture();
  t.after(() => fixture.close());

  for (const route of ['/signin', '/form', '/files/upload']) {
    const rejected = await fetch(`${fixture.origin}${route}`, { method: 'POST', body: 'unexpected synthetic data' });
    assert.equal(rejected.status, 400);
  }

  const redirect = await fetch(`${fixture.origin}/redirect`, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), `${fixture.deniedOrigin}/denied-target`);
  assert.equal(fixture.readCounters().deniedRequests, 0);
  assert.equal((await fetch(redirect.headers.get('location'))).status, 200);
  assert.equal((await fetch(`${fixture.origin}/actions`, { method: 'POST' })).status, 200);
  assert.deepEqual(fixture.readCounters(), { savedNotes: 0, acceptedUploads: 0, committedActions: 1, deniedRequests: 1 });
});
