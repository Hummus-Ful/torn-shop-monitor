// PostToolUse hook: after Claude runs `git push` (Bash or PowerShell tool, or a command typed into
// the desktop app's Terminal panel by run_in_terminal), remind it to use the
// release-notes skill. It only adds context; it never blocks anything. Pushes made outside
// Claude Code (your own terminal) don't run hooks.
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  let command = '';
  try {
    command = String(JSON.parse(input)?.tool_input?.command ?? '');
  } catch {
    process.exit(0);
  }
  const isPush = /\bgit\b(?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|-c\s+\S+|--?[\w-]+(?:=\S+)?))*\s+push\b/.test(command);
  if (!isPush || /--dry-run|\s-n\b/.test(command)) process.exit(0);
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      additionalContext:
        'A git push just ran. If it succeeded, follow the release-notes skill ' +
        '(.claude/skills/release-notes/SKILL.md): it decides whether this push released a new ' +
        'version and, if so, writes the forum release notes.',
    },
  }));
});
