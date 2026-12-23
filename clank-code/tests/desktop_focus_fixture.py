"""Dispatch-time probes for an isolated foreground decoy and background target."""
import asyncio
import time


async def measure_dispatch(dispatch, probe, abort, expected_foreground, takeover, interval=0.01, timeout=10):
    """Probe foreground identity and pointer without persisting either value.

    The caller owns the disposable session and completes consent before calling
    this function. A missing sample or probe failure yields inconclusive data.
    """
    started = time.monotonic()
    baseline = None
    counts = dict(before=0, during=0, after=0, focus_changes=0, pointer_changes=0, probe_errors=0)
    interrupted = None

    async def sample(phase):
        nonlocal baseline, interrupted
        try:
            foreground, pointer = await asyncio.wait_for(probe(), timeout=1)
            if foreground is None or pointer is None:
                raise ValueError("missing probe data")
        except (OSError, RuntimeError, ValueError, TimeoutError):
            counts["probe_errors"] += 1
            return
        counts[phase] += 1
        if baseline is None:
            baseline = pointer
        if foreground != expected_foreground:
            counts["focus_changes"] += 1
        if pointer != baseline:
            counts["pointer_changes"] += 1
        if takeover():
            interrupted = "takeover"
        elif interrupted is None and (counts["focus_changes"] or counts["pointer_changes"]):
            interrupted = "interference"

    await sample("before")
    outcome = "not_dispatched"
    finished = False
    if counts["before"] and interrupted is None:
        task = asyncio.create_task(dispatch())
        try:
            while not task.done():
                await asyncio.sleep(interval)
                if task.done():
                    break
                await sample("during")
                if interrupted or counts["probe_errors"] or time.monotonic() - started >= timeout:
                    outcome = "outcome_unknown"
                    await asyncio.wait_for(abort(), timeout=1)
                    break
            if task.done():
                outcome = await task
                finished = True
        except (OSError, RuntimeError, TimeoutError):
            outcome = "outcome_unknown"
        finally:
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        await sample("after")
    observation = interrupted or (
        "inconclusive" if not finished or counts["probe_errors"] or not all(counts[key] for key in ("before", "during", "after"))
        else "preserved"
    )
    return {**counts, "elapsed_ms": round((time.monotonic() - started) * 1000),
            "outcome": outcome, "observation": observation}
