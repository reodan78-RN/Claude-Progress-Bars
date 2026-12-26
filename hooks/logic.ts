import type { History, Job, Sample, Step, StepStatus, Task, TaskKind } from '../types'

const MAX_SAMPLES = 10
const MAX_KEYS = 200

export const emptyJob: Job = {
  status: 'idle',
  turnId: null,
  planTurnId: null,
  since: null,
  bankedMs: 0,
  turnBaseMs: 0,
  steps: [],
  baseDone: 0,
  lastDoneMs: 0,
}

const activeMs = (job: Job, now: number): number =>
  job.bankedMs + (job.since === null ? 0 : Math.max(0, now - job.since))

const countDone = (steps: readonly Step[]): number =>
  steps.filter(step => step.status === 'completed').length

const stop = (job: Job, now: number): Job => ({
  ...job,
  bankedMs: activeMs(job, now),
  since: null,
})

/** Ein unfertiger Plan läuft im nächsten Turn weiter, ein fertiger nicht. */
export const startTurn = (job: Job, turnId: string, now: number): Job => {
  const isOpen = job.steps.some(step => step.status !== 'completed')
  const base = isOpen ? stop(job, now) : emptyJob

  return { ...base, status: 'running', turnId, since: now, turnBaseMs: base.bankedMs }
}

export const endTurn = (job: Job, now: number, isAborted: boolean): Job => {
  const ended = stop(job, now)
  if (isAborted) return { ...ended, status: 'aborted' }
  if (job.steps.some(step => step.status === 'pending')) {
    return { ...ended, status: 'paused' }
  }

  return {
    ...ended,
    status: 'done',
    steps: job.steps.map(step => ({ ...step, status: 'completed' })),
  }
}

export const pauseClock = (job: Job, now: number): Job =>
  job.status === 'running' ? { ...stop(job, now), status: 'waiting' } : job

export const resumeClock = (job: Job, now: number): Job =>
  job.status === 'waiting' ? { ...job, status: 'running', since: now } : job

const withSteps = (job: Job, steps: Step[], now: number): Job => {
  const done = countDone(steps)

  return {
    ...job,
    steps,
    baseDone: Math.min(job.baseDone, done),
    lastDoneMs: done > countDone(job.steps) ? activeMs(job, now) : job.lastDoneMs,
  }
}

/** Setzt die ganze Liste. Die erste Liste eines Turns ist ein neuer Auftrag. */
export const setSteps = (job: Job, steps: Step[], now: number): Job =>
  job.planTurnId !== null && job.planTurnId === job.turnId
    ? withSteps(job, steps, now)
    : {
        ...job,
        steps,
        planTurnId: job.turnId,
        bankedMs: Math.max(0, job.bankedMs - job.turnBaseMs),
        turnBaseMs: 0,
        baseDone: countDone(steps),
        lastDoneMs: 0,
      }

const toStatus = (value: unknown): StepStatus =>
  value === 'completed' || value === 'in_progress' ? value : 'pending'

const toSteps = (list: readonly unknown[]): Step[] =>
  list.map((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>

    return {
      id: String(index + 1),
      text: String(item.content ?? ''),
      status: toStatus(item.status),
    }
  })

/** Eingabe von `update_plan` (Desktop) oder `TodoWrite`. */
export const applyPlan = (
  job: Job,
  input: Readonly<Record<string, unknown>>,
  now: number,
): Job => {
  const list = input.items ?? input.todos
  if (Array.isArray(list)) return setSteps(job, toSteps(list), now)

  if (input.advance === true) {
    const next = job.steps.findIndex(step => step.status === 'pending')

    return withSteps(
      job,
      job.steps.map((step, index) => ({
        ...step,
        status:
          index === next
            ? 'in_progress'
            : step.status === 'in_progress'
              ? 'completed'
              : step.status,
      })),
      now,
    )
  }

  const done = Array.isArray(input.done) ? input.done.map(Number) : []
  const start = typeof input.start === 'number' ? input.start : null
  if (done.length === 0 && start === null) return job

  return withSteps(
    job,
    job.steps.map((step, index) => {
      if (index + 1 === start) return { ...step, status: 'in_progress' }
      if (done.includes(index + 1)) return { ...step, status: 'completed' }
      if (start !== null && step.status === 'in_progress') {
        return { ...step, status: 'pending' }
      }

      return step
    }),
    now,
  )
}

/** Claude Codes eigene Aufgabenliste: ein Eintrag kommt dazu. */
export const addStep = (job: Job, id: string, text: string, now: number): Job => {
  const step: Step = { id, text, status: 'pending' }
  const isSamePlan = job.planTurnId !== null
  const kept = job.steps.filter(one => one.id !== id)

  return isSamePlan
    ? withSteps(job, [...kept, step], now)
    : setSteps(job, [step], now)
}

export const changeStep = (
  job: Job,
  id: string,
  change: { status?: string; subject?: string },
  now: number,
): Job =>
  withSteps(
    job,
    change.status === 'deleted'
      ? job.steps.filter(step => step.id !== id)
      : job.steps.map(step =>
          step.id === id
            ? {
                ...step,
                text: change.subject ?? step.text,
                status: change.status ? toStatus(change.status) : step.status,
              }
            : step,
        ),
    now,
  )

export type JobEstimate = {
  done: number
  total: number
  current: string | null
  activeMs: number
  remainingMs: number | null
}

/** `blockingMs`: Restzeit laufender Aufgaben, auf die der Auftrag wartet. */
export const estimateJob = (job: Job, now: number, blockingMs = 0): JobEstimate => {
  const active = activeMs(job, now)
  const done = countDone(job.steps)
  const pending = job.steps.filter(step => step.status === 'pending').length
  const running = job.steps.find(step => step.status === 'in_progress')
  const measured = done - job.baseDone
  let remainingMs: number | null = null
  if (measured > 0 && done < job.steps.length) {
    const usual = job.lastDoneMs / measured
    const current = active - job.lastDoneMs
    // Dauert ein Schritt länger als üblich, zählt er schon zum Tempo.
    const average = current > usual ? active / (measured + 1) : usual
    const rest = Math.max(running ? Math.max(average - current, average / 4) : 0, blockingMs)
    remainingMs = rest + pending * average
  }

  return {
    done,
    total: job.steps.length,
    current: running?.text ?? null,
    activeMs: active,
    remainingMs,
  }
}

export type TaskEstimate = {
  percent: number | null
  isEstimated: boolean
  isOverdue: boolean
  /** Ohne Vergleichslauf, nur aus dem bisherigen Tempo der Tests. */
  isRough: boolean
  /** Der Lauf bekommt deutlich weniger CPU als sonst. */
  isSlowed: boolean
  elapsedMs: number
  remainingMs: number | null
  /** Frühere Läufe, auf denen die Schätzung beruht. */
  runs: number
  usualCores: number | null
}

/** So viele frühere Läufe braucht eine Schätzung; Agenten streuen stärker. */
const runsNeeded: Record<TaskKind, number> = {
  shell: 1,
  workflow: 1,
  agent: 3,
  monitor: Infinity,
}

const median = (values: readonly number[]): number | null =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? null

/** Ab diesem Anteil eines Kerns rechnet ein Lauf, statt zu warten. */
const CPU_BOUND = 0.5
/** So viele fertige Tests braucht eine Schätzung aus dem Tempo. */
const PACE_TESTS = 5
/** Erst so weit über der üblichen Dauer gilt der Vergleich als überholt. */
const OVERRUN = 1.1

export const estimateTask = (
  task: Task,
  samples: readonly Sample[],
  now: number,
): TaskEstimate => {
  const elapsedMs = Math.max(0, now - task.startedAt)
  const known = samples.length >= runsNeeded[task.kind] ? samples : []
  const total = task.tests?.total
  /** Hat die Testreihe heute mehr Tests, dauert sie entsprechend länger. */
  const grown = (one: Sample): number => (total && one.tests ? total / one.tests : 1)
  const usualMs = median(known.map(one => one.ms * grown(one)))
  const measured = known.filter(one => one.cpuMs !== undefined && one.ms > 0)
  const usualCpuMs = median(measured.map(one => (one.cpuMs ?? 0) * grown(one)))
  const usualCores = median(measured.map(one => (one.cpuMs ?? 0) / one.ms))

  const isCpuBound = usualCores !== null && usualCores >= CPU_BOUND
  const rate = task.cpuRate ?? null
  const hasRate = isCpuBound && rate !== null && rate > 0.05
  const own = task.tests ? (task.tests.done / task.tests.total) * 100 : task.percent

  // CPU-Zeit ist je Lauf fast gleich, die Uhrzeit hängt vom übrigen Betrieb ab.
  const share =
    isCpuBound && usualCpuMs && task.cpuMs !== undefined
      ? task.cpuMs / usualCpuMs
      : usualMs
        ? elapsedMs / usualMs
        : null
  const fromHistory =
    share === null || share >= 1
      ? null
      : hasRate && usualCpuMs && task.cpuMs !== undefined
        ? (usualCpuMs - task.cpuMs) / rate
        : (1 - share) * (usualMs ?? 0)
  const fromPace =
    own !== undefined &&
    (share === null || share >= OVERRUN || !task.tests) &&
    own >= 3 &&
    elapsedMs >= 2000 &&
    (!task.tests || task.tests.done >= PACE_TESTS)
      ? (elapsedMs * (100 - own)) / own
      : null
  const isOverdue = share !== null && share >= 1 && fromPace === null
  // Tests dauern sehr verschieden lang: Der Anteil an der Laufzeit sagt mehr.
  const usesShare = share !== null && (own === undefined || (task.tests !== undefined && fromPace === null))

  return {
    percent: usesShare ? Math.min(95, Math.round(share * 100)) : (own ?? null),
    isEstimated: usesShare,
    isOverdue,
    isRough: task.tests !== undefined && fromHistory === null && fromPace !== null,
    isSlowed: isCpuBound && rate !== null && rate < usualCores * 0.6,
    elapsedMs,
    remainingMs: fromHistory ?? fromPace,
    runs: known.length,
    usualCores,
  }
}

/** Fortschritt aus der letzten Zeile einer Ausgabe: `42%` oder `[3/12]`. */
export const parsePercent = (tail: string): number | null => {
  const line = tail
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/[\r\n]+/)
    .filter(text => text.trim() !== '')
    .at(-1)
  if (line === undefined) return null

  const percent = [...line.matchAll(/(?<![\d.,])(\d{1,3}(?:[.,]\d+)?)\s?%/g)].at(-1)
  if (percent?.[1]) {
    const value = Number(percent[1].replace(',', '.'))
    if (value <= 100) return value
  }

  const steps = /\[\s*(\d+)\/(\d+)\s*\]/.exec(line)
  if (steps) {
    const [part, whole] = [Number(steps[1]), Number(steps[2])]
    if (whole > 0 && part <= whole) return (part / whole) * 100
  }

  return null
}

/** Prüfsumme statt Befehlstext: Befehle können Geheimnisse enthalten. */
export const historyKey = (kind: TaskKind, text: string): string => {
  const plain = text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim()
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < plain.length; i++) {
    const code = plain.charCodeAt(i)
    a = Math.imul(a ^ code, 0x01000193)
    b = Math.imul(b ^ code, 0x85ebca6b)
  }

  return `${kind}:${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`
}

export const addSample = (
  history: History,
  key: string,
  sample: Sample,
  now: number,
): History => {
  const d = [...(history[key]?.d ?? []), sample].slice(-MAX_SAMPLES)
  const entries = Object.entries({ ...history, [key]: { d, t: now } })

  return Object.fromEntries(
    entries.sort((x, y) => y[1].t - x[1].t).slice(0, MAX_KEYS),
  )
}

export const formatDuration = (ms: number): string => {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} Sek.`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} Min.`
  const rest = minutes % 60

  return `${Math.floor(minutes / 60)} Std.${rest ? ` ${rest} Min.` : ''}`
}

export const formatRemaining = (ms: number): string =>
  ms < 60_000 ? 'noch unter 1 Min.' : `noch ca. ${formatDuration(ms)}`
