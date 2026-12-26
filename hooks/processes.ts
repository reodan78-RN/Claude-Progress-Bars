import type { Mark } from '../types'

export type ProcessRow = { pid: number; parent: number; cpuMs: number; args: string }

/** `S` rechnet beendete Kindprozesse mit; die Form verstehen Linux und macOS. */
export const PS_COMMAND = ['ps', 'axSo', 'pid=,ppid=,time=,args='] as const

const MAX_MARKS = 12
const MIN_WINDOW_MS = 8000

const parseCpu = (text: string): number => {
  const [clock = '', days = '0'] = text.split('-').reverse()
  const seconds = clock.split(':').reduce((sum, part) => sum * 60 + Number(part), 0)

  return Math.round((Number(days) * 86_400 + seconds) * 1000)
}

export const parseProcesses = (output: string): ProcessRow[] =>
  output.split('\n').flatMap(line => {
    const found = /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s+(.*)$/.exec(line)

    return found
      ? [{
          pid: Number(found[1]),
          parent: Number(found[2]),
          cpuMs: parseCpu(found[3] ?? ''),
          args: found[4] ?? '',
        }]
      : []
  })

/** Nur Buchstaben und Ziffern: Die Shell setzt eigene Anführungszeichen. */
export const matchText = (text: string): string =>
  text.replace(/[^A-Za-z0-9]/g, '').slice(0, 160)

export const findRoot = (
  rows: readonly ProcessRow[],
  text: string,
  taken: ReadonlySet<number>,
): number | undefined =>
  text.length < 5
    ? undefined
    : rows.find(
        row =>
          !taken.has(row.pid) &&
          row.args.includes('eval') &&
          row.args.replace(/[^A-Za-z0-9]/g, '').includes(text),
      )?.pid

export const treeOf = (rows: readonly ProcessRow[], root: number): ProcessRow[] => {
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) children.set(row.parent, [...(children.get(row.parent) ?? []), row])
  const tree = rows.filter(row => row.pid === root)
  for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i]?.pid ?? -1) ?? []))

  return tree
}

export const addMark = (marks: readonly Mark[], mark: Mark): Mark[] =>
  [...marks, mark].slice(-MAX_MARKS)

/** Beschäftigte Kerne über die letzten Messungen; null vor genug Abstand. */
export const cpuRate = (marks: readonly Mark[]): number | null => {
  const [first, last] = [marks[0], marks.at(-1)]
  if (!first || !last || last.t - first.t < MIN_WINDOW_MS) return null

  return Math.max(0, (last.cpu - first.cpu) / (last.t - first.t))
}
