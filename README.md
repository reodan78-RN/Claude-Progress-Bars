# Fortschritt

Panel für den Code-Tab von Claude Desktop. Es zeigt neben dem Chat, wie weit der
aktuelle Auftrag ist, welche Schritte offen sind, wie lange er noch dauert und welche
Aufgaben gerade laufen: Hintergrundaufgaben, Unteragenten und Befehle ab 5 Sekunden.

- Öffnet sich bei genug Platz von selbst, sonst mit `/fortschritt`.
- `~` und „ca.“ kennzeichnen Schätzungen. Ohne Grundlage steht dort nur die Laufzeit.
- Schätzungen beruhen auf früheren Läufen. Tests, Prüfungen und Builds erkennt der Mod
  wieder, auch wenn der Befehl jedes Mal anders verpackt ist.
- Rechnet eine Aufgabe, zählt ihre CPU-Zeit statt der Uhr: Ist der Rechner belegt, steigt
  die Restzeit. Das braucht `ps` (Linux, macOS), sonst gilt die Uhrzeit.
- Gespeichert werden lokal nur Prüfsummen, Dauern, CPU-Zeiten und die Zahl der Tests,
  keine Befehlstexte. Es werden keine Daten versendet.

## Tests zählen

Der Mod liest Zähler wie `[12/80]` oder `12 von 80 Tests` und Prozentwerte aus der letzten
Zeile der Ausgabe, auch wenn sie in eine Datei umgeleitet ist.

Genauer geht es mit einer Fortschrittsdatei. Dazu startet der Testlauf mit dem Argument
`--progress-file=/absoluter/pfad.json` und schreibt seinen Stand dort hinein. Bei parallelen
Teilen bekommt jeder Prozess eine eigene Datei, der Mod zählt sie zusammen:

```json
{ "done": 512, "total": 2476, "current": "test_b.gd", "open": ["test_c.gd", "test_d.gd"] }
```

## Installieren

In einer Claude-Code-Sitzung im Terminal. Die Rückfrage zum Marketplace mit `y`
bestätigen, dann den Bereich „user“ wählen:

```
/plugin install fortschritt --marketplace reodan78-RN/Claude-Progress-Bars
```

Oder direkt in der Shell:

```bash
claude plugin install fortschritt --marketplace reodan78-RN/Claude-Progress-Bars
```

In der Desktop-App: neben dem Eingabefeld auf **+** klicken, dann **Plugins** und
**Add marketplace** wählen, `reodan78-RN/Claude-Progress-Bars` eingeben und
**Add plugin** wählen.

## Lizenz

[MIT](LICENSE)
