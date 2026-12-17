# mobileconfig Builder

Browser-based tool for generating Apple `.mobileconfig` configuration profiles and Declarative Device Management (DDM) declaration JSON. All fields, types, and descriptions come from Apple's official [device-management](https://github.com/apple/device-management) schema repository. No backend required.

## Setup

```bash
git clone --recurse-submodules <repo-url>
cd mobileconfig-builder
npm install
npm run build
```

If you cloned without `--recurse-submodules`:

```bash
git submodule update --init --recursive
```

## Usage

`npm run build` produces a single self-contained `dist/index.html` with everything inlined.

`npm run dev` starts a Vite dev server for development.

The app has two modes, switchable in the header:

- **MDM Profiles** — build configuration profiles with any number of payloads, download as `.mobileconfig` (plist XML)
- **Declarative** — build DDM declarations, download as `declarations.json`

## Updating schemas

Prefer an explicit checkout of Apple’s official **`release`** branch (not `seed_*`). The submodule is often detached at an older tag, and `update-schemas:pull` alone can leave that pin in place:

```bash
git -C device-management fetch origin release
git -C device-management checkout --detach origin/release
npm run update-schemas   # prints Apple schema OS X.Y into schemas.json _meta
npm run build
```

`npm run update-schemas:pull` still works as a shorter path when the submodule already tracks `release`. `npm run update-schemas` regenerates from the current submodule checkout without fetching. The `prebuild` hook runs this automatically on every build. The generator records the submodule README OS version as `_meta.appleOSVersion`. The footer compares that to GitHub `release` (not `seed_*`). When live is newer, **Load Apple schema X.Y** downloads the official YAML for this tab only (same SCEP/PPPC patches as `update-schemas`). Reload restores the baked catalog.
