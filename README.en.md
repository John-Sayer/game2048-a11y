# 2048 — Accessible Edition (game2048-a11y)

[简体中文](README.md) | English

A 2048 game built with the native WeChat Mini Game framework: a single `game.js`, Canvas rendering, portrait orientation, touch input.

It is not a web page wrapped in a mini game. The feedback layer was redesigned around a platform limitation: WeChat Mini Game Canvas has no DOM tree, so TalkBack and VoiceOver cannot read anything.

## Design notes

- **Swipe detection**: project the gesture onto the dominant axis with a 24 px threshold, and recompute on release.
- **Input is locked during the 95 ms animation, but the last swipe is buffered**, so fast consecutive swipes are not lost.
- **Button hit area equals its 54 px visual height**; 10 px horizontal dead zone, 8 px vertical expansion.
- **Numbers are the only information carrier**: the board stays playable without relying on color. High-contrast mode switches to luminance steps plus full outlines.
- **Sound on every action**, including invalid moves, so silence is not mistaken for a freeze.
- **Undo never costs points**, and one step can be undone after game over.
- **Game over is not a dead end**: the panel offers both restart and undo.
- **One announcement funnel**: all announcements go through one function; wiring a third-party TTS only requires assigning `ttsSpeak`; the game logic does not change.

## Run

### WeChat DevTools

1. Open DevTools → Import project → select this directory.
2. Choose **Mini Game**, and use a test AppID (`project.config.json` already contains `touristappid`).
3. Compile.

### Browser preview

Open `index.html` in Chrome or Edge. It is only a preview shell; WeChat uses `game.js` + `game.json` and ignores it.

### Phone on the same LAN

```bash
python serve.py --host 0.0.0.0 --port 2048
```

Then open `http://<your-lan-ip>:2048/` on the phone.

The server listens on `127.0.0.1` by default. With `--host 0.0.0.0`, anyone on the same network can open the page.

## Tests

```bash
node _test_logic.js
```

Covers merge rules in all four directions, one merge per tile per move, no chained merges, invalid moves not scoring or writing undo snapshots, game-over detection (including a full board with no adjacent equal tiles), undo restoration, undo after game over, buffered input, and 1024 + 1024 = 2048.

All tests pass.

## Layout

| Path | Purpose |
|---|---|
| `game.js` | Game logic, rendering, input and sound in one file |
| `game.json` | Mini Game config (portrait, no status bar) |
| `project.config.json` | DevTools project config (`touristappid`) |
| `index.html` | Browser preview shell (optional) |
| `_test_logic.js` | Headless logic tests, `node _test_logic.js` |
| `serve.py` | Local static server for phone preview |

## Known limitations

- WeChat Mini Game has no system TTS. Currently the game uses sound effects plus a large status line. Real speech output requires assigning `ttsSpeak` in `game.js`; `announce()` is already the single funnel.
- Canvas has no DOM, so system screen readers cannot read the board. This is a platform limitation.
- Tested only in WeChat DevTools and Chrome / Edge; other mini-game containers are unverified.

## License

Apache License 2.0. See [NOTICE](NOTICE) for third-party notes.
