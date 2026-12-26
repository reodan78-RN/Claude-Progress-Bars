import { describe, expect, test } from 'claude-code/testing'

import {
  addSample,
  applyPlan,
  emptyJob,
  endTurn,
  estimateJob,
  estimateTask,
  formatDuration,
  historyKey,
  parsePercent,
  pauseClock,
  resumeClock,
  startTurn,
} from '../hooks/logic'
import type { Sample, Task } from '../types'

const MIN = 60_000
const items = (...status: string[]) => ({
  items: status.map((s, i) => ({ content: `Schritt ${i + 1}`, status: s })),
})
const task = (extra: Partial<Task> = {}): Task => ({
  id: 'b1', kind: 'shell', label: 'Build', key: 'k', startedAt: 0, ...extra,
})

describe('Auftrag', () => {
  test('Restzeit folgt dem bisherigen Tempo', () => {
    let job = startTurn(emptyJob, 't1', 0)
    job = applyPlan(job, items('in_progress', 'pending', 'pending', 'pending'), 0)
    expect(estimateJob(job, 1 * MIN).remainingMs).toBe(null)
    job = applyPlan(job, { advance: true }, 2 * MIN)
    const seen = estimateJob(job, 2 * MIN)
    expect(seen.done).toBe(1)
    expect(seen.total).toBe(4)
    expect(seen.remainingMs).toBe(6 * MIN)
    expect(seen.current).toBe('Schritt 2')
  })

  test('zusätzliche Schritte verlängern die Restzeit', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('in_progress', 'pending'), 0)
    job = applyPlan(job, { advance: true }, MIN)
    expect(estimateJob(job, MIN).remainingMs).toBe(MIN)
    job = applyPlan(job, items('completed', 'in_progress', 'pending', 'pending'), MIN)
    expect(estimateJob(job, MIN).remainingMs).toBe(3 * MIN)
  })

  test('ein ungewöhnlich langer Schritt hebt die Schätzung an', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('in_progress', 'pending', 'pending'), 0)
    job = applyPlan(job, { advance: true }, MIN)
    const early = estimateJob(job, 1.5 * MIN).remainingMs!
    const late = estimateJob(job, 9 * MIN).remainingMs!
    expect(early).toBe(1.5 * MIN)
    // Zwei Schritte haben 9 Min. gebraucht: 4,5 Min. für den letzten, plus Rest.
    expect(late).toBeGreaterThan(4.5 * MIN)
  })

  test('eine laufende Aufgabe hält den Auftrag mindestens so lange auf', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('in_progress', 'pending', 'pending'), 0)
    expect(estimateJob(job, MIN, 7 * MIN).remainingMs).toBe(null)
    job = applyPlan(job, { advance: true }, MIN)
    expect(estimateJob(job, MIN, 7 * MIN).remainingMs).toBe(8 * MIN)
  })

  test('done und start springen in der Liste', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('in_progress', 'pending', 'pending'), 0)
    job = applyPlan(job, { done: [1, 2], start: 3 }, MIN)
    expect(job.steps.map(s => s.status)).toEqual(['completed', 'completed', 'in_progress'])
  })

  test('ein neuer Auftrag nach unfertigem Plan beginnt bei null', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('in_progress', 'pending', 'pending'), 0)
    job = endTurn(job, 5 * MIN, false)
    expect(job.status).toBe('paused')
    job = startTurn(job, 't2', 60 * MIN)
    expect(job.steps.length).toBe(3)
    job = applyPlan(job, items('in_progress', 'pending'), 61 * MIN)
    expect(estimateJob(job, 62 * MIN).activeMs).toBe(2 * MIN)
  })

  test('normales Ende schließt den letzten Schritt ab', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('completed', 'in_progress'), 0)
    job = endTurn(job, MIN, false)
    expect(job.status).toBe('done')
    expect(estimateJob(job, 9 * MIN).activeMs).toBe(MIN)
    expect(estimateJob(job, 9 * MIN).done).toBe(2)
  })

  test('Abbruch hält die Uhr an und schließt nichts ab', () => {
    let job = applyPlan(startTurn(emptyJob, 't1', 0), items('completed', 'in_progress'), 0)
    job = endTurn(job, MIN, true)
    expect(job.status).toBe('aborted')
    expect(estimateJob(job, 9 * MIN).done).toBe(1)
  })

  test('Warten auf den Menschen zählt nicht mit', () => {
    let job = startTurn(emptyJob, 't1', 0)
    job = pauseClock(job, MIN)
    expect(job.status).toBe('waiting')
    job = resumeClock(job, 30 * MIN)
    expect(estimateJob(job, 31 * MIN).activeMs).toBe(2 * MIN)
  })
})

const runs = (...ms: number[]): Sample[] => ms.map(one => ({ ms: one }))
const cpuRun: Sample = { ms: 20 * MIN, cpuMs: 20 * MIN, tests: 2000 }

describe('Aufgaben schätzen', () => {
  test('eigene Prozente haben Vorrang vor dem Verlauf', () => {
    const seen = estimateTask(task({ percent: 25 }), [], MIN)
    expect(seen.percent).toBe(25)
    expect(seen.isEstimated).toBe(false)
    expect(seen.remainingMs).toBe(3 * MIN)
  })

  test('sonst zählt der mittlere frühere Wert', () => {
    const seen = estimateTask(task(), runs(2 * MIN, 4 * MIN, 30 * MIN), MIN)
    expect(seen.percent).toBe(25)
    expect(seen.isEstimated).toBe(true)
    expect(seen.remainingMs).toBe(3 * MIN)
    expect(seen.runs).toBe(3)
  })

  test('ohne Grundlage keine Schätzung', () => {
    const seen = estimateTask(task(), [], MIN)
    expect(seen.percent).toBe(null)
    expect(seen.remainingMs).toBe(null)
    expect(estimateTask(task({ kind: 'agent' }), runs(MIN), 1).percent).toBe(null)
  })

  test('überzogene Schätzung wird nie zu 100 %', () => {
    const seen = estimateTask(task(), runs(MIN), 5 * MIN)
    expect(seen.percent).toBe(95)
    expect(seen.isOverdue).toBe(true)
    expect(seen.remainingMs).toBe(null)
  })

  test('auf einem belasteten Rechner dauert der Rest entsprechend länger', () => {
    // 5 von 20 CPU-Minuten sind verbraucht, es gibt nur einen halben Kern.
    const slow = estimateTask(task({ cpuMs: 5 * MIN, cpuRate: 0.5 }), [cpuRun], 10 * MIN)
    expect(slow.percent).toBe(25)
    expect(slow.remainingMs).toBe(30 * MIN)
    expect(slow.isSlowed).toBe(true)
    const free = estimateTask(task({ cpuMs: 5 * MIN, cpuRate: 1 }), [cpuRun], 5 * MIN)
    expect(free.remainingMs).toBe(15 * MIN)
    expect(free.isSlowed).toBe(false)
  })

  test('Aufgaben, die meist warten, werden nach Uhrzeit geschätzt', () => {
    const waits: Sample = { ms: 10 * MIN, cpuMs: 6000 }
    const seen = estimateTask(task({ cpuMs: 1000, cpuRate: 0.01 }), [waits], 4 * MIN)
    expect(seen.remainingMs).toBe(6 * MIN)
  })

  test('mit Vergleichslauf zeigt der Balken den Anteil an der Laufzeit', () => {
    const tests = { done: 1500, total: 2000, current: 'test_b.gd', open: ['test_c.gd'] }
    const seen = estimateTask(task({ tests, cpuMs: 10 * MIN, cpuRate: 1 }), [cpuRun], 10 * MIN)
    expect(seen.percent).toBe(50)
    expect(seen.isEstimated).toBe(true)
    expect(seen.remainingMs).toBe(10 * MIN)
    // Knapp über der üblichen Dauer springt der Balken nicht zurück.
    const few = { done: 2, total: 7, open: [] }
    const close = estimateTask(task({ tests: few, cpuMs: 21 * MIN, cpuRate: 1 }), [{ ...cpuRun, tests: 7 }], 21 * MIN)
    expect(close.percent).toBe(95)
    expect(close.isOverdue).toBe(true)
    expect(estimateTask(task({ tests, cpuMs: 21 * MIN, cpuRate: 1 }), [cpuRun], 21 * MIN).percent).toBe(95)
    // Dauert er deutlich länger, wird der Zähler zum Maßstab.
    const late = estimateTask(task({ tests, cpuMs: 30 * MIN, cpuRate: 1 }), [cpuRun], 30 * MIN)
    expect(late.percent).toBe(75)
    expect(late.remainingMs).toBe(10 * MIN)
    expect(late.isOverdue).toBe(false)
  })

  test('mehr Tests als früher verlängern die Schätzung', () => {
    const tests = { done: 100, total: 4000, open: [] }
    const seen = estimateTask(task({ tests, cpuMs: MIN, cpuRate: 1 }), [cpuRun], MIN)
    expect(seen.remainingMs).toBe(39 * MIN)
  })

  test('der erste Lauf mit Zähler wird aus dem Tempo geschätzt', () => {
    const tests = { done: 500, total: 2000, open: [] }
    const seen = estimateTask(task({ tests }), [], 5 * MIN)
    expect(seen.remainingMs).toBe(15 * MIN)
    expect(seen.isRough).toBe(true)
    // Ein einzelner fertiger Test sagt noch nichts über das Tempo.
    expect(estimateTask(task({ tests: { done: 1, total: 7, open: [] } }), [], MIN).remainingMs).toBe(null)
  })
})

describe('Prozent-Erkennung', () => {
  test('liest Fortschritt aus der letzten Zeile', () => {
    expect(parsePercent('a 10%\rb 42%')).toBe(42)
    expect(parsePercent('\u001b[32m[ 50%] Building\u001b[0m\n')).toBe(50)
    expect(parsePercent('[30/120] Compiling foo')).toBe(25)
    expect(parsePercent('99,5 % geladen')).toBe(99.5)
  })

  test('ignoriert alte und unmögliche Werte', () => {
    expect(parsePercent('10%\nfertig geladen\nstarte Server')).toBe(null)
    expect(parsePercent('Wachstum 250%')).toBe(null)
    expect(parsePercent('[12/0]')).toBe(null)
    expect(parsePercent('')).toBe(null)
  })
})

describe('Verlauf und Text', () => {
  test('gleiche Befehle mit anderen Zahlen teilen sich den Verlauf', () => {
    expect(historyKey('shell', 'build --id 12')).toBe(historyKey('shell', 'build  --id 345'))
    expect(historyKey('shell', 'build')).not.toBe(historyKey('shell', 'test'))
    expect(historyKey('shell', 'TOKEN=geheim run').includes('geheim')).toBe(false)
  })

  test('der Verlauf bleibt begrenzt', () => {
    let h = {}
    for (let i = 0; i < 15; i++) h = addSample(h, 'k', { ms: i }, i)
    expect((h as any).k.d.length).toBe(10)
    for (let i = 0; i < 300; i++) h = addSample(h, `x${i}`, { ms: 1 }, 100 + i)
    expect(Object.keys(h).length).toBe(200)
    expect((h as any).k).toBe(undefined)
  })

  test('Dauern sind kurz und deutsch', () => {
    expect(formatDuration(42_000)).toBe('42 Sek.')
    expect(formatDuration(4 * MIN)).toBe('4 Min.')
    expect(formatDuration(65 * MIN)).toBe('1 Std. 5 Min.')
    expect(formatDuration(59.8 * MIN)).toBe('1 Std.')
  })
})
