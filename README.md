# Fortschritt

Panel für den Code-Tab von Claude Desktop. Es zeigt neben dem Chat, wie weit der
aktuelle Auftrag ist, welche Schritte offen sind, wie lange er noch dauert und welche
Aufgaben gerade laufen: Hintergrundaufgaben, Unteragenten und Befehle ab 5 Sekunden.

- Öffnet sich bei genug Platz von selbst, sonst mit `/fortschritt`.
- `~` und „ca.“ kennzeichnen Schätzungen. Ohne Grundlage steht dort nur die Laufzeit.
- Schätzungen für Hintergrundaufgaben beruhen auf früheren Läufen. Gespeichert werden
  lokal nur Prüfsummen und Dauern, keine Befehlstexte. Es werden keine Daten versendet.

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
