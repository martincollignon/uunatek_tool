# Zagreb Plotter — Pen Plotter Studio & Letter Writer

A standalone desktop and web application for controlling **UUNA TEK iDraw 2.0 (DrawCore)** and **GRBL v1.1** pen plotters. Built with **Tauri v2**, **React 19**, **TypeScript**, **Fabric.js v7**, and a native **Rust async USB serial** engine — no Python server or Inkscape required.

## Key Features

- **Handwritten Letter Composer**: Compose multi-paragraph letters with 4 built-in single-line **Hershey vector stroke fonts** (*Handwriting Script*, *Calligraphic Italic*, *Classic Serif*, and *Clean Sans*) designed specifically for pen plotters — true single-stroke paths instead of hollow double outlines.
- **Full French & European Character Support**: Built-in single-stroke glyphs for printable ASCII plus accented letters and ligatures (`é è ê ë à â ç ù û ô î ï œ É È À Ç ñ ß`).
- **Natural Handwriting Nuance**: Deterministic seeded `handwritingJitter` adds subtle organic baseline flow, slant, and stroke variation, plus automatic word wrapping and `left` / `center` / `right` alignment.
- **Envelope Addressing & Double-Sided Workflow**: Guided multi-step plotting for Front Side → Flip Paper → Back Side → Envelope (C6, DL, C5, B6, A6, custom sizes).
- **Visual Vector Canvas Editor**: Fabric.js v7 canvas supporting A3, A4, A5, A6, postcards, envelopes, and custom paper sizes, with alignment guides, layers, frames, QR codes, OpenStreetMap vector maps, and image vectorization.
- **Optional AI Line-Art Generation**: Client-side Google Gemini integration (`@google/genai`) to generate clean single-line illustrations directly inside the editor.
- **Native Rust Async USB Serial + GRBL v1.1 Engine**:
  - Non-blocking `serialport` Rust backend (`frontend/src-tauri/src/serial.rs`) with dedicated reader threads and disconnect detection.
  - Web Serial API fallback for Chrome / Edge when running in a browser.
  - Character-counting GRBL v1.1 streaming, real-time Feed Hold (`!`), Cycle Start (`~`), Soft Reset (`Ctrl-X`) emergency stop, Z-axis & Servo pen modes, and pre-plot physical bounds validation.
  - Transform-aware SVG-to-PlotCommand pipeline with Liang-Barsky safety-margin clipping and nearest-neighbor TSP path optimization.
- **Local-First Persistence**: Projects and canvases are stored locally in IndexedDB (`idb`) — works completely offline.

---

## Architecture

```
┌────────────────────────────────────────────────────────────────┐
│                  Tauri v2 Desktop App (or Web)                 │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  React 19 + TypeScript + Zustand + Fabric.js v7          │  │
│  │  • Letter Composer & Hershey Single-Line Stroke Engine   │  │
│  │  • DOM Transform-Aware SVG -> PlotCommands + TSP + Clip  │  │
│  │  • GRBL v1.1 Protocol & Character-Counting Streamer      │  │
│  └──────────────────────────┬───────────────────────────────┘  │
│                             │ Tauri IPC / Events               │
│                             ▼ (or Web Serial API in browser)   │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │  Rust Native Serial Backend (src-tauri/src/serial.rs)    │  │
│  │  • Async spawn_blocking serialport enumeration & I/O     │  │
│  │  • Dedicated reader threads -> serial:data / disconnect  │  │
│  └──────────────────────────┬───────────────────────────────┘  │
└─────────────────────────────┼──────────────────────────────────┘
                              │ USB Serial (115200 baud, GRBL v1.1)
                              ▼
              ┌───────────────────────────────┐
              │  UUNA TEK iDraw 2.0 (DrawCore)│
              │  or compatible GRBL Plotter   │
              └───────────────────────────────┘
```

---

## Prerequisites

- **Node.js 20+** and **npm**
- **Rust toolchain** (1.77.2+, via [rustup](https://rustup.rs/)) — required only for building/running the Tauri v2 desktop app
- **UUNA TEK iDraw 2.0** (DrawCore) or any GRBL v1.1 pen plotter over USB

---

## Getting Started

### 1. Install Dependencies

```bash
cd frontend
npm install
```

### 2. Run in Development Mode

**Desktop App (Tauri v2 + native Rust USB serial — recommended):**
```bash
# From the repository root:
npm run dev
# Or from frontend/:
cd frontend && npm run tauri:dev
```

**Browser-Only Mode (Vite dev server + Web Serial API in Chrome/Edge):**
```bash
cd frontend
npm run dev
```
The web frontend is served at `http://localhost:5173`.

### 3. Run Tests & Type-Checking

```bash
# Run Vitest unit & integration test suite
cd frontend && npm test

# Run TypeScript type-checking
cd frontend && npm run typecheck

# Run Rust backend unit tests
cd frontend/src-tauri && cargo test
```

### 4. Production Build

**Frontend bundle (`frontend/dist/`):**
```bash
cd frontend && npm run build
```

**Standalone Desktop App (`.app` / `.dmg` on macOS, installers on Windows/Linux):**
```bash
# From the repository root:
npm run build
# Or from frontend/:
cd frontend && npm run tauri:build
```

### Optional: Gemini AI Line-Art Key

To enable AI illustration generation, add a `VITE_GEMINI_API_KEY` in `frontend/.env` (or configure it inside the app). See [GEMINI_SETUP.md](GEMINI_SETUP.md) for details.

---

## USB Setup for UUNA TEK iDraw 2.0 / GRBL Plotters

### Supported USB-Serial Hardware

The app automatically detects and prioritizes compatible USB-serial controllers:

| Hardware / Chip | USB VID:PID | Notes |
|---|---|---|
| **UUNA TEK iDraw (DrawCore / CH340K)** | `1A86:8040` | Default iDraw 2.0 controller |
| **WCH CH340 / CH341 / CH9102** | `1A86:7523`, `1A86:5523`, `1A86:55D4`, `1A86:55D3` | Common GRBL boards |
| **FTDI FT232R / FT2232 / FT231X** | `0403:6001`, `0403:6010`, `0403:6015` | Generic GRBL adapters |
| **Silicon Labs CP210x** | `10C4:EA60` | ESP32 / GRBL boards |
| **Arduino / STM32 / ESP32 CDC-ACM** | `2341:0043`, `0483:5740`, `303A:1001` | Standard GRBL controllers |

### Connection & GRBL Settings

- **Baud rate**: `115200` (GRBL v1.1 default)
- **macOS port selection**: Always prefers `/dev/cu.*` over `/dev/tty.*` to avoid dial-in blocking.
- **Pen modes**:
  - **Z-Axis mode** (DrawCore iDraw 2.0 default): `G00 Z0` (pen up) / `G00 Z5` (pen down) + configurable dwell (`G4 P...`).
  - **Servo PWM mode**: `M5` (or `M3 S<up>`) / `M3 S<down>` + configurable dwell for standard servo-lifted GRBL plotters.
- **Paper Placement & Machine Limits**:
  - Place paper flush against the **back-right corner** of the plotter bed `(290, 0)`.
  - Empirically verified physical bounds: `X ∈ [-7, 290] mm`, `Y ∈ [-420, 0] mm` (Y is always `≤ 0`).
  - See [PLOTTER_COORDINATE_SYSTEM.md](PLOTTER_COORDINATE_SYSTEM.md) for full calibration and coordinate math.

---

## Writing & Plotting Letters and Envelopes

1. **Create a Project**: Click **New Project**, choose a paper preset (e.g., **A4** or **A5**), and optionally enable **Double-Sided** and/or **Envelope** (C6, DL, C5, etc.).
2. **Compose Your Letter**:
   - Open the **Letter Composer** in the editor toolbar.
   - Enter your date, salutation, body paragraphs, and sign-off (or pick a template).
   - Select one of the 4 single-line **Hershey stroke fonts** (*Handwriting Script*, *Calligraphic Italic*, *Classic Serif*, *Clean Sans*), set font size in mm, margins, line height, alignment, and optional **Handwriting Jitter** for natural pen movement.
   - Insert onto the canvas as crisp single-stroke vector paths (standard canvas text boxes are also automatically converted to single-line Hershey paths on SVG export).
3. **Address the Envelope** *(optional)*: Switch to the **Envelope** tab or open the **Envelope Dialog** to lay out return and recipient addresses in single-line stroke fonts within safe postal margins.
4. **Preview & Plot**:
   - Click **Plot** to open the Plot Workflow page.
   - Connect your USB plotter (auto-detected or selected from the port dropdown), verify pen height and speed settings, and review the estimated plot time and bounds check.
   - Click **Start Plotting** — the plotter homes (`$H`), moves to the paper origin, and streams G-code smoothly. Use **Pause** (`!`), **Resume** (`~`), or **Emergency Stop** (`Ctrl-X`) at any time.
   - Follow the on-screen prompts to flip the sheet for Side 2 or insert the envelope.

---

## Technology Stack

- **Desktop Runtime**: Tauri v2 (`tauri 2.9`, Rust 2021)
- **Native Serial Backend**: Rust `serialport 4.8` (`frontend/src-tauri/src/serial.rs`)
- **Frontend**: React 19, TypeScript 5.9, Vite 7.3, Zustand 5
- **Canvas & Vectors**: Fabric.js 7, built-in Hershey single-line stroke font engine (`frontend/src/lib/fonts/`)
- **Testing**: Vitest 3 + jsdom (`frontend/src/test/`)
- **Storage & Extras**: IndexedDB (`idb`), Leaflet / OpenStreetMap, `qrcode`, `@google/genai`

---

## Troubleshooting

### Plotter not detected or won't connect
- Verify the plotter is **powered on** (12V power brick connected, not just USB) and the USB cable carries data (not a charge-only cable).
- Close other apps that may hold the serial port open (Inkscape, Universal Gcode Sender, Arduino IDE, LightBurn).
- On **macOS**, CH340/CH340K adapters work with Apple's built-in driver on macOS 14+; on older macOS or Windows, install the WCH CH34x driver.
- On **Linux**, ensure your user is in the `dialout` (or `uucp`) group: `sudo usermod -aG dialout $USER`.

### GRBL Alarm or Homing Error
- Ensure nothing obstructs the X/Y carriage or limit switches before clicking **Home** or **Start Plotting**.
- If the plotter starts in an Alarm state, reconnecting automatically unlocks (`$X`) or you can run a fresh **Home (`$H`)** cycle.

### Text plots as hollow outlines
- Use the **Letter Composer** or any of the built-in **Hershey** single-line stroke fonts. Standard canvas text objects are also converted to single-line Hershey strokes automatically when exporting for plotting.

## License

MIT
