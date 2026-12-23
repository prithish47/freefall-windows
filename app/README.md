# Freefall desktop for Windows

The React interface is hosted in an Electron desktop window. It starts the Python brain and existing Rust Windows client for each task. The renderer communicates with the local bridge through a narrow, isolated IPC interface.

## Standard use

1. Double-click `Launch Freefall.bat` from the repository root.
2. Open Settings, paste your free NVIDIA Build API key, and save it. Your key is stored in Windows Credential Manager under `Freefall Local NVIDIA Build`.
3. Type a request or use **Speak**, which uses the installed local Windows speech recognizer. Choose **Ask** for a screen-only response or **Do it** to let Freefall click and type. Read and accept the permission dialog.
4. The assistant moves out of the way while it works on the primary display. Press Esc twice, Ctrl+Shift+Space, or choose **Stop task** from the tray menu to end a run. The same shortcut opens the assistant when idle.

Desktop control uses Freefall's native Drive mode with an authenticated local brain and live stop channel. Risky commands require a separate approval and the original foreground window must still be active after the approval. The password-manager protection remains enabled. **Offline demo** uses fake backends without a key or screen capture. **Vision test** shares only the project's harmless Win32 fixture with NVIDIA. **Check NVIDIA** runs text and synthetic-image requests to distinguish authentication from vision availability.

## Development on Windows

Install the repository's Python 3.12 brain environment and Rust Windows client as documented in `CONTRIBUTING.md` and `clients/windows/README.md`. Then:

```powershell
cd app
npm.cmd ci
npm.cmd run setup
npm.cmd run build
npm.cmd start
```

The application layout lives in `src/main.jsx` and `src/styles.css`. `desktop/main.cjs` owns the window, consent dialog, tray, global shortcut, and child process lifecycle. `desktop_bridge.py` manages Windows Credential Manager, the authenticated loopback brain, and the native client for Ask and Do it. `nvidia.toml` is the model configuration and contains no credentials.

The former Swift UI has been removed. The macOS app build and DMG packaging scripts require a separate port before they can build again.
