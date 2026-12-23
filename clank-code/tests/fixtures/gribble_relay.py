"""Disposable stdio relay for Gribble's signed wire checks. No listener."""

import argparse
import asyncio
from contextlib import asynccontextmanager
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import httpx
from fastapi import FastAPI, HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from routes.device_delivery import setup_device_delivery_routes
from routes.device_routes import setup_device_routes
from src.openclank.devices.delivery import Delivery
from src.openclank.devices.registry import DeviceRegistry, ORIGIN


class Accounts:
    users = {"alice": {"id": "alice-id"}, "bob": {"id": "bob-id"}}

    def account_id(self, user):
        return self.users[user]["id"]

    def get_privileges(self, user):
        return {"can_use_browser": user in self.users}

    def is_account_lifecycle_fenced(self, user):
        return False

    @asynccontextmanager
    async def admitted(self, owner):
        yield


async def run(directory, origin):
    registry = DeviceRegistry(directory / "fixture.sqlite3")
    delivery = Delivery(registry)
    accounts = Accounts()
    app = FastAPI()
    app.state.auth_manager = accounts
    app.include_router(setup_device_routes(registry=registry, auth_manager=accounts, account_request_barrier=accounts))
    app.include_router(setup_device_delivery_routes(delivery))

    @app.middleware("http")
    async def test_identity(request, call_next):
        # Only account routes have test credentials. Native routes always require real proof.
        if not request.url.path.startswith("/api/devices/v1/"):
            request.state.current_user = request.headers.get("x-fixture-user")
            request.state.authenticated = request.state.current_user in accounts.users
        return await call_next(request)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=origin) as client:
        for line in sys.stdin:
            try:
                item = json.loads(line)
                user = item.get("user", "alice")
                if "action" in item:
                    operation = {"enqueue": delivery.enqueue, "cancel": delivery.cancel, "status": delivery.status}
                    response = operation[item["action"]](account=accounts.account_id(user), origin=origin, **item["args"])
                    out = {"status": 200, "body": response}
                else:
                    path = item["path"]
                    if not path.startswith("/api/devices/"):
                        raise ValueError("Device path required")
                    headers = {"Content-Type": "application/json", **item.get("headers", {})}
                    if not path.startswith("/api/devices/v1/"):
                        headers.update({"X-Fixture-User": user, "Origin": origin})
                    body = item.get("body", {})
                    if not isinstance(body, str):
                        body = json.dumps(body, separators=(",", ":"), ensure_ascii=False)
                    response = await client.post(path, headers=headers, content=body.encode())
                    out = {"status": response.status_code, "body": response.json()}
            except HTTPException as exc:
                out = {"status": exc.status_code, "body": {"detail": exc.detail}}
            except (TypeError, KeyError, ValueError, AttributeError):
                out = {"status": 400, "body": {"detail": "Invalid fixture input"}}
            print(json.dumps(out, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default=ORIGIN)
    with TemporaryDirectory(prefix="gribble-relay-") as directory:
        asyncio.run(run(Path(directory), parser.parse_args().origin))
