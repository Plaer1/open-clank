"""Transient files and demo model dispatch, no account or real model required."""
from io import BytesIO
import shutil

from fastapi import FastAPI
import httpx
import pytest
from PIL import Image
from pypdf import PdfReader, PdfWriter

from routes import learning_artifact_routes as routes
from src.openclank.learning_runtime import LearningRuntime, WorkerScope
from src.openclank.learning_visual import render_source


def test_rotated_scan_and_revocation():
    if not all(shutil.which(command) for command in ("pdfinfo", "pdftotext", "pdftoppm")):
        pytest.skip("Requires Poppler")
    scan = BytesIO()
    Image.new("RGB", (100, 200), "blue").save(scan, "PDF")
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.add_page(PdfReader(scan).pages[0].rotate(90))
    data = BytesIO()
    writer.write(data)
    def render(check):
        return render_source(data.getvalue(), page=2, query="needle", current=check)
    result = render(lambda: True)
    assert (result["page"], result["pages"], result["rotation"]) == (2, 2, 90)
    assert result["width"] > result["height"] and not result["text"].strip() and not result["hits"]
    with pytest.raises(PermissionError):
        render(iter([True, True, False]).__next__)


@pytest.mark.asyncio
async def test_demo_claim_and_account(tmp_path, monkeypatch):
    calls = []
    runtime = LearningRuntime(tmp_path/"jobs.db")
    async def complete(role, **kwargs):
        calls.append(role)
        return '{"title":"Sample"}'
    monkeypatch.setattr(routes.learning_roles, "complete_role", complete)
    monkeypatch.setattr(routes, "worker_runtime", lambda: runtime)
    monkeypatch.setattr(routes, "learning_worker_context", lambda *a, **kw: (WorkerScope("id", "", "chat", 1), lambda: True))
    monkeypatch.setattr(routes.prefs_routes, "binder_owner", lambda request: ("user", "id"))
    monkeypatch.setattr(routes.prefs_routes, "_load_for_user", lambda user: {})
    app = FastAPI()
    routes.register_learning_artifact_routes(app)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        path = "/api/sessions/chat/learning-artifacts/demo?request_id="+"1"*36
        body = {"goal":"Chart", "source":"{}", "error":""}
        assert (await client.post(path, json=body)).status_code == 409
        client.headers["X-Copal-Account"] = "id"
        for _ in range(2):
            response = await client.post(path, json=body)
            assert response.json() == {"result": '{"title":"Sample"}'}
        assert calls == ["demo"]
        body["goal"] = "Changed"
        assert (await client.post(path, json=body)).status_code == 409
