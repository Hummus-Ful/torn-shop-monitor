---
name: version-bump
description: Bump the userscript's SemVer version (MAJOR.MINOR.PATCH) for every bug fix or feature in this project. Use on each feature/ or bugfix/ branch once the change works, before proposing the merge, and whenever the user asks to raise, bump or set the script version.
---

# Version bump (SemVer)

Every bug fix and every feature in this project raises the script version, following
[Semantic Versioning](https://semver.org): `MAJOR.MINOR.PATCH`.

## Which part to raise

| Change on the branch | Bump | Example |
|---|---|---|
| Bug fix only (behaviour was wrong, now right) | PATCH | 1.4.0 -> 1.4.1 |
| New feature or option, or a visible change to an existing one (backwards compatible) | MINOR, PATCH to 0 | 1.4.1 -> 1.5.0 |
| Breaking change: stored settings or data no longer read, a feature removed, a new key level or `@grant`/`@connect` that users must accept | MAJOR, MINOR and PATCH to 0 | 1.5.0 -> 2.0.0 |

- A branch with several changes gets **one** bump: the highest level among them.
- **No bump** for changes users never see in the script: docs only, tests only, dev preview,
  build tooling, project skills, refactors with no behaviour change, and the version bump itself.
- MAJOR: never decide alone. Say why you think it is breaking and ask the user first.
- When unsure between levels, say which one you picked and why in the merge proposal.

## Where the version lives

Both must hold the same version, no `v` prefix:

1. `package.json` -> `"version": "X.Y.Z"` (the source of truth: `build.mjs` writes it into the
   built script's `@version`, and `test/build.test.js` checks that).
2. `src/header.js` -> `// @version      X.Y.Z` (keep the spacing: six spaces after `@version`).

Nothing else holds the version (no CHANGELOG). If a new place appears, update it too and add it here.

## Steps

1. **Base it on main, not the branch.** Read the version from main:
   `git show main:package.json` and find `"version"`. If the branch already changed the version
   (`git diff main -- package.json`), don't bump twice: check it is the right level and fix it if not.
2. Work out the new version from the table above.
3. Edit both files (`package.json`, `src/header.js`).
4. Run the full tests and the build. On Windows PowerShell `npm` may be blocked by the execution
   policy, so use `npm.cmd test` and `npm.cmd run build`. The build line must say `vX.Y.Z`.
5. Commit on the feature/bugfix branch, separately from the code change:
   `Version X.Y.Z`, ending with the attribution line the session asks for.
6. In the merge proposal (see the git-workflow skill), state the old and new version and the
   level (PATCH / MINOR / MAJOR) with one line on why.

## Gotchas

- **Two branches at once:** each bumps from main at the time. After the first one merges, the
  second must re-read main and bump again from the new version before it merges (for example
  both had 1.4.0 -> 1.5.0; the second becomes 1.6.0, or 1.5.1 if it is only a fix).
- **Never tag or push** as part of a bump. Pushing `main` with a new version releases it
  automatically (the release workflow creates the `vX.Y.Z` tag and GitHub Release, see
  CONTRIBUTING.md), so push only when the user asks.
- Pre-releases (`X.Y.Z-rc.N`) are only for a release candidate the user asks for.
