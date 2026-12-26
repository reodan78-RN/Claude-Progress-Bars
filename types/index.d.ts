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
  /** Ausgabe der Shell und Datei, in die der Lauf umleitet. */
  outputPath?: string
  logPath?: string
  /** Buchstaben und Ziffern des Befehls, um seinen Prozess zu finden. */
  matchText?: string
  pid?: number
  marks?: Mark[]
  cpuMs?: number
  /** Gerade beschäftigte Kerne. */
  cpuRate?: number
  tests?: TestProgress
  /** Der Auftrag wartet auf diesen Befehl. */
  isForeground?: boolean
  percent?: number
}

export type Counts = { done: number; total: number }
export type TestProgress = Counts & { current?: string; open: string[] }
/** CPU-Zeit zu einem Zeitpunkt, beides in Millisekunden. */
export type Mark = { t: number; cpu: number }
export type Machine = { cores: number | null; load: number | null; marks: Mark[] }

/** Ein früherer Lauf: Dauer, CPU-Zeit und Zahl der Tests. */
export type Sample = { ms: number; cpuMs?: number; tests?: number }
export type History = Record<string, { d: Sample[]; t: number }>

declare module 'claude-code' {
  interface PluginState {
    fortschritt: {
      job: Shaped<Job>
      tasks: Shaped<Task[]>
      agents: Shaped<Task[]>
      history: Shaped<History>
      machine: Shaped<Machine>
      now: number
    }
  }
}
