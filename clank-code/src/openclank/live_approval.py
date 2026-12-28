"""Live browser cards for host approvals. Never reconstruct one from history."""

from concurrent.futures import Future
from dataclasses import dataclass, field


@dataclass
class LiveApproval:
    payload: dict = field(default_factory=dict)
    # HTTP and host tools may run on different loops.
    settled: Future = field(default_factory=Future)

    def publish(self, data: dict, scope: str) -> dict:
        data["choices"] = [
            {"id": key, "scope": scope} if key in {"chat", "workspace", "always"} else {"id": key}
            for key in data["options"]
        ]
        self.payload = data
        return {"type": "permission_request", "data": data}

    def close(self):
        if not self.settled.done():
            self.settled.set_result("")


def pending_card(registry, lock, *, owner, session_id, account_id):
    with lock:
        for pending in registry.values():
            if (pending.owner != owner or pending.session_id != session_id
                    or pending.claimed[0] or pending.future.done() or not pending.live.payload):
                continue
            authority = getattr(pending, "authority", None)
            bound = authority.account_id if authority else getattr(pending, "account_id", "")
            if not bound or bound == account_id:
                return pending.live.payload
    return None
