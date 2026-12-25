export type StepStatus = 'pending' | 'in_progress' | 'completed'
export type Step = { id: string; text: string; status: StepStatus }

export type JobStatus = 'idle' | 'running' | 'waiting' | 'paused' | 'aborted' | 'done'

/** Der aktuelle Auftrag; Zeiten in Millisekunden aktiver Arbeit. */
export type Job = {
  status: JobStatus
  turnId: string | null
  /** Turn, in dem die Schrittliste angelegt wurde. */
  planTurnId: string | null
  /** Läuft die Uhr, seit wann (Epoche). */
  since: number | null
  /** Aktive Zeit vor `since`. */
  bankedMs: number
  /** Aktive Zeit, die vor diesem Turn schon verbucht war. */
  turnBaseMs: number
  steps: Step[]
  /** Schritte, die beim Anlegen der Liste schon fertig waren. */
  baseDone: number
  /** Aktive Zeit beim letzten fertigen Schritt. */
  lastDoneMs: number
}

export type TaskKind = 'shell' | 'agent' | 'monitor' | 'workflow'
export type Task = {
  id: string
  kind: TaskKind
  label: string
  key: string
  startedAt: number
  outputPath?: string
  /** Der Auftrag wartet auf diesen Befehl. */
  isForeground?: boolean
  percent?: number
}

export type History = Record<string, { d: number[]; t: number }>

declare module 'claude-code' {
  interface PluginState {
    fortschritt: {
      job: Shaped<Job>
      tasks: Shaped<Task[]>
      agents: Shaped<Task[]>
      history: Shaped<History>
      now: number
    }
  }
}
