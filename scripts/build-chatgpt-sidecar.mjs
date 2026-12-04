import { build } from 'esbuild';
import { copyFile, cp, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const bundle = process.argv.includes('--bundle');
const target = process.env.TAURI_ENV_TARGET_TRIPLE;
const host = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
if (bundle && (process.platform !== 'darwin' || (target && target !== host))) {
  throw new Error('Build the standalone ChatGPT sidecar on a Mac with the target architecture.');
}

const output = bundle ? 'src-tauri/resources/chatgpt-sidecar' : 'services/chatgpt-sidecar/dist';
await mkdir(output, { recursive: true });
const { metafile } = await build({
  entryPoints: ['services/chatgpt-sidecar/main.mjs'],
  outfile: join(output, 'main.cjs'),
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  bundle: true,
  metafile: true,
  external: ['@napi-rs/keyring'],
});
if (bundle) {
  const require = createRequire(import.meta.url);
  const keyringEntry = require.resolve('@napi-rs/keyring');
  const requireKeyring = createRequire(keyringEntry);
  const platformEntry = requireKeyring.resolve(`@napi-rs/keyring-darwin-${process.arch}`);
  const nodeModules = join(output, 'node_modules', '@napi-rs');
  await rm(join(output, 'node_modules'), { recursive: true, force: true });
  await cp(dirname(keyringEntry), join(nodeModules, 'keyring'), { recursive: true });
  await cp(dirname(platformEntry), join(nodeModules, `keyring-darwin-${process.arch}`), { recursive: true });
  await copyFile(process.execPath, join(output, 'node'));
  const nodeHome = dirname(dirname(await realpath(process.execPath)));
  await copyFile(join(nodeHome, 'LICENSE'), join(output, 'NODE-LICENSE'));

  const notices = join(output, 'notices');
  await rm(notices, { recursive: true, force: true });
  await mkdir(notices, { recursive: true });
  const packageDirs = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/^node_modules\/.+\/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (match && match[1] !== '@siwc/local') packageDirs.add(join(output, '../../..', match[0].slice(0, -1)));
  }
  for (const directory of packageDirs) {
    for (const name of await readdir(directory)) {
      if (!/^(license|copying|notice|third.party.notices)(\.|$)/i.test(name)) continue;
      const pkg = directory.split('/node_modules/').at(-1).replace('/', '-');
      await copyFile(join(directory, name), join(notices, `${pkg}-${name}`));
    }
  }
  await copyFile('vendor/siwc-local/LICENSE', join(notices, 'siwc-local-LICENSE'));
  await copyFile('vendor/siwc-local/THIRD_PARTY_NOTICES.md', join(notices, 'siwc-local-THIRD_PARTY_NOTICES.md'));
}
