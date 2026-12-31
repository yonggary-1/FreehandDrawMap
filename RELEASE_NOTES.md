## What's new in 0.4.0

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
