import { expect, mock, test } from 'claude-code/testing'

import { historyKey } from '../hooks/logic'

const MIN = 60_000
const PANE = {
  plugin: 'fortschritt',
  component: 'Pane',
  requestId: 'fortschritt',
  props: {
    title: 'Fortschritt',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const PLAN = 'mcp__ccd_turn__update_plan'

type World = { ps?: string; files?: Record<string, string>; runsMs?: number; result?: unknown; agents?: unknown[]; output?: string; store?: Record<string, unknown> }

const setUp = async ($: any, on: any, world: World) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on, world.store ?? {})
  on('command.register', () => ({ value: { command: 'fortschritt' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', (_: any, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.state', (_: any, e: any) => ({ status: e.status }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const answer = async () => {
    if (world.runsMs) await clock.sleep(world.runsMs)

    return { result: world.result ?? {} }
  }
  on('tool.call', answer)
  on('tool.run', answer)
  on('agent.list', () => ({ value: world.agents ?? [] }))
  const file = (path: string) => world.files?.[path] ?? world.output ?? ''
  on('fs.stat', (_: any, e: any) => ({ value: { kind: 'file', size: file(e.path).length, mtimeMs: 0, isLink: false } }))
  on('fs.read', (_: any, e: any) => ({ value: file(e.path) }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PID: '10' } }))
  on('session.cwd', () => ({ value: '/p' }))
  on('session.root', () => ({ value: '/p' }))
  on('process.run', (_: any, e: any) => ({
    value: { exitCode: 0, stdout: e.argv[0] === 'getconf' ? '8\n' : (world.ps ?? ''), stderr: '' },
  }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  return clock
}

const has = async ($: any, surface: string, text: RegExp) => {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = await ui.find({ type: 'Text', text })
  await ui.unmount()

  return found !== undefined
}
/** Was der Balken `label` als Wert zeigt; außer mobil zeichnet ihn die App aus Text. */
const bar = async ($: any, surface: string, label: string) => {
  const ui = await $.ui.mount({ ...PANE, surface })
  const drawn = JSON.stringify(await ui.drawn())
  await ui.unmount()
  const after = drawn.slice(drawn.indexOf(label))

  return drawn.includes(label) ? /~?\d+ %/.exec(after)?.[0] : undefined
}

test('ohne Auftrag ist das Panel ruhig', async ($, on) => {
  await setUp($, on, {})
  for (const surface of SURFACES) {
    expect(await has($, surface, /Kein laufender Auftrag/)).toBe(true)
    expect(await has($, surface, /Keine laufenden Aufgaben/)).toBe(true)
  }
})

test('der Auftrag zeigt Balken, Schritt und Restzeit', async ($, on) => {
  const clock = await setUp($, on, {})
  await $.turn.start({ text: 'los', turnId: 't1' })
  await $.tool.call({
    tool: PLAN,
    items: [
      { content: 'Lesen', status: 'in_progress' },
      { content: 'Bauen', status: 'pending' },
      { content: 'Testen', status: 'pending' },
    ],
  } as any)
  expect(await has($, 'desktop', /noch keine Schätzung/)).toBe(true)
  await clock.advance(2 * MIN)
  await $.tool.call({ tool: PLAN, advance: true } as any)
  for (const surface of SURFACES) {
    expect(await bar($, surface, '1 von 3 Schritten')).toBe('33 %')
    expect(await has($, surface, /Läuft seit 2 Min\. · noch ca\. 4 Min\./)).toBe(true)
    expect(await has($, surface, /^✓ Lesen$/)).toBe(true)
    expect(await has($, surface, /^▸ Bauen$/)).toBe(true)
    expect(await has($, surface, /^○ Testen$/)).toBe(true)
  }
})

test('ein Befehl zeigt eigene Prozente und verschwindet am Ende', async ($, on) => {
  const world: World = {
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b7', backgroundOutputPath: '/tmp/b7.output' },
    output: 'Lade 25%',
  }
  const clock = await setUp($, on, world)
  await $.tool.call({ tool: 'Bash', command: 'make all', description: 'Build', run_in_background: true })
  await clock.advance(MIN)
  expect(await bar($, 'desktop', 'Build')).toBe('25 %')
  expect(await has($, 'desktop', /Laufende Aufgaben \(1\)/)).toBe(true)
  await $.prompt.submit({
    text: '<task-notification>\n<task-id>b7</task-id>\n<status>completed</status>\n</task-notification>',
    wait: false,
    origin: { kind: 'task-notification' },
  } as any)
  expect(await has($, 'desktop', /Laufende Aufgaben \(0\)/)).toBe(true)

  // Der zweite Lauf desselben Befehls kennt nun die übliche Dauer.
  world.output = ''
  await $.tool.call({ tool: 'Bash', command: 'make all', description: 'Build', run_in_background: true })
  await clock.advance(MIN / 2)
  expect(await bar($, 'desktop', 'Build')).toBe('~50 %')
})

test('Agenten und Befehle stehen nebeneinander', async ($, on) => {
  const key = historyKey('agent', 'Explore')
  const clock = await setUp($, on, {
    store: { 'history-2': { [key]: { d: [{ ms: 2 * MIN }, { ms: 2 * MIN }, { ms: 2 * MIN }], t: 1 } } },
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' },
    agents: [
      { id: 'a1', description: 'Recherche', type: 'Explore', status: 'running', kind: 'local_agent', startTime: 1_000_000 },
      { id: 'a2', description: 'Fertig', type: 'Explore', status: 'completed', kind: 'local_agent', startTime: 1 },
    ],
  })
  await $.tool.call({ tool: 'Bash', command: 'sleep 9', description: 'Warten', run_in_background: true })
  await clock.advance(MIN)
  expect(await has($, 'desktop', /Laufende Aufgaben \(2\)/)).toBe(true)
  expect(await bar($, 'desktop', 'Recherche')).toBe('~50 %')
  expect(await has($, 'desktop', /^Warten$/)).toBe(true)
  expect(await has($, 'desktop', /Fertig/)).toBe(false)
})

test('Zahlen eines Unteragenten ändern den Auftrag nicht', async ($, on) => {
  await setUp($, on, {})
  await $.turn.start({ text: 'los', turnId: 't1' })
  await $.turn.start({ text: 'x', turnId: 'a-1', agentId: 'a1' })
  await $.turn.complete({
    reason: 'answer', answer: 'ok', durationMs: 5, isAborted: false, turnId: 'a-1', agentId: 'a1',
  } as any)
  expect(await has($, 'desktop', /Läuft seit/)).toBe(true)
})

test('ein offener Plan wartet auf Hintergrundaufgaben, sonst pausiert er', async ($, on) => {
  const world: World = {}
  await setUp($, on, world)
  await $.turn.start({ text: 'los', turnId: 't1' })
  await $.tool.call({
    tool: PLAN,
    items: [
      { content: 'Bauen', status: 'completed' },
      { content: 'Prüfen', status: 'pending' },
    ],
  } as any)
  world.result = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' }
  await $.tool.call({ tool: 'Bash', command: 'make', description: 'Build', run_in_background: true })
  await $.turn.complete({
    reason: 'answer', answer: 'ok', durationMs: 5, isAborted: false, turnId: 't1',
  } as any)
  expect(await has($, 'desktop', /Wartet auf Hintergrundaufgaben/)).toBe(true)
  world.result = { message: '', task_id: 'b1', task_type: 'local_bash' }
  await $.tool.call({ tool: 'TaskStop', task_id: 'b1' })
  expect(await has($, 'desktop', /Pausiert nach/)).toBe(true)
})

test('ein langer Befehl im Vordergrund erscheint als Aufgabe', async ($, on) => {
  const clock = await setUp($, on, { runsMs: 2 * MIN })
  const call = { tool: 'Bash', tool_use_id: 'u1', command: 'tests', description: 'Ganze Testreihe' }
  const first = $.tool.run(call as any)
  await clock.advance(2000)
  expect(await has($, 'desktop', /Ganze Testreihe/)).toBe(false)
  await clock.advance(MIN)
  for (const surface of SURFACES) {
    expect(await has($, surface, /Laufende Aufgaben \(1\)/)).toBe(true)
    expect(await has($, surface, /Ganze Testreihe/)).toBe(true)
    expect(await has($, surface, /Vordergrund · läuft seit 1 Min\./)).toBe(true)
  }
  await clock.advance(MIN)
  await first
  expect(await has($, 'desktop', /Keine laufenden Aufgaben/)).toBe(true)

  // Der nächste Lauf kennt die übliche Dauer.
  void $.tool.run({ ...call, tool_use_id: 'u2' } as any)
  await clock.advance(MIN)
  expect(await bar($, 'desktop', 'Ganze Testreihe')).toBe('~50 %')
})

test('Befehle eines Unteragenten erscheinen nicht doppelt', async ($, on) => {
  const clock = await setUp($, on, { runsMs: 10 * MIN })
  void $.tool.run({ tool: 'Bash', tool_use_id: 'u1', command: 'x', description: 'Innen', agentId: 'a1' } as any)
  await clock.advance(MIN)
  expect(await has($, 'desktop', /Innen/)).toBe(false)
})

test('ein Abbruch räumt Befehle im Vordergrund weg', async ($, on) => {
  const clock = await setUp($, on, { runsMs: 10 * MIN })
  await $.turn.start({ text: 'los', turnId: 't1' })
  void $.tool.run({ tool: 'Bash', tool_use_id: 'u1', command: 'x', description: 'Lang' } as any)
  await clock.advance(MIN)
  expect(await has($, 'desktop', /Lang/)).toBe(true)
  await $.turn.complete({ reason: 'aborted', answer: '', durationMs: 5, isAborted: true, turnId: 't1' } as any)
  expect(await has($, 'desktop', /Keine laufenden Aufgaben/)).toBe(true)
})

const ps = (cpu: string) => `
  5 1 00:09:00 zsh -c eval 'claude -p; tools/check.sh > /tmp/a.log 2>&1'
  10 5 00:00:00 claude
  20 10 00:00:00 zsh -c eval 'tools/check.sh > /tmp/a.log 2>&1'
  21 20 ${cpu} godot --progress-file=/p/r/1.json
`

test('eine Testreihe zeigt Zähler, offene Tests, CPU und lastabhängige Restzeit', async ($, on) => {
  const key = historyKey('shell', '/p check.sh')
  const open = ['c', 'd', 'e', 'f', 'g', 'h', 'i'].map(one => `test_${one}.gd`)
  const world: World = {
    store: { 'history-2': { [key]: { d: [{ ms: 20 * MIN, cpuMs: 20 * MIN, tests: 2000 }], t: 1 } } },
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: '/tmp/leer' },
    files: { '/p/r/1.json': JSON.stringify({ done: 500, total: 2000, current: 'test_b.gd', open }) },
    ps: ps('00:05:00'),
  }
  const clock = await setUp($, on, world)
  await $.tool.call({
    tool: 'Bash', tool_use_id: 'u1', command: 'tools/check.sh > /tmp/a.log 2>&1', description: 'Prüfungen', run_in_background: true,
  } as any)
  // Der Rechner ist belegt: In 30 Sekunden kommen nur 15 CPU-Sekunden dazu.
  for (let i = 1; i <= 15; i++) {
    world.ps = ps(`00:05:${String(Math.floor(i * 1.5)).padStart(2, '0')}`)
    await clock.advance(3000)
  }
  for (const surface of SURFACES) {
    expect(await bar($, surface, 'Prüfungen')).toBe('~27 %')
    expect(await has($, surface, /^500 von 2000 fertig · 1500 offen$/)).toBe(true)
    expect(await has($, surface, /^Jetzt: test_b\.gd$/)).toBe(true)
    expect(await has($, surface, /^Offen: test_c\.gd, .*test_g\.gd und 2 weitere$/)).toBe(true)
    expect(await has($, surface, /CPU: 0,5 von 8 Kernen .*gebremst, sonst 1,0/)).toBe(true)
    expect(await has($, surface, /noch ca\. (29|30) Min\./)).toBe(true)
    expect(await has($, surface, /Vergleich mit 1 früheren Lauf/)).toBe(true)
  }
})

test('anders verpackt gilt es als dieselbe Testreihe', async ($, on) => {
  const world: World = { runsMs: MIN }
  const clock = await setUp($, on, world)
  const first = $.tool.run({ tool: 'Bash', tool_use_id: 'u1', command: 'tools/check.sh > /tmp/1.log; tail /tmp/1.log', description: 'Eins' } as any)
  await clock.advance(MIN)
  await first
  void $.tool.run({ tool: 'Bash', tool_use_id: 'u2', command: 'cd /p && time bash tools/check.sh 2>&1 | tail -5', description: 'Zwei' } as any)
  await clock.advance(MIN / 2)
  expect(await bar($, 'desktop', 'Zwei')).toBe('~50 %')
})
