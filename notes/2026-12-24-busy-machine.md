# 24 December 2026: guard checks and log writes on a busy machine

Three failures were reported on 72b6e5d: two guard checks not answered within 1500 ms (in
two projects), and one `log` stopped at 2000 ms, after which the rest of that turn's events
were not written.

## Measured (12 cores, load average 35 to 42)

- `check` on the live store: 208 ms of CPU a call. About 90 ms of it was Python compiling
  bin/compound, which it does on every run of a program given by path; unmarshalling the
  same bytecode takes 3 ms.
- Interleaved for 55 s, 102 calls each: as it was, median 352 ms, 99% within 670 ms, longest
  684 ms; from kept bytecode, 143, 255 and 332 ms.
- The event log's size is not the cause for `check`, which does not read it. `log` reads it
  for a `recall` event only.
- Not reproduced: a check of more than 1.5 s. What holds one for that long is still unknown.

- `events`, reported later the same evening, stopped at 2000 ms: about 300 ms of CPU went on
  parsing 43,681 lines. Here the log's size is the cause, with the load.

## Changed

- `bin/compound-mod`: starts bin/compound with its bytecode kept. The mod runs this one.
- `check`: 2 s, and a second try beside the first after 1 s. A call waits 3 s at most.
- `log`: a hook waits 2 s, the write has 15 s and goes on behind it; events are written one
  after another and `log` is never given up for a turn.

- `events --session/--type/--unsettled`: lines that cannot match are not parsed.
- After two calls in a row with no answer `check` rests for 30 s, not for the rest of the turn.
- The CLI's own limits on patterns (200 ms to vet, 500 ms to match) are CPU time, with twice
  as much by the clock. By the clock alone, an ordinary guard that waited for a
  processor was dropped as if its pattern had no end. Found because the test
  `test_the_same_guard_under_another_name_is_refused` failed at a load of 120.

## Open

- An event still waiting when its session ends is lost.
- At a load of 120 to 190 a call can still go unguarded: one check in a guard journey had
  both tries late. In 20 checks each at a load of 114 the old CLI took a median of 1.7 s (5
  over 2 s), the new one 0.9 s (none over 2 s). Only a longer wait would close the rest.
