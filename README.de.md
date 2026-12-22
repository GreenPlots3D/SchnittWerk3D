# Schnittwerk 3D

**Schnittwerk ist eine kostenlose Open-Source-Desktop-App (GPL-3.0), die 3D-Modelle entlang frei gewählter Konturen zerschneidet.** Feine Details lassen sich als eigene Einsätze herauslösen, Teile mit Zapfen, Dübeln, Schwalbenschwanz, Magneten oder Kugelgelenken verbinden und große Modelle passend für den Drucker aufteilen. STL, 3MF, STEP.

🇬🇧 [English version](README.md) · ⌨️ [Tasten und Tricks](SHORTCUTS.de.md)

<!-- SCREENSHOT: ein Bild beim Schneiden + eine Explosionsansicht mit Verbindern -->

> **Stand:** öffentliche Beta. Die Oberfläche gibt es auf Deutsch und Englisch.

## Warum Schnittwerk?

Die meisten Schneidwerkzeuge zerteilen Modelle mit geraden Ebenen. Schnittwerk schneidet entlang der Form:

- **Konturschnitt:** Ein Klick auf ein Bauteil wie Helm, Arm oder Auge genügt, und die Trennlinie legt sich in die natürliche Kehle des Modells.
- **Details als Einsätze:** Feine Elemente werden als eigenes Teil gelöst und separat gedruckt, etwa in anderer Farbe, ohne hunderte Farbwechsel.
- **Alle gängigen Verbinder:** Zapfen, Dübel, Schwalbenschwanz, Magnete und Kugelgelenke, verdrehsicher und mit Passung je Material.
- **Steckprüfung:** Vor dem Druck wird geprüft, ob sich ein Teil überhaupt einsetzen lässt.
- **Komplett kostenlos und quelloffen:** kein Abo, kein Konto, keine Cloud. Deine Modelle bleiben auf deinem Rechner.

## Funktionen

**Auswählen**
- Zauberstab: ein Klick wählt ein ganzes Bauteil bis zur nächsten Kehle; Umschalt fügt hinzu, Alt zieht ab, der Regler „Reichweite“ macht die Auswahl kleiner oder größer
- Pinsel mit rundem, glattem Rand; Magnet-Lasso, das in Kehlen einrastet
- Automatische Teile-Vorschläge: das Modell wird in mögliche Bauteile zerlegt, die per Klick gewählt werden
- Engstellen-Suche: Klick auf Hals, Arm oder Bein schlägt ebene Schnitte vor
- Ebenenschnitt (beliebig geneigt), gezeichnete Kontur (offene Linie oder geschlossene Form, mit Warnung, wenn eine Linie auch einen anderen Teil des Modells schneiden würde), Schwalbenschwanz-Profil

**Schneiden und Verbinden**
- Gewölbte Schnittflächen, die der Kontur folgen, nicht nur ebene Schnitte
- Einsatz-Schnitt mit Tiefe, Wandwinkel und Toleranz für separat gedruckte Details
- Verbinder: kegelige Steckzapfen, lose Dübel, feste Zapfen mit Gegenloch, Magnetlöcher, Schwalbenschwanz, Kugelgelenk und Drehzapfen
- Verbindergröße passt sich der Schnittfläche an; Zapfen sind verdrehsicher
- Nahtnummern werden in beide Schnittflächen eingeprägt
- Steckprüfung: lässt sich ein Teil wirklich einsetzen?
- Passungs-Testteil für alle Verbinder in drei Toleranzen; die Toleranz wird je Material gespeichert

**Modell-Werkzeuge**
- Druckerauswahl mit den Bauräumen gängiger Drucker oder eigenen Maßen
- Automatisch auf den Bauraum aufteilen, mit Größenprüfung je Teil
- Druckplatten-Ansicht: Teile werden mit einstellbarem Abstand auf Platten verteilt, lassen sich direkt in der Ansicht auswählen, verschieben oder löschen, und der 3MF-Export übernimmt die Anordnung
- Unterseite abflachen, drehen und automatisch ausrichten, Grundkörper (Quader, Zylinder, Kugel, Kegel), Teile vereinen und abziehen
- Text: vertieft, erhaben oder als eigenes Teil
- Automatische Reparatur offener oder fehlerhafter Netze (typisch bei KI-Modellen)
- Modelle mit Millionen Dreiecken; aufwendige Berechnungen laufen im Hintergrund, das Fenster bleibt bedienbar

**Dateien**
- Import: STL, 3MF, OBJ, STEP
- Export: STL je Teil oder als ZIP, 3MF mit allen Teilen und Farben (öffnet in Bambu Studio / PrusaSlicer)
- Projektdateien (`.schnittwerk`) mit allen Teilen, Farben und Verbindern; automatisches Zwischenspeichern mit Wiederherstellung nach Absturz
- Rückgängig / Wiederholen, Explosionsansicht

**Bedienung**
- Werkzeuge nach Arbeitsablauf gruppiert, mit eingebauter Hilfe in jedem Werkzeug

## Download

Das Windows-Installationsprogramm (`Schnittwerk-3D-Setup-….exe`) gibt es unter [Releases](../../releases). Versionen mit dem Zusatz *Pre-release* sind Betas: Sie funktionieren, es kann aber noch haken.

**Windows SmartScreen:** Das Installationsprogramm ist noch nicht signiert. Windows zeigt deshalb beim ersten Start eventuell „Der Computer wurde durch Windows geschützt“. Auf **Weitere Informationen** und dann **Trotzdem ausführen** klicken. Zu jeder Version steht die SHA-256-Prüfsumme dabei; vergleichen lässt sie sich in PowerShell mit `Get-FileHash .\Schnittwerk-3D-Setup-*.exe`. Eine Signatur ist geplant.

Die App arbeitet offline: Sie baut keine Netzwerkverbindungen auf und sammelt keine Daten.

## Selbst bauen

Voraussetzung: [Node.js LTS](https://nodejs.org)

```
npm install
npm start          # bauen und starten
npm run dist       # Windows-Installationsprogramm nach release\ bauen
npm run build:web  # eine HTML-Datei, die in Chrome oder Edge läuft
npm test           # Regressionstests des Geometrie-Kerns (siehe tests/README.md)
npm run test:ui    # Kurztest der Oberfläche (nach npm run build:web)
```

In VS Code öffnen: den Ordner `vscode-vorlage` in `.vscode` umbenennen, dann startet F5 die App.

## Tipps zum Drucken

Richtwerte für die Toleranz (radial): Dübel 0,1–0,2 mm, Zapfen 0,2 mm, Magnete 0,1 mm. Die Toleranz hängt stark von Drucker und Material ab, deshalb zuerst das Passungs-Testteil drucken (Werkzeug „Verbinder“, Taste V).

## Verwendete Bibliotheken

[manifold-3d](https://github.com/elalish/manifold) (robuste Boolesche Operationen), [three.js](https://threejs.org) (3D-Ansicht), [occt-import-js](https://github.com/kovacsv/occt-import-js) (STEP über OpenCascade), [Electron](https://www.electronjs.org). Für Text wird die Schrift Droid Sans verwendet (Apache License 2.0).

## Mitmachen

Fehlermeldungen und Ideen gern als [Issue](../../issues). Wenn ein Schnitt schiefgeht, bitte das Modell (oder einen Link) anhängen, aber nur Modelle, die du weitergeben darfst.

## Über dieses Projekt

Schnittwerk entsteht als Freizeitprojekt eines Makers. Den Code schreibt größtenteils die KI Claude (Anthropic). Idee, Anforderungen, Testdrucke und Entscheidungen kommen von GreenPlots.

Das ist erst seit Kurzem möglich, und es ändert nichts am Wert professioneller Softwareentwicklung. Es bedeutet nur, dass heute auch Einzelne ein Werkzeug bauen und verschenken können, das sie selbst vermisst haben.

KI-Code kann Fehler enthalten. Jede Version wird automatisch getestet, und neue Funktionen werden im Testdruck geprüft. Trotzdem helfen Fehlerberichte sehr.

## Gefällt dir Schnittwerk?

Wenn dir Schnittwerk nützt, freut sich das Projekt über einen ⭐ über den Knopf **Star** oben rechts auf dieser Seite. Das hilft anderen, es zu finden. Dafür brauchst du ein kostenloses GitHub-Konto; zum Herunterladen und Nutzen nicht.

## Projekt unterstützen

Schnittwerk ist und bleibt kostenlos.

## Lizenz

[GNU General Public License v3.0](LICENSE). Du darfst Schnittwerk nutzen, verändern und weitergeben; veränderte Versionen müssen ebenfalls unter GPL-3.0 stehen.
