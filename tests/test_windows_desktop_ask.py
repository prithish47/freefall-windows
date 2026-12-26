import asyncio

import pytest
from brain_host import as_brain_host
from app.desktop_bridge import task_mode
from freefall.providers.fake import FakeProvider

from test_server import client, frame, send, until


def test_screen_description_selects_ask_but_a_mixed_request_keeps_drive():
    for task in ("Explain what's on my screen", "Explain what’s on my screen.", "Describe my desktop"):
        assert task_mode(task, "drive") == "dry-run"
    assert task_mode("Explain what's on my screen, then open Notepad", "drive") == "drive"
    assert task_mode("Open Notepad and write a short note", "dry-run") == "dry-run"


@pytest.mark.parametrize(
    "answer",
    ["The screen shows a white window.\nThere are no visible controls.", 'type "unexpected text"'],
)
def test_ask_returns_plain_text_without_dispatching_commands(monkeypatch, answer):
    as_brain_host(monkeypatch, "windows")
    planner = FakeProvider(script=answer)
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)

    async def run():
        async with client(platform="windows", capabilities=["desktop.ask", "desktop.apps"]) as (ws, _):
            await send(ws, "input.text.append", text="Explain what's on my screen")
            await until(ws, "say", text=answer)
            await until(ws, "task.updated", state="done")

    asyncio.run(run())
    assert len(planner.calls) == 1
    assert "Answer in clean Markdown" in planner.calls[0]["messages"][0].content


def test_watch_narrates_from_the_first_frame(monkeypatch):
    as_brain_host(monkeypatch, "windows")
    planner = FakeProvider(script="You are reading a web page in Firefox.")
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)

    async def run():
        async with client(platform="windows", capabilities=["desktop.watch", "desktop.apps"]) as (ws, _):
            await send(ws, "input.text.append", text="Watch me")
            await until(ws, "say", text="You are reading a web page in Firefox.")

    asyncio.run(run())
    assert "narrate what they are doing" in planner.calls[0]["messages"][0].content


def test_watch_skips_model_requests_for_unchanged_frames(monkeypatch):
    as_brain_host(monkeypatch, "windows")
    planner = FakeProvider(script="You are reading a web page in Firefox.")
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)

    async def run():
        async with client(platform="windows", capabilities=["desktop.watch"]) as (ws, session):
            wait_for = session.ring.wait_for
            idle = asyncio.Event()

            async def fast_wait(predicate, timeout):
                if timeout != 12.0:
                    return await wait_for(predicate, timeout)
                result = await wait_for(predicate, 0.05)
                if result is None:
                    idle.set()
                return result

            monkeypatch.setattr(session.ring, "wait_for", fast_wait)
            await send(ws, "input.text.append", text="Watch me")
            await until(ws, "say", text="You are reading a web page in Firefox.")
            await ws.send(frame(seq=18))
            await session.ring.wait_for(lambda f: f.seq == 18, 1)
            await asyncio.wait_for(idle.wait(), 1)
            assert len(planner.calls) == 1
            await ws.send(frame(seq=19, color="black"))
            async with asyncio.timeout(1):
                while len(planner.calls) < 2:
                    await asyncio.sleep(0.01)

    asyncio.run(run())


def test_ask_reports_an_empty_model_reply_on_the_first_call(monkeypatch):
    as_brain_host(monkeypatch, "windows")
    planner = FakeProvider(script=" \n")
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)

    async def run():
        async with client(platform="windows", capabilities=["desktop.ask"]) as (ws, _):
            await send(ws, "input.text.append", text="Explain what's on my screen")
            data = await until(ws, "error", code="error")
            assert "returned no text" in data["message"]

    asyncio.run(run())
    assert len(planner.calls) == 1
