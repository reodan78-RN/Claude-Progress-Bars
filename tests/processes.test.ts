import { describe, expect, test } from 'claude-code/testing'

import { addMark, cpuRate, findRoot, matchText, parseProcesses, treeOf } from '../hooks/processes'

const PS = `
    1       0 00:00:09 /sbin/init
  100       1 01:00:00 claude
  200     100 00:00:01 /usr/bin/zsh -c source x && eval 'cd /p && tools/check.sh > /tmp/a.log 2>&1; echo '\\''fertig'\\''' < /dev/null
  201     200 00:00:02 bash tools/check.sh
  202     201 00:12:15 godot -s run_all.gd --progress-file=/p/r/1.json
  203     201 1-00:00:01 godot --progress-file=/p/r/2.json
  300     100 0:03.50 other
`

describe('Prozesse', () => {
  test('liest CPU-Zeiten von Linux und macOS', () => {
    const rows = parseProcesses(PS)
    expect(rows.find(r => r.pid === 202)?.cpuMs).toBe(735_000)
    expect(rows.find(r => r.pid === 203)?.cpuMs).toBe(86_401_000)
    expect(rows.find(r => r.pid === 300)?.cpuMs).toBe(3500)
  })

  test('findet den Befehl trotz Anführungszeichen und zählt seinen Baum', () => {
    const rows = parseProcesses(PS)
    const text = matchText("cd /p && tools/check.sh > /tmp/a.log 2>&1; echo 'fertig'")
    expect(findRoot(rows, text, new Set())).toBe(200)
    expect(findRoot(rows, text, new Set([200]))).toBe(undefined)
    // Dieselbe Zeile in einer fremden Shell darüber zählt nicht.
    const outer = parseProcesses(`50 1 00:01:00 zsh -c eval 'x; cd /p && tools/check.sh > /tmp/a.log 2>&1; echo fertig'\n${PS.replace('100       1', '100      50')}`)
    expect(findRoot(treeOf(outer, 100), text, new Set())).toBe(200)
    const tree = treeOf(rows, 200)
    expect(tree.map(r => r.pid).sort()).toEqual([200, 201, 202, 203])
    expect(treeOf(rows, 999)).toEqual([])
  })

  test('Auslastung aus dem gleitenden Fenster', () => {
    let marks = addMark([], { t: 0, cpu: 0 })
    expect(cpuRate(marks)).toBe(null)
    for (let t = 3000; t <= 66_000; t += 3000) marks = addMark(marks, { t, cpu: t < 30_000 ? t : 30_000 })
    expect(marks.length <= 12).toBe(true)
    expect(cpuRate(marks)).toBe(0)
  })
})
