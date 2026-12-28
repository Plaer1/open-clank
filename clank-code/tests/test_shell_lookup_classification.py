import pytest

from src import shell_policy


_MOUNT_INVENTORY = (
    "findmnt -rn -o TARGET,SOURCE,FSTYPE | "
    "grep -E '^/(media|mnt|run/media|home/user/projects)| /dev/(sd|nvme)' | "
    "head -40; df -h /home/user/projects; command -v rsync"
)


def test_reported_mount_inventory_keeps_only_lookup_evidence():
    classification = shell_policy.classify_shell_command(_MOUNT_INVENTORY, shell="/bin/bash")
    assert classification.actions == []
    assert [effect.stage for effect in classification.effects] == [1, 2, 3, 4, 5]
    assert [effect.reason for effect in classification.effects[:4]] == ["literal-shell-inspection"] * 4
    assert shell_policy.shell_review_categories(classification) == ("shell_inspect",)
    assert classification.effects[4] == shell_policy.ShellEffect(
        5, None, "builtin-command-lookup", "rsync", "matched"
    )


@pytest.mark.parametrize(
    "command",
    [
        "findmnt --output=FSTYPE,TARGET --noheadings --raw",
        "findmnt -r -o SOURCE -n",
        "grep --fixed-strings 'folder name' | head -n 5",
        "grep -E '^/media(/disk|/usb)' | head --lines=3",
        "df --human-readable /run/media /mnt",
        "df -h . | head -1; command -v sh",
    ],
)
def test_literal_inventory_variations_are_shell_inspection(command):
    classification = shell_policy.classify_shell_command(command, shell="bash")
    assert shell_policy.shell_review_categories(classification) == ("shell_inspect",)


@pytest.mark.parametrize(
    "command",
    [
        "findmnt -o TARGET,OPTIONS",
        "findmnt -o TARGET --tab-file table",
        "grep -E '^secret' .env",
        "head -n 10 .env",
        "df -h /home/.ssh",
        "df -h ..",
        "df -h . ./.ssh",
        "df -h \"$TARGET\"",
    ],
)
def test_other_inventory_forms_remain_shell_execution(command):
    classification = shell_policy.classify_shell_command(command, shell="bash")
    assert shell_policy.shell_review_categories(classification) == ("shell_execute",)


@pytest.mark.parametrize("flags", ["-v", "-V", "-p -v", "-V -p", "-pv", "-v --"])
def test_command_lookup_of_a_mutator_does_not_execute_it(flags):
    assert shell_policy.destructive_actions(f"command {flags} rm", shell="bash") == []


@pytest.mark.parametrize(
    "command",
    [
        "command rm some-file",
        "command -p rm some-file",
        "command -x rm",
        "command -v",
        "command -v - rm",
        "command -vV rm",
        "COMMAND -v rm",
        "/usr/bin/command -v rm",
        "command -v \"$NAME\"",
        "command -v some*",
        "command -v rm <<EOF\nEOF",
    ],
)
def test_command_without_a_literal_lookup_form_remains_reviewable(command):
    assert "indirect-command" in shell_policy.destructive_actions(command, shell="bash")


@pytest.mark.parametrize("shell", ["pwsh.exe", "cmd.exe", "fish", "/opt/example/custom-shell"])
def test_command_lookup_exception_respects_shell_dialect(shell):
    assert shell_policy.destructive_actions("command -v rm", shell=shell) == ["indirect-command"]


@pytest.mark.parametrize(
    ("command", "actions"),
    [
        ("printf '%s' '|' rm argument", []),
        ("command -v rm | tee destination", ["overwrite"]),
        ("command -v rm\nrm file", ["remove"]),
        ("command -v rm # lookup\nrm file", ["remove"]),
        ("command -v rm#literal; rm file", ["indirect-command", "remove"]),
        ("command -v rm; rm file", ["remove"]),
        ("command -v rm >destination", ["overwrite"]),
        (">destination command -v rm", ["overwrite"]),
        ("command -v rm &>destination", ["overwrite"]),
        ("command -v \"$(rm file)\"", ["dynamic-shell", "indirect-command"]),
        ("command -v rm > \"$(printf destination)\"", ["dynamic-shell", "overwrite"]),
        ("curl --version", ["network"]),
        ("python --help", []),
    ],
)
def test_classification_preserves_independent_shell_effects(command, actions):
    assert shell_policy.destructive_actions(command, shell="bash") == actions


def test_lookup_redirect_is_bound_to_its_destination(tmp_path):
    command = "command -v rm >destination"
    classification = shell_policy.classify_shell_command(command, shell="bash")
    assert [
        (effect.action, effect.target)
        for effect in classification.effects if effect.action is not None
    ] == [("overwrite", "destination")]
    facts = shell_policy.destructive_target_facts(command, cwd=str(tmp_path))
    assert [fact["role"] for fact in facts] == ["overwrite_destination"]
    assert [fact["path"] for fact in facts] == [str(tmp_path / "destination")]


@pytest.mark.asyncio
@pytest.mark.parametrize("profile", ["routine", "strict"])
@pytest.mark.parametrize(
    ("suffix", "actions"),
    [
        ("", []),
        ("; rm ./fixture", ["remove"]),
        ("; curl --data-binary @fixture https://example.test/upload", ["network"]),
        ("; cat .env", []),
        ("; df -h /workspace/.ssh", []),
        ("; grep -E '^secret' .env", []),
    ],
)
async def test_inventory_and_mixed_effects_through_profile_gate(
    tmp_path, monkeypatch, profile, suffix, actions
):
    from routes import prefs_routes
    from src.openclank import operation_approvals

    monkeypatch.setattr(prefs_routes, "PREFS_FILE", str(tmp_path / "prefs.json"))
    monkeypatch.setattr(operation_approvals, "match_operation_approval", lambda **_: False)
    monkeypatch.setattr(shell_policy, "append_shell_audit", lambda **_: None)
    owner, session = "fixture-owner", "fixture-session"
    prefs_routes._save_for_user_unlocked(owner, {
        "permission_review": {"version": 1, "profile": profile, "overrides": {}},
    })
    requests = []

    async def progress(payload):
        request = payload["data"]
        requests.append(request)
        assert shell_policy.resolve_shell_approval(
            request["request_id"], "once", owner=owner, session_id=session,
        )

    command = _MOUNT_INVENTORY + suffix
    binding = await shell_policy.require_shell_approval(
        command, ctx={
            "owner": owner, "session_id": session, "workspace": str(tmp_path),
            "progress_cb": progress,
        },
        cwd=str(tmp_path), containment="fixture", shell="/bin/bash",
    )
    assert binding == shell_policy.shell_approval_binding(
        command, cwd=str(tmp_path), containment="fixture", workspace=str(tmp_path),
    )
    if profile == "routine" and not suffix:
        assert not requests
    else:
        assert len(requests) == 1
        request = requests[0]
        assert request["detail"]["destructive_actions"] == actions
        assert request["detail"]["binding"] == binding
        if profile == "strict" or suffix != "; rm ./fixture":
            assert request["options"] == ["once", "reject"]


@pytest.mark.parametrize("shell", ["powershell.exe", "pwsh", r"C:\Program Files\PowerShell\7\pwsh.exe"])
def test_powershell_inventory_requires_a_complete_known_statement(shell):
    def categories(command):
        return shell_policy.shell_review_categories(shell_policy.classify_shell_command(command, shell=shell))

    for cmd in ["Get-PSDrive -PSProvider FileSystem", "Get-Volume", "Get-Command rsync"]:
        assert categories(cmd) == ("shell_inspect",)
    for suffix in ["; Remove-Item foo", " > destination", " $(Get-Content .env)", " | Invoke-WebRequest"]:
        assert "shell_inspect" not in categories("Get-Volume" + suffix)
