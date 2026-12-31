English | [한국어](README.ko.md)

# FreehandDrawMap

FreehandDrawMap (펜 지도 제작기) is a map editor for tabletop RPGs: draw outlines freehand with a pen or finger, and it fills them in with forests, rivers, caves and other terrain. It was made so that a game master can produce large battle maps quickly from a few strokes, without drawing skills or paid asset packs. The terrain comes from procedural generation, not AI, so the same strokes always give the same map.

The user interface is in Korean only.

## Features

- Draw areas, roads and rivers, walls and doors; terrain, trees and shadows are filled in.
- Maps from 6×6 to 200×200 cells. They can be resized later.
- Sketch mode: draw with outlines and terrain names only, then finish with the Render button.
- Save the map as an image (JPG) or as a small map file that other devices can open.
- Send the map to Foundry VTT as a scene with background, tree tiles, walls, doors and terrain regions (server edition).

## Two editions

| | Standalone Windows edition | Server edition |
|---|---|---|
| File | `drawmap.exe` | `drawmap-server-0.4.0.zip` |
| Where it runs | On that PC only | On a NAS, opened from tablets and PCs |
| Password | None | Set on first visit |
| Foundry integration | No | Yes |

## Requirements

- Standalone edition: 64-bit Windows 10 or 11, with Edge or Chrome. So far it has been tested under Wine, not on real Windows.
- Server edition: Docker on a 64-bit Intel/AMD NAS (written for Synology Container Manager). There is no ARM build.
- Browser: a current Safari, Chrome or Edge.
- Foundry VTT (optional): v13 or v14. Tested only against a mock of the Foundry API.

## Installation

**Standalone Windows edition**

1. Put `drawmap.exe` in an empty folder and run it. Maps are saved in the `drawmap-data` folder next to it.
2. The program is not code-signed. If "Windows protected your PC" appears, choose More info > Run anyway.
3. Closing the window leaves the program running. To quit, right-click its icon in the notification area and choose 종료 (Quit).

**Server edition (Synology)**

1. Unzip `drawmap-server-0.4.0.zip` and upload the `drawmap-server` folder to the `docker` shared folder.
2. In Container Manager, create a project from that folder with the included `docker-compose.yml`.
3. Open `http://NAS-address:30100` and set a password.
4. For Foundry, install the module from `http://NAS-address:30100/foundry/module.json`.

When updating, keep the `data` folder: it holds your maps and password.

> Do not open the server port to the internet. It uses plain, unencrypted http. From outside your home, connect through a VPN such as Tailscale.

## Usage

1. Pick a terrain in the palette and a tool: area, road/river, wall, door or eraser.
2. Draw with a pen, finger or mouse. Two fingers move and zoom the map; a two-finger tap undoes.
3. In sketch mode, press 렌더 (Render) to finish the map.
4. Use 저장 (Save) and 불러오기 (Load), or 그림 저장 / Foundry로 to export.

## Source

- `web/editor/core.js`: the generation algorithm. It does not depend on the screen, so it can be ported to other platforms.
- `web/editor/app.js`, `index.html`: pen input, display and saving.
- `server.go`, `desktop.go`, `tray_windows.go`: server and Windows edition. `web/foundry/`: the Foundry module. `server/`: files for the NAS package.
- `build.sh` builds both editions on Linux. It needs Go 1.24, gcc and `x86_64-w64-mingw32-windres`.
- No third-party libraries are used.
- Changes between versions: [CHANGELOG.md](CHANGELOG.md)

## License

No license has been chosen yet, so all rights are reserved for now.
