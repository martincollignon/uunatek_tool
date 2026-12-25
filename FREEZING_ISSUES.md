# App Freezing Issues — Root Causes & Permanent Fixes

## Status: Resolved

All UI freezing and main-thread stall issues in the Zagreb Plotter Tauri desktop app have been identified and permanently resolved. This document records the real root causes and the architectural fixes now in place so regressions are prevented.

---

## Root Causes & Fixes

### 1. Synchronous `system_profiler` Main-Thread Freeze in `tauri-plugin-serialplugin`

**Root Cause:**
Previously, the desktop app relied on `tauri-plugin-serialplugin` for USB serial port enumeration and I/O. On macOS, enumerating ports through that plugin invoked synchronous system queries (`system_profiler` / blocking serial calls) on the main/UI thread. Whenever port listing or hardware polling ran (e.g., every 2–5 seconds while disconnected), the entire Tauri WebView froze for hundreds of milliseconds to several seconds.

**Permanent Fix:**
Replaced `tauri-plugin-serialplugin` completely with a dedicated native Rust async serial backend in [`frontend/src-tauri/src/serial.rs`](frontend/src-tauri/src/serial.rs) built directly on `serialport = "4.8"`:
- All port enumeration (`serial_list_ports`), opening (`serial_open`), closing (`serial_close`), writing (`serial_write`), and control-line updates (`serial_set_control_lines`) run off the main thread via `tauri::async_runtime::spawn_blocking`.
- Each open serial port spawns a dedicated background `serial-reader-*` OS thread with a 50ms read timeout that emits non-blocking `serial:data` and `serial:disconnect` Tauri events to the frontend.
- On macOS, `/dev/cu.*` callout ports are automatically preferred over `/dev/tty.*` dial-in ports, and virtual system ports (`Bluetooth-Incoming-Port`, `debug-console`, `wlan-debug`) are filtered out.
- `TauriSerialConnection` ([`frontend/src/lib/serial/TauriSerialConnection.ts`](frontend/src/lib/serial/TauriSerialConnection.ts)) communicates exclusively through these async IPC commands and event listeners with line-buffered GRBL v1.1 parsing and isolated `?` status queries.

---

### 2. Duplicate Auto-Connect & Port-Polling Races (`App.tsx` vs `PlotterControls.tsx`)

**Root Cause:**
Both `App.tsx` (at application root) and `PlotterControls.tsx` (on the Plot page) independently initialized the plotter store, enumerated serial ports, and triggered automatic connection attempts on overlapping timers. Combined with aggressive auto-reconnect after manual disconnects, this caused concurrent `open` / `close` calls on the same USB port, port-in-use errors, and reconnect loops.

**Permanent Fix:**
- `PlotterService.connect()` ([`frontend/src/lib/plotter/PlotterService.ts`](frontend/src/lib/plotter/PlotterService.ts)) enforces an in-flight `_connectPromise` concurrency guard so duplicate connect requests coalesce cleanly instead of fighting over the serial port.
- Intentional manual `PlotterService.disconnect()` sets `_isManualDisconnect = true`, clears `_lastPort = null`, and suppresses auto-reconnection completely.
- `TauriSerialConnection.disconnect()` sets `_isClosing = true` before closing the Rust handle so intentional disconnects never emit spurious unexpected `onDisconnect` / auto-reconnect cascades.
- `App.tsx` performs a single debounced (1s), one-time auto-connect attempt guarded by `hasAttemptedAutoConnect`, while `PlotterControls.tsx` avoids competing auto-connect races and keeps manual port refresh non-blocking.

---

### 3. Drag-Time Alignment Guide `object:added` History Serialization Freeze

**Root Cause:**
In `FabricCanvas.tsx`, dynamic snap/alignment guide lines (`alignmentGuide` / `staticGuide`) are added and removed continuously on every mouse-move frame while dragging an object on the canvas. Because the canvas undo/redo history and dirty-state listeners subscribed to `object:added` and `object:removed` without filtering out temporary guides and boundary helpers, every single pixel of drag movement triggered a full `canvas.toJSON()` serialization — freezing the editor during drag operations, especially on letter canvases containing thousands of vector stroke points.

**Permanent Fix:**
- Ignored non-user helper objects (`alignmentGuide`, `staticGuide`, `canvas-boundary`, `safety-boundary`, and `excludeFromExport: true` objects) in `object:added` / `object:removed` history snapshots and dirty-state handlers.
- History snapshots now only run on genuine user mutations, keeping object dragging smooth at 60fps even on dense multi-paragraph Hershey letter layouts.

---

### 4. Heavy Pretty-Printed JSON Logging in `useCanvasSave.ts`

**Root Cause:**
On every manual save and every 2-second debounced auto-save, `useCanvasSave.ts` serialized the entire Fabric canvas and logged `JSON.stringify(json, null, 2)` to `console.log`. For canvases containing handwritten Hershey letters, OpenStreetMap paths, or hatched illustrations, formatting and printing multi-megabyte pretty-printed JSON strings synchronously blocked the JavaScript main thread and inflated WebView console memory.

**Permanent Fix:**
- Eliminated synchronous pretty-printed full-canvas `JSON.stringify(json, null, 2)` console dumps from both manual save and auto-save paths so IndexedDB saves remain lightweight and non-blocking.

---

### 5. Supporting Safeguards (Retained)

- **Cached Tauri Environment Detection**: `isTauriEnvironment()` in `TauriSerialConnection.ts` caches its detection result so repeated serial checks incur zero overhead or console spam.
- **Stable React/Zustand Effects**: Store actions are referenced cleanly without creating render/effect loops across `HomePage`, `EditorPage`, `PlotPage`, and `PlotterControls`.
- **Real Canvas Element for Offscreen Fabric Instances**: Temporary Fabric canvases always wrap a real `document.createElement('canvas')` element rather than `null`.

---

## Verification & Regression Testing

Run the automated test suites to verify serial lifecycle handling, disconnect/reconnect suppression, GRBL streaming, and SVG/Hershey pipelines:

```bash
# Frontend unit & integration tests (Vitest)
cd frontend && npm test

# TypeScript strict type-checking
cd frontend && npm run typecheck

# Native Rust serial backend unit tests
cd frontend/src-tauri && cargo test
```

### Manual Smoke Checklist (Desktop App)

- [ ] Launch `npm run dev` — app opens immediately with responsive UI even with no plotter plugged in.
- [ ] Drag a dense multi-paragraph Hershey letter across the canvas — alignment guides snap smoothly with no stutter.
- [ ] Wait through auto-save — no UI hitch or huge console JSON dump.
- [ ] Plug in iDraw 2.0 / GRBL plotter — port appears without freezing, connects cleanly once.
- [ ] Click **Disconnect** — stays disconnected and does not auto-reconnect in a loop.
- [ ] Unplug USB cable mid-session — `serial:disconnect` event fires cleanly and updates UI status without hanging.
