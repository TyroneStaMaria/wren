import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { createCredentialEncryption } from './encryption.mjs';
import { createChatGptServer } from './server.mjs';

const secret = randomBytes(32).toString('hex');
const headers = { authorization: `Bearer ${secret}` };
const input = {
  model: 'test-model',
  input: [{ role: 'user', content: [
    { type: 'input_text', text: 'Read the figure' },
    { type: 'input_image', image_url: 'data:image/png;base64,YQ==', detail: 'auto' },
  ] }],
  reasoningEffort: 'low',
  includeReasoning: true,
};

function post(payload) {
  return {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

test('credential ciphertext requires the original key and passes authentication', async () => {
  let key = null;
  const encryption = createCredentialEncryption({
    getSecret: async () => key,
    setSecret: async (generated) => { key = generated; },
  });
  const data = 'synthetic access and refresh credentials';
  const encoded = await encryption.encrypt(data);
  assert.equal(key.length, 32);
  assert.ok(!encoded.includes(data));
  assert.notDeepEqual(encoded, await encryption.encrypt(data));
  assert.equal(await encryption.decrypt(encoded), data);
  const damaged = Buffer.from(encoded);
  damaged[12] ^= 1;
  await assert.rejects(encryption.decrypt(damaged));
  key = null;
  await assert.rejects(encryption.decrypt(encoded), /Credential key unavailable/);
  assert.equal(key, null);
});

test('sidecar authorizes the Rust call and relays deltas, completion and cancellation', { timeout: 15000 }, async (t) => {
  const opened = Promise.withResolvers();
  const aborted = Promise.withResolvers();
  const client = {
    async streamResponse(options) {
      assert.deepEqual(options.input, input.input);
      assert.equal(options.model, 'test-model');
      assert.equal(options.reasoningEffort, 'low');
      options.onReasoningDelta('Found the caption.');
      options.onDelta('Résultats.');
      if (block) {
        opened.resolve();
        await once(options.signal, 'abort');
        aborted.resolve();
      }
      return { text: 'Résultats.' };
    },
  };
  let block = false;
  const server = createChatGptServer({ client, secret });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const root = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${root}/session`)).status, 401);

  const response = await fetch(`${root}/responses/stream`, post(input));
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(await response.text(),
    'data: {"kind":"reasoning","delta":"Found the caption."}\n\n' +
    'data: {"kind":"text","delta":"Résultats."}\n\n' +
    'data: {"kind":"done"}\n\n');

  block = true;
  const controller = new AbortController();
  await fetch(`${root}/responses/stream`, { ...post(input), signal: controller.signal });
  await opened.promise;
  controller.abort();
  await aborted.promise;
});

test('sign-in waits for an explicit browser action and validates the manual return URL', { timeout: 15000 }, async (t) => {
  let browserOpened = 0;
  let callbackCount = 0;
  const outstanding = Promise.withResolvers();
  const callbackServer = createServer((_request, response) => {
    callbackCount += 1;
    response.end();
    outstanding.resolve();
  });
  await once(callbackServer.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { callbackServer.closeAllConnections(); callbackServer.close(); });
  const redirect = new URL(`http://127.0.0.1:${callbackServer.address().port}/auth/callback`);
  const authorization = new URL('https://auth.example.test/authorize');
  authorization.searchParams.set('redirect_uri', redirect.href);
  authorization.searchParams.set('state', 'current-attempt');

  const client = { signIn: () => outstanding.promise };
  const sidecar = createChatGptServer({
    client,
    secret,
    pendingBrowserUrl: () => authorization.href,
    openBrowser: async (url) => { assert.equal(url, authorization.href); browserOpened += 1; },
  });
  await once(sidecar.listen(0, '127.0.0.1'), 'listening');
  t.after(() => { sidecar.closeAllConnections(); sidecar.close(); });
  const root = `http://127.0.0.1:${sidecar.address().port}`;
  assert.equal((await fetch(`${root}/signin`, post({ reconsent: false }))).status, 202);
  assert.equal(browserOpened, 0);
  assert.equal((await fetch(`${root}/signin/open`, { method: 'POST', headers })).status, 200);
  assert.equal(browserOpened, 1);

  redirect.searchParams.set('state', 'wrong-attempt');
  redirect.searchParams.set('code', 'synthetic-code');
  const rejected = await fetch(`${root}/signin/complete-callback`, post({ callbackUrl: redirect.href }));
  assert.equal((await rejected.json()).code, 'invalid_callback');
  assert.equal(callbackCount, 0);

  redirect.searchParams.set('state', 'current-attempt');
  assert.equal((await fetch(`${root}/signin/complete-callback`, post({ callbackUrl: redirect.href }))).status, 200);
  assert.equal(callbackCount, 1);
});

for (const mode of ['dev', 'packaged']) {
  test(`${mode} sidecar starts disconnected, rejects inference and exits when Wren closes the pipe`, { timeout: 15000 }, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'wren-chatgpt-test-'));
    const payload = join(directory, 'payload');
    if (mode === 'packaged') {
      await cp('src-tauri/resources/chatgpt-sidecar', payload, { recursive: true });
    }
    const binary = mode === 'dev' ? process.execPath : join(payload, 'node');
    const script = mode === 'dev' ? resolve('services/chatgpt-sidecar/dist/main.cjs') : join(payload, 'main.cjs');
    const child = spawn(binary, [script, join(directory, 'profile')], {
      env: { WREN_SIDECAR_SECRET: secret, PATH: '/usr/bin:/bin' },
      cwd: directory,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = once(child, 'exit');
    t.after(async () => {
      child.kill();
      await exited;
      await rm(directory, { recursive: true, force: true });
    });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    const lines = createInterface({ input: child.stdout });
    const port = await Promise.race([
      once(lines, 'line').then(([line]) => Number(line)),
      exited.then(() => assert.fail(`Sidecar startup failed: ${errors}`)),
    ]);
    lines.close();
    assert.ok(port > 0);
    const root = `http://127.0.0.1:${port}`;
    const session = await fetch(`${root}/session`, { headers });
    assert.deepEqual(await session.json(), { status: 'disconnected', sharing: false, canOpenBrowser: false });

    const models = await fetch(`${root}/models`, { headers });
    assert.equal((await models.json()).code, 'sign_in_required');
    const response = await fetch(`${root}/responses/stream`, post(input));
    assert.match(await response.text(), /^data: {"kind":"error","code":"sign_in_required",/);
    child.stdin.end();
    assert.deepEqual(await exited, [0, null]);
  });
}
