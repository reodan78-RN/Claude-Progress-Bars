import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { History, Job, Task, TaskKind } from '../types'
import {
  addSample,
  addStep,
  applyPlan,
  changeStep,
  emptyJob,
  endTurn,
  estimateJob,
  estimateTask,
  formatDuration,
  formatRemaining,
  historyKey,
  parsePercent,
  pauseClock,
  resumeClock,
  startTurn,
} from './logic'

const PANE = 'fortschritt'
const TITLE = 'Fortschritt'
const TICK_MS = 1000
/** Agenten und Ausgabedateien werden nur jeden dritten Takt gelesen. */
const SLOW_TICKS = 3
const TAIL_BYTES = 4096
/** Kürzere Befehle im Vordergrund würden nur aufblitzen. */
const FOREGROUND_MIN_MS = 5000
const STEP_MARK = { completed: '✓', in_progress: '▸', pending: '○' } as const

const jobAtom = atom({ plugin: 'fortschritt', key: 'job' } as const, emptyJob, { shape: 'job-1' })
const tasksAtom = atom({ plugin: 'fortschritt', key: 'tasks' } as const, [], { shape: 'tasks-1' })
const agentsAtom = atom({ plugin: 'fortschritt', key: 'agents' } as const, [], { shape: 'tasks-1' })
const historyAtom = atom({ plugin: 'fortschritt', key: 'history' } as const, {}, { shape: 'history-1' })
const nowAtom = atom({ plugin: 'fortschritt', key: 'now' } as const, 0)

const HISTORY_KEY = 'history-1'

const TRACKED_TOOLS = [
  'Bash',
  'Monitor',
  'Workflow',
  'TaskStop',
  'TodoWrite',
  'TaskCreate',
  'TaskUpdate',
  'mcp__ccd_turn__update_plan',
] as const

const changeJob = async (
  $: EngineInterface,
  change: (job: Job, now: number) => Job,
): Promise<void> => {
  const now = await $.clock.now()
  await update($, jobAtom, job => change(job, now))
  await update($, nowAtom, () => now)
}

/** Schreibt eine Dauer in den Verlauf, den alle Sitzungen teilen. */
const remember = async (
  $: EngineInterface,
  key: string,
  durationMs: number,
): Promise<void> => {
  const now = await $.clock.now()
  for (let attempt = 0; attempt < 3; attempt++) {
    const held = await $.store.get(HISTORY_KEY, { isVersioned: true })
    const next = addSample((held.value ?? {}) as History, key, durationMs, now)
    const { isSet } = await $.store.set(HISTORY_KEY, next, { ifVersion: held.version })
    if (isSet) {
      await update($, historyAtom, () => next)

      return
    }
  }
}

const finishTask = async (
  $: EngineInterface,
  id: string,
  isCompleted: boolean,
): Promise<void> => {
  const task = (await read($, tasksAtom)).find(one => one.id === id)
  if (!task) return
  await update($, tasksAtom, list => list.filter(one => one.id !== id))
  if (isCompleted && task.kind !== 'monitor') {
    await remember($, task.key, (await $.clock.now()) - task.startedAt)
  }
}

const trackTask = async ($: EngineInterface, task: Task): Promise<void> => {
  await update($, tasksAtom, list => [...list.filter(one => one.id !== task.id), task])
  await update($, nowAtom, now => Math.max(now, task.startedAt))
}

const dropForeground = async ($: EngineInterface, id?: string): Promise<void> => {
  await update($, tasksAtom, list =>
    list.filter(one => !one.isForeground || (id !== undefined && one.id !== id)),
  )
}

const readAgents = async ($: EngineInterface): Promise<Task[]> =>
  (await $.agent.list())
    .filter(agent => ['pending', 'running', 'waiting'].includes(agent.status))
    .map(agent => ({
      id: agent.id,
      kind: 'agent' as const,
      label: agent.description || agent.type,
      key: historyKey('agent', agent.type),
      startedAt: agent.startTime,
    }))

const readPercent = async ($: EngineInterface, path: string): Promise<number | null> => {
  try {
    const { size } = await $.fs.stat(path)
    const offset = Math.max(0, size - TAIL_BYTES)

    return parsePercent(await $.fs.read(path, { offset, length: TAIL_BYTES }))
  } catch {
    return null
  }
}

const refreshTasks = async ($: EngineInterface): Promise<void> => {
  const agents = await readAgents($)
  const known = await read($, agentsAtom)
  if (JSON.stringify(agents) !== JSON.stringify(known)) {
    await update($, agentsAtom, () => agents)
  }

  for (const task of await read($, tasksAtom)) {
    if (!task.outputPath) continue
    const percent = await readPercent($, task.outputPath)
    if (percent === null || percent === task.percent) continue
    await update($, tasksAtom, list =>
      list.map(one => (one.id === task.id ? { ...one, percent } : one)),
    )
  }
}

/** Womit ein Werkzeugergebnis sagt, dass es im Hintergrund weiterläuft. */
const backgroundTask = (
  tool: string,
  input: Readonly<Record<string, unknown>>,
  result: unknown,
  startedAt: number,
): Task | null => {
  if (typeof result !== 'object' || result === null) return null
  const record = result as Record<string, unknown>
  const make = (id: unknown, kind: TaskKind, text: string, label: unknown): Task | null =>
    typeof id === 'string' && id !== ''
      ? {
          id,
          kind,
          label: String(label || text).slice(0, 80),
          key: historyKey(kind, text),
          startedAt,
        }
      : null

  if (tool === 'Bash') {
    const command = String(input.command ?? '')
    const task = make(record.backgroundTaskId, 'shell', command, input.description)
    const path = record.backgroundOutputPath

    return task && typeof path === 'string' ? { ...task, outputPath: path } : task
  }
  if (tool === 'Monitor') {
    return make(record.taskId, 'monitor', 'monitor', input.description || 'Überwachung')
  }
  if (tool === 'Workflow') {
    const name = String(record.workflowName ?? 'Workflow')

    return make(record.taskId, 'workflow', name, name)
  }

  return null
}

let timer: Timer | undefined
let ticks = 0
let isTicking = false

const tick = async ($: EngineInterface): Promise<void> => {
  if (isTicking) return
  isTicking = true
  try {
    if (ticks++ % SLOW_TICKS === 0) await refreshTasks($)
    const isLive =
      (await read($, jobAtom)).since !== null ||
      (await read($, tasksAtom)).length > 0 ||
      (await read($, agentsAtom)).length > 0
    if (isLive) {
      const now = await $.clock.now()
      await update($, nowAtom, () => now)
    }
  } finally {
    isTicking = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'fortschritt',
      description: 'Zeigt Fortschritt und Restzeit neben dem Chat',
    })
    const history = ((await $.store.get(HISTORY_KEY)) ?? {}) as History
    await update($, historyAtom, () => history)
    timer?.cancel()
    timer = $.clock.every(TICK_MS, () => void tick($))
    void $.ui.open({ id: PANE, title: TITLE })

    return next(e)
  })

  on('command.run', { command: 'fortschritt' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: TITLE })

    return {
      text: opened.isPlaced
        ? 'Fortschritt ist geöffnet.'
        : `Fortschritt kann hier nicht angezeigt werden: ${opened.reason}`,
    }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await changeJob($, (job, now) => startTurn(job, e.turnId, now))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await dropForeground($)
      await changeJob($, (job, now) => endTurn(job, now, e.isAborted))
    } else {
      const agent = (await read($, agentsAtom)).find(one => one.id === e.agentId)
      await update($, agentsAtom, list => list.filter(one => one.id !== e.agentId))
      if (agent && e.reason === 'answer') await remember($, agent.key, e.durationMs)
    }

    return next(e)
  })

  on('session.state', async ($, e, next) => {
    if (e.status === 'waiting') await changeJob($, pauseClock)
    else if (e.status === 'busy') await changeJob($, resumeClock)

    return next(e)
  })

  // Erst hier ist die Erlaubnis erteilt: Warten auf den Menschen zählt nicht mit.
  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    // Befehle eines Unteragenten stecken schon in dessen Zeile.
    if (e.agentId !== undefined || e.run_in_background) return next(e)

    const startedAt = await $.clock.now()
    const task: Task = {
      id: `vordergrund-${e.tool_use_id}`,
      kind: 'shell',
      label: (e.description || e.command).slice(0, 80),
      key: historyKey('shell', e.command),
      startedAt,
      isForeground: true,
    }
    await trackTask($, task)
    try {
      const ran = await next(e)
      const durationMs = (await $.clock.now()) - startedAt
      const isDone =
        ran.deny === undefined &&
        !ran.isError &&
        !ran.result?.backgroundTaskId &&
        !ran.result?.interrupted
      if (isDone && durationMs >= FOREGROUND_MIN_MS) {
        await remember($, task.key, durationMs)
      }

      return ran
    } finally {
      await dropForeground($, task.id)
    }
  })

  // Nur diese Werkzeuge: Ein Hook auf alle nähme Webabrufen den Hintergrund.
  on('tool.call', { tool: TRACKED_TOOLS }, async ($, e, next) => {
    const startedAt = await $.clock.now()
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran

    const tool: string = e.tool
    const input = e as unknown as Readonly<Record<string, unknown>>
    const result = ran.result as Record<string, any> | undefined

    const task = backgroundTask(tool, input, result, startedAt)
    if (task) await trackTask($, task)
    if (tool === 'TaskStop') {
      await finishTask($, String(result?.task_id ?? input.task_id ?? ''), false)
    }

    // Nur die Liste des Hauptgesprächs beschreibt den Auftrag.
    if (e.agentId !== undefined) return ran
    if (tool.endsWith('__update_plan') || tool === 'TodoWrite') {
      await changeJob($, (job, now) => applyPlan(job, input, now))
    } else if (tool === 'TaskCreate' && result?.task) {
      const { id, subject } = result.task
      await changeJob($, (job, now) => addStep(job, String(id), String(subject), now))
    } else if (tool === 'TaskUpdate') {
      const change = {
        status: input.status as string | undefined,
        subject: input.subject as string | undefined,
      }
      await changeJob($, (job, now) => changeStep(job, String(input.taskId), change, now))
    }

    return ran
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      for (const [, body = ''] of e.text.matchAll(
        /<task-notification>([\s\S]*?)<\/task-notification>/g,
      )) {
        const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(body)?.[1]
        const status = /<status>\s*([^<\s]+)\s*<\/status>/.exec(body)?.[1]
        // Eine Überwachung meldet Zwischenstände ohne Status und läuft weiter.
        if (id && status) await finishTask($, id, status === 'completed')
      }
    }

    return next(e)
  })

  // Am Ende jedes Turns nennt die Sitzung alle laufenden Aufgaben: Verpasste
  // Meldungen werden hier ausgeglichen.
  on('classic.Stop', async ($, e, next) => {
    if (e.background_tasks) {
      const running = new Set(e.background_tasks.map(task => task.id))
      for (const task of await read($, tasksAtom)) {
        if (!running.has(task.id)) await finishTask($, task.id, false)
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Progress } = $.ui.resolve(e)
    const now = await read($, nowAtom)
    const job = await read($, jobAtom)
    const history = await read($, historyAtom)
    const tasks = [...(await read($, tasksAtom)), ...(await read($, agentsAtom))].filter(
      task => !task.isForeground || now - task.startedAt >= FOREGROUND_MIN_MS,
    )
    const seen = estimateJob(job, now)
    const percent = seen.total ? Math.round((seen.done / seen.total) * 100) : 0

    const since = formatDuration(seen.activeMs)
    const timing = {
      idle: 'Kein laufender Auftrag',
      running: `Läuft seit ${since}`,
      waiting: `Wartet auf dich · bisher ${since}`,
      paused: tasks.some(task => task.kind !== 'monitor')
        ? `Wartet auf Hintergrundaufgaben · bisher ${since}`
        : `Pausiert nach ${since}`,
      aborted: `Abgebrochen nach ${since}`,
      done: `Fertig nach ${since}`,
    }[job.status]
    const isActive = job.status === 'running' || job.status === 'waiting'
    const rest = !isActive || !seen.total
      ? null
      : seen.remainingMs === null
        ? 'noch keine Schätzung'
        : formatRemaining(seen.remainingMs)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>Aktueller Auftrag</Text>
          {seen.total > 0 && (
            <Progress
              label={`${seen.done} von ${seen.total} Schritten`}
              value={seen.done}
              max={seen.total}
              valueText={`${percent} %`}
            />
          )}
          <Text>{rest ? `${timing} · ${rest}` : timing}</Text>
          {isActive && seen.total === 0 && <Text dimColor>Noch keine Schrittliste</Text>}
        </Box>
        {seen.total > 0 && (
          <Box flexDirection="column">
            {job.steps.map(step => (
              <Text bold={step.status === 'in_progress'} dimColor={step.status !== 'in_progress'}>
                {`${STEP_MARK[step.status]} ${step.text}`}
              </Text>
            ))}
          </Box>
        )}
        <Box flexDirection="column" gap={1}>
          <Text bold>{`Laufende Aufgaben (${tasks.length})`}</Text>
          {tasks.length === 0 && <Text dimColor>Keine laufenden Aufgaben</Text>}
          {tasks.map(task => {
            const one = estimateTask(task, history[task.key]?.d ?? [], now)
            const left = task.kind === 'monitor'
              ? 'läuft bis zum Stopp'
              : one.isOverdue
                ? 'dauert länger als üblich'
                : one.remainingMs === null
                  ? 'noch keine Schätzung'
                  : formatRemaining(one.remainingMs)

            return (
              <Box key={task.id} flexDirection="column">
                {one.percent === null ? (
                  <Text>{task.label}</Text>
                ) : (
                  <Progress
                    label={task.label}
                    value={one.percent}
                    max={100}
                    valueText={`${one.isEstimated ? '~' : ''}${Math.round(one.percent)} %`}
                  />
                )}
                <Text dimColor>{`${task.isForeground ? 'Vordergrund' : 'Hintergrund'} · läuft seit ${formatDuration(one.elapsedMs)} · ${left}`}</Text>
              </Box>
            )
          })}
        </Box>
      </Box>
    )
  })
}
