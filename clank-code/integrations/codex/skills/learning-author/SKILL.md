---
name: learning-author
description: Build and test trusted Open Clank learning extensions for saved sessions.
---

# Learning extensions

Work from the application directory. Use the built-in `recall` registration in
`src/openclank/treehouse_learning_extensions.py` as a runnable example. It needs
no provider, credentials or network. The skill does not install a plugin.

## Install a reviewed extension

Add a trusted Python module and import it once from host startup. Keep registration
in first-party code. Never load Python or scripts supplied in a lesson, document,
submission or browser manifest. Use distinct session kinds and shortcuts.

```python
from src.openclank.treehouse_learning_extensions import (
    ExtensionAction, ExtensionField, ExtensionManifest, LearningExtension,
    register_learning_extension,
)

async def check(action, data):
    yield {"result": "Yes" if data["answers"]["sum"] == "5" else "Check the sum"}

register_learning_extension(LearningExtension(
    manifest=ExtensionManifest(schemaVersion=1, version=1, sessionKind="addition",
        actions=(ExtensionAction(key="add", menu="Math", treeItem="Addition",
            kind="problem", prompt="What is 2 + 3?", shortcut="a",
            fields=(ExtensionField(key="sum", label="Total", control="text"),)),)),
    enabled=lambda scope: True,
    intercept=lambda action, data: data["answers"]["sum"].isdigit(),
    produce=check,
    validate=lambda action, value: value in ("Yes", "Check the sum"),
))
```

Use `enabled(scope)` for live grants. The example only performs local arithmetic.
Keep the interceptor pure. The host can revalidate a retry. Only the worker
producer executes a claimed job. Host policy owns consent, model access, tools,
costs and cancellation. Never accept a model route, cost or credential from the
submission. Opt into `attachments=True` only with an `attachment_allowed(scope, ref)`
checker for immutable references. Verify ownership, revision and access on each check.

For a question, set `kind="question"` and `interactive=True`. Yield a validated
prompt in `result` and then a terminal `{"result": "Done", "done": True}` when
`previous` is present in the new payload. Use the host delivery ID for continuation
and a fresh request ID per answer. Retry an identical claim with its original IDs.

Native fields support `text` and `choice`. For a new trusted control, import
`registerLearningControl` from `static/js/copal/learningExtensions.js`. Mount with
`(root, { field, onChange, isCurrent })`, label every input, send strings only,
check `isCurrent()` after asynchronous work and return a cleanup function.
Keep shortcuts inside the active learning view.

## Verify, update and disable

Run `python -m pytest -q tests/test_learning_extensions.py` with disposable
storage. Open Learning activities in a saved test chat. Submit a correct and
incorrect answer, retry, reload a waiting question, then change accounts.
Test rejection of unknown fields and stale revisions before any side effects.

For incompatible updates increment the manifest version and restart the test
host. Confirm older claims fail and the new controls match. Disable by returning
false from the live capability check or removing registration on restart.
Verify the action disappears, a pending continuation fails and unrelated
extensions still work. Leave historical receipts intact.
