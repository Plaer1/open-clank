"""Bounded, consume-once progress for separately approved checkbox steps."""
import asyncio
import secrets
import time
from dataclasses import dataclass

from . import protocol

SEQUENCE_TTL = protocol.CHECKBOX_SEQUENCE_TTL_S


@dataclass
class _Plan:
    token: str
    steps: list
    host_epoch: int
    expires: float
    completed: int = 0


class CheckboxSequence:
    def __init__(self):
        self._pending = None
        self._generation = 0
        self._lock = asyncio.Lock()

    def cancel(self):
        self._pending = None
        self._generation += 1

    @staticmethod
    def _result(outcome, completed=0, **detail):
        ok = outcome in ("step_verified", "sequence_verified")
        return {"ok": ok, "exit_code": 0 if ok else 1, "outcome": outcome,
                "completed_steps": completed, **detail}

    async def run(self, call, args, approve, allow, state, apply_step):
        async with self._lock:
            plan, self._pending = self._pending, None
            generation = self._generation
            if state is None:
                return self._result("lease_required")
            try:
                host_epoch = await state.epoch()
            except (OSError, RuntimeError):
                return self._result("control_state_unavailable")
            if call["action"] == "begin_checkbox_sequence":
                plan = _Plan(secrets.token_hex(8), call["steps"], host_epoch, time.monotonic() + SEQUENCE_TTL)
            elif plan is None or call["sequence_id"] != plan.token:
                return self._result("sequence_expired")

            number = plan.completed + 1
            if (plan.host_epoch != host_epoch or time.monotonic() >= plan.expires
                    or (call["action"] == "advance_checkbox_sequence"
                        and (call["step_number"] != number or call["steps"][0] != plan.steps[number - 1]))):
                return self._result("sequence_aborted", plan.completed, stopped_step=number, reason="sequence_changed")

            async def current():
                return (generation == self._generation and time.monotonic() < plan.expires
                        and await state.epoch() == plan.host_epoch)

            async def approve_step(_digest):
                return await current() and await approve(protocol.args_digest(args)) and await current()

            step = plan.steps[number - 1]
            try:
                if not await current():
                    return self._result("sequence_aborted", plan.completed, stopped_step=number, reason="sequence_changed")
                result = await apply_step(step, step, approve_step, allow, state)
                live = await current()
            except (OSError, RuntimeError):
                return self._result("sequence_aborted", plan.completed, stopped_step=number,
                                    reason="outcome_unknown", uncertain_step=number)

            if not live or result.get("outcome") != "checkbox_verified" or result.get("verified") is not True:
                reason = result.get("outcome", "outcome_unknown") if live else "outcome_unknown"
                detail = {"uncertain_step": number} if reason == "outcome_unknown" else {}
                return self._result("sequence_aborted", plan.completed, stopped_step=number, reason=reason, **detail)
            plan.completed = number
            if plan.completed == len(plan.steps):
                return self._result("sequence_verified", plan.completed)
            self._pending = plan
            return self._result("step_verified", plan.completed, sequence_id=plan.token, next_step=number + 1)
