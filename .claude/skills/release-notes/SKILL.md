---
name: release-notes
description: Write the forum release notes for a new version of the userscript. Use right after code is pushed to GitHub (a git push of main or of a v* tag), and whenever the user asks for release notes, a changelog or a forum update. Not for local changes that have not been pushed.
---

# Release notes for the forum

The user posts these notes in the Torn forum thread of the script, so players know what changed.
They are written for players, not developers.

## When to run

- **After a push to GitHub**, never for local work that is not pushed. A project hook
  (`.claude/hooks/release-notes-on-push.mjs`) reminds you after every `git push`.
- A push releases something only when `main` (or a `v*` tag) now has a version that had no
  release yet: the release workflow then tags `vX.Y.Z` and creates the GitHub Release (see
  CONTRIBUTING.md). So:
  - Push of a `feature/` or `bugfix/` branch: no notes. Say nothing, or one line at most.
  - Push of `main` with no version bump (docs, tests, tooling): no notes. One line: "No new
    version in this push, so no release notes."
  - Pre-release (`X.Y.Z-rc.N`): no notes unless the user asks; players don't get these.
  - The version already has an entry in `local/release-notes.md`: don't write it again.
- If the push failed, do nothing.

## Steps

1. **Find the new version.** `git fetch origin --tags`, then `git show origin/main:package.json`
   and read `"version"`. Call it `vNEW`.
2. **Find the previous release.** `git tag --list "v*" --sort=-v:refname`; take the highest tag
   below `vNEW` without a `-` (skip `-rc` tags). Call it `vPREV`. The `vNEW` tag may not exist
   yet (the workflow creates it a minute after the push), so use `origin/main` as the end.
3. **Collect what changed** between `vPREV` and `origin/main`:
   - `git log --no-merges --format="%h %s%n%b" vPREV..origin/main`
   - `git log --merges --format="%s" vPREV..origin/main` (branch names say fix or feature)
   - `git diff --stat vPREV..origin/main -- src`, and read the diff of `src/` where a commit
     message doesn't make the visible effect clear.
   - CONTRIBUTING.md (Decisions, Gotchas) and README.md for the exact words the UI uses.
4. **Keep only what players notice**: behaviour, UI, options, alerts, API calls they would
   care about, key level needs. Drop tests, docs, dev preview, build, CI/release workflow,
   skills, refactors and the version bump itself. Several commits for one change = one bullet.
   If nothing is left, say so and write no entry.
5. **Write the entry** in the style below.
6. **Save it**: add the entry at the top of `local/release-notes.md`, right under
   `**Release notes and updates:**` (newest version first). `local/` is gitignored, so this file
   is never committed; create it with that header line if it is missing. It keeps every version,
   so the user can paste the whole post too.
7. **Show it** in your reply inside a ```markdown code block (so the `**` stays as typed for the
   forum), the new version only, and say the full post is in `local/release-notes.md`.
8. Optional, only if the user says yes: once the Release workflow finished, put the same text on
   the GitHub Release with `gh release edit vNEW --notes-file <file>`. Never do this unasked.

## Style

Match the user's earlier notes (they are in `local/release-notes.md`). Example:

```markdown
**v1.3.0**
- Fixed: Without an API key, the script now reports the missing key instead of another pause reason.

- New: Alerts show your wallet, how many you can afford, and how much cash to add if you're short. Needs a Limited or Full key.
- New: In hospital or jail, your status is rechecked every 30 minutes, so an early release resumes checking sooner. Not for federal jail.
```

- Version line: `**vX.Y.Z**` alone on its line, then one bullet per change.
- Each bullet starts with a label: `Fixed:`, `New:`, `Changed:` or `Removed:`. Order: Fixed,
  New, Changed, Removed, with a blank line between groups when there is more than one.
- One or two short sentences per bullet. Plain English, second person ("you", "your"),
  present tense: say what the player sees or can do now.
- Fixed: describe the correct behaviour now, not the code cause ("Snooze now lasts the full 10
  minutes, even if you change pages"), not "fixed a bug where...".
- Use the names the player sees in the script and in Torn: Shop Monitor row, header pill,
  Options, API key tab, Snooze, Dismiss for the day, Torn's sidebar.
- Say who it is for when it matters: the key level needed ("Needs a Limited or Full key",
  "With a Minimal key or better"), "Torn PDA too", limits ("Not for federal jail"), and what
  they need to do, if anything ("Use the Shop Monitor row in Torn's sidebar").
- Never: function or file names, API endpoints, selections, plan or milestone numbers,
  "leader tab", localStorage, commit hashes, test or build talk. No emojis, no em dashes
  (use a colon or a new sentence).
- Numbers as players know them: "every 30 minutes", "1 minute before you land", "$".
- Keep it short: the forum post is read on phones. Leave out small internal fixes nobody saw.
