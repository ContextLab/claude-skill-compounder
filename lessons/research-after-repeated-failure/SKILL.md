---
name: research-after-repeated-failure
description: Use when the same goal has failed two or three times in a row with different attempts (a tool, service, system feature or integration keeps refusing, each fix reveals a new error), before trying another variant.
created: 2026-12-07
---
After two or three failed attempts at the same goal, stop varying the attempt and start a
research subagent in the background: has someone already solved or documented this? Give it
the exact error texts and codes, the versions, what was tried and ruled out, and specific
questions; ask for primary sources (specifications, source code, project repositories, issue
threads) with a URL per claim and anything unverified marked as such. Keep working on parts
that do not depend on the answer, then test what it finds.

Wrong way: trying one more guess after each failure. Each guess costs a full test cycle, and
often the user's time (a password prompt, a wait), while the cause is already written down
somewhere: a vendor's client source that refuses the case on purpose, or an open-source
project that runs the same setup with a recipe.
See also research-existing-solution-first, for looking before building.
