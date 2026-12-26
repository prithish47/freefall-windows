# Freefall desktop for Windows

The React interface is hosted in an Electron desktop window. It starts the Python brain and existing Rust Windows client for each task. The renderer communicates with the local bridge through a narrow, isolated IPC interface.

## Standard use

1. Double-click `Launch Freefall.bat` from the repository root.
2. Open **Settings → Vision provider**. For regular use without a hosted quota, start Ollama, run `ollama pull qwen3.5:4b`, and select **Ollama (local)**. For NVIDIA Build or Groq, save that provider's API key in Settings. Freefall stores the keys separately in Windows Credential Manager.
3. Type a request or use **Speak**, which uses the installed local Windows speech recognizer. Choose **Ask** for a screen-only response or **Do it** to let Freefall click and type. Read and accept the permission dialog.
4. The assistant moves out of the way while it works on the primary display. Press Esc twice, Ctrl+Shift+Space, or choose **Stop task** from the tray menu to end a run. The same shortcut opens the assistant when idle.

Full-screen tasks can use the open app list and the active window title. In **Do it**, Freefall can bring an open app forward and launch Visual Studio Code, Notepad, or File Explorer from their standard Windows installs.

**Ask** replies about the screen without running a control plan. A request like “Explain what’s on my screen” uses Ask even if you click **Do it**.

**Watch** narrates changes on the primary display for up to 30 minutes. It uses the selected vision provider and posts no mouse or keyboard input. The Stop button ends narration and screen sharing.

Desktop control uses Freefall's native Drive mode with an authenticated local brain and live stop channel. Risky commands require a separate approval and the original foreground window must still be active after the approval. The password-manager protection remains enabled. **Offline demo** uses fake backends without a key or screen capture. **Vision test** captures only the project's harmless Win32 fixture for the selected provider. The connection check sends text and a synthetic image.

## Development on Windows

Install the repository's Python 3.12 brain environment and Rust Windows client as documented in `CONTRIBUTING.md` and `clients/windows/README.md`. Then:

```powershell
cd app
npm.cmd ci
npm.cmd run setup
npm.cmd run build
npm.cmd start
```

The application layout lives in `src/main.jsx` and `src/styles.css`. `desktop/main.cjs` owns the window, consent dialog, tray, global shortcut, and child process lifecycle. `desktop_bridge.py` manages Windows Credential Manager, the authenticated loopback brain, and the native client for Ask and Do it. `vision-providers.json` defines the supported models and endpoints. `nvidia.toml` supplies the desktop brain defaults.

The former Swift UI has been removed. The macOS app build and DMG packaging scripts require a separate port before they can build again.
