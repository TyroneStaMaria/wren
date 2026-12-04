# ChatGPT connection and local semantic search

Open **Settings → AI & Search**. Select **Sign in with ChatGPT**, then **Continue in ChatGPT**. Give Wren permission to use your plan if ChatGPT offers this option. After sign-in, select a model from the account's model list.

If your browser cannot open the local return page, copy that page's full URL into **Complete sign-in with a return URL**. Use the URL from the current sign-in. To check plan limits, select **Usage**.

Automatic metadata extraction and document parsing send extracted text to ChatGPT. Turn on each option separately. Disconnecting clears both options on this Mac.

## Local semantic search

In **Settings → AI & Search**, select **Index documents**. Wren uses the macOS English sentence model to calculate vectors on this Mac. After an upgrade, select **Index documents** again to build the new index. Wren keeps the old vectors in a separate directory.

You can search the semantic index while you are signed out of ChatGPT. If the model or index is unavailable, Wren uses its local full-text index. The search results and the Companion identify when Wren uses full-text search.

## Development and packaging

- Use Node.js 22.12 or later. Run `pnpm tauri dev` to build the sidecar script and start the app.
- Run `pnpm tauri build` on a Mac with the target architecture. The bundle includes Node.js, the script, the macOS Keychain add-on, and license notices. The bundle does not require system Node.js.
- The devkit license limits use to noncommercial applications. See the [vendored license](../../vendor/siwc-local/LICENSE).
- To test on a Mac without signing in, build the dev and standalone payloads with `pnpm chatgpt:dev` and `pnpm chatgpt:bundle`. Run `APPLE_SIGNING_IDENTITY=- bash scripts/sign-macos-resources.sh`. Then run the commands below.

```sh
pnpm exec esbuild services/chatgpt-sidecar/sidecar.test.mjs --bundle --platform=node --format=cjs --outfile=services/chatgpt-sidecar/dist/sidecar.test.cjs
node --test services/chatgpt-sidecar/dist/sidecar.test.cjs
```

Rust starts the loopback sidecar on demand and authenticates every request. The sidecar stores encrypted account data in the app data directory and keeps the encryption key in Keychain. The settings panel receives safe account status, model names, and error messages. Wren opens the authorization page after you select **Continue in ChatGPT**.

The document pipeline uses its JSON fallback with this provider. Its token totals are estimates based on text length. See the [vendored devkit source](../../vendor/siwc-local/README.md).
