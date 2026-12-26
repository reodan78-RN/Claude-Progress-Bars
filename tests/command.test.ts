import { describe, expect, test } from 'claude-code/testing'

import { describeCommand, logPathOf, parseCounts, parseProgressFile } from '../hooks/command'

const signature = (text: string) => describeCommand(text).signature

describe('Befehle wiedererkennen', () => {
  test('dieselbe Testreihe bleibt dieselbe, egal wie sie verpackt ist', () => {
    const plain = signature('tools/check.sh')
    expect(plain).toBe('check.sh')
    expect(signature('tools/check.sh > /tmp/a/check.log 2>&1; echo exit $?; tail -25 /tmp/a/check.log')).toBe(plain)
    expect(signature('tools/check.sh > /tmp/b/x.log 2>&1; echo "EXIT $?" >> /tmp/b/x.log; tail -5 /tmp/b/x.log')).toBe(plain)
    expect(signature('cd /home/x/p && time (bash tools/check.sh 2>&1 | tee out.txt)')).toBe(plain)
    expect(signature("sed -i 's/a/b/' x.md && FOO=1 timeout 900 ./tools/check.sh")).toBe(plain)
  })

  test('ein Filter ist eine andere Testreihe', () => {
    expect(signature('tools/run_tests.sh updates 2>&1 | tail -3')).toBe('run_tests.sh updates')
    expect(signature('tools/run_tests.sh')).toBe('run_tests.sh')
  })

  test('Texte und Suchen zählen nicht als Testlauf', () => {
    expect(describeCommand('grep -n x tools/check.sh; cat tools/run_tests.sh').isKnownRun).toBe(false)
    expect(describeCommand("pgrep -af 'run_tests|godot'").isKnownRun).toBe(false)
    expect(describeCommand("cat > a.md <<'EOF'\nnpm test\ntools/check.sh\nEOF\necho ok").isKnownRun).toBe(false)
    expect(describeCommand('test -f a && echo ja').isKnownRun).toBe(false)
  })

  test('nach einem eingebetteten Dokument zählt der Rest', () => {
    expect(signature("cat > t.gd <<'EOF' && echo ok\nfunc test_x\nEOF\ntools/run_tests.sh zz")).toBe('run_tests.sh zz')
  })

  test('übliche Werkzeuge', () => {
    expect(signature('npx vitest run --reporter=dot')).toBe('vitest run --reporter=dot')
    expect(signature('python3 -m pytest -q tests')).toBe('pytest -q tests')
    expect(signature('CI=1 npm run build && npm test')).toBe('npm run build + npm test')
    expect(signature('cargo test --all')).toBe('cargo test --all')
    expect(describeCommand('npm install').isKnownRun).toBe(false)
  })
})

describe('Ausgabedatei finden', () => {
  test('folgt Umleitung, tee und einfachen Variablen', () => {
    expect(logPathOf('tools/check.sh > /tmp/a.log 2>&1; tail /tmp/a.log', '/w')).toBe('/tmp/a.log')
    expect(logPathOf('S=/tmp/s && tools/check.sh > $S/a.log 2>&1', '/w')).toBe('/tmp/s/a.log')
    expect(logPathOf('S=/tmp/s; tools/check.sh 2>&1 | tee "${S}/a.log"', '/w')).toBe('/tmp/s/a.log')
    expect(logPathOf('cd /p && npm test > out.txt', '/w')).toBe('/p/out.txt')
    expect(logPathOf('npm test > out.txt', '/w')).toBe('/w/out.txt')
  })

  test('nichts Brauchbares ergibt nichts', () => {
    expect(logPathOf('npm test > /dev/null 2>&1', '/w')).toBe(undefined)
    expect(logPathOf('npm test > $UNBEKANNT/a.log', '/w')).toBe(undefined)
    expect(logPathOf('npm test', '/w')).toBe(undefined)
    expect(logPathOf('echo hallo > notiz.txt; npm test', '/w')).toBe(undefined)
  })
})

describe('Zähler lesen', () => {
  test('gängige Formen', () => {
    expect(parseCounts('[30/120] Compiling')).toEqual({ done: 30, total: 120 })
    expect(parseCounts('ok\n12 von 80 Tests')).toEqual({ done: 12, total: 80 })
    expect(parseCounts('45/200 tests passed')).toEqual({ done: 45, total: 200 })
    expect(parseCounts('Stand 24/12, alles gut')).toBe(null)
    expect(parseCounts('[9/3]')).toBe(null)
  })

  test('Fortschrittsdatei', () => {
    const text = JSON.stringify({ done: 12, total: 40, current: 'test_b.gd', open: ['test_c.gd', 'test_d.gd'] })
    expect(parseProgressFile(text)).toEqual({ done: 12, total: 40, current: 'test_b.gd', open: ['test_c.gd', 'test_d.gd'] })
    expect(parseProgressFile('{"done": 1')).toBe(null)
    expect(parseProgressFile('{"done":5,"total":0}')).toBe(null)
    expect(parseProgressFile('null')).toBe(null)
  })
})
