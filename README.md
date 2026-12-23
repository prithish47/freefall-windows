# Freefall Windows

A Windows desktop assistant inspired by the hands-on computer-use workflow of Skydive, built on the open-source [Freefall](https://github.com/walidboulanouar/freefall) project.

Type or speak a request. Freefall can interpret the current desktop, answer questions, and carry out tasks using the mouse and keyboard. The React interface replaces the original Swift UI in this experimental Windows fork.

![Freefall Windows desktop assistant with its single-prompt interface](assets/windows-desktop.png)

**Experimental source preview.** The Windows desktop UI and native control pipeline are operational. Hosted vision depends on the availability of NVIDIA Build's free API.

## Features

- **Ask** — understand the current screen and respond without posting input.
- **Do it** — use the native Windows controller to navigate apps, type, click, and scroll, with explicit permission for each task.
- **Speak** — dictate a request using the installed Windows speech recognizer. Review the transcribed text before submitting it.
- **Automatic screen scope** — works across apps on the primary display, with no app selection required.
- **Desktop shortcut** — press `Ctrl+Shift+Space` to open Freefall or stop an active task. A floating activity indicator and tray menu remain available while it works.
- **Hosted inference** — NVIDIA Nemotron 3.5 Super VL processes vision requests remotely. Model inference does not require a local GPU.
- **Safety controls** — local safety checks, separate confirmation for risky actions, password-manager masking, and interruption when the user takes control.

## Getting started

### Requirements

- Windows 11 x64
- Git and [Python 3.12 x64](https://www.python.org/downloads/)
- [uv](https://docs.astral.sh/uv/getting-started/installation/) for Python dependency management
- [Rust](https://rustup.rs/) with the `x86_64-pc-windows-msvc` toolchain, Microsoft C++ Build Tools, and a Windows SDK
- [Node.js](https://nodejs.org/) 22.12 or later, with npm
- A free NVIDIA Build API key for hosted vision tasks

### Build from source

Run these commands in PowerShell.

```powershell
git clone --branch windows-desktop https://github.com/prithish47/freefall-windows.git
cd freefall-windows

# Python brain and its hash-locked Windows dependencies
uv venv --python 3.12 .venv
uv pip install --python .venv/Scripts/python.exe --require-hashes --no-deps -r scripts/brain-lock-windows.txt
uv pip install --python .venv/Scripts/python.exe --no-build-isolation --no-deps -e .

# Native Windows client and test fixture
cargo build --locked --manifest-path clients/Cargo.toml -p freefall-windows --bins

# React and Electron desktop application
cd app
npm.cmd ci
npm.cmd run setup
npm.cmd run build
cd ..

# Start Freefall
.\Launch Freefall.bat
```

After the initial build, double-click `Launch Freefall.bat` from the repository root whenever you want to open the application.

### Configure NVIDIA Build

1. Generate a development API key from [Nemotron 3.5 Super VL on NVIDIA Build](https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/build).
2. Launch Freefall and open **Settings**.
3. Paste the key into the masked API key field and select **Save key**.
4. Run **Check NVIDIA** to test text and synthetic-image requests separately.

Freefall stores the key in Windows Credential Manager for your Windows account. The repository contains only the model identifier and endpoint configuration in [`app/nvidia.toml`](app/nvidia.toml).

An offline demo is also available in Settings and works without an API key.

## Using Freefall

1. Open the desktop assistant. Write a request in the prompt or select **Speak** to dictate it.
2. Choose **Ask** for a read-only response or **Do it** for computer control.
3. Review the screen-sharing and control disclosure. Freefall captures the primary display for the approved task.
4. Watch the agent work. Press `Esc` twice, press `Ctrl+Shift+Space`, or use **Stop task** from the system tray to end the run.

### Example requests


- Explain what is visible on my screen.
- Open Notepad and write a short note.
- Help me find the setting I need in this application.

## Architecture

```mermaid
flowchart LR
    UI[React / Electron desktop] <-->|Private IPC| Bridge[Python desktop bridge]
    Bridge -->|Starts| Brain[Freefall Python brain]
    Bridge -->|Starts| Client[Rust Windows client]
    Client <-->|Authenticated loopback WebSocket| Brain
    Brain -->|Vision and text| NVIDIA[NVIDIA Build]
    Brain --> Gate[Local safety checker]
    Client -->|Capture and approved input| Windows[Windows desktop]
```

| Component | Implementation |
| --- | --- |
| Desktop UI | React, Vite, Electron |
| Desktop process integration | `app/desktop/` and `app/desktop_bridge.py` |
| Brain and safety policies | `src/freefall/` |
| Native Windows capture and input | `clients/windows/` |
| Shared session, protocol, and control safeguards | `clients/core/` and `clients/protocol/` |
| Hosted planner | `nvidia/nemotron-3.5-super-vl-120b-a12b` |

Electron manages the prompt, permissions, and task lifecycle. The Python brain streams planner commands from NVIDIA and checks them locally. The Rust client receives approved commands and performs screen capture and native input through Windows APIs.

## Privacy and safety

- Screen frames and task text are sent to NVIDIA after explicit consent. Speech dictation is performed through Windows speech recognition before the resulting text is submitted.
- API credentials are stored in Windows Credential Manager and passed to the brain process. Keep keys out of task prompts and repository files.
- The brain runs on loopback and authenticates its owning client.
- Supported password-manager windows are masked in shared screen frames. Computer control also refuses actions directed at those windows.
- Risky commands require a separate approval, with denial as the default. The original foreground window must still be active after the confirmation.
- The controller operates on the primary display, stops when the user takes over, and releases held input on cancellation or failure. Windows' security boundaries remain in force.

## Project status

| Area | Last verified result |
| --- | --- |
| React desktop interface | Production build and offline GUI demo passed |
| Windows client and shared-core tests | 160 passed |
| Native computer control | Clicked and typed into an isolated Win32 fixture using a loopback mock model |
| Voice input | Local Windows recognizer integration implemented; live microphone test pending |
| NVIDIA text inference | HTTP 200 with a valid key |
| NVIDIA hosted vision | HTTP 503 during direct synthetic-image tests |

The NVIDIA vision error observed on December 23, 2026 was `content safety screening is temporarily unavailable`. Other users reported the same behavior for image-containing requests while text-only requests succeeded. See the [NVIDIA Developer Forum issue](https://forums.developer.nvidia.com/t/nemotron-3-5-super-vl-on-the-hosted-api-every-request-with-an-image-or-video-returns-503-content-safety-screening-is-temporarily-unavailable/392968).

The native action path was verified locally, but the NVIDIA outage prevented a successful hosted vision-driven task. Use **Check NVIDIA** in Settings to retest current availability. A successful text test alongside a vision 503 indicates a different problem from an invalid API key.

## Development

To rebuild after editing the UI:

```powershell
cd app
npm.cmd run build
cd ..
.\Launch Freefall.bat
```

To rerun the native client tests:

```powershell
cargo test --locked --manifest-path clients/Cargo.toml -p freefall-windows -p freefall-client-core --lib
```

See [app/README.md](app/README.md) for the desktop implementation and [CONTRIBUTING.md](CONTRIBUTING.md) for repository conventions.

This fork's React application is distributed from source. The inherited macOS packaging and release scripts need a separate port before they can build the redesigned desktop.

## Credits and license

This project is a Windows-focused modification of [Freefall by Walid Boulanouar and its contributors](https://github.com/walidboulanouar/freefall).

Licensed under the [MIT License](LICENSE).
