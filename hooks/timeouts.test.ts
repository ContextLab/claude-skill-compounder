import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { BUDGET } from './render'

// What the mod does when something it waits for does not come back: a model call that
// hangs, a `check` that is stopped at its budget, a claim's `mkdir` that is, and a sweep of
// old claims that is. The world beneath the hooks answers late or never; the times are the
// clock's for the model, and real ones for a child process, which is timed by `Date.now`.

const T0 = 1_800_000_000_000
const LESSONS = JSON.stringify([
  { kind: 'lesson', name: 'no-rm-rf', level: 'user', path: '/home/me/compound/lessons/no-rm-rf', description: 'Use when a command removes a tree.', match: ['rm -rf'] },
])
const HIT = JSON.stringify({ hits: [{ name: 'no-rm-rf', level: 'user', path: '/home/me/compound/lessons/no-rm-rf', text: 'Move it to the trash.' }], guards: 1, tools: ['Bash'] })
const NO_HIT = JSON.stringify({ hits: [], guards: 1, tools: ['Bash'] })
const NONE = '{"name":null}'

type Shell = { script: string; key: string; cwd: string | undefined }
type Reply = string | 'hang' | 'api-error'
type World = {
  logged: Record<string, unknown>[]
  asked: number
  cut: number
  // What the nth question to the model is answered with.
  model: (n: number) => Reply
  checks: number
  // Whether the nth `check` hangs until it is killed.
  slowCheck: (n: number) => boolean
  // What the nth `log` waits for before it writes, and the budget each was given.
  slowLog: (n: number) => Promise<void> | undefined
  logLimits: (number | undefined)[]
  shells: Shell[]
  // Whether the nth run of /bin/sh hangs until it is killed.
  slowShell: (n: number, shell: Shell) => boolean
  // What a claim that ran answers: 0 it is made, 1 it was there.
  claimExit: number
}

let worlds = 0
// The test runtime's own timer: a child killed at its budget is killed in real time.
const later = (globalThis as unknown as { setTimeout: (run: () => void, ms: number) => unknown }).setTimeout
const killed = (ms: number): Promise<never> => new Promise((_resolve, reject) => later(() => reject(new Error(`aborted: still running after ${ms}ms`)), ms))

function world(on: On, env: Record<string, string> = {}): World {
  worlds += 1
  const n = worlds
  const w: World = { logged: [], asked: 0, cut: 0, model: () => NONE, checks: 0, slowCheck: () => false, slowLog: () => undefined, logLimits: [], shells: [], slowShell: () => false, claimExit: 0 }
  mock.env(on, { HOME: '/home/me', COMPOUND_HOME: '/home/me/compound', COMPOUND_PROMPT_MIN_CHARS: '100000', ...env })
  on('session.id', () => ({ value: `timeouts-${n}` }))
  on('session.root', () => ({ value: `/work/timeouts-${n}` }))
  on('session.repo', () => ({ value: null }))
  on('session.messages', () => ({ value: [] }))
  on('fs.exists', () => ({ value: true }))
  on('command.register', () => ({ value: undefined }) as never)
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.panes', () => ({ value: [] }))
  on('process.run', (_$, e) => {
    const argv = [...e.argv]
    const done = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (argv[0] === '/bin/sh') {
      const shell = { script: argv[2] ?? '', key: argv[5] ?? '', cwd: e.init?.cwd }
      w.shells.push(shell)
      if (w.slowShell(w.shells.length, shell)) return killed(e.init?.timeoutMs ?? 0)
      return done('', shell.script.includes('mkdir') ? w.claimExit : 0)
    }
    const verb = argv[1]
    if (verb === 'log') {
      w.logLimits.push(e.init?.timeoutMs)
      const write = () => {
        w.logged.push(JSON.parse(e.init?.stdin ?? '{}') as Record<string, unknown>)
        return done('')
      }
      const slow = w.slowLog(w.logLimits.length)
      return slow === undefined ? write() : slow.then(write)
    }
    if (verb === 'list') return done(LESSONS)
    if (verb === 'check') {
      w.checks += 1
      if (w.slowCheck(w.checks)) return killed(e.init?.timeoutMs ?? 0)
      return done((e.init?.stdin ?? '').includes('rm -rf') ? HIT : NO_HIT)
    }
    if (verb === 'events') return done('[]')
    return done('')
  })
  on('model.complete', (_$, e, next) => {
    w.asked += 1
    const reply = w.model(w.asked)
    if (reply === 'api-error') return { value: { isAnswered: false as const, reason: 'api-error' as const } } as never
    if (reply !== 'hang') return { value: { isAnswered: true as const, text: reply, usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } }
    // A hung call ends when the mod cuts it, or at its own limit.
    const limit = (e as unknown as { timeoutMs: number }).timeoutMs
    return new Promise(resolve => {
      const over = () => resolve({ value: { isAnswered: false as const, reason: 'aborted' as const } } as never)
      next.signal.addEventListener('abort', () => {
        w.cut += 1
        over()
      })
      void clockOf.get(w)?.sleep(limit).then(over)
    }) as never
  })
  on('tool.call', (_$, e) => {
    const command = String((e as unknown as { command?: unknown }).command ?? '')
    return (command.startsWith('./deploy') ? { result: {}, text: 'Exit code 2\nerror: a target is required', isError: true } : { result: {}, text: 'ok' }) as never
  })
  on('classic.Stop', () => ({}) as never)
  on('prompt.submit', (_$, e) => ({ text: e.text, ...(e.context === undefined ? {} : { context: e.context }) }))
  return w
}

type Clock = ReturnType<typeof mock.clock>
const clockOf = new Map<World, Clock>()
const timed = (w: World, on: On): Clock => {
  const clock = mock.clock(on, { now: T0 })
  clockOf.set(w, clock)
  return clock
}
const of = (w: World, type: string) => w.logged.filter(e => e.type === type)
const typed = (text: string) => ({ text, wait: false, origin: { kind: 'composer' as const } })

// ---- the judge ----

test('a judge call that hangs is asked a second time at half the limit, and the second answer is used', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  w.model = n => (n === 1 ? 'hang' : '{"name":"no-rm-rf"}')
  const call = $.tool.call({ tool: 'Bash', command: './deploy.sh' })
  await clock.advance(4900)
  expect(w.asked).toBe(1)
  await clock.advance(200)
  const told = await call
  expect(w.asked).toBe(2)
  expect(w.cut).toBe(1)
  expect(JSON.stringify(told.context ?? [])).toContain('no-rm-rf')
  expect(of(w, 'judge').map(e => [e.verdict, e.tries])).toEqual([['named', 2]])
  expect(of(w, 'error')).toEqual([])
})

test('a judge that answers in time is asked once', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  await $.tool.call({ tool: 'Bash', command: './deploy.sh' })
  await clock.advance(20000)
  expect(w.asked).toBe(1)
  expect(of(w, 'judge').map(e => [e.verdict, 'tries' in e])).toEqual([['none', false]])
})

test('two calls that both hang end at the one limit, and one error says so', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  w.model = () => 'hang'
  const call = $.tool.call({ tool: 'Bash', command: './deploy.sh' })
  await clock.advance(5000)
  await clock.advance(5000)
  await call
  expect(w.asked).toBe(2)
  expect(of(w, 'judge').map(e => [e.verdict, e.reason, e.tries])).toEqual([['unanswered', 'no answer within 10 s, asked twice', 2]])
  expect(of(w, 'error').map(e => e.where)).toEqual(['recall.judge'])
})

test('a second call that fails at once does not end the wait for the first', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  w.model = n => (n === 1 ? 'hang' : 'api-error')
  let ended = false
  const call = $.tool.call({ tool: 'Bash', command: './deploy.sh' }).then(() => (ended = true))
  await clock.advance(5000)
  expect(w.asked).toBe(2)
  expect(ended).toBe(false)
  await clock.advance(5000)
  await call
  expect(of(w, 'judge').length).toBe(1)
})

test('a call the API refuses is not asked again: it did not hang', async ($, on) => {
  const w = world(on)
  timed(w, on)
  w.model = () => 'api-error'
  await $.tool.call({ tool: 'Bash', command: './deploy.sh' })
  expect(w.asked).toBe(1)
  expect(of(w, 'judge').map(e => [e.verdict, e.reason])).toEqual([['unanswered', 'api-error']])
})

test('a longer COMPOUND_JUDGE_TIMEOUT does not put the second call off: it is made after 5 s at most', async ($, on) => {
  const w = world(on, { COMPOUND_JUDGE_TIMEOUT: '20' })
  const clock = timed(w, on)
  w.model = n => (n === 1 ? 'hang' : NONE)
  const call = $.tool.call({ tool: 'Bash', command: './deploy.sh' })
  await clock.advance(5000)
  await call
  expect(w.asked).toBe(2)
})

// ---- the check ----

test('a check that has not answered after a second is tried again beside the first, and the call is still guarded', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  w.slowCheck = n => n === 1
  const call = $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  await clock.advance(BUDGET.checkAgain - 100)
  expect(w.checks).toBe(1)
  await clock.advance(200)
  expect((await call).deny).toContain('lesson=no-rm-rf')
  expect(w.checks).toBe(2)
  expect(of(w, 'error')).toEqual([])
})

test('a check that answers in time is made once', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(5000)
  expect(w.checks).toBe(1)
})

test('one check whose two tries are stopped leaves only its own call unguarded', { timeoutMs: 15000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  w.slowCheck = n => n <= 2
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBe(undefined)
  const next = await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  expect(w.checks).toBe(3)
  expect(next.deny).toContain('lesson=no-rm-rf')
  expect(of(w, 'error').map(e => e.where)).toEqual(['guard.check'])
  expect(String(of(w, 'error')[0]?.message)).toContain('ran unguarded')
})

test('two checks in a row stopped, both tries of each: check rests until the next prompt', { timeoutMs: 20000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  w.slowCheck = n => n <= 4
  for (const command of ['ls', 'pwd', 'rm -rf build', 'date']) expect((await $.tool.call({ tool: 'Bash', command })).deny).toBe(undefined)
  expect(w.checks).toBe(4)
  expect(of(w, 'error').map(e => String(e.message).includes('it rests for 30 s'))).toEqual([false, true])
  await $.prompt.submit(typed('carry on'))
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf dist' })).deny).toContain('lesson=no-rm-rf')
})

test('a check that rests is asked again after 30 seconds of the same turn, and the calls are guarded again', { timeoutMs: 20000 }, async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  w.slowCheck = n => n <= 4
  for (const command of ['ls', 'pwd']) await $.tool.call({ tool: 'Bash', command })
  await clock.advance(BUDGET.checkRest - 1000)
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })).deny).toBe(undefined)
  expect(w.checks).toBe(4)
  await clock.advance(1001)
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf dist' })).deny).toContain('lesson=no-rm-rf')
  expect(w.checks).toBe(5)
})

test('a check that answers clears the count: two timeouts apart do not switch the guard off', { timeoutMs: 20000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  w.slowCheck = n => n <= 2 || n === 4 || n === 5
  for (const command of ['ls', 'pwd', 'date']) await $.tool.call({ tool: 'Bash', command })
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })).deny).toContain('lesson=no-rm-rf')
  expect(w.checks).toBe(6)
})

// ---- the log ----

// Two refusals: each writes a `guard` event.
test('a log that is slow costs a hook two seconds once, and every event is written, in order', async ($, on) => {
  const w = world(on)
  const clock = timed(w, on)
  let release: () => void = () => undefined
  w.slowLog = n => (n === 1 ? new Promise<void>(resolve => (release = resolve)) : undefined)
  const first = $.tool.call({ tool: 'Bash', command: 'rm -rf one' })
  let isBack = false
  void first.then(() => (isBack = true))
  await clock.advance(BUDGET.call - 100)
  expect(isBack).toBe(false)
  await clock.advance(200)
  expect((await first).deny).toContain('lesson=no-rm-rf')
  // The log is behind: the next refusal does not wait for it, and its event waits its turn.
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf two' })).deny).toContain('lesson=no-rm-rf')
  expect(w.logged).toEqual([])
  release()
  await new Promise<void>(resolve => later(resolve, 50))
  expect(of(w, 'guard').map(e => e.text)).toEqual(['rm -rf one', 'rm -rf two'])
  expect(of(w, 'error')).toEqual([])
  // Caught up: the next event is waited for again.
  await $.tool.call({ tool: 'Bash', command: 'rm -rf three' })
  expect(of(w, 'guard').length).toBe(3)
})

test('an event gets longer to be written than a hook waits for it', async ($, on) => {
  const w = world(on)
  timed(w, on)
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  expect(w.logLimits.length).toBeGreaterThan(0)
  expect([...new Set(w.logLimits)]).toEqual([BUDGET.log])
  expect(BUDGET.log).toBeGreaterThan(BUDGET.call)
})

// ---- the claims ----

const claims = (w: World) => w.shells.filter(s => s.script.includes('mkdir'))

test('a claim stopped at its budget is tried again, and the refusal is made', { timeoutMs: 15000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  let slow = true
  w.slowShell = (_n, s) => s.key.startsWith('guard-') && slow && !(slow = false)
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })).deny).toContain('lesson=no-rm-rf')
  expect(claims(w).filter(s => s.key.startsWith('guard-')).length).toBe(2)
  expect(of(w, 'error')).toEqual([])
})

test('a claim found made after a try that was stopped is not known to be this one\'s: nothing is refused', { timeoutMs: 15000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  let slow = true
  w.slowShell = (_n, s) => s.key.startsWith('guard-') && slow && !(slow = false)
  w.claimExit = 1
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })).deny).toBe(undefined)
})

test('a sweep of old claims that hangs costs no claim, and the refusal is made', { timeoutMs: 15000 }, async ($, on) => {
  const w = world(on)
  timed(w, on)
  w.slowShell = (_n, s) => s.script.includes('find')
  const began = Date.now()
  expect((await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })).deny).toContain('lesson=no-rm-rf')
  expect(Date.now() - began).toBeLessThan(BUDGET.claim)
})

test('a claim runs from a directory that is always there: the session\'s own may have been removed', async ($, on) => {
  const w = world(on)
  timed(w, on)
  await $.tool.call({ tool: 'Bash', command: 'rm -rf build' })
  expect(claims(w).length).toBeGreaterThan(0)
  expect([...new Set(w.shells.map(s => s.cwd))]).toEqual(['/'])
})
