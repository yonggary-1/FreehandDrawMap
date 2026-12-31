# Changelog

English | [한국어](CHANGELOG.ko.md)

## 0.4.0 (2026-12-28)

Makes the editor usable on slow devices and answers the first round of user feedback.

### Added
- **Sketch mode**: shows only outlines and terrain names (forest, water, mountain and so on). It does no pixel work, so drawing stays quick on slow devices. On by default on tablets.
- **Render button**: in sketch mode the terrain is computed only when you press it. Progress is shown, and you can go back to the sketch at any time.
- A setting to choose between sketching first and rendering as you draw, remembered per device.
- New terrain **Mountain**, with ridges and relief.
- New label **Passage**: looks like stone floor and is named "통로" in the sketch.
- **Save / Load** buttons and **Save as** (makes a copy).
- **Map files** (`.drawmap.json`). They hold only the strokes, so they are small, and they open in both the web and exe editions. If the same map already exists, you choose between opening a copy and overwriting.
- Rendered images are kept on the device and reused the next time (up to about 120 MB).
- Ctrl+S saves right away.

### Changed
- Areas without any strokes skip the distance calculation.
- Areas that are not rendered yet show the sketch instead of a flat color.
- Ground texture no longer visibly repeats on large maps. Maps drawn in earlier versions get a slightly different ground texture; strokes and borders stay the same.
- No external web fonts. The editor looks the same without an internet connection.

### Fixed
- On iPad, zooming enlarged the whole page and pushed the palette and menus off screen. Pinching with fingers or a trackpad now affects the map only. (Not yet confirmed on a real iPad.)
- Reloading in the middle of a save wrongly reported that the map had been changed on another device.

### Speed (development machine, 2 cores, 1 worker)
| Empty 200×200 map | 0.3.1 | 0.4.0 |
|---|---|---|
| First render | 18.1 s | 5.4 s |
| Reopen | 19.0 s | 0.5 s |
| Open as sketch | n/a | 0.5 s |

## 0.3.1 (2026-12-28)

### Changed
- Single-cell grid lines stay visible when zoomed out, and maps larger than 40 cells get a bold line every 10 cells.
- The map size is shown next to its name, and the version in the settings window.

### Fixed
- Changing the cell count in the settings and pressing Enter or Close did not resize the map.

## 0.3.0 (2026-12-28)

### Added
- Maximum map size raised from 40×40 to **200×200 cells**.
- Existing maps can be resized. You choose which side grows or shrinks, and anything cut off comes back when the map is enlarged again.
- **Standalone Windows edition** (`drawmap.exe`). No installation and no password; it can be opened only on that PC. It has no Foundry integration.
- Feedback and bug reports are saved as files.
- Choice of image size (longest side 8000 or 12000 pixels).

### Changed
- The map is split into 10×10-cell areas, and only the visible ones are computed, at the current zoom level.
- The server was rewritten from Node.js to Go. Maps and the password from 0.2.0 keep working.
- The package format for Foundry changed (version 2). **Update the Foundry module as well.**

## 0.2.0 (2026-12-27)

### Added
- The editor moved out of the Foundry module into a **standalone web server** and runs without Foundry.
- Password login, automatic saving, a map list, continuing a map on another device, and conflict detection.
- "Send to Foundry" shows a notice inside Foundry when a map arrives.
- `docker-compose.yml` for Synology Container Manager.

## 0.1.0 (2026-12-27)

First prototype. The editor lives inside a Foundry VTT module.

- Fills the outlines you draw with a pen, finger or mouse: grass, forest, dirt road, sand, water, swamp, snow, lava, stone floor, rock.
- Areas, roads and rivers, walls, doors, eraser, snap to grid.
- Builds vision walls from rock edges and drawn walls, and decides the terrain of each cell.
- Exports to Foundry VTT v13 and v14 scenes (background, tree tiles, walls, doors, terrain regions).
