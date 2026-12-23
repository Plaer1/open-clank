"""Signed native relay endpoints. No browser session authority."""

import asyncio

from fastapi import APIRouter, Request

from routes.device_routes import _response, native_request
from src.openclank.devices.delivery import configure_delivery
from src.openclank.devices.registry import DeviceError


def setup_device_delivery_routes(delivery):
    configure_delivery(delivery)
    router = APIRouter(prefix="/api/devices/v1")

    async def arguments(request, *fields):
        device, params = await native_request(request, delivery.registry)
        if set(params) != set(fields):
            raise DeviceError(422, "failed", "Unexpected device delivery fields.")
        return device, params

    @router.post("/wake")
    async def wake(request: Request):
        device, params = await native_request(request, delivery.registry)
        return _response(await asyncio.to_thread(delivery.register_wake, device, params))

    @router.post("/events")
    async def events(request: Request):
        device, params = await arguments(request, "cursor")
        return _response(await delivery.events(device, params["cursor"]))

    @router.post("/pull")
    async def pull(request: Request):
        device, params = await native_request(request, delivery.registry)
        if params and set(params) != {"alarmsOnly"}:
            raise DeviceError(422, "failed", "Unexpected device delivery fields.")
        if params and device["platform"] != "android":
            raise DeviceError(409, "unsupported", "Alarm-only pulls require Android.")
        return _response(await asyncio.to_thread(delivery.pull, device, alarms_only=params.get("alarmsOnly", False)))

    @router.post("/status")
    async def status(request: Request):
        device, params = await arguments(request, "id")
        return _response(await asyncio.to_thread(delivery.native_status, device, params["id"]))

    @router.post("/result")
    async def result(request: Request):
        device, params = await native_request(request, delivery.registry)
        return _response(await asyncio.to_thread(delivery.result, device, params))

    return router
