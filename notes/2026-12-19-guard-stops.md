# 2026-12-19: too many guard stops

The report: the compounder "has failed many times recently", and many
"[compound] This call was stopped before it ran" messages.

## What the event log says (5 to 19 December)

- 62 `error` events. Nearly all are a CLI call or a shell call that ran past its budget
  (`cli.find`, `cli.index`, `guard.check`, `claim`, `capture.judge`). `compound check`
  takes 0.11 s on an idle machine; the load average was 14 when measured. They fail open
  and are not what the user sees.
- 1,558 `guard` events (stops) in 19 sessions, up to 340 in one session. 151 were sent
  again unchanged; the rest were rewritten, which does not show the stop was right.

| Lesson | Stops | Recalls after a real failure | Finding |
|-|-|-|-|
| zsh-nomatch-glob | 382 | 57 | the `ls`/`find` text pattern stopped globs that match; the probe is the sure test |
| worktree-agent-heredoc-to-script | 181 | 4 | 10 stops were in a worktree; a pattern cannot see that context |
| worktree-agent-quote-variable-paths | 139 | 0 | same (6 in a worktree) |
| worktree-agent-no-cd-elsewhere | 62 | 2 | same (0) |
| worktree-session-git-plain-commands | 31 | 8 | same (0) |
| macos-no-timeout | 61 | 1 | wrong on this machine: macOS 27.2.1 has `/usr/bin/timeout` |
| rm-glob-after-cd-denied | 108 | 0 | not judged: stops every `rm` with a variable |
| expected-absence-or-true | 106 | 15 | not judged |
| pgrep-pattern-matches-own-shell | 64 | 2 | not judged: stops every `pkill -f` and `pgrep -f` |

## Cause

A one-way ratchet. A lesson recalled twice after its failure is "ineffective", and the
session is not let finish until it widens the pattern (`hooks/render.ts`, "Strengthen this
lesson now"). Nothing measures what a pattern stops, and nothing asks for one to be
narrowed. A stop also repeats for every new text in a session until a stopped call is
sent again unchanged, which sessions rarely do: they rewrite the call instead.

## Done (the user's own lessons, through `compound add --update`)

- The four worktree lessons: pattern dropped (`--no-match`); they are still recalled.
- zsh-nomatch-glob: keeps the `unmatched-glob` probe and the URL-with-`?` pattern; the
  `ls`/`find` and `--include=` parts are gone (the probe covers the option form).
- macos-no-timeout: pattern dropped and the text corrected.
- The lessons as they were: `~/.claude/compound-lessons-before-2026-12-19/`.

These six made 856 of the 1,558 stops.

## Decided and built

The user chose a cap: a lesson's pattern refuses at most three calls a session
(`GUARD_STOPS` in `hooks/render.ts`), then its override goes on record. Probe hits are
not counted. The count is kept as claims (`count-<n>-<lesson>`). The message that asks
for a wider pattern now says what a wider pattern costs. Tests: two in
`hooks/probe.test.ts`; `docs/design.md` section 2 has the measurement.

## Open

- A "noisy" flag in `status` was part of the chosen option and is not built: the log has
  no honest sign that a stop was wrong except a call sent again unchanged, and sessions
  mostly rewrite instead.
- `status` FAIL duplicates: `gemini-via-agy-cli` (the user's copy says more than the
  shipped one) and `verify-transient-before-waiting` (differs by the origin line only).
  `compound update` drops such copies; it was not run from a development session.
- Not judged: rm-glob-after-cd-denied, expected-absence-or-true,
  pgrep-pattern-matches-own-shell.
