# Flow Builder für Home Assistant

<p align="center"><img src="custom_components/flowbuilder/brand/icon@2x.png" width="128" alt="Flow Builder"></p>

> [!WARNING]
> **KI-generierter Code („vibe coded“).** Diese Integration wurde vollständig mit einer KI erstellt und nur automatisiert getestet –
> nicht in einer echten Home-Assistant-Installation und nicht von einem Menschen geprüft. Sie kann Fehler enthalten und Geräte
> unerwartet schalten. **Nutzung auf eigene Gefahr:** erst in einer Testumgebung ausprobieren, Backup anlegen, Code vor dem Einsatz
> selbst prüfen und keine sicherheitskritischen Abläufe (Heizung, Schlösser, Alarm, Wasser) darauf verlassen.

Grafischer Drag-&-Drop-Editor für Automationen – ähnlich den Alexa-Routinen, aber mit Verzweigungen (Splitter),
Zeitsteuerung, Schleifen und allen Geräten deiner Home-Assistant-Installation.

## Installation
1. Ordner `custom_components/flowbuilder` nach `<config>/custom_components/` kopieren
   (oder dieses Repo als benutzerdefiniertes Repository in HACS hinzufügen). Benötigt Home Assistant ab 2024.10.
2. Home Assistant neu starten.
3. *Einstellungen → Geräte & Dienste → Integration hinzufügen → „Flow Builder“*.
4. In der Seitenleiste erscheint **Flow Builder** (nur für Administratoren).

## Bedienung
* Bausteine aus der linken Leiste auf die Fläche **ziehen** (oder anklicken). Zum Einstieg gibt es oben **Vorlagen**.
* **Verbinden:** am Kreis rechts eines Bausteins ziehen und auf dem nächsten Baustein loslassen.
  Ein Ausgang darf mehrere Ziele haben – diese Pfade laufen **parallel**.
* Zustände (von/zu, „Auf Zustand warten“, Splitter-Werte) wählst du aus einer **Liste der möglichen Zustände** des Geräts (z. B. „offen (on)“); „Eigener Wert …“ ist nur die Ausnahme. Bei Zahlen-Sensoren gibt es keine feste Liste, dort tippst du den Wert.
* Geräte wählst du in zwei Schritten: erst das **Gerät** suchen, dann dessen **Entitäten** ankreuzen. Einzelne Entitäten und Helfer ohne Gerät findest du über die Suche.
* Baustein anklicken → rechts konfigurieren. Ein **⚠** am Baustein zeigt Probleme (nicht verbunden, Gerät/Dienst existiert nicht, …).
* **Speichern**, dann **Aktiv** anhaken. „Jetzt ausführen“ testet den Flow; die Bausteine leuchten live
  (gelb **pulsierend** = läuft – auch bei langen Pausen und Schleifen –, grün = fertig, rot = Fehler), die Verbindung zum nächsten Schritt leuchtet kurz auf. Öffnest du einen Flow, der gerade läuft, pulsieren die aktiven Bausteine sofort. Die Bausteine zeigen z. B. den geprüften Sensorwert. Unten links stehen die letzten Läufe mit allen Schritten.
* Tastatur: `Strg+Z` / `Strg+Y` rückgängig/wiederholen, `Strg+C` / `Strg+V` kopieren/einfügen, `Entf` löscht.
* **Dashboard (Übersicht):** Beim Öffnen siehst du alle Flows als Karten – mit **Aktiv/Inaktiv**-Schalter, **„● läuft“** (Live, auch mehrere parallele Läufe), wartenden Pausen, Auslösern und letztem Lauf. Kacheln oben zählen und filtern (Alle / Aktiv / Inaktiv / Laufen gerade), dazu Suche, „Neuer Flow“, Vorlagen und Import. „Bearbeiten“ öffnet den Editor, „Übersicht“ führt zurück.
* **Handy-Ansicht:** Auf kleinen Bildschirmen (< 820 px) wird die Oberfläche automatisch umgebaut: einspaltiges Dashboard, Menü-Knopf der HA-Seitenleiste, Bausteine über den Knopf **„＋ Baustein“** (Tippen fügt ein), Einstellungen als **unteres Blatt**, Verschieben mit einem Finger, **Zoomen mit zwei Fingern**, große Touch-Flächen an Anschlusspunkten und Knöpfen. Verbinden: vom Kreis rechts am Baustein zum nächsten Baustein ziehen.
* **Sicherheit:** Flows laufen mit Systemrechten und können beliebige Dienste aufrufen. Importierte Flows (auch KI-generierte) vor dem Aktivieren prüfen. `flowbuilder.run_flow` ist nur für Administratoren erlaubt.
* **Export/Import** der Flows zum Teilen und als Sicherung. Dateityp: **`.json`** (UTF-8, Format `flowbuilder`). Der Import-Dialog nimmt eine Datei (auch per Drag & Drop) oder eingefügten JSON-Text an, auch eine KI-Antwort im ```json-Block.
* **Flows von einer KI schreiben lassen:** Im Import-Dialog „KI-Prompt kopieren“ wählen und in den KI-Chat einfügen – der Prompt beschreibt Format, Regeln und alle Bausteine. Das Ergebnis wird beim Import geprüft (unbekannte Bausteine, ungültige Ausgänge/Verbindungen werden verständlich gemeldet) und kommt **deaktiviert** in den Editor. Geräte prüfen, dann speichern.
* Jeder Flow erscheint als Schalter `switch.flow_<name>` – damit lässt er sich in Dashboards und normalen Automationen an-/ausschalten.

### Bausteine
| Gruppe | Baustein | Zweck |
|---|---|---|
| Auslöser | Gerät ändert Zustand | Zustand **oder Attribut**, optional von/zu-Wert, **Schwelle** (über/unter, löst beim Überschreiten aus) und „halten für X Sek.“ |
| | **Ereignis (Event)** | startet bei einem HA-Ereignis, z. B. Tastendruck eines Zigbee-Buttons (`zha_event` mit Daten wie `{"press_type": 2}`); `{{ trigger.event.data }}` im Ablauf |
| | Uhrzeit | feste Uhrzeit an gewählten Wochentagen |
| | Wiederholung | alle N Sekunden/Minuten/Stunden |
| | Sonnenauf-/untergang | mit Versatz in Minuten |
| | Manueller Start | per Knopf oder Dienst `flowbuilder.run_flow` |
| Logik | **Splitter** | beliebig viele Pfade nach Sensorwert/Attribut/Template (gleich, größer, kleiner, zwischen, enthält, einer von …) + „Sonst“ |
| | Wenn / Sonst | einfache Entscheidung |
| | Zeitfenster prüfen | Ja/Nein, auch über Mitternacht (z. B. 22–06 Uhr) |
| | Warten | Pause; ab 30 Sek. übersteht sie einen Neustart von Home Assistant |
| | Auf Zustand warten | mit Zeitlimit und eigenem „Zeit um“-Pfad |
| | Zusammenführen | Pfade vereinen, läuft nur einmal weiter |
| | Wiederholen | feste Anzahl oder „für jeden Eintrag“ (`{{ item }}`, `{{ repeat_index }}`) |
| | **Schleife bis …** | wiederholt „Jeder Durchlauf“, bis eine Bedingung eintritt: **Auslöser erneut**, Gerät erreicht Zustand, Vorlage wird wahr, Zeitlimit oder Höchstzahl. **Jede Bedingung hat einen eigenen, benennbaren Ausgang** (z. B. „Auslöser erneut“ → nichts, „Bewegung“ → Alarm); „Danach (immer)“ läuft bei jedem Ende |
| | Variable setzen | Wert für nachfolgende Schritte merken |
| Aktionen | **Ende** | Sackgasse ohne Ausgang: beendet nur den Pfad oder – je nach Einstellung – den gesamten Lauf inkl. paralleler Pfade und Schleifen; optionaler Grund im Protokoll |
| | Einschalten / Ausschalten / Umschalten / Gerät steuern | beliebiger HA-Dienst auf Geräte, **Bereiche** oder **Labels**; Zeitlimit einstellbar |
| | Benachrichtigung | `notify.*` oder Hinweis in HA |

Texte und Dienstdaten unterstützen **Templates**, z. B. `Temperatur: {{ trigger.to_state.state }} °C`.

## Hinweise
* Flows liegen in `.storage/flowbuilder.flows`, die Lauf-Historie in `.storage/flowbuilder.runs`.
* Auslöser werden erst scharf, wenn Home Assistant vollständig gestartet ist. Neu auftauchende Entitäten lösen **nicht** aus.
* Speichern bricht gerade laufende Durchläufe dieses Flows ab und aktiviert die neuen Trigger.
* „Schleife bis …“: Der erste Durchlauf startet sofort, danach wird die eingestellte Pause abgewartet. Endet die Schleife, läuft der Ausgang der Bedingung, die zugetroffen hat (ohne Verbindung endet der Ablauf dort still), und danach „Danach (immer)" – bei „Auslöser erneut“ nur auf Wunsch, damit der Ablauf nicht mit dem neuen Lauf kollidiert. Im Ablauf steht `{{ loop_stop_reason }}` (retrigger, state, template, timeout, max) und `{{ loop_stop_label }}` zur Verfügung. Ein Durchlauf, der selbst den Auslöser auslöst, beendet die Schleife sofort. Flows aus Version 0.4.0 werden beim Öffnen automatisch umgewandelt.
* „Auf Zustand warten“ überlebt keinen Neustart. Endlosschleifen werden nach 500 Schritten gestoppt.

## Tests
```bash
pip install pytest-homeassistant-custom-component home-assistant-frontend
pytest                                   # Backend gegen echtes Home Assistant
npm install --no-save playwright && node tests/ui/ui.test.js   # Editor im Browser (simuliertes HA)
```


Im Ablauf steht `{{ loops_were_running }}` zur Verfügung: Anzahl der Schleifen, die beim erneuten Auslösen noch liefen – so lässt sich ein Taster als Ein/Aus-Schalter nutzen.
