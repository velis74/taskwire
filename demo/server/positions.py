"""An application viewset whose calls taskwire tracks with no code of the application's own.

`register_taskwire_rest` lists `TaskwireMiddleware`, so every call a fastapi-viewsets proxy makes to
this viewset carries an `Idempotency-Key` that names an operation, and `reprice` reports into it
through `taskwire.progress`. The browser follows the call with `tw.trackCall(call, handler)`.

No `from __future__ import annotations`: `route_viewset` reads the return annotations as objects.
"""

import asyncio

from fastapi import APIRouter

import taskwire

from .market import SYMBOLS

STEP_SECONDS = 0.1
"""Seconds per symbol; about two seconds for the whole book."""

AUDIT_STEPS = 16
"""Progress reports of `audit`, one per `AUDIT_STEP_SECONDS`."""

AUDIT_STEP_SECONDS = 0.25
"""Seconds between two progress reports of `audit`; four seconds in all."""

STALL_SECONDS = 6.0
"""Seconds `stall` runs without a report after its first one."""


class PositionsViewSet:
    """`POST /demo/positions/reprice`: reprices the book in place, one symbol at a time."""

    __router = APIRouter()

    @__router.post("reprice")
    async def reprice(self) -> dict:
        """The operation is private: no result decorator declares a kind, so only the connection that
        made the call sees its progress (TW-PRIV-001)."""
        symbols = [symbol for symbol, _, _ in SYMBOLS]
        for index, symbol in enumerate(symbols, start=1):
            await asyncio.sleep(STEP_SECONDS)
            await taskwire.progress.set(percent=100 * index / len(symbols), label=taskwire.Text(text=symbol))
        return {"repriced": len(symbols)}

    @__router.post("audit")
    async def audit(self) -> dict:
        """`POST /demo/positions/audit`: four seconds of work with a progress report every quarter second."""
        for step in range(1, AUDIT_STEPS + 1):
            await asyncio.sleep(AUDIT_STEP_SECONDS)
            await taskwire.progress.set(percent=100 * step / AUDIT_STEPS)
        return {"audited": AUDIT_STEPS}

    @__router.post("stall")
    async def stall(self) -> dict:
        """`POST /demo/positions/stall`: one progress report, then `STALL_SECONDS` without one."""
        await taskwire.progress.set(percent=1)
        await asyncio.sleep(STALL_SECONDS)
        return {"stalled": STALL_SECONDS}
