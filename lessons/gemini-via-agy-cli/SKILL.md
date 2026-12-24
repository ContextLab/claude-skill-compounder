---
name: gemini-via-agy-cli
description: Use when calling Gemini from the command line (video, image or text understanding, a second-opinion review), or when the gemini CLI fails with IneligibleTierError / 'This client is no longer supported for Gemini Code Assist'.
match: ["(^\\s*|[;&|(]\\s*|\\b(?:do|then|else)\\s+)gemini(\\s|$)"]
created: 2026-11-19
updated: 2026-11-20
---
Use the Antigravity CLI `agy` for Gemini, not the `gemini` CLI: `agy --add-dir <dir> --print-timeout 600s -p "<prompt naming the file by absolute path>" </dev/null`. The old `gemini -p ...` exits 1 at login with "IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals". For a code review in print mode, paste the code to be reviewed into the prompt and tell it to use no tools: when it tries to run a shell command, print mode cannot ask for permission, exits 0 and prints nothing except "no output produced — a tool required the command permission that headless mode cannot prompt for". A quota error (429 RESOURCE_EXHAUSTED) states when it resets; retry after that.
