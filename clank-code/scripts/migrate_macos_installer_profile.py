"""Preview or apply the one-time Mac installer migration for a per-user launch profile."""
import argparse
from contextlib import ExitStack
from dataclasses import dataclass
import fcntl
import io
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import secrets
import stat
import sys
import tempfile

from dotenv.parser import parse_stream

# The installer starts Python with -I. Load the sibling from the sealed Setup
# resources explicitly, without adding the current directory to sys.path.
shared = runpy.run_path(str(Path(__file__).with_name("migrate_openclank_config.py")))
PROFILE = Path("Library/Application Support/OpenClank/macos-launch-profile.json")
DRIVES = {"OPEN_CLANK_AGENT_DRIVE", "OPEN_CLANK_AGENT_SUPERVISOR_BACKEND"}
ASSIGNMENT = re.compile(r"^(\s*(?:export[^\S\r\n]+)?)('([^']+)'|[^\s=#]+)([^\S\r\n]*=)(.*)$", re.S)
REFERENCE = re.compile(r"(?<!\\)\$\{([A-Z_]\w*)(?=\}|:-)")


class MigrationError(ValueError):
    """Only explicit, value-free diagnostics may leave this process."""


def canonical(key):
    name = shared["canonical_key"](key)
    return "OPEN_CLANK_MEMERY_DB_PATH" if name in {"FM_DB_PATH", "OPEN_CLANK_FM_DB_PATH"} else name


def normalized(key, value):
    return "acp" if key in DRIVES and value == "mimo" else value


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise MigrationError("The profile contains duplicate JSON fields.")
        result[key] = value
    return result


def convert_profile(raw):
    record = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object)
    if not isinstance(record, dict) or type(record.get("schema_version")) is not int or record["schema_version"] != 1:
        raise MigrationError("Unrecognized Mac launch profile.")
    env = record.get("environment")
    if not isinstance(env, dict):
        raise MigrationError("Invalid profile environment.")
    result = {}
    for old, value in env.items():
        key = canonical(old)
        value = normalized(key, value)
        if key in result and result[key] != value:
            raise MigrationError("Resolve conflicting profile aliases before installing.")
        result[key] = value
    record["environment"] = result
    updated = raw if env == result else (json.dumps(record, ensure_ascii=False, indent=2) + "\n").encode()
    return updated, record.get("config_file")


def retained_spacing_and_comment(prefix, tail):
    # Preserve blank lines before a redundant assignment and any inline comment.
    leading = re.match(r"\s*", prefix)[0]
    value = tail.lstrip(" \t")
    if value.startswith(("'", '"')):
        quoted = re.match(r"""^(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")""", value, re.S)
        if quoted:
            value = value[quoted.end():]
    comment = re.search(r"(?:^|[^\S\r\n]+)(#[^\r\n]*)(\r\n|\r|\n)?$", value)
    return leading + (comment[1] + (comment[2] or "") if comment else "")


def convert_dotenv(raw):
    rows, seen = [], {}
    for binding in parse_stream(io.StringIO(raw.decode("utf-8-sig"))):
        row, old = binding.original.string, binding.key
        if binding.error:
            raise MigrationError("The selected dotenv contains an invalid assignment.")
        key, redundant = None, ""
        if old and binding.value is not None:
            key = canonical(old)
            value = normalized(key, binding.value)
            seen.setdefault(key, {}).setdefault(old, set()).add(value)
            match = ASSIGNMENT.match(row)
            if not match:
                raise MigrationError("The selected dotenv has an unsupported assignment.")
            prefix, token, quoted, eq, tail = match.groups()
            if key != old:
                token = f"'{key}'" if quoted is not None else key
            if value != binding.value:
                # The parser has already confirmed that the entire value is mimo.
                tail = re.sub(r"^(\s*['\"]?)mimo", r"\g<1>acp", tail, count=1)
            if "${" in tail and not tail.lstrip().startswith("'"):
                # Limit expansion rewrites to the value, preserving trailing comments.
                tail = re.sub(
                    r"""^(\s*)("(?:\\.|[^"\\])*"|.*?)(\s+\#.*|\s*)$""",
                    lambda m: m[1] + REFERENCE.sub(lambda v: "${" + canonical(v[1]), m[2]) + m[3],
                    tail, count=1, flags=re.S,
                )
            redundant = retained_spacing_and_comment(prefix, tail)
            row = prefix + token + eq + tail
        rows.append((key, row, redundant))
    for aliases in seen.values():
        if len(aliases) > 1 and len(set.union(*aliases.values())) > 1:
            raise MigrationError("Resolve conflicting dotenv aliases before installing.")
    collapsed = {key for key, aliases in seen.items() if len(aliases) > 1}
    written, result = set(), []
    for key, row, redundant in rows:
        result.append(redundant if key in collapsed and key in written else row)
        written.add(key)
    encoded = "".join(result).encode("utf-8")
    return (b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b"") + encoded


@dataclass
class Document:
    parent: int
    name: str
    original: bytes
    mode: int
    stamp: tuple
    updated: bytes

    @staticmethod
    def version(info):
        return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns

    def check(self):
        info = os.stat(self.name, dir_fd=self.parent, follow_symlinks=False)
        if self.version(info) != self.stamp:
            raise MigrationError("A configuration file changed during installation. Retry after saving it.")

    def write(self, data, mode):
        name = ".openclank-migration-" + secrets.token_hex(12)
        fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=self.parent)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fchmod(stream.fileno(), mode)
                os.fsync(stream.fileno())
            os.replace(name, self.name, src_dir_fd=self.parent, dst_dir_fd=self.parent)
        finally:
            try:
                os.unlink(name, dir_fd=self.parent)
            except FileNotFoundError:
                pass


def read_document(home, relative, stack, *, optional=False):
    if relative.is_absolute() or not relative.parts or ".." in relative.parts:
        raise MigrationError("The selected configuration must be inside this user's home.")
    try:
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        parent = os.open(home, flags)
        stack.callback(os.close, parent)
        for component in relative.parts[:-1]:
            parent = os.open(component, flags, dir_fd=parent)
            stack.callback(os.close, parent)
            info = os.fstat(parent)
            if info.st_uid != os.getuid() or info.st_mode & 0o022:
                raise MigrationError("The selected configuration directory must be controlled by its owner.")
        fd = os.open(relative.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    except FileNotFoundError:
        if optional:
            return None
        raise MigrationError("The profile's selected dotenv is missing.") from None
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1 or info.st_mode & 0o022:
            raise MigrationError("Expected a regular, owner-controlled configuration file.")
        limit = 65536 if optional else 8 * 1024 * 1024
        raw = stream.read(limit + 1)
        if len(raw) > limit:
            raise MigrationError("Configuration file exceeds the supported size.")
    return Document(parent, relative.name, raw, stat.S_IMODE(info.st_mode), Document.version(info), raw)


def migrate_home(home, apply):
    with ExitStack() as stack:
        profile = read_document(home, PROFILE, stack, optional=True)
        if profile is None:
            return 0
        fcntl.flock(profile.parent, fcntl.LOCK_EX)
        profile.check()
        profile.updated, config = convert_profile(profile.original)
        docs = []
        if config is not None:
            if not isinstance(config, str) or not Path(config).is_relative_to(home):
                raise MigrationError("The selected dotenv must be inside this user's home.")
            relative = Path(config).relative_to(home)
            if relative == PROFILE:
                raise MigrationError("The launch profile cannot select itself as a dotenv.")
            dotenv = read_document(home, relative, stack)
            dotenv.updated = convert_dotenv(dotenv.original)
            docs.append(dotenv)
        docs.append(profile)
        pending = [doc for doc in docs if doc.original != doc.updated or doc.mode != 0o600]
        if apply:
            saved = []
            try:
                for doc in pending:
                    doc.check()
                    doc.write(doc.updated, 0o600)
                    saved.append(doc)
            except Exception:
                for doc in reversed(saved):
                    doc.write(doc.original, doc.mode)
                raise
        return len(pending)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--test-home", type=Path, help="use an existing disposable home under the system temp directory")
    opts = parser.parse_args()
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    if opts.test_home is not None:
        home = opts.test_home.resolve(strict=True)
        roots = {Path(tempfile.gettempdir()).resolve(), Path("/tmp").resolve()}
        if not any(root in home.parents for root in roots) or home.stat().st_uid != os.getuid():
            raise MigrationError("Supply a disposable home under the system temporary directory.")
    count = migrate_home(home, opts.apply)
    print(f"{count} configuration file(s) {'updated' if opts.apply else 'would change'}.")


if __name__ == "__main__":
    try:
        main()
    except MigrationError as err:
        sys.exit(str(err))
    except (OSError, UnicodeError, ValueError, TypeError):
        sys.exit("Could not safely migrate the Open Clank configuration. Check ownership, file type and syntax.")
