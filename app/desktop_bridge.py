"""Private stdio bridge between the React desktop app and Freefall's native client."""

import json
import base64
import io
import os
from pathlib import Path
import queue
import re
import secrets
import socket
import subprocess
import sys
import threading
import time

from freefall.config import DEFAULT_KEY_ENVS

ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "clients" / "target" / "debug"
CLIENT = BIN / "freefall-windows.exe"
FIXTURE = BIN / "freefall-fixture.exe"
CONFIG = ROOT / "app" / "nvidia.toml"
PROVIDERS = json.loads((ROOT / "app" / "vision-providers.json").read_text(encoding="utf-8"))
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
FIXTURE_TASK = (
    "Describe the captured window's visible layout, the button label, its position "
    "relative to both fields, and whether the second field is masked. Do not click, "
    "type or modify anything. Reply with your observations and finish."
)
WATCH_TASK = (
    "Watch the screen and narrate what the user is doing. "
    "This is observation only: never click, type or change anything."
)
SCREEN_DESCRIPTION = re.compile(
    r"(?:please )?(?:explain|describe|tell me) (?:what(?:'?s| is) (?:visible )?on "
    r"(?:my|the|this) (?:screen|desktop)|(?:my|the|this) (?:screen|desktop))"
)


def task_mode(task, requested):
    if not isinstance(task, str):
        return requested
    text = " ".join(task.lower().replace("’", "'").split()).rstrip(".?!")
    return "dry-run" if SCREEN_DESCRIPTION.fullmatch(text) else requested


def emit(event, **data):
    print(json.dumps({"event": event, **data}, ensure_ascii=True), flush=True)


def select_provider(request):
    name = request.get("provider", "nvidia")
    if not isinstance(name, str) or name not in PROVIDERS:
        raise ValueError("Choose a supported vision provider.")
    return PROVIDERS[name]


def read_key(provider):
    import pywintypes
    import win32cred

    try:
        credential = win32cred.CredRead(provider["credential"], win32cred.CRED_TYPE_GENERIC, 0)
    except pywintypes.error as exc:
        if exc.winerror == 1168:
            return os.environ.get("NVIDIA_API_KEY", "").strip() if provider is PROVIDERS["nvidia"] else ""
        raise RuntimeError(f"Windows Credential Manager returned error {exc.winerror}.") from None
    blob = credential["CredentialBlob"]
    return (blob.decode("utf-16-le") if isinstance(blob, bytes) else blob).strip()


def save_key(provider, key):
    import pywintypes
    import win32cred

    if not isinstance(key, str) or not key.strip() or len(key) > 1024 or any(c.isspace() for c in key.strip()):
        raise ValueError(f"Enter a valid {provider['name']} API key.")
    try:
        win32cred.CredWrite(
            {
                "Type": win32cred.CRED_TYPE_GENERIC,
                "TargetName": provider["credential"],
                "UserName": provider["name"],
                "CredentialBlob": key.strip(),
                "Persist": win32cred.CRED_PERSIST_LOCAL_MACHINE,
            },
            0,
        )
    except pywintypes.error as exc:
        raise RuntimeError(f"Could not save the key (Windows error {exc.winerror}).") from None


def clean_env():
    excluded = {name for names in DEFAULT_KEY_ENVS.values() for name in names} | {"NVIDIA_API_KEY", "GROQ_API_KEY"}
    return {
        name: value for name, value in os.environ.items() if not name.startswith("FREEFALL_") and name not in excluded
    }


def apps():
    if not CLIENT.is_file():
        raise RuntimeError("The native Windows client is missing. Build it first.")
    result = subprocess.run(
        [str(CLIENT), "--list-apps"],
        cwd=ROOT,
        env=clean_env(),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=10,
        creationflags=NO_WINDOW,
        check=True,
    )
    hidden = {"electron.exe", "freefall.exe", "freefall-fixture.exe", "freefall-windows.exe"}
    return [line for line in result.stdout.splitlines() if line.lower() not in hidden]


def ollama_setup_issue(provider):
    import httpx

    endpoint = provider["endpoint"].removesuffix("/v1")
    try:
        response = httpx.post(f"{endpoint}/api/show", json={"model": provider["model"]}, timeout=3, trust_env=False)
        if response.status_code == 404:
            return f"Run ollama pull {provider['model']} and check again."
        response.raise_for_status()
        info = response.json()
    except (httpx.HTTPError, ValueError):
        return "Start Ollama on this computer and check again."
    if (
        not isinstance(info, dict)
        or info.get("remote_model")
        or info.get("remote_host")
        or "vision" not in (info.get("capabilities") or [])
    ):
        return f"Install the local vision model with ollama pull {provider['model']}."
    return ""


def diagnose(provider):
    """Probe the selected provider using synthetic data."""
    import httpx
    from PIL import Image, ImageDraw, ImageFont

    hosted = "credential" in provider
    key = read_key(provider) if hosted else ""
    if hosted and not key:
        raise ValueError(f"Add your {provider['name']} key first.")
    if not hosted and (issue := ollama_setup_issue(provider)):
        raise ValueError(issue)
    image = Image.new("RGB", (250, 100), "white")
    ImageDraw.Draw(image).text((20, 30), "FREEFALL TEST", fill="black", font=ImageFont.load_default(size=28))
    buffer = io.BytesIO()
    image.save(buffer, "JPEG")
    url = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode()
    result = {}
    headers = {"Authorization": f"Bearer {key}"} if hosted else {}
    options = dict(provider.get("probeOptions", {}))
    if "reasoningEffort" in provider:
        options["reasoning_effort"] = provider["reasoningEffort"]
    with httpx.Client(
        base_url=provider["endpoint"], headers=headers, timeout=30 if hosted else 120, trust_env=hosted
    ) as http:
        for name, body in (
            ("text", "Reply with the word READY."),
            (
                "vision",
                [
                    {"type": "text", "text": "Read the words in this test image."},
                    {"type": "image_url", "image_url": {"url": url}},
                ],
            ),
        ):
            try:
                response = http.post(
                    "/chat/completions",
                    json={
                        "model": provider["model"],
                        "messages": [{"role": "user", "content": body}],
                        "max_tokens": 300,
                        "stream": False,
                        **options,
                    },
                )
                try:
                    payload = response.json()
                except ValueError:
                    payload = {}
                if response.is_success:
                    choices = payload.get("choices") or []
                    answer = choices[0].get("message", {}).get("content") if choices else None
                    expected = "READY" if name == "text" else "FREEFALL TEST"
                    verified = isinstance(answer, str) and expected in " ".join(answer.upper().split())
                    note = "Working" if verified else "The model did not return the expected answer."
                else:
                    error = payload.get("error", "Request failed")
                    note = error.get("message", "Request failed") if isinstance(error, dict) else str(error)
                    verified = False
                if key:
                    note = str(note).replace(key, "[redacted]")
                result[name] = {"status": response.status_code, "message": str(note)[:220], "verified": verified}
            except httpx.HTTPError:
                result[name] = {"status": 0, "message": "Connection failed or timed out", "verified": False}
    return result


def dictate():
    """One short utterance using the installed Windows speech recognizer."""
    powershell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    program = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$recognizers = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()
if ($recognizers.Count -eq 0) { throw 'No local speech recognizer installed' }
$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizers[0])
try {
    $recognizer.SetInputToDefaultAudioDevice()
    $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $result = $recognizer.Recognize([TimeSpan]::FromSeconds(10))
    if ($null -ne $result) { ConvertTo-Json -InputObject $result.Text -Compress }
    else { ConvertTo-Json -InputObject '' -Compress }
} finally { $recognizer.Dispose() }
"""
    result = subprocess.run(
        [str(powershell), "-NoProfile", "-NonInteractive", "-Command", program],
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=22,
        creationflags=NO_WINDOW,
        env=clean_env(),
    )
    if result.returncode:
        raise RuntimeError(
            "Windows speech recognition is unavailable. Check your microphone and installed speech language."
        )
    text = json.loads(result.stdout.strip())
    return text if isinstance(text, str) else ""


def stop(process):
    if process is not None and process.poll() is None:
        process.terminate()
        process.wait(timeout=5)


def read_output(process, callback):
    for line in process.stdout:
        callback(line.rstrip("\r\n"))


def watch_controls(cancel, replies):
    # Only the launcher can write approval messages to this private pipe.
    # EOF is Stop and is forwarded to the native client, never as an approval.
    pending = b""
    try:
        while chunk := os.read(sys.stdin.fileno(), 4096):
            pending += chunk
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if (
                    isinstance(message, dict)
                    and isinstance(message.get("confirm_id"), str)
                    and isinstance(message.get("approved"), bool)
                ):
                    replies.put({"confirm_id": message["confirm_id"], "approved": message["approved"]})
    finally:
        cancel.set()


def finish_client(client, brain):
    """Close the GUI control pipe and let Rust release every held input."""
    if client is None or client.poll() is not None:
        return
    if client.stdin is not None and not client.stdin.closed:
        client.stdin.close()
    try:
        client.wait(timeout=10)
    except subprocess.TimeoutExpired:
        # Disconnect the brain as an additional stop. Never terminate the input
        # process mid-command, as its Drop guard must release held keys/buttons.
        stop(brain)
        emit("stage", message="Stopping safely; waiting for Windows")
        client.wait()


def wait_ready(brain, port, cancel, notes):
    for _ in range(150):
        if cancel.is_set():
            return False
        if brain.poll() is not None:
            raise RuntimeError("The brain exited. " + " ".join(notes[-4:]))
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                return True
        except OSError:
            time.sleep(0.2)
    raise RuntimeError("The local brain did not start within 30 seconds.")


def run_task(request):
    kind = request.get("kind")
    target = "__display__"
    task = request.get("task", "")
    mode = task_mode(task, request.get("mode", "dry-run")) if kind == "task" else "dry-run"
    if kind not in {"task", "verify", "demo", "watch"}:
        raise ValueError("Unknown task type.")
    if kind != "demo" and request.get("consent") is not True:
        raise ValueError("Screen-sharing consent is required.")
    if mode not in {"dry-run", "drive"}:
        raise ValueError("Unknown task mode.")
    if mode == "drive" and request.get("control_consent") is not True:
        raise ValueError("Computer control requires your permission.")
    if kind == "task" and (not isinstance(task, str) or not task.strip() or len(task) > 4000):
        raise ValueError("Enter a task of 1–4000 characters.")
    if not CLIENT.is_file() or (kind == "verify" and not FIXTURE.is_file()):
        raise RuntimeError("The Windows client or vision-test fixture is missing.")
    provider = select_provider(request)
    hosted = "credential" in provider
    key = read_key(provider) if kind != "demo" and hosted else ""
    if kind != "demo":
        if hosted and not key:
            raise ValueError(f"Add your {provider['name']} key in Settings first.")
        if not hosted and (issue := ollama_setup_issue(provider)):
            raise ValueError(issue)

    env = clean_env()
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    url = f"ws://127.0.0.1:{port}/v1/session"
    env.update(
        FREEFALL_OWNER_TOKEN=secrets.token_hex(32),
        FREEFALL_OWNER_BRAIN=url,
        FREEFALL_OPENAI_COMPATIBLE_BASE_URL=provider["endpoint"],
    )
    brain_env = dict(env, FREEFALL_EXIT_WITH_APP="1")
    if key:
        brain_env["OPENAI_COMPATIBLE_API_KEY"] = key
    if "reasoningEffort" in provider:
        brain_env["FREEFALL_REASONING_EFFORT"] = provider["reasoningEffort"]
    if "maxTokens" in provider:
        brain_env["FREEFALL_MAX_TOKENS"] = str(provider["maxTokens"])
    cancel = threading.Event()
    replies = queue.Queue()
    threading.Thread(target=watch_controls, args=(cancel, replies), daemon=True).start()

    brain = client = fixture = None
    notes = []
    try:
        emit("stage", message="Starting the local brain")
        command = [
            sys.executable,
            "-u",
            "-m",
            "freefall",
            "serve",
            "--config",
            str(CONFIG),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--only-named-hosted",
        ]
        spec = "fake:demo" if kind == "demo" else f"openai-compatible:{provider['model']}"
        command += ["--provider", spec]
        brain = subprocess.Popen(
            command,
            cwd=ROOT,
            env=brain_env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=NO_WINDOW,
        )
        del brain_env

        def brain_note(line):
            notes.append(line.replace(key, "[redacted]") if key else line)
            del notes[:-20]

        threading.Thread(target=read_output, args=(brain, brain_note), daemon=True).start()
        if not wait_ready(brain, port, cancel, notes):
            emit("done", status="stopped")
            return
        if kind == "verify":
            fixture = subprocess.Popen(
                [str(FIXTURE)], cwd=ROOT, env=env, stdout=subprocess.PIPE, text=True, creationflags=NO_WINDOW
            )
            if not fixture.stdout.readline().startswith("ready pid="):
                raise RuntimeError("The vision-test window did not open.")
            task, target = FIXTURE_TASK, "freefall-fixture"
        elif kind == "demo":
            task = "Show me a dry run"
        elif kind == "watch":
            task = WATCH_TASK
        if cancel.is_set():
            emit("done", status="stopped")
            return

        seconds = 240
        if kind == "watch":
            try:
                seconds = min(7200, max(10, int(request.get("seconds", 1800))))
            except (TypeError, ValueError):
                seconds = 1800
        command = [
            str(CLIENT),
            "--brain",
            url,
            "--mode",
            mode,
            "--seconds",
            str(seconds),
            "--text",
            task,
            "--desktop",
            "--yes",
        ]
        if kind == "watch":
            command.append("--watch")
        if kind == "demo":
            command.append("--fake")
        else:
            if target != "__display__":
                command += ["--private", target]
        emit("stage", message="Running the offline demo" if kind == "demo" else "Reading your screen")
        client = subprocess.Popen(
            command,
            cwd=ROOT,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=NO_WINDOW,
        )

        def client_note(line):
            if key:
                line = line.replace(key, "[redacted]")
            if line.startswith("desktop.confirm: "):
                try:
                    data = json.loads(line.removeprefix("desktop.confirm: "))
                    emit("confirm", **data)
                except ValueError:
                    pass
                return
            if line.startswith("desktop.status: "):
                emit("stage", message=line.removeprefix("desktop.status: "))
                return
            if line.startswith("desktop.answer: "):
                try:
                    answer = json.loads(line.removeprefix("desktop.answer: "))
                    if isinstance(answer, str):
                        emit("line", message=f"say: {answer}")
                except ValueError:
                    pass
                return
            emit("line", message=line)

        reader = threading.Thread(target=read_output, args=(client, client_note), daemon=True)
        reader.start()
        while client.poll() is None and not cancel.wait(0.1):
            try:
                while True:
                    answer = replies.get_nowait()
                    client.stdin.write(json.dumps(answer) + "\n")
                    client.stdin.flush()
            except queue.Empty:
                pass
            except (BrokenPipeError, OSError):
                cancel.set()
                break
        if cancel.is_set():
            finish_client(client, brain)
            reader.join(timeout=2)
            emit("done", status="stopped")
        else:
            reader.join(timeout=3)
            if client.returncode:
                emit("done", status="error", message="The task stopped. See the activity log for details.")
            else:
                emit("done", status="complete")
    finally:
        finish_client(client, brain)
        stop(fixture)
        if brain is not None and brain.stdin is not None:
            brain.stdin.close()
        stop(brain)


def main():
    try:
        request = json.loads(sys.stdin.readline())
        action = request.get("action")
        if action == "status":
            provider = select_provider(request)
            hosted = "credential" in provider
            issue = "" if hosted else ollama_setup_issue(provider)
            configured = bool(read_key(provider)) if hosted else not issue
            emit(
                "result",
                configured=configured,
                issue=issue,
                nativeReady=CLIENT.is_file(),
                mode=task_mode(request.get("task"), request.get("mode")),
            )
        elif action == "save-key":
            provider = select_provider(request)
            if "credential" not in provider:
                raise ValueError("Ollama runs without an API key.")
            save_key(provider, request.get("key"))
            emit("result", configured=True)
        elif action == "list-apps":
            emit("result", apps=apps())
        elif action == "diagnose":
            provider = select_provider(request)
            emit("result", **diagnose(provider))
        elif action == "dictate":
            emit("result", text=dictate())
        elif action == "run":
            run_task(request)
        else:
            raise ValueError("Unknown desktop action.")
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
        emit("error", message=str(exc))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
