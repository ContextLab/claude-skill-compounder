import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, Timer } from 'claude-code'
import type { CompoundBand, CompoundBoard, CompoundBusyKind } from '../types'
import { isOff, isQuiet, knobsFrom, type Knobs } from './knobs'
import { fixPrompt, parseFix, parseRecall, parseReuse, recallPrompt, reusePrompt } from './judge'
import {
  askAgainAt, bareRetry, betweenLine, BUDGET, callText, candidateText, captureContext, changesStore, cliCall, digest, errorKey, errorReport, errorStatus, FIX_ATTEMPTS, guarded, guardReason, GUARD_STOPS, mentionsCli, ranBetween,
  sameCall, soleCli, soleCliShape,
  heldStep, indexContext, inputOf, isCommand, judged, knownContext, mayRunScript, newsKey, owedStatus, promotedText, ranOut, recallContext, refusal, repeatDue, repeatRecallContext, repeatKey, repeatStatus, reportsEvents, reusable,
  resembles, reuseContext, reuseStatus, ruleRefusal, shellError, shellFailure, stopDebt, stopEvidence, stopNudge, stopStrengthen, stallsAllowed, storeNews, toast, turnAfterCall, turnAfterPrompt, turnAfterStop, typedByUser,
  insightContext, unsettledContext, usedStatus, userOrigin,
  type Failure, type Held, type Repeat, type Turn,
} from './render'
import { oneLine, redact } from './safe'
import {
  askedTimes, learnedSince, mayNudge, memoOf, otherProjects, parseEvents, parseFound, parseGuards, parseGuardTools, parseHits, parseIndex, parseInventory, parseLogged, parseMet, parseMoved, parseOwed, parseScripts, parseShow,
  parseInsights, parseStarted, parseTimedOut, parseUnsettled, parseUsed, settlers,
  type Earlier, type Event, type Found, type Item, type Met,
} from './store'
import {
  allLines, alsoNoted, bandRow, began as checkBegan, candidatesText, boardFrom, boardLines, captured, detailFrom, detailLines, emptyPane, ended as checkEnded, erred, failedDetail, firstKey, forPane, forSession, FRAME_MS,
  greeted, GUARD_SHOW_MS, INSIGHTS_STARTED, inventoried, itemsFrom, keyLines, motion, newTurn, noted, openedBy, openKey, paneAll, paneBack, paneItems, paneOpening, paneRead, phaseKey,
  reuseFound, reuseIdle, settledBy, stepped, synced, unfixed, watched, weakened,
  type Line, type Seg,
} from './view'

// compound: before a substantial task it looks for existing work to reuse, and after a
// problem is solved it has the lesson written down. Five moments, each one a hook:
//
//   1 reuse    prompt.submit   a typed, substantial prompt gets the existing work that covers it
//   2 guard    tool.call       a call matching a lesson's `match` is refused, once for its text,
//                              until the session sends a refused call again unchanged
//   3 recall   tool.call       a failed call gets the recorded lesson that describes it
//                              (a call refused before it ran is not a failed call, and a Bash
//                              call that exited 0 with a shell error in its output is one; the
//                              same failure again in the session gets the lesson's name alone)
//   4 capture  tool.call       a success after a held failure makes the session owe a lesson
//                              (one failure is held per agent loop; a failure a lesson is
//                              recalled for leaves it held; the held call passing unchanged
//                              with nothing run between is a retry, not a fix; the judge runs
//                              behind the call, and its answer comes with the loop's next result)
//   5 stop     classic.Stop    an owed lesson, or an owed strengthening of one, refuses the stop
//                              once; a long turn is asked once
//
// And once per session, at its first typed prompt, it tells the session what earlier
// sessions in this project left unsettled and what Claude Code's /insights found that
// nothing has settled, and asks the CLI to start a run of /insights when one is due.
//
// Two more things are seen. A SKILL THAT IS USED: when the engine expands a skill's prompt
// (`skill.prompt`: the Skill tool, a typed `/name`, a preload, one event for each), the CLI
// is asked to count it (`compound use`), which it does for a skill it lists. That is done
// AFTER the hook has answered, so the skill waits for nothing. A REQUEST THAT KEEPS COMING
// BACK: when the reuse check's judge names earlier requests of the same kind, made in
// enough other sessions, and no recorded work covers the request, the note added to the
// prompt offers to make it a skill, once per session per kind of request.
//
// WHAT IS OWED, AND WHAT SETTLED IT, IS THE CLI'S TO SAY. While the session owes a lesson
// or a strengthening, the mod asks `compound events --unsettled --session S` after EVERY
// tool call (any tool, the main loop or a subagent) and at the stop, and the band, the
// status entry and the refusal follow that answer. The text of a command settles nothing:
// it is read only to turn the "recording" spinner, to leave the CLI's own calls unguarded,
// and to know that a call may have written an event worth a toast.
//
// A REFUSAL HAPPENS AT MOST ONCE FOR WHAT IT IS ABOUT (a guard's for a lesson and a call
// text, a stop's for a debt). A guard's deny and a stop's refusal each need a claim
// (see `claim`), and a claim that cannot be made means the mod does not refuse.
//
// A plugin gets ONE unmatched tool.call hook, so moments 2, 3 and 4 share it.
//
// THE MOD NEVER READS OR WRITES A LESSON FILE OR THE EVENT LOG. Every store operation is
// one `$.process.run` of bin/compound, and ./store reads what it prints. Every firing
// writes an event that way and sets the status entry.
//
// EVERY CLI CALL HAS A BUDGET (./render BUDGET): 2 s on a tool-call or stop path, 5 s at a
// typed prompt, and 8 s for a guard. Before a tool call the mod asks ONE thing, `check`, and
// makes no listing; a check that has not answered after 1 s is started a second time beside
// the first, and the first answer is used. A subcommand that ran out of time rests for 30 s, or until
// the next typed prompt (`rests`), and `check` does after two calls in a row: a turn can last
// hours, and a busy minute must not cost the rest of it. The listing of the lessons goes on
// behind a hook that waited 2 s for it, which then uses the last one it had (`lessons`). AN EVENT IS NOT LOST TO A SLOW `log`:
// the hook goes on after 2 s, and the write goes on behind it (`append`). Every failure of the mod itself is
// caught, logged as an `error`, and told to Claude at the next typed prompt. Lesson text is
// only ever shown to Claude as a quotation (./render), never as the mod's own instruction.
// COMPOUND_OFF=1 switches all of it off.
//
// WHAT THE PERSON SEES is drawn from values kept in `$.state` (see ../types and ./view):
// the band above the prompt, which shows the check in flight and what the last moment did,
// and the `/compound` pane, a dashboard read from `compound status --json` and `compound
// events --json`, with a list of every lesson (`compound list --json`) and a view of one
// (`compound show <name> --json`) behind its Buttons. The pane's reads are made when it
// opens, at a press and on a timer after an event, never on a path a tool call waits on.
// A drawing problem never breaks a turn: every render hook answers
// `next(e)` on any failure, and logs one `error` per session per kind. One timer animates
// the band, and it runs only while a spinner turns or a result fades. COMPOUND_QUIET=1
// turns the band off; the status entry and the toasts stay.
//
// Everything that touches `$` is in this file: the engine follows `$` into a function
// declared here and never across an import. The pure halves are ./judge (the three
// questions), ./render (the messages), ./store (the CLI's JSON), ./knobs and ./safe.

const LOGGED_CALL = 4000
const LOGGED_ERROR = 2000
// What `spawn` answers in place of an exit code: the child could not start, it was killed
// at its budget, or it was not started because its subcommand ran out of time this turn.
const NOT_STARTED = -1
const TIMED_OUT = -2
const SKIPPED = -3
// How many prompt-log candidates the judge is shown.
const CANDIDATES_MAX = 5
// By its path: a session whose PATH holds no `sh` still has its claims, and so its refusals.
const SH = '/bin/sh'
const CLAIMS_KEPT_DAYS = 14
const SETTINGS_TTL_MS = 30000
const INVENTORY_TTL_MS = 60000
// How many other projects' lessons are looked at when a call fails.
const OTHER_PROJECTS = 6
// How many unsettled captures a session's first prompt is told about.
const UNSETTLED_SHOWN = 5
// How many findings of /insights it is shown; the CLI stops listing one after 3 sessions were
// (a headless one is not counted).
const INSIGHTS_SHOWN = 3
// The pane's id, how long after an event its data is read again, and how many events it asks for.
const PANE = 'compound'
const BOARD_AFTER_MS = 400
const BOARD_EVENTS = 20
// The log also holds one `judge` event per question, which the pane does not draw: this
// many rows are read so that twenty of the others are among them.
const BOARD_READ = 80
// The rows the pane asks for where it opens above the prompt.
const PANE_ROWS = 34

const BAND = atom({ plugin: 'compound', key: 'band' } as const, null)
const FRAME = atom({ plugin: 'compound', key: 'frame' } as const, 0)
const BOARD = atom({ plugin: 'compound', key: 'board' } as const, null)
// Which of the pane's views is shown, and what the list and the lesson views were read as.
const VIEW = atom({ plugin: 'compound', key: 'pane' } as const, null)

type Ran = { code: number; stdout: string; stderr: string }
// `tries`: how many times the question was put, when more than once.
type Reply = { text: string | undefined; ms: number; reason: string; tries?: number }
// What a claim answers. `mine`: this instance acts. `taken`: it was already done in this
// session. `unusable`: the record on disk cannot be made, so nothing is known across copies.
type Claim = 'mine' | 'taken' | 'unusable'

// Module variables are per process and survive /clear, so everything that belongs to a
// session is keyed on the session id (and, for a held failure, on the agent loop too).
const held = new Map<string, Held>()
const turns = new Map<string, Turn>()
const commands = new Set<string>()
const failures = new Map<string, Failure[]>()
// What this process has already done once, as `<session>\0<key>`: the first check of every claim.
const claimed = new Set<string>()
// How many calls each lesson's pattern has refused, per session (`<session>\0<lesson>`),
// as far as this copy knows: where the count on disk is read from.
const stops = new Map<string, number>()
// Failures that are logged once per session however often they repeat, as `<session>\0<where>`.
const failedOnce = new Set<string>()
// How many failure reports each session has been given.
const reports = new Map<string, number>()
// The subcommands that ran out of time in a session's current turn. None of them is
// called again until the next typed prompt starts a turn.
const stalled = new Map<string, Map<string, number>>()
// Until when a subcommand rests in a session (`<session>\0<verb>`), in the clock's milliseconds.
const rests = new Map<string, number>()
// The sessions whose last `check` said that no lesson carries a pattern: nothing can hit,
// so no call is made before a tool call. Forgotten at each typed prompt and whenever the
// session runs a CLI command that changes the store.
const noGuards = new Set<string>()
// The tools some guard applies to, as a session's last `check` said: before a call of any
// other tool nothing can hit, so no call is made. Forgotten when `noGuards` is.
const guardTools = new Map<string, Set<string>>()
// THE FIX JUDGE RUNS BEHIND THE CALL. Each question running or answered and not yet given
// to Claude, per agent loop (`<session>:<agent loop>`): what it produced goes on the loop's
// next tool result, of any tool, and the stop awaits the session's still running.
type Judging = { done: boolean; out: string[]; running: Promise<void> }
const judging = new Map<string, Judging[]>()
// The held failures a fix judge has resolved (a fix, or a lesson already recorded).
const resolved = new WeakSet<Held>()
// The lessons shown in full beside a failure, per session, by the failure's key (./render
// errorKey): the same failure met again gets one line naming the lesson, and no judge.
// Forgotten when the store changes, since the lesson may have been rewritten.
const recalledFor = new Map<string, Map<string, Item>>()
// What a guard refused, as `<session>:<agent loop>:<tool>`, until that loop's next call of
// the tool: a `retry` event then says whether it was the refused call sent again.
// `patterns`: the lessons among them whose hit was a pattern's, which the call sent again
// unchanged overrides.
const refusedCalls = new Map<string, { lessons: string[]; patterns: string[]; text: string }>()
// The events of a session's own CLI calls that were already toasted, per session.
const told = new Map<string, Set<string>>()
// What each session owes, as the CLI last said: the ids of its unsettled captures, the
// lessons it owes a strengthening for, and the time of the oldest of them in seconds.
type Owing = { ids: string[]; weak: string[]; since: number }
const owing = new Map<string, Owing>()
let sweptClaims = false
let ownCli: string | undefined
let ownRunner: string | undefined
// The last event being written: events are written one after another, in the order they
// happened, so a slow log never has several processes waiting at once.
let writing: Promise<unknown> = Promise.resolve()
// Whether an event outlasted what a hook waits for it and is still being written: until the
// log has caught up, no hook waits for it again.
let logBehind = false
let settings: { at: number; off: boolean; quiet: boolean; knobs: Knobs } | undefined
// The band's one timer, whether a frame is being drawn, and what the last frame showed.
let ticker: Timer | undefined
let ticking = false
let drawn = ''
// Whether the band is in view on each surface that last drew it: false while the person has
// collapsed it there (`isCollapsed`). A surface that never said is taken to show it.
const bandInView = new Map<string, boolean>()
// The wait before the pane's data is read again, and how many checks were given an id.
let boardWait: Timer | undefined
let checks = 0
// What the CLI last listed, here and in other projects. `at` is 0 once the store has changed:
// it is asked for again, and is what a hook uses when the new listing is late.
let listed: { at: number; root: string; items: Item[] } | undefined
let elsewhere: { at: number; root: string; items: Item[] } | undefined
// A listing being made. `late`: a hook has waited its time for it, and none waits again.
type Flight<T> = { root: string; late: boolean; run: Promise<T> }
let listing: Flight<Item[] | undefined> | undefined
let knowing: Flight<Item[]> | undefined

function nowS(): number {
  return Math.floor(Date.now() / 1000)
}

function said(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

// ---- the CLI, the model, the environment ----------------------------------------------

// The CLI this mod calls and names in every message: the one shipped beside it, else
// COMPOUND_BIN, else whatever `compound` is on PATH.
async function cliPath($: EngineInterface): Promise<string> {
  if (ownCli !== undefined) return ownCli
  const own = `${$.plugin.root}/bin/compound`
  if (await $.fs.exists(own)) {
    ownCli = own
    return own
  }
  return (await $.env.get('COMPOUND_BIN')) || 'compound'
}

// What `spawn` starts: the package's CLI through bin/compound-mod, which keeps its bytecode
// and so starts in half the CPU time, else the CLI itself. Messages always name `cliPath`.
async function runner($: EngineInterface): Promise<string> {
  if (ownRunner !== undefined) return ownRunner
  const cli = await cliPath($)
  if (cli !== ownCli) return cli
  ownRunner = (await $.fs.exists(`${cli}-mod`)) ? `${cli}-mod` : cli
  return ownRunner
}

// The verb of a Bash call that is the CLI's own call, or undefined: see ./render soleCli.
// Only the path the mod itself runs qualifies. The bare name `compound` never does, and no
// question is put to a shell about what it would run: the shell that answers is never the
// shell that runs the call.
async function ownCall($: EngineInterface, command: string): Promise<string | undefined> {
  if (soleCliShape(command) === undefined) return undefined
  return soleCli(command, await cliPath($))
}

// Where CLI calls run: the repository's root, or where the session started. Never the
// shell's current directory, which moves with every `cd`.
async function projectRoot($: EngineInterface): Promise<string> {
  const repo = await $.session.repo()
  return repo?.root ?? (await $.session.root())
}

async function readSettings($: EngineInterface): Promise<{ off: boolean; quiet: boolean; knobs: Knobs }> {
  if (settings !== undefined && Date.now() - settings.at < SETTINGS_TTL_MS) return settings
  // `$.env.get` takes a literal name, so each is written out.
  const isSwitchedOff = isOff(await $.env.get('COMPOUND_OFF'))
  const quiet = isQuiet(await $.env.get('COMPOUND_QUIET'))
  const found = knobsFrom({
    promptMinChars: await $.env.get('COMPOUND_PROMPT_MIN_CHARS'),
    turnMinCalls: await $.env.get('COMPOUND_TURN_MIN_CALLS'),
    nudgeCooldown: await $.env.get('COMPOUND_NUDGE_COOLDOWN'),
    model: await $.env.get('COMPOUND_MODEL'),
    judgeTimeout: await $.env.get('COMPOUND_JUDGE_TIMEOUT'),
    repeatMin: await $.env.get('COMPOUND_REPEAT_MIN'),
  })
  settings = { at: Date.now(), off: isSwitchedOff, quiet, knobs: found }
  return settings
}

async function off($: EngineInterface): Promise<boolean> {
  return (await readSettings($)).off
}

async function knobs($: EngineInterface): Promise<Knobs> {
  return (await readSettings($)).knobs
}

async function resting($: EngineInterface, sid: string, verb: string): Promise<boolean> {
  const until = rests.get(`${sid}\u0000${verb}`)
  return until !== undefined && until > (await $.clock.now())
}

// A subcommand ran out of time: counted, and rested when that was once too often. `left` is
// what a report of it adds.
async function wasLate($: EngineInterface, sid: string, verb: string): Promise<{ rests: boolean; left: string }> {
  const late = (stalled.get(sid)?.get(verb) ?? 0) + 1
  stalled.set(sid, (stalled.get(sid) ?? new Map<string, number>()).set(verb, late))
  if (late < stallsAllowed(verb)) return { rests: false, left: '' }
  rests.set(`${sid}\u0000${verb}`, (await $.clock.now()) + BUDGET.rest)
  return { rests: true, left: `; it rests for ${BUDGET.rest / 1000} s` }
}

// One CLI call, with the session stamped on it and the three store locations passed
// through when they are set. `project` runs it as another project. A call that is not
// `counted` (the pane's own reads) neither marks its subcommand as out of time nor is
// skipped for it. `timeoutMs` is its
// budget: past it the child is killed and the answer is TIMED_OUT. A subcommand that did so
// `stallsAllowed` times in a row is not started again while it rests (SKIPPED). Never rejects: a child that could not start is
// NOT_STARTED with the reason as its stderr.
async function spawn($: EngineInterface, args: readonly string[], stdin?: string, project?: string, timeoutMs: number = BUDGET.call, counted = true): Promise<Ran> {
  const verb = args[0] ?? ''
  let sid = ''
  let began = 0
  try {
    sid = await $.session.id()
    if (counted && (await resting($, sid, verb))) return { code: SKIPPED, stdout: '', stderr: `compound ${verb} ran out of time and is resting` }
    const env: Record<string, string> = { CLAUDE_CODE_SESSION_ID: sid }
    const home = await $.env.get('COMPOUND_HOME')
    if (home) env.COMPOUND_HOME = home
    const claudeDir = await $.env.get('COMPOUND_CLAUDE_DIR')
    if (claudeDir) env.COMPOUND_CLAUDE_DIR = claudeDir
    const pinned = project ?? (await $.env.get('COMPOUND_PROJECT'))
    if (pinned) env.COMPOUND_PROJECT = pinned
    const argv = [await runner($), ...args]
    const cwd = await projectRoot($)
    began = Date.now()
    const done = await $.process.run(argv, { cwd, env, timeoutMs, ...(stdin === undefined ? {} : { stdin }) })
    if (counted) stalled.get(sid)?.delete(verb)
    return { code: done.exitCode, stdout: done.stdout, stderr: done.stderr }
  } catch (err) {
    if (began > 0 && ranOut(Date.now() - began, timeoutMs)) {
      const left = counted ? (await wasLate($, sid, verb)).left : ''
      return { code: TIMED_OUT, stdout: '', stderr: `compound ${verb} did not answer within ${timeoutMs} ms and was stopped${left}` }
    }
    return { code: NOT_STARTED, stdout: '', stderr: said(err) }
  }
}

// The guard's check. When it has not answered after BUDGET.checkAgain a second try is
// started beside it, so a stall that holds one process does not leave the call unguarded.
// The first try that answers, or fails for another reason than time, is the answer; the
// other ends by itself or at its budget. Both end BUDGET.check after the first began. Both
// late is ONE timeout of `check` (`stalled`).
async function checkCall($: EngineInterface, sid: string, stdin: string): Promise<Ran> {
  if (await resting($, sid, 'check')) return { code: SKIPPED, stdout: '', stderr: 'compound check ran out of time and is resting' }
  let timer: Timer | undefined
  let started = 0
  const ran = await new Promise<Ran>(resolve => {
    let stopped = 0
    const start = (limitMs: number): void => {
      started += 1
      void spawn($, ['check', '--guards'], stdin, undefined, limitMs, false).then(one => {
        if (one.code === TIMED_OUT) stopped += 1
        if (one.code !== TIMED_OUT || stopped === started) resolve(one)
      })
    }
    start(BUDGET.check)
    try {
      timer = $.clock.after(BUDGET.checkAgain, () => start(BUDGET.check - BUDGET.checkAgain))
    } catch {
      // No timer: there is one try.
    }
  })
  timer?.cancel()
  if (ran.code !== TIMED_OUT) {
    stalled.get(sid)?.delete('check')
    return ran
  }
  const { left } = await wasLate($, sid, 'check')
  return { ...ran, stderr: `compound check${started > 1 ? ', tried twice,' : ''} did not answer within ${BUDGET.check} ms and was stopped${left}` }
}

// Writes one event through `compound log`, after the events before it. The answer is the
// CLI's when it comes within BUDGET.call. When it does not, the answer is `undefined` and
// the hook goes on while the event is still being written; until the log has caught up, the
// events after it wait their turn and no hook waits for them. `failed` is told when an
// event could not be written in the end.
async function append($: EngineInterface, event: Record<string, unknown>, flags: readonly string[], failed: (ran: Ran) => Promise<void>): Promise<Ran | undefined> {
  const at = Date.now()
  let timer: Timer | undefined
  const write = writing.then(() => {
    // The CLI stamps the time. An event that waited its turn keeps the time it happened.
    const late = Date.now() - at >= 1000 ? { ts: new Date(at).toISOString().replace(/\.\d+Z$/, 'Z') } : {}
    return spawn($, ['log', ...flags], JSON.stringify({ ...late, ...event }), undefined, BUDGET.log, false)
  })
  writing = write
  const settled = write.then(async ran => {
    timer?.cancel()
    if (writing === write) logBehind = false
    boardStale($)
    if (ran.code !== 0) await failed(ran)
    return ran
  })
  if (logBehind) {
    void settled.catch(() => undefined)
    return undefined
  }
  const waited = new Promise<undefined>(resolve => {
    try {
      timer = $.clock.after(BUDGET.call, () => {
        logBehind = true
        resolve(undefined)
      })
    } catch {
      // No timer: the hook waits for the write.
    }
  })
  return Promise.race([settled, waited])
}

// ---- what the person sees: the band and the pane ----------------------------------------

// A drawing failure, from a place that cannot wait for the log: kept for the next typed
// prompt, once per session per kind.
function drawFailed($: EngineInterface, sid: string, kind: 'band' | 'pane', err: unknown): void {
  const id = `${sid}\u0000ui.${kind}\u0000`
  if (failedOnce.has(id)) return
  void failOnce($, sid, `ui.${kind}`, err).catch(() => undefined)
}

function stopTicker(): void {
  ticker?.cancel()
  ticker = undefined
}

// One frame: the spinner's next glyph, or a fading result's next phase. The timer stops
// itself the moment nothing on the band moves, with one last frame that draws what is left.
async function tick($: EngineInterface): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const now = await $.clock.now()
    const band = await read($, BAND)
    const how = motion(band, now)
    const key = phaseKey(band, now)
    if (how === 'still' || !bandShown()) stopTicker()
    if (how === 'spin' || key !== drawn) {
      drawn = key
      await update($, FRAME, () => now)
    }
  } catch (err) {
    stopTicker()
    drawFailed($, 'unknown', 'band', err)
  } finally {
    ticking = false
  }
}

// Whether any surface shows the band: one that cannot collapse it says so with false, and
// before any surface has drawn it nothing is known to hide it.
function bandShown(): boolean {
  if (bandInView.size === 0) return true
  for (const shown of bandInView.values()) if (shown) return true
  return false
}

// Starts the band's timer unless it runs or nothing of the band is in view: there is one,
// whatever starts it and however often. A collapsed band is drawn again when it is expanded,
// and that drawing starts the timer again when something on it still moves.
function animate($: EngineInterface): void {
  if (ticker !== undefined || !bandShown()) return
  ticker = $.clock.every(FRAME_MS, () => {
    void tick($)
  })
}

// Changes the band's state, which redraws the band. Never rejects, and does nothing when
// the band is switched off.
async function paint($: EngineInterface, change: (band: CompoundBand, now: number) => CompoundBand): Promise<void> {
  let sid = 'unknown'
  try {
    const s = await readSettings($)
    if (s.off || s.quiet) return
    sid = await $.session.id()
    const now = await $.clock.now()
    const next = await update($, BAND, kept => change(forSession(kept, sid), now))
    if (next !== null && motion(next, now) !== 'still') animate($)
  } catch (err) {
    drawFailed($, sid, 'band', err)
  }
}

// Runs `work` with the band's spinner turning under `kind`'s label.
async function during<T>($: EngineInterface, kind: CompoundBusyKind, work: () => Promise<T>): Promise<T> {
  checks += 1
  const id = `${kind}-${checks}`
  await paint($, (band, now) => checkBegan(band, id, kind, now))
  try {
    return await work()
  } finally {
    await paint($, band => checkEnded(band, id))
  }
}

// Whether the session still holds a failed call whose fix it is watching for, in any of its
// agent loops. One that has outlived its turns is dropped here, as a success would drop it.
function holds(sid: string): boolean {
  const turn = turns.get(sid)?.n ?? 0
  let any = false
  for (const [key, was] of held) {
    if (!key.startsWith(`${sid}:`)) continue
    if (heldStep(was, was.tool, turn) === 'expired') held.delete(key)
    else any = true
  }
  return any
}

// The band is made to say what the mod holds: while a failure is held the row shows it, and
// when the last one is dropped (its fix captured, its attempts used up, its turns over, the
// module started over) the row lets go of it. Called wherever `held` may have changed.
async function watch($: EngineInterface, sid: string): Promise<void> {
  const holding = holds(sid)
  await paint($, (band, now) => watched(band, holding, now))
}

// How many failures of the mod this session has not been told about.
function untold(sid: string): number {
  return (failures.get(sid)?.length ?? 0) + (failures.get('unknown')?.length ?? 0)
}

// Reads the pane's data again: `compound status --json` and `compound events --json`. Only
// while the pane is open, and never from a path a tool call waits on.
async function refreshBoard($: EngineInterface): Promise<void> {
  let sid = 'unknown'
  try {
    sid = await $.session.id()
    if (!(await $.ui.panes()).some(pane => pane.id === PANE)) return
    // Exit 1 is a health check that failed: the report is still the answer.
    const status = await spawn($, ['status', '--json'], undefined, undefined, BUDGET.command, false)
    const recent = await spawn($, ['events', '--json', '--limit', String(BOARD_READ)], undefined, undefined, BUDGET.prompt, false)
    const now = await $.clock.now()
    const board: CompoundBoard | undefined = status.code === 0 || status.code === 1 ? boardFrom(status.stdout, recent.code === 0 ? recent.stdout : '', sid, now) : undefined
    const problem = status.code === 0 || status.code === 1 ? 'compound status --json printed something unreadable' : `compound status ${why(status)}`
    await update($, BOARD, () => board ?? { session: sid, at: now, health: [], checks: 0, levels: [], lessons: [], recent: [], open: { unsettled: [], ineffective: [], candidates: [], errors: [], skips: 0, scripts: [] }, problem: oneLine(problem, 300) })
    // The list or the lesson on screen is read again with the dashboard.
    const pane = forPane(await read($, VIEW), sid)
    if (pane.view === 'all') await readItems($, sid)
    if (pane.view === 'lesson' && pane.detail !== null) await readLesson($, sid, pane.detail.name)
  } catch (err) {
    drawFailed($, sid, 'pane', err)
  }
}

// Reads one lesson for the pane: `compound show <name> --json`. A lesson the CLI cannot
// show is the view's to say, not a failure of the mod. The answer is drawn only while that
// lesson is still the one shown.
async function readLesson($: EngineInterface, sid: string, name: string): Promise<void> {
  const ran = await spawn($, ['show', name, '--json'], undefined, undefined, BUDGET.prompt, false)
  const now = await $.clock.now()
  const detail = ran.code === 0 ? detailFrom(ran.stdout, now) : undefined
  const problem = ran.code === 0 ? 'compound show --json printed something unreadable' : `compound show ${why(ran)}`
  await update($, VIEW, kept => paneRead(forPane(kept, sid), name, detail ?? failedDetail(name, problem, now)))
}

// Reads every lesson and skill for the pane: `compound list --json`.
async function readItems($: EngineInterface, sid: string): Promise<void> {
  const ran = await spawn($, ['list', '--json'], undefined, undefined, BUDGET.prompt, false)
  const items = ran.code === 0 ? itemsFrom(ran.stdout) : undefined
  const problem = ran.code === 0 ? 'compound list --json printed something that is not a list' : `compound list ${why(ran)}`
  await update($, VIEW, kept => paneItems(forPane(kept, sid), items, problem))
}

// A view that changed starts at its top: the window is the engine's, and it is asked.
async function paneTop($: EngineInterface): Promise<void> {
  try {
    await $.ui.scroll({ in: PANE, to: 'start' })
  } catch {
    // A surface that scrolls nothing has nothing to move.
  }
}

// A view that changed has its ring put on a row: the lesson the person came back from, else
// the first row there is to open. Left alone, the ring of a redrawn tree is on its first
// Button, which is the key row's. Only a pane that holds the keyboard has a ring to move.
async function paneRing($: EngineInterface, sid: string, from?: string): Promise<void> {
  try {
    const pane = forPane(await read($, VIEW), sid)
    const board = await read($, BOARD)
    const lines = pane.view === 'all' ? allLines(pane.items, '', 100) : pane.view === 'board' ? boardLines(board !== null && board.session === sid ? board : null, 100) : []
    const keys = lines.flatMap(line => line).map(seg => seg.key)
    const key = from !== undefined && keys.includes(openKey(from)) ? openKey(from) : firstKey(lines)
    if (key === undefined) return
    await $.ui.focus({ requestId: PANE, key })
    // A row below the window is brought into it; one already showing does not move.
    await $.ui.scroll({ in: PANE, to: { key } })
  } catch {
    // A surface with no ring has nothing to move.
  }
}

// One press of a Button of the pane, by its key: a lesson's name opens the lesson, and the
// key row's Buttons change the view, read it again or close the pane. A press is the
// person's own act, so the CLI reads it makes are on no path a tool call waits on. Never
// rejects: a failure is kept for the next typed prompt, once per session, and the pane
// stays as it was.
async function pressed($: EngineInterface, key: string): Promise<void> {
  let sid = 'unknown'
  try {
    sid = await $.session.id()
    const session = sid
    const name = openedBy(key)
    if (name !== undefined) {
      await update($, VIEW, kept => paneOpening(forPane(kept, session), name))
      await paneTop($)
      await readLesson($, session, name)
    } else if (key === 'all') {
      await update($, VIEW, kept => paneAll(forPane(kept, session)))
      await paneTop($)
      await readItems($, session)
      await paneRing($, session)
    } else if (key === 'back') {
      const was = forPane(await read($, VIEW), session)
      await update($, VIEW, kept => paneBack(forPane(kept, session)))
      await paneTop($)
      await paneRing($, session, was.view === 'lesson' ? was.detail?.name : undefined)
    } else if (key === 'refresh') {
      await refreshBoard($)
    } else if (key === 'close') {
      // The next `/compound` starts at the dashboard.
      await update($, VIEW, () => emptyPane(session))
      await $.ui.close({ id: PANE })
    }
  } catch (err) {
    drawFailed($, sid, 'pane', err)
  }
}

// The log changed: the pane's data is read again shortly, once for a burst of events.
function boardStale($: EngineInterface): void {
  if (boardWait !== undefined) return
  try {
    boardWait = $.clock.after(BOARD_AFTER_MS, () => {
      boardWait = undefined
      void refreshBoard($)
    })
  } catch {
    boardWait = undefined
  }
}

// What `h` built, as the tree a render hook answers with.
function tree(node: ReturnType<typeof h>): RenderElement {
  if (node === null || node === undefined || typeof node !== 'object' || Array.isArray(node)) throw new Error('the drawing built no element')
  return node as RenderElement
}

function textProps(seg: Seg): Record<string, unknown> {
  return {
    ...(seg.color === undefined ? {} : { color: seg.color }),
    ...(seg.dim === true ? { dimColor: true } : {}),
    ...(seg.bold === true ? { bold: true } : {}),
    ...(seg.inverse === true ? { inverse: true } : {}),
  }
}

// Why a CLI call failed, in one line.
function why(ran: Ran): string {
  if (ran.code === TIMED_OUT) return ran.stderr
  if (ran.code === NOT_STARTED) return `could not start: ${ran.stderr.trim()}`
  return `exit ${ran.code}: ${ran.stderr.trim() || ran.stdout.trim() || '(no output)'}`
}

// A failure of the mod itself: kept for this session, shown in the status entry, and
// written to the event log as an `error`. When the CLI is what failed to log it, memory is
// the only record, and the next typed prompt still reports it.
async function fail($: EngineInterface, where: string, err: unknown): Promise<void> {
  const message = oneLine(said(err), 500)
  let sid = 'unknown'
  try {
    sid = await $.session.id()
  } catch {
    // The session id is only the key the failure is kept under.
  }
  const kept = failures.get(sid) ?? []
  kept.push({ where, message })
  failures.set(sid, kept)
  try {
    $.ui.status(errorStatus(kept.length))
  } catch {
    // A surface that cannot show a status entry does not make the failure worse.
  }
  // A failure of the drawing itself is not drawn: that is the one thing that could loop.
  if (!where.startsWith('ui.')) await paint($, band => erred(band, untold(sid)))
  await append($, { type: 'error', where, message }, [], async logged => {
    // The log itself failing is one failure of the session, however many events it loses.
    const id = `${sid}\u0000cli.log\u0000${logged.code}`
    if (failedOnce.has(id)) return
    failedOnce.add(id)
    // The list this failure was kept in may have been told and dropped since.
    failures.set(sid, [...(failures.get(sid) ?? []), { where: 'cli.log', message: oneLine(why(logged), 300) }])
  })
}

// A failure that would repeat on every call (an unusable claims directory, a guard check
// that does not answer, a CLI subcommand that fails the same way): logged once per
// session. `what` tells two failures at one place apart.
async function failOnce($: EngineInterface, sid: string, where: string, err: unknown, what = ''): Promise<void> {
  const id = `${sid}\u0000${where}\u0000${what}`
  if (failedOnce.has(id)) return
  failedOnce.add(id)
  await fail($, where, err)
}

// A failure reported from a `.catch` handler, which has one second: it is kept for the
// next typed prompt and shown in the status entry, with nothing awaited.
function failQuietly($: EngineInterface, where: string, message: string): void {
  const kept = failures.get('unknown') ?? []
  kept.push({ where, message: oneLine(message, 500) })
  failures.set('unknown', kept)
  try {
    $.ui.status(errorStatus(kept.length))
  } catch {
    // A surface that cannot show a status entry does not make the failure worse.
  }
  void paint($, band => erred(band, untold(band.session)))
}

function hasFailures(sid: string): boolean {
  return (failures.get(sid)?.length ?? 0) + (failures.get('unknown')?.length ?? 0) > 0
}

// What has failed in this session and was not yet told to Claude; taking it empties it.
function takeFailures(sid: string): Failure[] {
  const out = [...(failures.get(sid) ?? []), ...(failures.get('unknown') ?? [])]
  failures.delete(sid)
  failures.delete('unknown')
  return out
}

// A failed CLI call: each distinct failure of a subcommand is logged once per session. A
// call that was skipped because its subcommand already ran out of time is not a new failure.
async function cliFailed($: EngineInterface, verb: string, ran: Ran): Promise<void> {
  if (ran.code === SKIPPED) return
  const message = why(ran)
  let sid = 'unknown'
  try {
    sid = await $.session.id()
  } catch {
    // The session id is only the key the failure is kept under.
  }
  await failOnce($, sid, `cli.${verb}`, message, ran.code === TIMED_OUT ? 'timeout' : message)
}

// A CLI call whose exit code must be one of `ok`. Anything else is logged as an error and
// answered `undefined`, so a caller reads "the CLI could not say" and adds nothing.
async function cli($: EngineInterface, args: readonly string[], stdin?: string, ok: readonly number[] = [0], project?: string, timeoutMs: number = BUDGET.call): Promise<Ran | undefined> {
  const ran = await spawn($, args, stdin, project, timeoutMs)
  if (ok.includes(ran.code)) return ran
  await cliFailed($, args[0] ?? '', ran)
  return undefined
}

// Appends one event. The CLI fills in `session` and `project`.
async function log($: EngineInterface, event: Record<string, unknown>): Promise<void> {
  await append($, event, [], ran => cliFailed($, 'log', ran))
}

// Appends one event and answers it as the CLI wrote it, with the fields the CLI filled in,
// or undefined when the CLI did not say in time. One call, the one `log` makes anyway.
async function written($: EngineInterface, event: Record<string, unknown>): Promise<Event | undefined> {
  const ran = await append($, event, ['--json'], failed => cliFailed($, 'log', failed))
  return ran === undefined || ran.code !== 0 ? undefined : parseLogged(ran.stdout)
}

async function events($: EngineInterface, args: readonly string[], timeoutMs: number = BUDGET.call): Promise<Event[] | undefined> {
  const ran = await cli($, ['events', '--json', ...args], undefined, [0], undefined, timeoutMs)
  if (ran === undefined) return undefined
  const rows = parseEvents(ran.stdout)
  if (rows === undefined) await fail($, 'events.parse', `compound events --json printed something unreadable: ${ran.stdout.slice(0, 200)}`)
  return rows
}

// Waits for `flight` for `ms`, or to its end when no time is given. 'late': it had not ended
// by then, and goes on.
async function within<T>($: EngineInterface, flight: Flight<T>, ms: number | undefined): Promise<T | 'late'> {
  if (ms === undefined) return flight.run
  if (flight.late) return 'late'
  let timer: Timer | undefined
  const waited = new Promise<'late'>(resolve => {
    try {
      timer = $.clock.after(ms, () => {
        flight.late = true
        resolve('late')
      })
    } catch {
      // No timer: the hook waits for the end.
    }
  })
  try {
    return await Promise.race([flight.run, waited])
  } finally {
    timer?.cancel()
  }
}

// A hook went on without a listing, and had no earlier one to use. The listing that then
// runs out of its own time is the same failure, and is not reported again.
async function unlisted($: EngineInterface, ms: number): Promise<void> {
  await failOnce($, await $.session.id(), 'cli.list', `compound list did not answer within ${ms} ms; it goes on, and until it has answered no recorded lesson is looked up`, 'timeout')
}

// Every lesson and skill at all three levels and the project's scripts, as the CLI lists
// them. Cached for a minute. Asked for at a typed prompt and after a failed or fixing
// call, never before a tool call. One listing is made at a time. A hook that waited `waitMs`
// for it uses the last one, and it goes on for the next hook.
async function inventory($: EngineInterface, waitMs?: number): Promise<Item[] | undefined> {
  const root = await projectRoot($)
  if (listed !== undefined && listed.root === root && Date.now() - listed.at < INVENTORY_TTL_MS) return listed.items
  if (listing === undefined || listing.root !== root) {
    const flight: Flight<Item[] | undefined> = { root, late: false, run: Promise.resolve(undefined) }
    listing = flight
    flight.run = (async () => {
      try {
        const ran = await cli($, ['list', '--scripts', '--json'], undefined, [0], undefined, BUDGET.list)
        if (ran === undefined) return undefined
        const items = parseInventory(ran.stdout)
        // A listing the store changed under is not kept (`forgetInventory`).
        if (items === undefined) await fail($, 'inventory.parse', `compound list --json printed something that is not a list: ${ran.stdout.slice(0, 200)}`)
        else if (listing === flight) listed = { at: Date.now(), root, items }
        return items
      } finally {
        if (listing === flight) listing = undefined
      }
    })()
    void flight.run.catch(() => undefined)
  }
  const got = await within($, listing, waitMs)
  if (got !== 'late') return got
  if (listed !== undefined && listed.root === root) return listed.items
  await unlisted($, waitMs ?? BUDGET.list)
  return undefined
}

// Project-level lessons recorded in other projects, found through the log's `learn` events
// and listed by the CLI run as each of those projects. The first prompt long enough for a reuse
// check starts this, behind it, and a failed call or a fix asks for it when it is a minute old.
// The projects are listed side by side.
async function lessonsElsewhere($: EngineInterface, have: readonly Item[]): Promise<Item[]> {
  const root = await projectRoot($)
  if (elsewhere !== undefined && elsewhere.root === root && Date.now() - elsewhere.at < INVENTORY_TTL_MS) return elsewhere.items
  const learned = await events($, ['--type', 'learn'], BUDGET.list)
  if (learned === undefined) return elsewhere?.root === root ? elsewhere.items : []
  const out: Item[] = []
  const others = otherProjects(learned, new Set(have.map(i => i.name)), OTHER_PROJECTS)
  const replies = await Promise.all(others.map(async other => ({ other, ran: await spawn($, ['list', '--level', 'project', '--json'], undefined, other.project, BUDGET.list) })))
  for (const { other, ran } of replies) {
    // Exit 2 is a project that is gone or unreadable now: its lessons are simply not offered.
    if (ran.code !== 0) continue
    for (const item of parseInventory(ran.stdout) ?? []) {
      if (item.kind === 'lesson' && other.names.includes(item.name) && !out.some(o => o.name === item.name)) {
        out.push({ ...item, project: other.project })
      }
    }
  }
  elsewhere = { at: Date.now(), root, items: out }
  return out
}

// The store changed: what was listed, and what was known about guards, is asked again.
function forgetInventory(sid: string): void {
  if (listed !== undefined) listed.at = 0
  if (elsewhere !== undefined) elsewhere.at = 0
  listing = undefined
  knowing = undefined
  noGuards.delete(sid)
  guardTools.delete(sid)
  recalledFor.delete(sid)
}

// One `judge` event for a question put to the model, whatever it answered: the verdict and
// the milliseconds the call took. What the question led to (a `reuse`, a `recall`, a
// `capture`) is logged where it happens.
async function ruled($: EngineInterface, moment: 'reuse' | 'recall' | 'fix', verdict: string, reply: Reply, more: Record<string, unknown> = {}): Promise<void> {
  await log($, { type: 'judge', moment, verdict, ms: reply.ms, ...(reply.tries === undefined ? {} : { tries: reply.tries }), ...more })
}

// One question to the judge model, bounded by COMPOUND_JUDGE_TIMEOUT. Never rejects.
//
// Some model calls hang: they answer at no limit, while one made beside them is answered. So
// a question that is still open is put again beside the first at each of `askAgainAt`, and
// the first answer is taken; the other calls are cut. All end at the one limit, so nothing
// waits longer than it did. A call that fails outright did not hang, and is not repeated.
async function ask($: EngineInterface, prompt: string, k: Knobs): Promise<Reply> {
  const began = Date.now()
  const limit = k.judgeTimeoutMs
  const stop = new AbortController()
  const timers: Timer[] = []
  let tries = 0
  const asked = () => (tries === 1 ? '' : tries === 2 ? ', asked twice' : `, asked ${tries} times`)
  const put = async (timeoutMs: number): Promise<Reply> => {
    try {
      const r = await $.model.complete({ model: k.model, prompt, timeoutMs, maxTokens: 400 }, { signal: stop.signal })
      if (r.isAnswered) return { text: r.text, ms: Date.now() - began, reason: '' }
      return { text: undefined, ms: Date.now() - began, reason: r.reason === 'aborted' ? `no answer within ${limit / 1000} s${asked()}` : r.reason }
    } catch (err) {
      return { text: undefined, ms: Date.now() - began, reason: said(err) }
    }
  }
  try {
    const reply = await new Promise<Reply>(resolve => {
      // The calls that ended without an answer, by their number: the first one's reason is told.
      const failed: Reply[] = []
      let ended = 0
      const start = (timeoutMs: number): void => {
        const nth = tries
        tries += 1
        void put(timeoutMs).then(one => {
          if (one.text !== undefined) return resolve(one)
          failed[nth] = one
          ended += 1
          if (ended === tries) resolve(failed[0] ?? one)
        })
      }
      start(limit)
      try {
        for (const at of askAgainAt(limit)) timers.push($.clock.after(at, () => start(limit - at)))
      } catch {
        // No timer, no further call: the first one stands alone.
      }
    })
    return tries > 1 ? { ...reply, tries } : reply
  } finally {
    for (const timer of timers) timer.cancel()
    stop.abort()
  }
}

// ONCE, AND ONE INSTANCE. "Once per session" is held in two places.
//
// This process's own record (`claimed`) is checked first and is always usable: whatever
// happens on disk, one instance never does the same thing twice.
//
// The record on disk is what holds across instances. The package can be loaded twice in
// one session (a checkout named by --plugin-dir and the installed copy named by
// CLAUDE_CODE_PLUGIN_DIRS), and then every hook runs in two environments that share no
// variables; a module reload also starts the variables over. `mkdir` without -p is atomic,
// so whichever instance creates <compound home>/claims/<session>/<key> first owns that
// event. The directory is the user's own, under COMPOUND_HOME (default ~/.claude/compound),
// never a shared temporary directory.
//
// When that directory cannot be made for any reason other than "it already exists", the
// answer is `unusable`, and what the caller does with it depends on what is at stake. A
// REFUSAL (a guard's deny, a stop's refusal) needs `mine`: with no record that it happened,
// a refusal could repeat, so the mod does not refuse. Anything else proceeds, since this
// process's own record already keeps it to once here.
//
// A claim may name a claim that vetoes it (`$3`): when that one is on record, the claim is
// `taken` without being made. A guard's claim is vetoed by the session's override of its
// lesson, and the test and the claim are one process.
const CLAIM_SH = [
  'mkdir -p "$1" 2>/dev/null',
  'if [ -n "$3" ] && [ -d "$1/$3" ]; then exit 1; fi',
  'if mkdir "$1/$2" 2>/dev/null; then exit 0; fi',
  'if [ -d "$1/$2" ]; then exit 1; fi',
  'echo "cannot create $1/$2" >&2',
  'exit 3',
].join('\n')

// Claims of sessions that ended more than two weeks ago, removed once per process.
const SWEEP_SH = 'case "$1" in */claims) [ -d "$1" ] && find "$1" -mindepth 1 -maxdepth 1 -type d -mtime +"$2" -exec rm -rf {} + ;; esac; exit 0'

async function claimsRoot($: EngineInterface): Promise<string | undefined> {
  const strip = (t: string) => t.replace(/\/+$/, '')
  const userHome = await $.env.get('HOME')
  let home = await $.env.get('COMPOUND_HOME')
  if (!home) {
    const claudeDir = await $.env.get('COMPOUND_CLAUDE_DIR')
    home = `${strip(claudeDir || '~/.claude')}/compound`
  }
  if (home === '~' || home.startsWith('~/')) {
    if (!userHome) return undefined
    home = `${strip(userHome)}${home.slice(1)}`
  }
  // A relative path is read the way the CLI reads it: from where the CLI runs.
  if (!home.startsWith('/')) home = `${await projectRoot($)}/${home}`
  return `${strip(home)}/claims`
}

async function claim($: EngineInterface, sid: string, key: string, unless?: string, tryMs: number = BUDGET.claim): Promise<Claim> {
  const id = `${sid}\u0000${key}`
  if (claimed.has(id)) return 'taken'
  if (unless !== undefined && claimed.has(`${sid}\u0000${unless}`)) return 'taken'
  claimed.add(id)
  const safe = (t: string) => t.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96) || '_'
  try {
    const root = await claimsRoot($)
    if (root === undefined) {
      await failOnce($, sid, 'claim', 'no home directory is known, so there is nowhere to keep the claims; nothing is refused in this session')
      return 'unusable'
    }
    const args = [`${root}/${safe(sid)}`, safe(key), ...(unless === undefined ? [] : [safe(unless)])]
    let ran = await claimTry($, args, tryMs)
    const stopped = ran === undefined
    if (ran === undefined) ran = await claimTry($, args, tryMs)
    sweepClaims($, sid, root)
    if (ran === undefined) {
      await failOnce($, sid, 'claim', `the claim was not made within ${tryMs} ms, twice; what needed it was not refused`, 'timeout')
      return 'unusable'
    }
    if (ran.exitCode === 0) return 'mine'
    // Found made after a try that was stopped: by that try or by another copy, nobody knows.
    if (ran.exitCode === 1) return stopped ? 'unusable' : 'taken'
    await failOnce($, sid, 'claim', `${ran.stderr.trim() || `exit ${ran.exitCode}`}; the claims directory is unusable, so nothing is refused while this lasts`)
    return 'unusable'
  } catch (err) {
    await failOnce($, sid, 'claim', `${said(err)}; the claims directory is unusable, so nothing is refused while this lasts`)
    return 'unusable'
  }
}

// One try at a claim: what the shell answered, or undefined when it was stopped at its
// budget. It runs from `/`, since every path it is given is absolute and the session's own
// directory may be gone (a removed worktree), where no child can be started.
async function claimTry($: EngineInterface, args: readonly string[], limitMs: number): Promise<{ exitCode: number; stderr: string } | undefined> {
  const began = Date.now()
  try {
    return await $.process.run([SH, '-c', CLAIM_SH, 'sh', ...args], { cwd: '/', timeoutMs: limitMs })
  } catch (err) {
    if (ranOut(Date.now() - began, limitMs)) return undefined
    throw err
  }
}

// The sweep of old claims, once per process, behind the claim that came first: nothing
// waits for it, and what goes wrong with it costs no claim.
function sweepClaims($: EngineInterface, sid: string, root: string): void {
  if (sweptClaims) return
  sweptClaims = true
  void $.process
    .run([SH, '-c', SWEEP_SH, 'sh', root, String(CLAIMS_KEPT_DAYS)], { cwd: '/', timeoutMs: BUDGET.sweep })
    .catch(err => failOnce($, sid, 'claim.sweep', `${said(err)}; claims of old sessions were not removed`))
    .catch(() => undefined)
}

// For anything that is not a refusal: act unless it is known to be done already.
async function firstTime($: EngineInterface, sid: string, key: string): Promise<boolean> {
  return (await claim($, sid, key)) !== 'taken'
}

// A pattern's refusals are counted per session and lesson, and the count is kept as claims
// (`count-<n>-<lesson>`) so that copies of the mod count together: whichever copy refused
// takes the next number that is free. The refusal that takes number GUARD_STOPS is the
// last: the lesson's override goes on record, and its pattern refuses nothing more in the
// session. True when this refusal was that one.
async function lastStop($: EngineInterface, sid: string, name: string): Promise<boolean> {
  const key = `${sid}\u0000${name}`
  let n = (stops.get(key) ?? 0) + 1
  for (; n < GUARD_STOPS; n += 1) {
    if (await firstTime($, sid, `count-${n}-${name}`)) break
  }
  stops.set(key, Math.min(n, GUARD_STOPS))
  if (n < GUARD_STOPS) return false
  await firstTime($, sid, `override-${name}`)
  return true
}

// For a refusal: act only when the claim is on record, and not when `unless` is.
async function mayRefuse($: EngineInterface, sid: string, key: string, unless?: string, tryMs?: number): Promise<boolean> {
  return (await claim($, sid, key, unless, tryMs)) === 'mine'
}

async function registerCommand($: EngineInterface): Promise<void> {
  const sid = await $.session.id()
  if (commands.has(sid)) return
  commands.add(sid)
  await $.command.register({ name: 'compound', description: 'Opens the compound dashboard: what is stored, reused, guarded and recalled, and what is open. `/compound status` prints the report.' })
}

// ---- moment 1: reuse ------------------------------------------------------------------

// What the CLI finds for a typed prompt, in one call: the lessons, skills and scripts whose
// weighted overlap with it reaches the floor, the earlier requests that share its rare words,
// and the verdict it holds for this very prompt against this very store, if it holds one.
// Candidates only; the judge decides which of them cover the request. undefined when the CLI
// could not say.
async function gathered($: EngineInterface, sid: string, text: string, request: string): Promise<Found | undefined> {
  const floor = (await $.env.get('COMPOUND_REUSE_FLOOR')) ?? ''
  const args = ['find', '--request', '--json', ...(/^\d{1,4}(\.\d{1,4})?$/.test(floor) ? ['--floor', floor] : [])]
  const ran = await cli($, args, request, [0], undefined, BUDGET.prompt)
  if (ran === undefined) return undefined
  // The CLI's prompt rows carry no session, so this session's own prompts are recognised by text.
  const mine = [text, ...(await $.session.messages()).filter(m => m.role === 'user').map(m => m.text)]
  const found = parseFound(ran.stdout, sid, mine, CANDIDATES_MAX)
  if (found === undefined) {
    await fail($, 'reuse.find', `compound find --json printed something unreadable: ${ran.stdout.slice(0, 200)}`)
    return undefined
  }
  return { ...found, items: reusable(found.items), earlier: found.earlier.map(e => ({ ...e, text: redact(e.text) })) }
}

// Once a session, at its first typed prompt: `compound insights --start`, which starts a
// detached /insights run when one is due and answers at once. True only when its reply says
// it began one; a reply that cannot be read is false. The CLI keeps the state. Never rejects.
async function insightsStart($: EngineInterface): Promise<boolean> {
  try {
    const ran = await cli($, ['insights', '--start', '--json'], undefined, [0], undefined, BUDGET.prompt)
    return ran !== undefined && parseStarted(ran.stdout)
  } catch (err) {
    await fail($, 'insights.start', err).catch(() => undefined)
    return false
  }
}

// Whether no one is at the session's prompt: the prompt is the SDK host's own (`claude -p`,
// the Agent SDK) and the session draws on no surface, as in a plain `-p` run. An SDK
// host that draws somewhere (the desktop app) has a person at it, and so does a prompt of any
// other origin, or one whose origin is not given. Never rejects: a doubt is not headless.
async function headless($: EngineInterface, kind: string | undefined): Promise<boolean> {
  if (kind !== 'sdk') return false
  try {
    return (await $.session.surfaces()).length === 0
  } catch {
    return false
  }
}

// What earlier sessions in this project fixed and neither recorded nor declined, and the
// findings of /insights nothing has settled. Asked of the CLI at the first typed prompt of
// a session and told once; it refuses no stop. The same claim makes the session's one
// `insights --start`, at the same time as the read, so the prompt waits for the slower of
// the two and not for both.
async function unsettledReminder($: EngineInterface, sid: string, kind: string | undefined): Promise<string> {
  if (!(await firstTime($, sid, 'unsettled'))) return ''
  const [started, ran] = await Promise.all([
    insightsStart($),
    projectRoot($).then(root => cli($, ['events', '--unsettled', '--project', root, '--json'], undefined, [0], undefined, BUDGET.prompt)),
  ])
  // A run the start began costs money and shows nowhere else: it is told here, once, beside
  // the findings when there are any and on its own when there are none.
  const run = started ? INSIGHTS_STARTED : ''
  const runAlone = async (): Promise<string> => {
    if (run === '') return ''
    $.ui.status(run)
    await paint($, (band, now) => noted(band, 'insights', run, now))
    return ''
  }
  if (ran === undefined) return runAlone()
  const open = parseUnsettled(ran.stdout, sid, nowS())
  const found = parseInsights(ran.stdout, nowS())
  if (open === undefined || found === undefined) {
    await fail($, 'unsettled.parse', `compound events --unsettled --json printed something unreadable: ${ran.stdout.slice(0, 200)}`)
    return runAlone()
  }
  if (open.length === 0 && found.length === 0) return runAlone()
  // The newest few captures: a long backlog is in `compound status`, not in every session's
  // first prompt. The oldest few findings: each is shown to at most three sessions, so the
  // ones listed first are the ones nearest to being told enough.
  const shown = open.slice(-UNSETTLED_SHOWN).map(c => ({ ...c, failed: redact(c.failed), error: redact(c.error), fixed: redact(c.fixed) }))
  const told = found.slice(0, INSIGHTS_SHOWN).map(f => ({ ...f, text: redact(f.text), goal: redact(f.goal), why: redact(f.why) }))
  // One event: the CLI counts the sessions a finding was shown to from its `insights`, and
  // leaves out a session nobody was at (`headless`).
  const unread = await headless($, kind)
  await log($, { type: 'remind', ...(shown.length === 0 ? {} : { captures: shown.map(c => c.id) }), ...(told.length === 0 ? {} : { insights: told.map(f => f.id) }), ...(unread ? { headless: true } : {}) })
  const owed = open.length === 0 ? '' : `${open.length} owed from earlier sessions`
  const candidates = found.length === 0 ? '' : candidatesText(found.length)
  // The findings and a run begun now share one note: /insights is what both are about.
  const insights = [candidates, run].filter(s => s !== '').join(', ')
  $.ui.status([owed, insights].filter(s => s !== '').join(', '))
  // The captures' note keeps its working call; the findings are a note of their own beside it.
  await paint($, (band, now) => {
    const told = open.length === 0 ? band : noted(band, 'unsettled', `${open.length} ${open.length === 1 ? 'lesson' : 'lessons'}`, now, shown[shown.length - 1]?.fixed ?? '')
    return insights === '' ? told : open.length === 0 ? noted(told, 'insights', insights, now) : alsoNoted(told, 'insights', insights, now)
  })
  const cliName = await cliPath($)
  return [unsettledContext(shown, cliName), insightContext(told, cliName)].filter(t => t !== '').join('\n\n')
}

// Once per session, at its first typed prompt: the index of what is recorded. A session
// cannot use a lesson it has never seen, and most recorded lessons were never seen again.
async function lessonIndex($: EngineInterface, sid: string): Promise<string> {
  if (!(await firstTime($, sid, 'index'))) return ''
  const ran = await cli($, ['index'], undefined, [0], undefined, BUDGET.prompt)
  if (ran === undefined) return ''
  // A CLI that says nothing has nothing to show (one older than this command prints a usage error, caught above).
  if (ran.stdout.trim() === '') return ''
  const rows = parseIndex(ran.stdout)
  if (rows === undefined) {
    await fail($, 'index.parse', `compound index printed something unreadable: ${ran.stdout.slice(0, 200)}`)
    return ''
  }
  if (rows.length === 0) return ''
  const made = indexContext(rows, await cliPath($))
  if (made.shown.length === 0) return ''
  await log($, { type: 'index', lessons: made.shown.length, scripts: made.shown.filter(r => r.script).length, elsewhere: made.shown.filter(r => r.project !== undefined).length, chars: made.text.length })
  return made.text
}

// Candidates first, then ONE question: the candidates and the candidate earlier requests go
// to the judge together, and only what it names is added to the prompt. A prompt the CLI
// holds a verdict for is not put to the judge again.
async function reuseCheck($: EngineInterface, sid: string, text: string, k: Knobs): Promise<string> {
  const began = Date.now()
  const request = redact(text)
  if (!(await firstTime($, sid, `reuse-${digest(text)}-${Math.floor(nowS() / 20)}`))) return ''
  const context = await during($, 'reuse', () => reuseJudged($, sid, text, request, began, k))
  // The check ran and added nothing: the band says so, and the session's first is greeted.
  if (context === '') await paint($, (band, now) => reuseIdle(band, now))
  return context
}

async function reuseJudged($: EngineInterface, sid: string, text: string, request: string, began: number, k: Knobs): Promise<string> {
  const known = await inventory($, BUDGET.prompt)
  // The listing also says whether any lesson carries a pattern or a probe, so the guard need not ask.
  if (known !== undefined && !known.some(i => i.match.length > 0 || i.probe !== undefined)) noGuards.add(sid)
  // The same listing gives the greeting its counts: no call is made for them.
  if (known !== undefined) await paint($, band => inventoried(band, known.filter(i => i.kind === 'lesson').length, known.filter(i => i.match.length > 0).length))
  const found = await gathered($, sid, text, request)
  if (found === undefined) return ''
  const { items, earlier: candidates, memo } = found
  const asked = { prompt_id: digest(text) }
  const gatheredMs = Date.now() - began
  if (memo !== undefined) {
    // The same prompt, project and store as a verdict the CLI holds: no model is asked.
    const again = memo.items.map(n => items.find(i => i.name === n)).filter((i): i is Item => i !== undefined)
    // The memo also knows which sessions asked this very request since it was judged. A
    // request that builds nothing reuses nothing, and can still be one that keeps coming back.
    const repeat = await repeated($, sid, again, [...memo.earlier, ...memo.repeats], memo.asked, k, { ...asked, memo: true })
    const context = reuseContext(memo.verdict === 'not-substantial' ? [] : again, memo.verdict === 'not-substantial' ? [] : memo.earlier, await cliPath($), repeat)
    await ruled($, 'reuse', memo.verdict === 'not-substantial' ? memo.verdict : context !== '' ? 'named' : 'nothing', { text: '', ms: 0, reason: '' }, {
      ...asked,
      memo: true,
      ...(context === '' ? {} : { named: [...again.map(i => i.name), ...memo.earlier.map(e => e.id), ...also(repeat, memo.earlier)] }),
    })
    if (context === '') return ''
    return reuseNamed($, again, memo.earlier, context, { words: found.words, candidates: candidates.length, ...asked, ms: Date.now() - began, gather_ms: gatheredMs, judge_ms: 0, memo: true }, repeat)
  }
  // Nothing reached the floor and nothing like it was asked before: no model call is made.
  if (items.length === 0 && candidates.length === 0) return ''
  const reply = await ask($, reusePrompt(request, items, candidates), k)
  if (reply.text === undefined) {
    await ruled($, 'reuse', 'unanswered', reply, { ...asked, reason: oneLine(reply.reason, 200) })
    await fail($, 'reuse.judge', `${k.model} gave no answer: ${reply.reason}`)
    return ''
  }
  const answer = parseReuse(reply.text, request, items, candidates)
  if (answer === undefined) {
    await ruled($, 'reuse', 'unreadable', reply, asked)
    await fail($, 'reuse.parse', `${k.model} answered something unreadable: ${reply.text.slice(0, 200)}`)
    return ''
  }
  // The earlier requests of the same kind: the ones that asked for the same deliverable, and
  // the ones the judge named as the same procedure asked for again.
  const alike = [...answer.earlier, ...answer.repeats.filter(e => !answer.earlier.includes(e))]
  // A prompt that builds nothing (a routine to run) is given no existing work, and may still
  // be offered a skill for the routine: `parseReuse` gives it no items and no covering requests.
  const repeat = await repeated($, sid, answer.items, alike, [], k, asked)
  const context = reuseContext(answer.items, answer.earlier, await cliPath($), repeat)
  const verdict = !answer.substantial ? 'not-substantial' : context === '' ? 'nothing' : 'named'
  await ruled($, 'reuse', verdict, reply, {
    ...asked,
    ...(context === '' ? {} : { named: [...answer.items.map(i => i.name), ...answer.earlier.map(e => e.id), ...also(repeat, answer.earlier)] }),
    ...(answer.unquoted > 0 ? { unquoted: answer.unquoted } : {}),
  })
  // The verdict is kept by the CLI, so this prompt asked again against this store costs no model call.
  // The verdict that is kept is the judge's own: an offer is made anew from it each time.
  const kept = !answer.substantial ? 'not-substantial' : answer.items.length + answer.earlier.length === 0 ? 'nothing' : 'named'
  if (found.key !== '') await cli($, ['memo'], memoOf(found.key, kept, answer.items, answer.earlier, alike))
  if (context === '') return ''
  // What the check added to the prompt, in milliseconds: gathering, and the judge.
  return reuseNamed($, answer.items, answer.earlier, context, { words: found.words, candidates: candidates.length, ...asked, ms: Date.now() - began, gather_ms: gatheredMs, judge_ms: reply.ms }, repeat)
}

// The ids of the earlier requests an offer rests on that are not already named as covering the request.
function also(repeat: Repeat | undefined, earlier: readonly Earlier[]): string[] {
  return repeat === undefined ? [] : repeat.rows.filter(e => !earlier.includes(e)).map(e => e.id)
}

// A request that keeps coming back: made in at least COMPOUND_REPEAT_MIN sessions, this one
// included, with no recorded work that covers it. The offer is made once per session per
// kind of request (a claim), and a `repeat` event says it was made. undefined otherwise.
async function repeated($: EngineInterface, sid: string, items: readonly Item[], alike: readonly Earlier[], askedBy: readonly string[], k: Knobs, more: Record<string, unknown>): Promise<Repeat | undefined> {
  try {
    const times = askedTimes(alike, askedBy, sid)
    if (!repeatDue(items, times, k.repeatMin)) return undefined
    if (!(await firstTime($, sid, `repeat-${repeatKey(alike)}`))) return undefined
    await log($, { type: 'repeat', times, prompts: alike.map(e => e.id), ...more })
    return { times, rows: alike }
  } catch (err) {
    await fail($, 'repeat', err)
    return undefined
  }
}

// Something was named: the `reuse` event, the status entry and the band say so. With only
// an offer to make a skill there is no reuse: the offer's own event was written.
async function reuseNamed($: EngineInterface, items: readonly Item[], earlier: readonly Earlier[], context: string, more: Record<string, unknown>, repeat?: Repeat): Promise<string> {
  if (items.length + earlier.length > 0) {
    await log($, { type: 'reuse', lessons: items.map(i => i.name), prompts: earlier.map(e => e.id), ...more })
    $.ui.status(reuseStatus(items.map(i => i.name), earlier.length))
    await paint($, (band, now) => reuseFound(band, items.map(i => i.name), earlier.length, now))
  }
  if (repeat !== undefined) {
    $.ui.status(repeatStatus(repeat.times))
    await paint($, (band, now) => noted(band, 'repeat', `${repeat.times} sessions`, now, 'a skill is on offer'))
  }
  return context
}

// ---- a skill that is used ---------------------------------------------------------------

const SKILL_NAME = 200
// Two copies of the mod in one session each see the expansion: one counts it. The claim is
// per skill and 20-second window, as the reuse check's is.
const USE_WINDOW_S = 20

// A session invoked a skill. The CLI decides whether it is one compound counts (a skill it
// lists, the package's `learn` and `reuse` left out) and writes the `use` event; the band
// and the status entry say so. Called without being awaited, after the hook has answered:
// the skill's expansion waits for none of this. Never rejects.
async function skillUsed($: EngineInterface, skill: string): Promise<void> {
  try {
    const name = oneLine(skill, SKILL_NAME)
    if (name === '' || (await off($))) return
    const sid = await $.session.id()
    if (!(await firstTime($, sid, `use-${name}-${Math.floor(nowS() / USE_WINDOW_S)}`))) return
    const ran = await cli($, ['use', '--json', '--', name])
    if (ran === undefined) return
    const used = parseUsed(ran.stdout)
    if (used === undefined) {
      await fail($, 'use.parse', `compound use --json printed something unreadable: ${ran.stdout.slice(0, 200)}`)
      return
    }
    if (!used.used) return
    $.ui.status(usedStatus(used.name))
    await paint($, (band, now) => noted(band, 'used', used.name, now, used.level))
    boardStale($)
  } catch (err) {
    await fail($, 'use', err).catch(() => undefined)
  }
}

async function onPrompt($: EngineInterface, raw: string, kind: string | undefined, midTurn: boolean): Promise<string[]> {
  if (await off($)) return []
  const text = raw.trim()
  if (text === '' || !userOrigin(kind) || !typedByUser(text) || isCommand(text)) return []
  const sid = await $.session.id()
  // The user typed. With the session idle a turn starts here, and what the stop moment
  // counts starts over; typed over a running turn, the prompt waits for that turn's stop.
  turns.set(sid, turnAfterPrompt(turns.get(sid), nowS(), midTurn))
  if (!midTurn) {
    $.ui.status(undefined)
    // A failure is held through the turn after its own: the row keeps it until then.
    const holding = holds(sid)
    await paint($, (band, now) => watched(newTurn(band), holding, now))
    // A new turn: a subcommand that ran out of time is tried again, and so is the check.
    stalled.delete(sid)
    for (const id of [...rests.keys()]) if (id.startsWith(`${sid}\u0000`)) rests.delete(id)
    noGuards.delete(sid)
    guardTools.delete(sid)
  }
  await registerCommand($)
  const out: string[] = []
  // The mod's own failures since the last report: each is told once.
  if (hasFailures(sid)) {
    const nth = (reports.get(sid) ?? 0) + 1
    reports.set(sid, nth)
    out.push(errorReport(takeFailures(sid), await cliPath($), nth))
    await paint($, band => erred(band, 0))
  }
  try {
    const owed = await unsettledReminder($, sid, kind)
    if (owed !== '') out.push(owed)
  } catch (err) {
    await fail($, 'unsettled', err)
  }
  try {
    const index = await lessonIndex($, sid)
    if (index !== '') out.push(index)
  } catch (err) {
    await fail($, 'index', err)
  }
  const k = await knobs($)
  if (text.length < k.promptMinChars) {
    // Too short for a reuse check: the session's first such prompt is still greeted.
    await paint($, (band, now) => greeted(band, now))
    return out
  }
  // The listing a failed call will need, other projects included, is started here: those are
  // several CLI calls, more than a failure can wait for on a busy machine.
  if (elsewhere?.root !== (await projectRoot($))) void lessons($).catch(() => undefined)
  try {
    const reuse = await reuseCheck($, sid, text, k)
    if (reuse !== '') out.push(reuse)
  } catch (err) {
    await fail($, 'reuse', err)
  }
  return out
}

// ---- moment 2: guard ------------------------------------------------------------------

// THE PRE-CALL PATH MAKES ONE CLI CALL, `check`, and no listing. The reply also counts the
// lessons that carry a `match`; when there is none, nothing can hit, and the calls that
// follow are not held for a process start at all.
async function guard($: EngineInterface, sid: string, loop: string, tool: string, input: Record<string, unknown>): Promise<string | undefined> {
  if (noGuards.has(sid)) return undefined
  // A lesson's patterns are tested against the calls of the tools it names (Bash, unless it
  // says otherwise): before a call of a tool no guard applies to, nothing is asked.
  const applies = guardTools.get(sid)
  if (applies !== undefined && !applies.has(tool)) return undefined
  const began = Date.now()
  // The call waits for this, so it gets a short time (`checkCall`). When neither try
  // answers, or the check fails, the call runs: the guard fails open. The next call is
  // checked again, unless this happened twice in a row: then `check` rests for a while.
  // The band's spinner shows only for a check slow enough to notice: a fast one changes
  // no state and adds nothing to the call.
  checks += 1
  const id = `guard-${checks}`
  let shown: Promise<void> | undefined
  let late: Timer | undefined
  try {
    late = $.clock.after(GUARD_SHOW_MS, () => {
      shown = paint($, (band, now) => checkBegan(band, id, 'guard', now))
    })
  } catch {
    // No timer, no spinner: the check itself is what matters.
  }
  let ran: Ran
  try {
    // Where the call would run, for a lesson that checks the call against the files there.
    let cwd: string | undefined
    try {
      cwd = tool === 'Bash' ? await $.session.cwd() : undefined
    } catch {
      cwd = undefined
    }
    ran = await checkCall($, sid, JSON.stringify({ tool, input, ...(cwd === undefined ? {} : { cwd }) }))
  } finally {
    late?.cancel()
    if (shown !== undefined) {
      await shown
      await paint($, band => checkEnded(band, id))
    }
  }
  if (ran.code === SKIPPED) return undefined
  if (ran.code === TIMED_OUT) {
    // A check whose two tries are late costs its own call the guard; a second in a row costs those of the next 30 s.
    const off = (stalled.get(sid)?.get('check') ?? 0) >= stallsAllowed('check')
    await failOnce($, sid, 'guard.check', `${why(ran)}; ${off ? 'calls run unguarded until then' : 'that call ran unguarded, and the next one is checked'}`, off ? 'off' : 'late')
    return undefined
  }
  if (ran.code !== 0) {
    await failOnce($, sid, 'guard.check', `compound check: ${why(ran)}; calls run unguarded while this lasts`)
    return undefined
  }
  if (parseGuards(ran.stdout) === 0) noGuards.add(sid)
  const tools = parseGuardTools(ran.stdout)
  if (tools !== undefined) guardTools.set(sid, new Set(tools))
  const slow = parseTimedOut(ran.stdout)
  if (slow.length > 0) await failOnce($, sid, 'guard.pattern', `compound check gave up on the match pattern of: ${slow.join(', ')}; rewrite the pattern so it cannot backtrack`)
  const hits = parseHits(ran.stdout)
  if (hits === undefined) {
    await fail($, 'guard.parse', `compound check printed something unreadable: ${ran.stdout.slice(0, 200)}`)
    return undefined
  }
  // Once per call text per lesson: the claim is the record, so the same call sent again
  // runs, and the mistake made again in a new call is stopped again (a session repeats its
  // mistakes: most recalls after a refusal were of calls the pattern matched). With no
  // record there is no refusal. A pattern's hit is vetoed by the session's override of its
  // lesson: once a refused call was sent again unchanged, the session disagrees with the
  // pattern, and it refuses nothing more in that session. A hit that is sure (a probe read
  // the files: the call cannot run as written) has no override.
  const whole = callText(tool, input)
  // The claim gets what the check left of the guard's time, in two tries.
  const claimMs = () => Math.max(BUDGET.claim, Math.floor((BUDGET.check - (Date.now() - began)) / 2))
  const fresh = []
  for (const h of hits) {
    if (await mayRefuse($, sid, `guard-${h.name}-${digest(whole.trim())}`, h.sure === true ? undefined : `override-${h.name}`, claimMs())) fresh.push(h)
  }
  const first = fresh[0]
  if (first === undefined) return undefined
  const text = whole.slice(0, LOGGED_CALL)
  const ms = Date.now() - began
  // `watched`: this loop's next call of the tool is logged as a `retry` event.
  for (const h of fresh) await log($, { type: 'guard', lesson: h.name, tool, text, ms, watched: true })
  refusedCalls.set(`${loop}:${tool}`, { lessons: fresh.map(h => h.name), patterns: fresh.filter(h => h.sure !== true).map(h => h.name), text: whole })
  // A pattern cannot tell a call that would have run from one that would not, so it gets
  // GUARD_STOPS refusals in a session and no more. A sure hit is not counted.
  const spent: string[] = []
  for (const h of fresh) {
    if (h.sure !== true && (await lastStop($, sid, h.name))) spent.push(h.name)
  }
  $.ui.status(`guard ${first.name}`)
  await paint($, (band, now) => noted(band, 'guard', fresh.length > 1 ? `${first.name} +${fresh.length - 1}` : first.name, now, `${tool === 'Bash' ? '' : `${tool} `}${oneLine(redact(text), 60)}`))
  return guardReason(fresh, await cliPath($), spent)
}

// What a loop did with a tool after a guard refused its call: one `retry` event for the
// first call of that tool that follows, saying whether it was the same call. It is written
// after that call has run (or was itself refused), so the call does not wait for it. A
// call of the CLI itself is not that call: a refused session reads the lesson first.
type Retry = { event: Record<string, unknown>; overrides: string[] }
function refusedBefore(loop: string, tool: string, input: Record<string, unknown>): Retry | undefined {
  const key = `${loop}:${tool}`
  const was = refusedCalls.get(key)
  if (was === undefined) return undefined
  refusedCalls.delete(key)
  const text = callText(tool, input)
  const same = sameCall(was.text, text)
  return { event: { type: 'retry', lessons: was.lessons, tool, same, text: text.slice(0, LOGGED_CALL) }, overrides: same ? was.patterns : [] }
}

// The `retry` event is written, and a refused call sent again unchanged overrides the
// patterns that refused it: each of those lessons refuses nothing more in this session. The
// override is a claim, so it holds across copies of the mod and a reload.
async function afterRefusal($: EngineInterface, sid: string, retry: Retry): Promise<void> {
  await log($, retry.event)
  for (const name of retry.overrides) await firstTime($, sid, `override-${name}`)
}

// ---- moments 3 and 4: recall and capture ----------------------------------------------

// A lesson met again. When it is another project's, the CLI is asked to move it to the user
// level, and does so only when git does not track it there: a tracked lesson stays, is read
// from where it is, and is offered to the user as a move. The recurrence is logged, marked
// ineffective when this one makes it so. Answers the text Claude reads beside the result.
// The `recall` event, as both a recall shown in full and a repeat write it.
function recallEvent(lesson: Item, level: string, tool: string, call: string, error: string, known: boolean, ms: number, more: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'recall',
    lesson: lesson.name,
    ...(level === '' ? {} : { level }),
    ...(lesson.path === '' ? {} : { path: lesson.path }),
    tool,
    call: call.slice(0, LOGGED_CALL),
    error: error.slice(-LOGGED_ERROR),
    at: known ? 'fix' : 'failure',
    guard: lesson.match.length > 0,
    ...more,
    ms,
  }
}

// A lesson met again for a failure it was shown in full for earlier in this session. No
// judge was asked, and nothing is promoted or read: the recall is logged (`repeat`), so
// the CLI counts it as it counts any, and Claude is given one line. When the CLI's reply
// says this recall made the lesson ineffective, the lesson is read and shown in full with
// the instruction to strengthen it, as any recall that does is.
async function recurredAgain($: EngineInterface, sid: string, lesson: Item, tool: string, call: string, error: string): Promise<string[]> {
  const wrote = await written($, recallEvent(lesson, lesson.level, tool, call, error, false, 0, { repeat: true }))
  if (wrote?.ineffective !== true) {
    $.ui.status(`recalled ${lesson.name}`)
    await paint($, (band, now) => noted(unfixed(band), 'recall', lesson.name, now))
    return [repeatRecallContext(lesson, await cliPath($))]
  }
  const shown = await cli($, ['show', lesson.name, '--json'])
  const read = shown === undefined ? undefined : parseShow(shown.stdout)
  const count = (read?.recalls ?? 0) + 1
  owes(sid, [], [lesson.name])
  $.ui.toast(toast('ineffective', lesson.name, `recalled ${count} times`))
  $.ui.status(`${lesson.name} ineffective`)
  await paint($, (band, now) => weakened(band, lesson.name, now))
  return [recallContext(lesson, read === undefined || read.text === '' ? lesson.description : read.text, count, true, await cliPath($), call)]
}

async function recurred($: EngineInterface, sid: string, found: Item, tool: string, call: string, error: string, known: boolean, ms: number): Promise<string[]> {
  const cliAt = await cliPath($)
  const out: string[] = []
  let lesson = found
  let moved = false
  let asProject = lesson.project
  if (asProject !== undefined) {
    // Exit 3: tracked, left in place. Exit 2: not movable as it is (another project holds
    // a different lesson of its name, or the lesson is gone). Either way it is read from
    // where it is, if it is there, and offered to the user as a move when the CLI says so.
    const promoted = await cli($, ['promote', lesson.name, '--to', 'user', '--auto', '--seen-in', await projectRoot($), '--json'], undefined, [0, 2, 3], asProject)
    const left = promoted === undefined ? undefined : parseMoved(promoted.stdout)
    if (promoted !== undefined && promoted.code === 0) {
      moved = true
      forgetInventory(sid)
      out.push(promotedText(lesson.name, left?.from ?? asProject, cliAt, left?.also ?? []))
      $.ui.toast(toast('moved', lesson.name))
      lesson = { ...lesson, level: 'user', path: '' }
      asProject = undefined
    } else if (promoted !== undefined && promoted.code === 3) {
      out.push(candidateText(lesson.name, left?.from ?? asProject, cliAt))
    } else if (promoted !== undefined && left !== undefined && left.conflict.length > 0) {
      out.push(candidateText(lesson.name, left.from, cliAt, left.conflict))
    }
  }
  const shown = await cli($, ['show', lesson.name, '--json'], undefined, [0], asProject)
  const read = shown === undefined ? undefined : parseShow(shown.stdout)
  const text = read === undefined || read.text === '' ? lesson.description : read.text
  if (read !== undefined && read.path !== '') lesson = { ...lesson, path: read.path }
  // The CLI's counts are from before this recurrence is logged: this one is added.
  const count = (read?.recalls ?? 0) + 1
  // A guard's refusal is advice: the call sent again runs. A failure after the
  // lesson's guard refused in this session is the session going ahead, not the lesson
  // failing to stop it: it is recalled, and it does not count toward "ineffective". The CLI
  // says whether that refusal is in the log, and leaves such a recall out of its own count.
  const afterGuard = read?.guarded === true
  // WHETHER THIS RECALL COUNTS, AND WHETHER IT MAKES THE LESSON INEFFECTIVE, IS THE CLI'S TO
  // SAY, and it says so in its reply to the `log` that writes the recall: one place, and no
  // prediction here. The event names the lesson by `level` and `path`, which is how the CLI
  // tells a lesson left in another project (that project's to rewrite: nothing is owed for
  // it) and a lesson of the general pool (not rewritten in place: nothing is owed either)
  // from one this session can strengthen. At most one recall per session counts for a
  // lesson since it was last written, so failures that arrive together are one. With no
  // readable reply the recall asks for nothing.
  const level = read?.level || lesson.level
  const wrote = await written($, recallEvent(lesson, level, tool, call, error, known, ms, { after_guard: afterGuard }))
  const ineffective = wrote?.ineffective === true
  if (ineffective) {
    owes(sid, [], [lesson.name])
    $.ui.toast(toast('ineffective', lesson.name, `recalled ${count} times`))
  }
  $.ui.status(ineffective ? `${lesson.name} ineffective` : `recalled ${lesson.name}`)
  await paint($, (band, now) => (ineffective ? weakened(band, lesson.name, now) : noted(unfixed(band), moved ? 'moved' : 'recall', lesson.name, now)))
  out.push(known ? knownContext(lesson, text, count, ineffective, cliAt, call) : recallContext(lesson, text, count, ineffective, cliAt, call))
  // Shown in full for this failure: met again in this session, it is named in one line.
  const shownFor = recalledFor.get(sid) ?? new Map<string, Item>()
  recalledFor.set(sid, shownFor)
  shownFor.set(errorKey(tool, error), { ...lesson, ...(level === '' ? {} : { level }) })
  return out
}

async function lessons($: EngineInterface, waitMs?: number): Promise<Item[]> {
  const root = await projectRoot($)
  const known = await inventory($, waitMs)
  // This project's own listing does not answer: no more is asked of a CLI that is that late.
  if (known === undefined) return elsewhere?.root === root ? elsewhere.items : []
  const here = known.filter(i => i.kind === 'lesson')
  if (knowing === undefined || knowing.root !== root) {
    const flight: Flight<Item[]> = { root, late: false, run: Promise.resolve([]) }
    knowing = flight
    flight.run = (async () => {
      try {
        return await lessonsElsewhere($, here)
      } finally {
        if (knowing === flight) knowing = undefined
      }
    })()
    void flight.run.catch(() => undefined)
  }
  // Other projects get a wait of their own; late, the ones listed before are used.
  const got = await within($, knowing, waitMs)
  return [...here, ...(got !== 'late' ? got : elsewhere?.root === root ? elsewhere.items : [])]
}

// Whether a failed call's failure was met in an earlier session: the CLI reduces the error
// to its signature, looks the signature up in the log and writes this meeting down. One
// call, on the path of a call that has already failed. undefined when the failure has no
// signature or the CLI did not say.
async function metBefore($: EngineInterface, tool: string, call: string, error: string): Promise<Met | undefined> {
  const ran = await cli($, ['met'], JSON.stringify({ tool, call: call.slice(0, LOGGED_CALL), error: error.slice(0, 3 * LOGGED_ERROR) }))
  return ran === undefined ? undefined : parseMet(ran.stdout)
}

// A failure a lesson is recalled for, and what the loop holds.
function letHeldGo(key: string, tool: string, call: string): void {
  const was = held.get(key)
  if (was !== undefined && was.tool === tool && sameCall(was.call, call)) held.delete(key)
  else if (was !== undefined) ranBetween(was, betweenLine(tool, call, true))
}

async function onFailure($: EngineInterface, sid: string, key: string, tool: string, callId: string, call: string, errorText: string, known_?: Met): Promise<string[]> {
  // The instance that claims the failure holds it, and so is the only one that judges the fix.
  if (!(await firstTime($, sid, `fail-${callId}`))) return []
  const error = redact(errorText)
  // The same failure as one a lesson was shown in full for in this session: the judge is
  // not asked again (it would name the same lesson, at its cost, before the result returns).
  const shownBefore = recalledFor.get(sid)?.get(errorKey(tool, error))
  if (shownBefore !== undefined) {
    letHeldGo(key, tool, call)
    const out = await recurredAgain($, sid, shownBefore, tool, call, error)
    await watch($, sid)
    return out
  }
  const known = await lessons($, BUDGET.call)
  const k = await knobs($)
  let hit: Item | undefined
  let ms = 0
  if (known.length > 0) {
    const reply = await during($, 'recall', () => ask($, recallPrompt(call, error, known), k))
    ms = reply.ms
    if (reply.text === undefined) {
      await ruled($, 'recall', 'unanswered', reply, { tool, reason: oneLine(reply.reason, 200) })
      await fail($, 'recall.judge', `${k.model} gave no answer: ${reply.reason}`)
    } else {
      const answer = parseRecall(reply.text, known)
      if (answer === undefined) {
        await ruled($, 'recall', 'unreadable', reply, { tool })
        await fail($, 'recall.parse', `${k.model} answered something unreadable: ${reply.text.slice(0, 200)}`)
      } else {
        hit = answer.lesson
        await ruled($, 'recall', hit === undefined ? 'none' : 'named', reply, { tool, ...(hit === undefined ? {} : { named: [hit.name] }) })
      }
    }
  }
  if (hit === undefined) {
    // No lesson describes it. Was it met before? A failure an earlier session met too is
    // one a lesson was owed for: its fix is captured without asking any model whether it
    // is worth keeping, once for the failure (a lesson recorded or declined for it since
    // means it is not owed again).
    const met = known_ ?? (await metBefore($, tool, call, error))
    const again = met !== undefined && met.sessions > 0 && !met.captured ? { met: met.sessions, sig: met.sig } : {}
    // One failure is held per agent loop: a newer one that no lesson describes takes its place.
    held.set(key, { tool, call, error, left: FIX_ATTEMPTS, turn: turns.get(sid)?.n ?? 0, at: nowS(), between: [], skipped: 0, ...again })
    await paint($, (band, now) => watched(stepped(band, 'failed', now), true, now))
    return []
  }
  // A failure answered with a recorded lesson is not held: the fix teaches nothing new. A
  // failure held from before stays held: this one is another mistake, and the fix of the
  // first is still to come. Only when this is the held call itself, sent again and failing
  // again, does the lesson answer the held failure too, and it is let go.
  letHeldGo(key, tool, call)
  const out = await recurred($, sid, hit, tool, call, error, false, ms)
  await watch($, sid)
  return out
}

// Starts `work` without waiting for it. A rejection is caught and logged: a hook never
// breaks a turn, and one running behind it least of all.
function behind($: EngineInterface, sid: string, loop: string, work: () => Promise<string[]>): void {
  const entry: Judging = { done: false, out: [], running: Promise.resolve() }
  entry.running = (async () => {
    try {
      entry.out = await work()
    } catch (err) {
      try {
        await fail($, 'capture', err)
      } catch {
        // Nothing is left to tell it to.
      }
    } finally {
      entry.done = true
    }
  })()
  judging.set(loop, [...(judging.get(loop) ?? []), entry])
}

// What the loop's finished judges produced, taken: given beside the loop's next result.
function judgedText(loop: string): string[] {
  const all = judging.get(loop)
  if (all === undefined) return []
  const left = all.filter(j => !j.done)
  if (left.length === 0) judging.delete(loop)
  else judging.set(loop, left)
  return all.filter(j => j.done).flatMap(j => j.out)
}

// At the stop: the session's judges still running are awaited, within the stop's budget, so
// that a capture they make is in the log when the CLI is asked what is owed. A judge still
// running after that goes on, and what it produces goes on the loop's next result. What the
// session's finished judges produced, in any of its loops, and the loop was not given is
// dropped: the stop is
// the end of the turn, and what it owes, the CLI says.
async function judgesDone($: EngineInterface, sid: string): Promise<void> {
  const running = [...judging].filter(([loop]) => loop.startsWith(`${sid}:`)).flatMap(([, all]) => all.filter(j => !j.done).map(j => j.running))
  if (running.length > 0) {
    let timer: Timer | undefined
    const waited = new Promise<void>(resolve => {
      try {
        timer = $.clock.after(BUDGET.call, resolve)
      } catch {
        resolve()
      }
    })
    await Promise.race([Promise.all(running), waited])
    timer?.cancel()
  }
  for (const loop of [...judging.keys()]) if (loop.startsWith(`${sid}:`)) judgedText(loop)
}

async function onSuccess($: EngineInterface, sid: string, key: string, tool: string, callId: string, agent: string | undefined, call: string): Promise<string[]> {
  const was = held.get(key)
  const step = heldStep(was, tool, turns.get(sid)?.n ?? 0)
  if (step === 'expired') {
    held.delete(key)
    await watch($, sid)
  }
  // Another tool's success is not an attempt at the failed call: no question is asked.
  if (was === undefined || step !== 'judge') return []
  // The failed call, sent again unchanged with nothing run between, and it passed: nothing
  // was fixed, so no model is asked and no lesson is owed. The failure went away by itself,
  // and it is let go, so that no later success is taken for its fix.
  if (bareRetry(was, tool, call)) {
    held.delete(key)
    await watch($, sid)
    return []
  }
  // A failure an earlier session met too: no model is asked. The lesson is owed because
  // the failure came back, which is a fact of the log and not an opinion about the fix.
  // What is left to tell is WHICH passing call to quote as the one that worked: one that
  // looks like another go at the failed call, or, when none does, the last of the
  // attempts the failure is held for. Until then the failure stays held.
  if (was.met !== undefined && was.met > 0 && was.sig !== undefined) {
    if (tool === 'Bash' && !resembles(was.call, call) && was.left > 1) {
      was.left -= 1
      return []
    }
    held.delete(key)
    const id = digest(`${sid}:${callId}`)
    await log($, {
      type: 'capture',
      id,
      tool,
      failed: was.call.slice(0, LOGGED_CALL),
      error: was.error.slice(-LOGGED_ERROR),
      fixed: call.slice(0, LOGGED_CALL),
      why: 'recurred',
      sig: was.sig,
      met: was.met,
      call: callId,
      agent: agent ?? null,
      ms: 0,
    })
    owes(sid, [id], [])
    $.ui.status(owedStatus(redact(call)))
    await paint($, (band, now) => captured(stepped(band, 'fixed', now), now, redact(call)))
    await watch($, sid)
    return [captureContext({ failed: was.call, error: was.error, fixed: call, id, met: was.met }, await cliPath($))]
  }
  // The attempt is counted before the question is asked, so two successes that arrive
  // together cannot both be the last. The failure stays held while the judge is asked.
  was.left -= 1
  // The judge has had its attempts, or the failed call itself now passes and was no fix:
  // either way the failure is over, and it is let go.
  const done = was.left <= 0 || sameCall(was.call, call)
  // A failure that is over is let go now, not when its judge answers: a success that comes
  // while the judge runs is no attempt at it, and asks no judge of its own.
  if (done && held.get(key) === was) held.delete(key)
  // THE JUDGE IS OFF THE CALL'S PATH. It takes seconds and nearly always answers "not the
  // fix", so the result goes back at once, and what the judge produces is given to the
  // loop's next tool result, or awaited at the stop (see `judging`).
  // What ran between is taken now, before this call is itself listed as having run between.
  const pair = { failed: was.call, error: was.error, worked: call, between: [...was.between], skipped: was.skipped }
  behind($, sid, key, () => judgeFix($, sid, key, tool, callId, agent, call, was, done, pair))
  return []
}

// The fix judge's question about one success, and what follows from its answer: the text
// for Claude (a capture, or a lesson already recorded), delivered later by `behind`.
async function judgeFix($: EngineInterface, sid: string, key: string, tool: string, callId: string, agent: string | undefined, call: string, was: Held, done: boolean, pair: Parameters<typeof fixPrompt>[0]): Promise<string[]> {
  const letGo = async (): Promise<void> => {
    if (done && held.get(key) === was) held.delete(key)
    await paint($, band => unfixed(band))
    await watch($, sid)
  }
  // The stop waits for this question, so it waits for the listing no longer than a stop may.
  const known = await lessons($, BUDGET.call)
  const k = await knobs($)
  await paint($, (band, now) => stepped(band, 'fixed', now))
  const reply = await during($, 'fix', () => ask($, fixPrompt(pair, known), k))
  if (reply.text === undefined) {
    await letGo()
    await ruled($, 'fix', 'unanswered', reply, { tool, reason: oneLine(reply.reason, 200) })
    await fail($, 'capture.judge', `${k.model} gave no answer: ${reply.reason}`)
    return []
  }
  const answer = parseFix(reply.text, known, was.error)
  if (answer === undefined) {
    await letGo()
    await ruled($, 'fix', 'unreadable', reply, { tool })
    await fail($, 'capture.parse', `${k.model} answered something unreadable: ${reply.text.slice(0, 200)}`)
    return []
  }
  await ruled($, 'fix', answer.verdict.toLowerCase(), reply, {
    tool,
    ...(answer.verdict === 'KNOWN' ? { named: [answer.lesson.name] } : {}),
    ...(answer.verdict === 'NONE' ? { reason: answer.reason } : {}),
  })
  if (answer.verdict === 'NONE') {
    await letGo()
    return []
  }
  // Two successes judged at once: the first that names a fix (or a lesson) resolves the
  // failure, and a later answer about the same failure is dropped.
  if (resolved.has(was)) return []
  resolved.add(was)
  if (held.get(key) === was) held.delete(key)
  if (answer.verdict === 'KNOWN') {
    // A lesson this session first recorded AFTER the call failed is younger than the
    // failure it matches: it is the lesson of this very failure, written before the fixing
    // call was sent. Meeting it here is no recurrence, and nothing more is owed.
    const learned = await events($, ['--session', sid, '--type', 'learn', '--since', String(was.at)])
    if (learned !== undefined && learnedSince(learned, answer.lesson.name)) {
      await paint($, band => unfixed(band))
      await watch($, sid)
      return []
    }
    const out = await recurred($, sid, answer.lesson, tool, was.call, was.error, true, reply.ms)
    await watch($, sid)
    return out
  }
  const id = digest(`${sid}:${callId}`)
  await log($, {
    type: 'capture',
    id,
    tool,
    failed: was.call.slice(0, LOGGED_CALL),
    error: was.error.slice(-LOGGED_ERROR),
    fixed: call.slice(0, LOGGED_CALL),
    evidence: answer.evidence,
    call: callId,
    agent: agent ?? null,
    ms: reply.ms,
  })
  owes(sid, [id], [])
  $.ui.status(owedStatus(redact(call)))
  await paint($, (band, now) => captured(band, now, redact(call)))
  await watch($, sid)
  return [captureContext({ failed: was.call, error: was.error, fixed: call, id }, await cliPath($))]
}

// Events the CLI wrote, told to the person once each: a toast, the status entry, the band's
// result. An event that changed the store also empties what the mod had listed.
async function tell($: EngineInterface, sid: string, rows: readonly Event[]): Promise<number> {
  const seen = told.get(sid) ?? new Set<string>()
  told.set(sid, seen)
  const fresh = storeNews(rows, seen)
  for (const news of fresh) {
    seen.add(news.key)
    if (news.toast !== undefined) $.ui.toast(news.toast)
    $.ui.status(news.status)
    const event = rows.find(row => newsKey(row) === news.key)
    if (event === undefined) continue
    if (event.type !== 'skip') forgetInventory(sid)
    await paint($, (band, now) => settledBy(band, event, now))
  }
  if (fresh.length > 0) boardStale($)
  return fresh.length
}

// The session ran a command that names the CLI: the store may have changed, and an event
// may be worth a toast. What is told follows the EVENTS that call wrote, never the
// command's text: a command that printed a plan, or failed, wrote none. `began` is when
// the call started. No debt is settled here: see `settle`.
async function onCliCall($: EngineInterface, sid: string, verb: string, began: number): Promise<void> {
  if (changesStore(verb)) forgetInventory(sid)
  if (!reportsEvents(verb)) return
  const rows = await events($, ['--session', sid, '--since', String(began - 1)])
  if (rows !== undefined) await tell($, sid, rows)
  boardStale($)
}

// The session now owes these: remembered so every later tool call asks the CLI about them.
function owes(sid: string, ids: readonly string[], weak: readonly string[]): void {
  const kept = owing.get(sid) ?? { ids: [], weak: [], since: nowS() }
  owing.set(sid, {
    ids: [...kept.ids, ...ids.filter(i => !kept.ids.includes(i))],
    weak: [...kept.weak, ...weak.filter(w => !kept.weak.includes(w))],
    since: kept.since,
  })
}

// What the display holds as owed, or undefined when it holds nothing and no question is
// worth a process. The module's own record first; after a reload that record is gone and
// the band's state, which the session keeps, still says what it shows.
async function shownOwed($: EngineInterface, sid: string): Promise<Owing | undefined> {
  const kept = owing.get(sid)
  if (kept !== undefined && kept.ids.length + kept.weak.length > 0) return kept
  try {
    const band = await read($, BAND)
    if (band !== null && band.session === sid && (band.owed > 0 || band.weak.length > 0)) return { ids: [], weak: [...band.weak], since: 0 }
  } catch {
    // No band to read: the module's record was the answer.
  }
  return undefined
}

// After a tool call, while the display says something is owed: ONE question to the CLI,
// `events --unsettled --session S`, and the band and the status entry are made to say what
// it answered. A debt that is gone was settled, in whatever way the CLI counts as settling
// (a lesson recorded or declined in this session, from a subagent, from a terminal by its
// id, a weak lesson rewritten, removed, made a skill or moved); only then is the log read
// once more, for the event to show as "recorded" or "declined".
async function settle($: EngineInterface, sid: string, was: Owing): Promise<void> {
  const ran = await cli($, ['events', '--unsettled', '--session', sid, '--json'])
  if (ran === undefined) return
  const now = parseOwed(ran.stdout)
  if (now === undefined) {
    await fail($, 'owed.parse', `compound events --unsettled --json printed something unreadable: ${ran.stdout.slice(0, 200)}`)
    return
  }
  const ids = now.debts.map(d => d.id)
  const weak = now.weak.map(w => w.name)
  const goneIds = was.ids.filter(i => !ids.includes(i))
  const goneWeak = was.weak.filter(w => !weak.includes(w))
  const clear = ids.length + weak.length === 0
  let said = 0
  if ((goneIds.length > 0 || goneWeak.length > 0) && was.since > 0) {
    const rows = await events($, ['--since', String(Math.floor(was.since) - 1)])
    if (rows !== undefined) said = await tell($, sid, settlers(rows, sid, goneIds, goneWeak))
  }
  const newest = redact(now.debts[now.debts.length - 1]?.fixed ?? '')
  await paint($, (band, at) => synced(band, ids.length, weak, at, newest))
  if (clear) {
    owing.delete(sid)
    // Settled with nothing to show for it (a lesson removed in a terminal): the entry goes.
    if (said === 0) $.ui.status(undefined)
    boardStale($)
    return
  }
  owing.set(sid, { ids, weak, since: now.since > 0 ? now.since : was.since })
  if (goneIds.length > 0 || goneWeak.length > 0) $.ui.status(ids.length > 0 ? owedStatus(newest) : `strengthen ${weak[0] ?? ''}`)
}

// ---- a script that ran -----------------------------------------------------------------

// A Bash call that may have run a script file has finished: the CLI is told the command and
// whether it passed, and keeps the bytes of each script it ran, as they are now. Nothing
// waits for this: it is started after the call's result is in hand and answers to nobody.
async function noteRun($: EngineInterface, sid: string, command: string, ok: boolean, call: string | undefined, agent: string | undefined): Promise<void> {
  try {
    let cwd: string | undefined
    try {
      cwd = await $.session.cwd()
    } catch {
      cwd = undefined
    }
    const run = { command, ok, call: call ?? '', agent: agent ?? '', turn: turns.get(sid)?.n ?? 0, ...(cwd === undefined ? {} : { cwd }) }
    const ran = await spawn($, ['evidence', 'note'], JSON.stringify(run), undefined, BUDGET.call, false)
    if (ran.code !== 0 && ran.code !== SKIPPED && ran.code !== TIMED_OUT) await cliFailed($, 'evidence', ran)
  } catch (err) {
    await fail($, 'evidence', err)
  }
}

// ---- moment 5: stop -------------------------------------------------------------------

// The stop goes through: the turn is over, and a prompt that was waiting starts the next.
function turnEnded(sid: string): undefined {
  const turn = turns.get(sid)
  if (turn !== undefined) turns.set(sid, turnAfterStop(turn, nowS()))
  return undefined
}

async function onStop($: EngineInterface, followsBlock: boolean): Promise<string | undefined> {
  if (await off($)) return undefined
  const sid = await $.session.id()
  await judgesDone($, sid)
  // A failure an earlier session met too, still held when the turn ends: whatever the
  // session did about it, it did with another tool or in a way no later call showed. The
  // lesson is owed all the same, and the session has the turn in front of it to write it from.
  for (const [key, was] of [...held]) {
    if (!key.startsWith(`${sid}:`) || was.met === undefined || was.met <= 0 || was.sig === undefined) continue
    held.delete(key)
    const id = digest(`${sid}:stop:${was.at}:${was.sig}`)
    await log($, {
      type: 'capture',
      id,
      tool: was.tool,
      failed: was.call.slice(0, LOGGED_CALL),
      error: was.error.slice(-LOGGED_ERROR),
      fixed: was.between.length > 0 ? `(no later call of ${was.tool} repeated it; what ran next: ${was.between.join(' | ')})`.slice(0, LOGGED_CALL) : `(no later call of ${was.tool} repeated it)`,
      why: 'recurred',
      sig: was.sig,
      met: was.met,
      call: id,
      agent: null,
      ms: 0,
    })
    owes(sid, [id], [])
  }
  // What the session owes is asked of the CLI, whose definition of settled is the only one.
  const asked = await cli($, ['events', '--unsettled', '--session', sid, '--json'])
  if (asked === undefined) return turnEnded(sid)
  const now = parseOwed(asked.stdout)
  if (now === undefined) {
    await fail($, 'owed.parse', `compound events --unsettled --json printed something unreadable: ${asked.stdout.slice(0, 200)}`)
    return turnEnded(sid)
  }
  const cliAt = await cliPath($)
  // A debt is refused once: the claim is the record, so a stop that follows a refusal for
  // one debt can still be refused for a newer one, and never twice for the same. A debt
  // whose claim cannot be put on record is not refused at all.
  const owed = now.debts
  const fresh: string[] = []
  for (const d of owed) {
    if (await mayRefuse($, sid, `stop-${d.key}`)) fresh.push(d.key)
  }
  // A recalled lesson that did not prevent its failure is owed a strengthening, on the
  // same terms: once per session per lesson, and only with the claim on record.
  const weak = now.weak
  if (owed.length + weak.length === 0) owing.delete(sid)
  else owing.set(sid, { ids: owed.map(d => d.id), weak: weak.map(w => w.name), since: now.since > 0 ? now.since : (owing.get(sid)?.since ?? 0) })
  const weakFresh = []
  for (const w of weak) {
    if (await mayRefuse($, sid, `strengthen-${w.name}`)) weakFresh.push(w)
  }
  const newest = redact(owed[owed.length - 1]?.fixed ?? '')
  await paint($, (band, now) => synced(band, owed.length, weak.map(w => w.name), now, newest))
  const refusals: string[] = []
  if (fresh.length > 0) {
    await log($, { type: 'refuse', why: 'debt', debts: fresh })
    refusals.push(stopDebt(owed, cliAt))
  }
  if (weakFresh.length > 0) {
    await log($, { type: 'refuse', why: 'strengthen', lessons: weakFresh.map(w => w.name) })
    refusals.push(stopStrengthen(weakFresh, cliAt))
  }
  if (refusals.length > 0) {
    $.ui.status(fresh.length > 0 ? owedStatus(newest) : `strengthen ${weakFresh[0]?.name ?? ''}`)
    return refusals.join('\n\n')
  }
  // A script this session ran until it worked, which nothing keeps: asked once per script,
  // with the script named. What is due is the CLI's to say (`evidence list --due`).
  if (!followsBlock) {
    const listed = await spawn($, ['evidence', 'list', '--due', '--session', sid, '--json'])
    const due = listed.code === 0 ? parseScripts(listed.stdout) : undefined
    if (due === undefined) {
      if (listed.code !== SKIPPED && listed.code !== TIMED_OUT) await cliFailed($, 'evidence', listed)
    } else {
      const unasked = []
      for (const s of due) {
        if (await mayRefuse($, sid, `evidence-${s.id}`)) unasked.push(s)
      }
      if (unasked.length > 0) {
        await log($, { type: 'refuse', why: 'evidence', evidence: unasked.map(s => s.id) })
        $.ui.status(`script to keep: ${unasked[0]?.name ?? ''}`)
        return stopEvidence(unasked, cliAt)
      }
    }
  }
  const turn = turns.get(sid)
  const k = await knobs($)
  if (followsBlock || owed.length > 0 || weak.length > 0 || turn === undefined || turn.calls < k.turnMinCalls) return turnEnded(sid)
  // Nothing recorded, declined or captured in this turn; and the cooldown is the user's,
  // not the session's: the last nudge anywhere counts.
  const rows = await events($, ['--session', sid, '--since', String(turn.start)])
  if (rows === undefined) return turnEnded(sid)
  const nudges = await events($, ['--type', 'nudge', '--limit', '1'])
  if (nudges === undefined || !mayNudge(rows, turn.start, nowS(), k.nudgeCooldown, nudges)) return turnEnded(sid)
  if (!(await mayRefuse($, sid, `nudge-${turn.n}`))) return turnEnded(sid)
  const calls = turn.calls
  turns.set(sid, { ...turn, calls: 0 })
  await log($, { type: 'nudge', calls })
  await log($, { type: 'refuse', why: 'nudge', calls })
  $.ui.status('asked about lessons')
  await paint($, (band, now) => noted(band, 'nudge', `${calls} tool calls`, now))
  return stopNudge(calls, cliAt)
}

// ---- registration ---------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      if (!(await off($))) {
        await registerCommand($)
        // A reload starts the module over: a check it had in flight is no longer running,
        // and a pane left open is given its data again.
        await paint($, band => ({ ...band, busy: [] }))
        // And a failure it held is no longer held: the row says what the module holds now.
        await watch($, await $.session.id())
        boardStale($)
      }
    } catch (err) {
      await fail($, 'session.start', err)
    }
    return next(e)
  }).catch(($, e, next) => {
    failQuietly($, 'session.start', `${next.error.kind}: ${next.error.message ?? ""}`)
    return next(e)
  })

  // `/compound` opens the dashboard pane where a person typed it; `/compound status`, a
  // run nobody typed, or a surface that seats no pane, gets the report as text.
  on('command.run', { command: 'compound' }, async ($, e) => {
    const asked = e.args.trim()
    if (asked === 'close') {
      try {
        const sid = await $.session.id()
        await update($, VIEW, () => emptyPane(sid))
        await $.ui.close({ id: PANE })
      } catch (err) {
        drawFailed($, 'unknown', 'pane', err)
      }
      return { text: 'Dashboard closed.' }
    }
    if (asked === '' && e.origin.kind === 'composer') {
      try {
        // The pane opens at the dashboard and without the keyboard: what the person types
        // goes on to the prompt until they give the pane the keys (ctrl+x tab, or a click).
        const sid = await $.session.id()
        await update($, VIEW, () => emptyPane(sid))
        const opened = await $.ui.open({ id: PANE, title: 'compound', rows: PANE_ROWS })
        if (opened.isPlaced) {
          void refreshBoard($)
          return { text: 'Dashboard opened. `/compound status` prints the report; `/compound close` closes the dashboard.' }
        }
      } catch (err) {
        drawFailed($, 'unknown', 'pane', err)
      }
    }
    // Exit 1 is a health check that failed: the report is still the answer.
    const ran = await cli($, ['status'], undefined, [0, 1], undefined, BUDGET.command)
    if (ran === undefined) return { text: `compound status could not run. CLI: ${await cliPath($)}` }
    return { text: [ran.stdout.trimEnd(), ran.stderr.trimEnd()].filter(t => t !== '').join('\n') || '(compound status printed nothing)' }
  })

  on('prompt.submit', async ($, e, next) => {
    let extra: string[] = []
    try {
      extra = await onPrompt($, e.text, e.origin?.kind, e.turnId !== undefined)
    } catch (err) {
      await fail($, 'prompt.submit', err)
    }
    return next(extra.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...extra] })
  }).catch(($, e, next) => {
    failQuietly($, 'prompt.submit', `${next.error.kind}: ${next.error.message ?? ""}`)
    return next(e)
  })

  // A skill's prompt is expanded: by the Skill tool, by a typed `/name`, or as a preload. One
  // event for each, so the use is counted here and nowhere in the tool-call hook. The hook
  // answers at once; the counting goes on behind it.
  on('skill.prompt', ($, e, next) => {
    void skillUsed($, e.skill)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    const input = inputOf(e as unknown as Record<string, unknown>)
    const verb = tool === 'Bash' && typeof input.command === 'string' ? cliCall(input.command) : undefined
    // The call is the CLI's own only when it is PROVED to be one simple `compound ...`
    // invocation and nothing else (./render soleCliShape). Any other call is checked.
    let own: string | undefined
    let sid = ''
    let recording: string | undefined
    let retry: Retry | undefined
    try {
      if (await off($)) return next(e)
      sid = await $.session.id()
      // A subagent's calls are its own loop's: they do not count toward the main turn.
      turns.set(sid, turnAfterCall(turns.get(sid) ?? turnAfterPrompt(undefined, nowS(), false), e.agentId))
      own = tool === 'Bash' && typeof input.command === 'string' ? await ownCall($, input.command) : undefined
      // The CLI's own call is not guarded: a lesson's text quotes the mistake it is about.
      if (guarded(tool) && own === undefined) {
        const loop = `${sid}:${e.agentId ?? 'main'}`
        retry = refusedBefore(loop, tool, input)
        const deny = await guard($, sid, loop, tool, input)
        if (deny !== undefined) {
          if (retry !== undefined) await afterRefusal($, sid, retry)
          return { deny }
        }
      }
      // The session is writing a lesson: the band says so while the CLI runs.
      if (verb === 'add') {
        checks += 1
        const id = `record-${checks}`
        recording = id
        await paint($, (band, now) => checkBegan(band, id, 'record', now))
      }
    } catch (err) {
      await fail($, 'guard', err)
    }

    const began = nowS()
    const ran = await next(e)
    if (recording !== undefined) {
      const id = recording
      await paint($, band => checkEnded(band, id))
    }
    if (sid === '') return ran
    try {
      if (retry !== undefined) await afterRefusal($, sid, retry)
    } catch (err) {
      await fail($, 'retry', err)
    }
    try {
      // While something is owed, every call may be the one that settled it, whatever its
      // tool and its text: the CLI is asked. With nothing owed, nothing is asked.
      const was = await shownOwed($, sid)
      if (was !== undefined) await settle($, sid, was)
    } catch (err) {
      await fail($, 'settle', err)
    }
    if (ran.deny !== undefined) return ran
    // What a fix judge of this loop produced since its last result goes beside this one.
    const late = judgedText(`${sid}:${e.agentId ?? 'main'}`)
    const give = (r: typeof ran, more: readonly string[] = []): typeof ran => {
      const all = [...late, ...more]
      return all.length === 0 ? r : { ...r, context: [...(r.context ?? []), ...all] }
    }
    try {
      // What is told about a `compound` command follows the events it wrote. The call that
      // is the CLI's own is read by its verb; one that runs the CLI among other things, or
      // reaches it through a variable or a wrapper, may have written anything.
      if (own !== undefined) {
        await onCliCall($, sid, own, began)
        return give(ran)
      }
      if (verb !== undefined || (tool === 'Bash' && typeof input.command === 'string' && mentionsCli(input.command))) await onCliCall($, sid, 'add', began)
      // A script that ran is kept as it ran, passed or failed; a call refused before it ran ran nothing.
      if (tool === 'Bash' && typeof input.command === 'string' && mayRunScript(input.command)) {
        const output = String(ran.text ?? '')
        if (!(ran.isError === true && refusal(output) !== undefined)) {
          void noteRun($, sid, input.command, ran.isError !== true && shellError(output) === undefined, e.tool_use_id, e.agentId)
        }
      }
      const key = `${sid}:${e.agentId ?? 'main'}`
      // What this loop holds now: a call that runs while it is held ran between the failure
      // and whatever fixes it, and the judge is shown it.
      // A tool that only reads or keeps books changes nothing, and is not listed.
      const before = held.get(key)
      if (!judged(tool) && (before === undefined || !guarded(tool))) return give(ran)
      const text = String(ran.text ?? '')
      // A call that was refused before it ran (a permission, a safety check, the harness, a
      // hook) is not a failed call: no judge is asked, nothing is held, nothing is watched.
      // Except a refusal that is a RULE (the harness's, a safety check's) and that a
      // session met before: that one is a failure with a lesson to it, recalled if one
      // is recorded and owed if none is.
      const refused = ran.isError === true ? refusal(text) : undefined
      if (refused !== undefined) {
        if (!judged(tool) || !ruleRefusal(refused)) return give(ran)
        const met = await metBefore($, tool, callText(tool, input), redact(text))
        if (met === undefined || (met.sessions === 0 && !met.captured)) return give(ran)
        const more = await onFailure($, sid, key, tool, e.tool_use_id, callText(tool, input), text, met)
        return give(ran, more)
      }
      const call = callText(tool, input)
      if (!judged(tool)) {
        if (before !== undefined) ranBetween(before, betweenLine(tool, call, ran.isError === true))
        return give(ran)
      }
      // A Bash call that exited 0 with the shell's own error in its output did fail.
      const shell = ran.isError !== true && tool === 'Bash' ? shellError(text) : undefined
      const failed = ran.isError === true || shell !== undefined
      const extra =
        ran.isError === true
          ? await onFailure($, sid, key, tool, e.tool_use_id, call, text)
          : shell !== undefined
            ? await onFailure($, sid, key, tool, e.tool_use_id, call, shellFailure(shell, text))
            : await onSuccess($, sid, key, tool, e.tool_use_id, e.agentId, call)
      // A success whose judge has not said it is the fix, or that another tool made, ran
      // between as well.
      // (A failure that was recalled is noted where it is recalled.)
      if (!failed && before !== undefined && held.get(key) === before) ranBetween(before, betweenLine(tool, call, false))
      return give(ran, extra)
    } catch (err) {
      await fail($, ran.isError === true ? 'recall' : 'capture', err)
      return give(ran)
    }
  }).catch(($, e, next) => {
    failQuietly($, 'tool.call', `${next.error.kind}: ${next.error.message ?? ""}`)
    return next(e)
  })

  // The band: one row above the prompt, or nothing at all.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    let sid = 'unknown'
    try {
      bandInView.set(e.surface, e.props.isCollapsed !== true)
      if (e.props.hasSurvey) return next(e)
      const s = await readSettings($)
      if (s.off || s.quiet) return next(e)
      const band = await read($, BAND)
      // Read for the redraw it brings: the timer writes it once a frame.
      await read($, FRAME)
      sid = await $.session.id()
      if (band === null || band.session !== sid) return next(e)
      // Collapsed, the band is still drawn, and nothing of it is on screen: its timer stops,
      // and the drawing that expands it starts the timer again. What it shows is worked out
      // from the time each time, so a note still within its life is drawn on expanding.
      const now = await $.clock.now()
      if (!bandShown()) stopTicker()
      else if (motion(band, now) !== 'still') animate($)
      const row = bandRow(band, now, e.props.bodyColumns)
      if (row.length === 0) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      return tree(h(Box, { flexDirection: 'row' }, ...row.map(seg => h(Text, textProps(seg), seg.text))))
    } catch (err) {
      drawFailed($, sid, 'band', err)
      return next(e)
    }
  }).catch(($, e, next) => next(e))

  // The pane `/compound` opens: the key row, then the view shown (the dashboard, every
  // lesson, or one lesson). The key row is first because the window is the engine's: a tree
  // taller than it is scrolled, and a row at its foot would be out of sight.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    let sid = 'unknown'
    try {
      const { Box, Button, Text } = $.ui.resolve(e)
      const board = await read($, BOARD)
      const kept = await read($, VIEW)
      sid = await $.session.id()
      const mine = board !== null && board.session === sid ? board : null
      const pane = forPane(kept, sid)
      const columns = Math.max(24, e.props.bodyColumns)
      const body: Line[] = pane.view === 'lesson' ? detailLines(pane.detail, columns) : pane.view === 'all' ? allLines(pane.items, pane.itemsProblem, columns) : boardLines(mine, columns)
      const keys = (taller: boolean): Line[] =>
        keyLines({ view: pane.view, focused: e.props.isFocused, taller, rows: body.some(line => line.some(seg => seg.key !== undefined)), terminal: e.surface === 'terminal' }, columns)
      // The arrows walk the rows while the tree fits its window, and scroll it when it does not.
      const fitting = keys(false)
      const head = fitting.length + body.length > e.props.scroll.bodyRows ? keys(true) : fitting
      // The ring starts on the first row there is to open, not on the key row above it.
      const first = body.flatMap(line => line).find(seg => seg.key !== undefined)?.key
      // A lesson named on two rows is two Buttons, and a key is drawn once.
      const seen = new Map<string, number>()
      const piece = (seg: Seg): ReturnType<typeof h> => {
        if (seg.key === undefined) return h(Text, textProps(seg), seg.text)
        const pressKey = seg.key
        const n = (seen.get(pressKey) ?? 0) + 1
        seen.set(pressKey, n)
        return h(Button, {
          key: n === 1 ? pressKey : `${pressKey}#${n}`,
          label: seg.text,
          plain: true,
          ...(seg.hotkey === undefined ? {} : { hotkey: seg.hotkey }),
          ...(pressKey === 'close' ? { role: 'dismiss' } : {}),
          ...(pressKey === first && n === 1 ? { autoFocus: true } : {}),
          onPress: () => pressed($, pressKey),
        })
      }
      const row = (line: Line): ReturnType<typeof h> => {
        const segs = line.filter(seg => seg.text !== '')
        return segs.length === 0 ? h(Text, null, ' ') : h(Box, { flexDirection: 'row' }, ...segs.map(piece))
      }
      return tree(h(Box, { flexDirection: 'column' }, ...[...head, ...body].map(row)))
    } catch (err) {
      drawFailed($, sid, 'pane', err)
      return next(e)
    }
  }).catch(($, e, next) => next(e))

  on('classic.Stop', async ($, e, next) => {
    const result = await next(e)
    try {
      const block = await onStop($, e.stop_hook_active === true)
      if (block === undefined) return result
      return { ...result, block: result.block === undefined ? block : `${result.block}\n\n${block}` }
    } catch (err) {
      await fail($, 'stop', err)
      return result
    }
  }).catch(($, e, next) => {
    failQuietly($, 'classic.Stop', `${next.error.kind}: ${next.error.message ?? ""}`)
    return next(e)
  })
}
