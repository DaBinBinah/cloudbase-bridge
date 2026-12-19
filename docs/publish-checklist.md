# Publish & listing checklist

Current as of 2026-12-19.

Magpie's listing rules changed on 2026-12-19: the curated community registry
now lists only packages maintained inside the `packages/` directory of
`magpie-community/plugins`. A plugin kept in its author's repository is no longer
accepted there. Do **not** open another registry PR for this repository.

This project is distributed as an unofficial community plugin through:

1. the GitHub topic `magpie-plugin`, and
2. the npm package `opencode-cloudbase-bridge`.

The unofficial label is expected. It does not affect installation, sign-in,
updates, or runtime behavior.

## Current status

- [x] `package.json` exists at the repository root.
- [x] `dist/plugin.js` is committed, so the repository can be installed
      directly as a git plugin.
- [x] `repository` points to `DaBinBinah/cloudbase-bridge`.
- [x] GitHub topics include `magpie-plugin` (plus `magpie`, `opencode`,
      `cloudbase`, `tencent-cloudbase`, `deepseek`, `hunyuan`, and
      `openai-compatible`).
- [x] `LICENSE` is present and GitHub detects it as MIT.
- [x] `magpie` metadata is present: `name`, English and Chinese summaries,
      `icon`, and `maxConcurrency`.
- [x] npm keywords include `opencode`, `opencode-plugin`, `magpie`,
      `magpie-plugin`, `cloudbase`, and `provider`.
- [x] npm has the current package release (`opencode-cloudbase-bridge`).
- [x] README states that the project is unofficial and not reviewed or
      curated by Magpie.

## How users find it now

### GitHub topic discovery

A non-forked, non-archived repository tagged `magpie-plugin` appears under
**Plugins → Discover → Unofficial, on GitHub**, sorted by stars and marked as
reviewed by nobody. Magpie polls GitHub at most every ten minutes, so a newly
tagged repository should appear within minutes.

Because this package is published to npm and `package.json` names this
repository, Magpie installs the npm package. If npm metadata were absent or
incorrect, Magpie would install the repository contents directly, which is why
`dist/plugin.js` must remain committed.

Useful verification:

```bash
gh api 'search/repositories?q=repo:DaBinBinah/cloudbase-bridge+topic:magpie-plugin' \
  --jq '.total_count'
# expected: 1
```

### npm search

Magpie's plugin search also checks npm. The package name, keywords, and
description include `magpie`/`opencode` and provider/plugin terms, so it can
be found there even independent of the GitHub topic.

### Direct install links

Users can always install directly, regardless of discovery:

```bash
magpie plugin add opencode-cloudbase-bridge
magpie plugin add github:DaBinBinah/cloudbase-bridge
```

## Historical note

A registry entry for this project was merged in
[magpie-community/plugins#2658](https://github.com/magpie-community/plugins/pull/2658)
on 2026-12-17. It was removed upstream on 2026-12-19 when the community
registry changed to owner-maintained packages only. Installed copies were not
affected; Magpie installs from npm or git, not from the registry entry.

The old `examples/registry-entry.json` was removed because external registry
entries are no longer accepted. Do not recreate it unless Magpie's upstream
policy changes again.

## Release checklist

Before publishing:

- [ ] `npm run check` passes locally.
- [ ] `CHANGELOG.md` is updated.
- [ ] `package.json` uses a new SemVer version.
- [ ] `npm run build` has refreshed `dist/plugin.js`.
- [ ] No real credentials are committed.

Release steps:

1. Commit source and built `dist/` changes.
2. Push `main` and the release tag.
3. Publish to npm with `npm publish`.
4. Create or update the GitHub release assets, especially
   `aiProxy-unified-with-deps.zip` when the cloud function changes.
5. Verify:
   - `npm view opencode-cloudbase-bridge version`
   - the `magpie-plugin` GitHub topic search above
   - a clean Magpie sandbox install, login, and provider test.
