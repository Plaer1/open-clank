"""Extract UI error text from first-party HTTP responses without importing the app."""
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ERROR_FIELDS = {"error", "detail", "error_message", "user_message"}
# These service exceptions are caught by routes and forwarded to the client.
# An arbitrary exception raised inside the server need not be a UI message.
SERVICE_ERRORS = {
    "ImportBatchError", "MediaAssetError", "SkillImportError", "SkillProtectedDeleteError",
    "ActivityError", "TrendError", "QualityError", "StatsQueryError", "StatsIdentityError",
    "StatsAlertError", "PricingError", "QuotaError", "LoggingError", "QuestionContextError",
    "MemoryNukeError", "MemoryNukeConflict",
}
NON_MESSAGE = re.compile(
    r"^(?:https?://|/|SELECT\s+.+\s+FROM\b|INSERT\s+INTO\b|UPDATE\s+\S+\s+SET\b|"
    r"DELETE\s+FROM\b|(?:CREATE|ALTER|DROP)\s+TABLE\b|Traceback\b)|</?(?:html|head|body|script)\b",
    re.IGNORECASE,
)


def literals(node):
    if isinstance(node, ast.IfExp):
        yield from literals(node.body)
        yield from literals(node.orelse)
    elif isinstance(node, ast.Constant) and isinstance(node.value, str):
        yield node.value, node.lineno
    elif isinstance(node, ast.JoinedStr):
        parts = []
        slot = 0
        for part in node.values:
            if isinstance(part, ast.FormattedValue):
                parts.append("{" + str(slot) + "}")
                slot += 1
            else:
                parts.append(part.value)
        yield "".join(parts), node.lineno


def display_fields(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            fields = {key.value: value for key, value in zip(node.keys, node.values)
                      if isinstance(key, ast.Constant) and isinstance(key.value, str)}
            for name, value in fields.items():
                if name in ERROR_FIELDS or (name == "message" and
                        fields.keys() & {"code", "error", "error_code", "retryable"}):
                    yield value
        elif isinstance(node, ast.Call):
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if name == "HTTPException":
                yield from node.args[1:2]  # detail (the first positional argument is the status)
                yield from (kw.value for kw in node.keywords if kw.arg == "detail")
            elif name in SERVICE_ERRORS:
                yield from node.args
                yield from (kw.value for kw in node.keywords if kw.arg in {"detail", "message"})


def census(root=ROOT):
    for folder in ("routes", "services"):
        for path in sorted((root / folder).rglob("*.py")):
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for field in display_fields(tree):
                for text, line in literals(field):
                    source = " ".join(text.split())
                    # Structured codes, object names and URLs stay as data.
                    if not re.search(r"[A-Za-z]{2,}[ ,:.!?()]", source) or NON_MESSAGE.search(source):
                        continue
                    yield {"source": source, "file": path.relative_to(root).as_posix(), "line": line}


if __name__ == "__main__":
    print(json.dumps(list(census()), ensure_ascii=False))
