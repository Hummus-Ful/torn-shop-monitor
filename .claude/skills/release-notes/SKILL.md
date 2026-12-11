---
name: release-notes
description: Write the forum release notes for a new version of the userscript, with screenshots of any UI changes. Use right after code is pushed to GitHub (a git push of main or of a v* tag), and whenever the user asks for release notes, a changelog or a forum update. Not for local changes that have not been pushed.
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
6. **Screenshots of UI changes.** For every bullet that changes what the player sees (a new
   button in the alert popup, a new option, a new tab, row or status text), take a screenshot
   that shows it. Skip this for changes with nothing new to see (timing, fewer API calls, a fix
   that only stops something wrong from happening). See **Screenshots** below.
7. **Save it**: add the entry at the top of `local/release-notes.md`, right under
   `**Release notes and updates:**` (newest version first). `local/` is gitignored, so this file
   is never committed; create it with that header line if it is missing. It keeps every version,
   so the user can paste the whole post too.
8. **Show it** in your reply inside a ```markdown code block (so the `**` stays as typed for the
   forum), the new version only, and say the full post is in `local/release-notes.md`. Then send
   the screenshots with SendUserFile, and list them under the notes: file path and which bullet
   each one goes with, so the user can attach them to the forum post.
9. Optional, only if the user says yes: once the Release workflow finished, put the same text on
   the GitHub Release with `gh release edit vNEW --notes-file <file>`. Never do this unasked.

## Screenshots

Taken from the dev preview (the real script on a fake Torn page with a fake API, no Torn calls),
with `scripts/screenshot.mjs`, which drives a headless Chrome or Edge and saves PNG files.

1. **Use the released code.** The working tree must match `origin/main` (no local changes);
   otherwise the shots could show something not released.
2. **Start the preview**: `preview_start` with name `preview` (from `.claude/launch.json`), or
   `node scripts/serve.mjs`. It serves http://127.0.0.1:5178/dev/preview.html.
3. **Find the steps** that bring the feature on screen. Read the change in `src/`, and if needed
   look at the preview in the built-in browser (`read_page`) for selectors. Useful ones:
   - Preview controls: `[data-access='Limited Access']` (key level: `Public Only`,
     `Minimal Access`, `Limited Access`, `Full Access`), `[data-wallet='1000']` (0, 1000, 250000,
     10000000), `[data-glue='640']` (Glue stock: 640, 5, 0), `#check-now`,
     `[data-status='Traveling']`, `[data-fly='Torn']`, `#buy10`, `#dark`.
   - Open the panel: `#sidebarroot [data-tssm-nav] a`, then wait for `#tssm-root .tssm-panel`.
     Tabs: `#tssm-tab-status`, `#tssm-tab-watch`, `#tssm-tab-today`, `#tssm-tab-options`,
     `#tssm-tab-key`. Options: `[data-name='<option name>']`. Close: `[data-action='close-panel']`.
   - Alert popup: `#tssm-root .tssm-popup` (shows after a restock and `#check-now`).
4. **Take the shots**, one run per feature, cropped to the part that shows it (the popup, the
   panel), into `local/screenshots/vNEW/` (gitignored) with names that say what they show.
   Example (v1.4.0, Company funds button):
   ```
   node scripts/screenshot.mjs "click:[data-access='Limited Access']" "click:[data-wallet='1000']" "click:[data-glue='640']" "wait:1500" "click:#sidebarroot [data-tssm-nav] a" "waitfor:#tssm-root .tssm-panel" "click:#tssm-tab-options" "wait:300" "click:[data-name='vaultCompany']" "wait:300" "shot:local/screenshots/v1.4.0/options-company-funds.png::#tssm-root .tssm-panel" "click:[data-action='close-panel']" "click:#check-now" "waitfor:#tssm-root .tssm-popup" "wait:1000" "shot:local/screenshots/v1.4.0/alert-company-funds.png::#tssm-root .tssm-popup"
   ```
   Steps: `click:`, `waitfor:`, `wait:<ms>`, `eval:<js>`, `shot:<file>` or
   `shot:<file>::<selector>`. Options: `--mobile` (phone layout, for Torn PDA changes), `--dark`.
   Each run starts from a clean profile, so set up every state it needs.
5. **Look at every image** (Read it) before sending: the feature must be visible and the state
   must make sense (no error status, no half-loaded panel). Retake it if not.
6. Stop the preview server if you started it.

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
