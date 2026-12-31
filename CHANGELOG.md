# Changelog

English | [한국어](CHANGELOG.ko.md)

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
