## What's new in 0.3.0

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
