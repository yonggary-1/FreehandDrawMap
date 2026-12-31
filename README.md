English | [한국어](README.ko.md)

# FreehandDrawMap

FreehandDrawMap (펜 지도 제작기) is a map editor for tabletop RPGs: draw outlines freehand with a pen or finger, and it fills them in with forests, rivers, caves and other terrain. It was made so that a game master can produce large battle maps quickly from a few strokes, without drawing skills or paid asset packs. The terrain comes from procedural generation, not AI, so the same strokes always give the same map.

The user interface is in Korean only.

## Features

- Draw areas, roads and rivers, walls and doors; terrain, trees and shadows are filled in.
- Maps from 6×6 to 40×40 cells.
- Save the map as an image (JPG).
- Send the map to Foundry VTT as a scene with background, tree tiles, walls, doors and terrain regions.

## Requirements

- Foundry VTT v13 or v14. Tested only against a mock of the Foundry API, not a real installation.
- Browser: a current Safari, Chrome or Edge.

## Installation

1. Unzip `drawmap-0.1.0.zip` and put the `drawmap` folder in Foundry's `Data/modules` folder.
2. Restart Foundry and enable the module in your world.
3. Open the editor from the buttons in the Scenes tab.

## Usage

1. Pick a terrain in the palette and a tool: area, road/river, wall, door or eraser.
2. Draw with a pen, finger or mouse. Two fingers move and zoom the map; a two-finger tap undoes.

## Source

- `editor/core.js`: the generation algorithm. It does not depend on the screen, so it can be ported to other platforms.
- `editor/app.js`, `index.html`: pen input, display and saving.
- `scripts/`: scene creation in Foundry.
- No third-party libraries are used.
- Changes between versions: [CHANGELOG.md](CHANGELOG.md)

## License

No license has been chosen yet, so all rights are reserved for now.
