# Wren

This fork of Wren is for personal use. Wren stores research papers, notes,
and annotations on your computer.

## Requirements

- macOS
- Rust 1.96 or later
- Node.js 20 or later
- pnpm 10 or later
- Xcode Command Line Tools
- Protocol Buffers compiler (`protoc`)

Install the Xcode Command Line Tools:

```bash
xcode-select --install
```

Install the Protocol Buffers compiler with Homebrew:

```bash
brew install protobuf
```

## Local setup

Install the JavaScript dependencies:

```bash
pnpm install
```

The document extraction process needs PDFium. Download the library before you
build the app. For Apple Silicon, use:

```bash
mkdir -p src-tauri/resources
curl -L https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-mac-arm64.tgz \
  | tar -xzf - -C src-tauri/resources --strip-components=1 lib/libpdfium.dylib
```

For an Intel Mac, use `pdfium-mac-x64.tgz` instead.

Start the app:

```bash
pnpm tauri:dev
```

The first PDF extraction downloads about 40 MB of document analysis models.
The app stores these models for later use.

## Checks and build

Check the frontend types:

```bash
pnpm exec tsc --noEmit
```

Build the app:

```bash
pnpm tauri:build
```

## Local API

See [docs/API.md](docs/API.md) for API setup, authentication, and commands.

## Chrome extension

Use the [Wren Connector setup guide](extension/README.md) to load the extension and save references from Chrome.

## Notices

Keep the [license](LICENSE) and [third-party notices](THIRD-PARTY-NOTICES.md)
with this copy of the software.
