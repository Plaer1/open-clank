"""Start the testing service and its children in a private Linux IPC domain."""
import ctypes
import os
import platform
import struct
import sys


# Landlock uses these syscall numbers on the Linux AppImage architectures.
CREATE_RULESET, ADD_RULE, RESTRICT_SELF = 444, 445, 446
RULE_PATH_BENEATH, RULE_NET_PORT = 1, 2
FS_REFER, FS_RESOLVE_UNIX = 1 << 13, 1 << 16
NET_CONNECT_TCP = 1 << 1
SCOPE_ABSTRACT_UNIX, SCOPE_SIGNAL = 1, 2
LIVE_PORT = 7777


def restrict_testing_service():
    if sys.platform != "linux" or platform.machine() not in {"x86_64", "aarch64"}:
        raise RuntimeError("Testing requires Linux x86_64 or aarch64 with Landlock ABI 9")
    libc = ctypes.CDLL(None, use_errno=True)
    syscall = libc.syscall
    syscall.restype = ctypes.c_long

    def checked(result, operation):
        if result < 0:
            error = ctypes.get_errno()
            raise OSError(error, f"{operation}: {os.strerror(error)}")
        return result

    abi = checked(syscall(CREATE_RULESET, None, 0, 1), "Linux Landlock version check")
    if abi < 9:
        raise RuntimeError(f"Testing needs Landlock ABI 9 to isolate UNIX sockets; kernel reports {abi}")

    # Deny connections to UNIX servers outside this service, including D-Bus,
    # desktop keyrings and live History. The service may create private sockets.
    attrs = struct.pack("=QQQ", FS_RESOLVE_UNIX | FS_REFER, NET_CONNECT_TCP,
                        SCOPE_ABSTRACT_UNIX | SCOPE_SIGNAL)
    rules = checked(syscall(CREATE_RULESET, attrs, len(attrs), 0), "creating testing domain")
    try:
        # Landlock imposes a default cross-directory rename/link restriction.
        # Preserve ordinary in-profile file operations; mount permissions still apply.
        directory = os.open("/", os.O_PATH | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            path = struct.pack("=Qi", FS_REFER, directory)
            checked(syscall(ADD_RULE, rules, RULE_PATH_BENEATH, path, 0), "allowing in-profile renames")
        finally:
            os.close(directory)

        # Port rules are allowlists. Preserve custom provider ports and the
        # engine's dynamic local ports. Omit live's TCP port for every address.
        for port in range(1, 65536):
            if port != LIVE_PORT:
                record = struct.pack("=QQ", NET_CONNECT_TCP, port)
                checked(syscall(ADD_RULE, rules, RULE_NET_PORT, record, 0), "setting testing TCP ports")
        checked(libc.prctl(38, 1, 0, 0, 0), "enabling no_new_privs")
        checked(syscall(RESTRICT_SELF, rules, 0), "entering the testing domain")
    finally:
        os.close(rules)


if __name__ == "__main__":
    try:
        if len(sys.argv) < 2 or not os.path.isabs(sys.argv[1]):
            raise ValueError("an absolute service executable is required")
        restrict_testing_service()
        os.execv(sys.argv[1], sys.argv[1:])
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(f"Open Clank Testing: {exc}")
