# macOS Intel (x64) unsigned desktop build

This repository is a snapshot of upstream
[`deepseek-ai/deepseek-harness`](https://github.com/deepseek-ai/deepseek-harness)
at tag `dsh-v0.3.0-rc.5` (commit `42235f1263a2e7bd2e07617d27f498dcbb77a261`).

Upstream's latest release only ships Apple Silicon (arm64) desktop packages.
The workflow added here builds the **Intel (x64)** macOS desktop app from the
release-candidate source.

## Build

The workflow is [`macos-intel-unsigned.yml`](.github/workflows/macos-intel-unsigned.yml).
It runs on every push to `main` and can be started manually from the Actions
tab. It uses the GitHub-hosted `macos-15-intel` runner, installs the locked
dependencies with pnpm, and runs the repository's local unsigned packaging
command:

```sh
pnpm install --frozen-lockfile
pnpm run package:desktop:mac:x64:unsigned --build-version 0.3.0-rc.5
```

The resulting installer is uploaded as the workflow artifact
`deepseek-harness-0.3.0-rc.5-mac-x64-unsigned`, containing
`deepseek-harness-0.3.0-rc.5-mac-x64-unsigned.dmg`.

## Unsigned build notes

- The bundle is **not code-signed or notarized**. macOS Gatekeeper will warn on
  first launch, so open it with right-click → Open, or clear the quarantine
  attribute after copying it to `/Applications`:
  `xattr -dr com.apple.quarantine "/Applications/DeepSeek Harness.app"`.
- It is branded as `DSH Local Build` by the unsigned packaging mode, and
  automatic updates are omitted.
- The build does not stage the notarized Computer Use helper. Packaging is
  otherwise the stock `package:desktop:mac:x64:unsigned` flow.
- The runtime smoke test uses a 300-second Office conversion timeout (with
  360-second conversion and 600-second operations request deadlines) instead of
  the 60-second product default. This is a test-only workaround for cold
  GitHub-hosted Intel runners; the shipped app's timeout is unchanged.
- The `build-version` is the RC product version `0.3.0-rc.5`; no separate
  release version was chosen or confirmed.

## Updating the snapshot

Replace the source tree with a newer `dsh-v*` tag and update the
`DESKTOP_BUILD_VERSION` value and the version mentioned above. The same
workflow can then be used to rebuild.
