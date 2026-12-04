import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { AsyncEntry } from '@napi-rs/keyring';
import { createChatGPT, ChatGPTError } from '@siwc/local';
import { createCredentialEncryption } from './encryption.mjs';
import { createChatGptServer } from './server.mjs';

const storageDir = process.argv[2];
const secret = process.env.WREN_SIDECAR_SECRET;
delete process.env.WREN_SIDECAR_SECRET;
if (!storageDir || !isAbsolute(storageDir) || !secret || !/^[a-f0-9]{64}$/.test(secret)) process.exit(1);

const keyring = new AsyncEntry('wren.desktop', 'chatgpt-credential-key-v1');
let browserUrl;
const client = createChatGPT({
  appName: 'Wren',
  appId: 'wren.desktop',
  redirectPort: 0,
  sendHostId: true,
  storageDir,
  credentialEncryption: createCredentialEncryption(keyring),
  openBrowser: (url) => { browserUrl = url; },
});

client.subscribe(({ status }) => {
  if (status !== 'connecting') browserUrl = undefined;
});

const server = createChatGptServer({
  client,
  secret,
  pendingBrowserUrl: () => browserUrl,
  openBrowser: async (url) => {
    try {
      await promisify(execFile)('/usr/bin/open', [url], { timeout: 10_000 });
    } catch {
      throw new ChatGPTError('browser_unavailable', 'Wren could not open your default browser.');
    }
  },
});

server.on('error', () => process.exit(1));
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`${server.address().port}\n`);
});

// An app crash closes its pipe. Exit even if an authorization or stream is pending.
process.stdin.resume();
process.stdin.on('end', () => {
  client.cancelSignIn();
  server.close();
  server.closeAllConnections();
});
