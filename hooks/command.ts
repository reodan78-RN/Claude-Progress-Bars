import type { Counts, TestProgress } from '../types'

/** Programme, deren Läufe sich wiederholen: Tests, Prüfungen, Builds. */
const RUNNERS = new Set([
  'pytest', 'unittest', 'jest', 'vitest', 'mocha', 'playwright', 'cypress',
  'ctest', 'tox', 'nox', 'make', 'ninja', 'tsc', 'gradle', 'gradlew', 'mvn', 'phpunit', 'rspec',
])
const SUBCOMMANDS: Record<string, RegExp> = {
  cargo: /^(test|nextest|build|check|clippy|bench)$/,
  go: /^(test|build|vet)$/,
  dotnet: /^(test|build)$/,
  deno: /^test$/,
  npm: /^(t|test|run)$/,
  pnpm: /^(t|test|run)$/,
  yarn: /^(test|build|lint|check|run)$/,
  bun: /^(test|run)$/,
}
const SCRIPT_NAME = /(^|[-_.])(tests?|checks?|specs?|e2e|builds?|lint|verify|ci)([-_.]|$)/i
const SCRIPT_EXTENSION = /\.(sh|bash|zsh|py|rb|js|mjs|cjs|ts|pl)$/
const WRAPPERS = new Set(['time', 'nohup', 'env', 'command', 'exec', 'npx', 'bunx', 'do', 'then', 'else', '!'])
const REDIRECT = /\d*(?:&>>?|>>?&?|<)\s*\S+/g

/** Eingebettete Dokumente und Texte sind Daten, keine Befehle. */
const stripData = (command: string): string =>
  command
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|\)|$)/g, '$3\n')
    .replace(/\\\n/g, ' ')
    .replace(/'([^']*)'|"((?:[^"\\]|\\.)*)"/g, (_, single, double) => {
      const text: string = single ?? double ?? ''

      return /[\s;|&()<>]/.test(text) || text === '' ? '""' : text
    })

const statementsOf = (command: string): string[] =>
  stripData(command)
    .split(/&&|\|\||;|\n|(?<![>&])&(?![>&\d])|[()]|(?:^|\s)[{}](?=\s|$)/)
    .map(text => text.trim())
    .filter(text => text !== '')

const baseName = (path: string): string => path.split('/').at(-1) ?? path

/** Der wiederkehrende Kern eines Befehls ohne Umleitung und Beiwerk. */
const knownRun = (text: string): string | null => {
  const words = text.replace(REDIRECT, ' ').trim().split(/\s+/)
  while (words.length > 0) {
    const word = words[0] ?? ''
    if (WRAPPERS.has(word) || /^\w+=/.test(word)) words.shift()
    else if (word === 'timeout' || word === 'nice') {
      words.shift()
      while (/^-|^\d/.test(words[0] ?? '')) words.shift()
    } else if (/^(ba|z|da)?sh$/.test(word) && !(words[1] ?? '-').startsWith('-')) words.shift()
    else if (/^python[\d.]*$/.test(word) && words[1] === '-m') words.splice(0, 2)
    else if (/^(python[\d.]*|node|ruby|bash|sh)$/.test(word) && SCRIPT_EXTENSION.test(words[1] ?? '')) words.shift()
    else break
  }
  const [program = '', next = ''] = words
  const name = baseName(program)
  const isScript = (program.includes('/') || SCRIPT_EXTENSION.test(program)) && SCRIPT_NAME.test(name)
  const isKnown = RUNNERS.has(name) || SUBCOMMANDS[name]?.test(next) || isScript

  return isKnown ? [name, ...words.slice(1)].join(' ') : null
}

export type CommandInfo = { signature: string; isKnownRun: boolean }

/** Woran der Mod denselben Lauf wiedererkennt, wie Claude ihn auch verpackt. */
export const describeCommand = (command: string): CommandInfo => {
  const runs = statementsOf(command).flatMap(statement =>
    statement.split('|').flatMap(part => knownRun(part) ?? []),
  )
  if (runs.length > 0) {
    return { signature: [...new Set(runs)].join(' + '), isKnownRun: true }
  }

  return {
    signature: stripData(command).replace(REDIRECT, ' ').replace(/\s+/g, ' ').trim(),
    isKnownRun: false,
  }
}

const resolvePath = (path: string, folder: string, command: string): string | undefined => {
  const variables = new Map(
    [...command.matchAll(/(?:^|[\s;&(])(\w+)=(["']?)([^\s;&"'$]+)\2/g)].map(m => [m[1], m[3]]),
  )
  const full = path.replace(/\$\{(\w+)\}|\$(\w+)/g, (all, a, b) => variables.get(a ?? b) ?? all)
  if (full === '' || /["$`*?&]/.test(full) || full.startsWith('/dev/')) return undefined

  return full.startsWith('/') ? full : `${folder}/${full}`
}

/** Datei, in die der erkannte Lauf seine Ausgabe schreibt. */
export const logPathOf = (command: string, cwd: string): string | undefined => {
  let folder = cwd
  for (const statement of statementsOf(command)) {
    const target = /^cd\s+(\S+)$/.exec(statement)?.[1]
    if (target) folder = resolvePath(target, folder, command) ?? folder
    const parts = statement.split('|')
    const at = parts.findIndex(part => knownRun(part) !== null)
    if (at < 0) continue
    const direct = /(?:^|\s)[1&]?>>?\s*([^\s&]\S*)/.exec(parts[at] ?? '')?.[1]
    const tee = parts.slice(at + 1).map(part => /^\s*tee\s+(?:-\w+\s+)*(\S+)/.exec(part)?.[1])
    const path = direct ?? tee.find(one => one !== undefined)
    if (path) return resolvePath(path, folder, command)
  }

  return undefined
}

const lastLine = (tail: string): string | undefined =>
  tail
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/[\r\n]+/)
    .filter(text => text.trim() !== '')
    .at(-1)

/** Zähler aus der letzten Zeile: `[3/12]`, `3/12 tests`, `3 von 12 Tests`. */
export const parseCounts = (tail: string): Counts | null => {
  const line = lastLine(tail) ?? ''
  const found =
    /\[\s*(\d+)\s*\/\s*(\d+)\s*\]/.exec(line) ??
    /(\d+)\s*(?:\/|of|von)\s*(\d+)\s*(?:tests?|specs?)\b/i.exec(line)
  if (!found) return null
  const [done, total] = [Number(found[1]), Number(found[2])]

  return total > 0 && done <= total ? { done, total } : null
}

/** Inhalt einer `--progress-file`, siehe README. */
export const parseProgressFile = (text: string): TestProgress | null => {
  try {
    const { done, total, current, open } = JSON.parse(text) ?? {}
    if (typeof done !== 'number' || typeof total !== 'number') return null
    if (total <= 0 || done < 0 || done > total) return null

    return {
      done,
      total,
      ...(typeof current === 'string' && current !== '' ? { current } : {}),
      open: Array.isArray(open) ? open.map(String) : [],
    }
  } catch {
    // Der Testläufer schreibt gerade: Der nächste Takt liest erneut.
    return null
  }
}

export const joinProgress = (parts: readonly TestProgress[]): TestProgress | null =>
  parts.length === 0
    ? null
    : {
        done: parts.reduce((sum, one) => sum + one.done, 0),
        total: parts.reduce((sum, one) => sum + one.total, 0),
        ...(parts.some(one => one.current)
          ? { current: parts.flatMap(one => one.current ?? []).join(', ') }
          : {}),
        open: parts.flatMap(one => one.open),
      }
