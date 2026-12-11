# Flow Builder für Home Assistant

> [!WARNING]
> **KI-generierter Code („vibe coded“).** Diese Integration wurde vollständig mit einer KI erstellt und nur automatisiert getestet –
> nicht in einer echten Home-Assistant-Installation und nicht von einem Menschen geprüft. Sie kann Fehler enthalten und Geräte
> unerwartet schalten. **Nutzung auf eigene Gefahr:** erst in einer Testumgebung ausprobieren, Backup anlegen, Code vor dem Einsatz
> selbst prüfen und keine sicherheitskritischen Abläufe (Heizung, Schlösser, Alarm, Wasser) darauf verlassen.

Grafischer Drag-&-Drop-Editor für Automationen – ähnlich den Alexa-Routinen, aber mit
Verzweigungen (Splitter), Zeitsteuerung und allen Geräten deiner Home-Assistant-Installation.

## Installation
1. Ordner `custom_components/flowbuilder` nach `<config>/custom_components/` kopieren
   (oder dieses Repo als benutzerdefiniertes Repository in HACS hinzufügen).
2. Home Assistant neu starten.
3. *Einstellungen → Geräte & Dienste → Integration hinzufügen → „Flow Builder“*.
4. In der Seitenleiste erscheint **Flow Builder** (nur für Administratoren).

## Bedienung
* Bausteine aus der linken Leiste auf die Fläche **ziehen** (oder anklicken).
* **Verbinden:** am Kreis rechts eines Bausteins ziehen und auf dem nächsten Baustein loslassen.
  Ein Ausgang darf mehrere Ziele haben – diese Pfade laufen **parallel**.
* Baustein anklicken → rechts konfigurieren. `Entf` löscht Baustein bzw. Verbindung.
* **Speichern**, dann **Aktiv** anhaken. „Jetzt ausführen“ testet den Flow; die Bausteine leuchten live
  (gelb = läuft, grün = fertig, rot = Fehler). Unten links stehen die letzten Läufe.

### Bausteine
| Gruppe | Baustein | Zweck |
|---|---|---|
| Auslöser | Gerät ändert Zustand | optional von/zu-Zustand und „Zustand halten für X Sek.“ |
| | Uhrzeit | feste Uhrzeit an gewählten Wochentagen |
| | Wiederholung | alle N Sekunden/Minuten/Stunden |
| | Sonnenauf-/untergang | mit Versatz in Minuten |
| | Manueller Start | per Knopf oder Dienst `flowbuilder.run_flow` |
| Logik | **Splitter** | beliebig viele Pfade nach Sensorwert/Attribut/Template (gleich, größer, kleiner, zwischen, enthält, einer von …) + „Sonst“ |
| | Wenn / Sonst | einfache Entscheidung |
| | Zeitfenster prüfen | Ja/Nein, auch über Mitternacht (z. B. 22–06 Uhr) |
| | Warten / Auf Zustand warten / Variable setzen | Ablaufsteuerung |
| Aktionen | Einschalten / Ausschalten / Umschalten / Gerät steuern | beliebiger HA-Dienst |
| | Benachrichtigung | `notify.*` oder Hinweis in HA |

Texte und Dienstdaten unterstützen **Templates**, z. B. `Temperatur: {{ trigger.to_state.state }} °C`.

## Hinweise
* Flows liegen in `.storage/flowbuilder.flows`. Laufende Pausen (Warten) gehen bei einem HA-Neustart verloren.
* Speichern bricht gerade laufende Durchläufe dieses Flows ab und aktiviert die neuen Trigger.
* Endlosschleifen werden nach 500 Schritten gestoppt.

## Tests
```bash
pip install pytest-homeassistant-custom-component home-assistant-frontend
pytest
```
