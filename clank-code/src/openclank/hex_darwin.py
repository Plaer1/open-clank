"""Launch an isolated Hex worker using the macOS Seatbelt process boundary."""

import os
from pathlib import Path
import shutil
import sys
import sysconfig

import yaml


def worker_argv(temporary: Path, spec: Path, old_files: Path, *, git_dir: Path | None):
    launcher = Path("/usr/bin/sandbox-exec")
    if not launcher.is_file():
        raise OSError("macOS sandbox-exec is unavailable")
    code = temporary / "runtime"
    (code / "src").mkdir(parents=True)
    source = Path(__file__).resolve().parents[1]
    for name in ("hex_policy_worker.py", "hex_contract.py", "clanker_paths.py"):
        shutil.copyfile(source / name, code / "src" / name)
    interpreter = Path(sys.executable).resolve(strict=True)
    stdlib = Path(sysconfig.get_path("stdlib")).resolve(strict=True)
    yaml_dir = Path(yaml.__file__).resolve(strict=True).parent
    shutil.copytree(yaml_dir, code / "yaml", ignore=shutil.ignore_patterns("__pycache__"))
    roots = [temporary / "candidate", temporary / "policy", old_files, code, stdlib,
             Path("/System/Library"), Path("/usr/lib"), Path("/usr/share"),
             Path("/usr/bin"), Path("/bin")]
    if git_dir is not None:
        roots.append(git_dir)
    # Bind path values as Seatbelt parameters, never as profile syntax.
    args = [str(launcher)]
    rules = ["(version 1)", "(deny default)", '(import "dyld-support.sb")', "(allow process-fork process-exec)",
             "(allow sysctl-read)",
             '(allow file-read* file-write* (literal "/dev/null"))',
             '(allow file-read* (literal "/dev/urandom") (literal "/dev/random"))']
    literals = [interpreter, spec]
    # Standalone Python installations can depend on a sibling libpython.
    literals.extend((interpreter.parent.parent / "lib").glob("libpython*.dylib"))
    for i, (path, kind) in enumerate([(p, "subpath") for p in roots] +
                                     [(p, "literal") for p in literals]):
        args.extend(["-D", f"P{i}={path.resolve()}"])
        rules.append(f'(allow file-read* ({kind} (param "P{i}")))')
        rules.append(f'(allow file-read-metadata (path-ancestors (param "P{i}")))')
    bootstrap = ("import sys;sys.path.insert(0,sys.argv[1]);"
                 "from src.hex_policy_worker import main;raise SystemExit(main(sys.argv[2]))")
    return [*args, "-p", "\n".join(rules), str(interpreter), "-ISB", "-c", bootstrap,
            str(code), str(spec)]


def read_index(path: Path) -> bytes:
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as stream:
        return stream.read()
