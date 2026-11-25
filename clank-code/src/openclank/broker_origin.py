"""Origin checks for credentialed calls from managed tools back to their host."""

from src.openclank.instance_mode import testing_server
from urllib.parse import urlsplit


def is_instance_broker_url(url: str, *, testing: bool | None = None) -> bool:
    try:
        parsed = urlsplit(url)
        if parsed.scheme != "http" or parsed.username is not None or parsed.password is not None:
            return False
        if testing is None:
            testing = testing_server()
        if testing:
            return parsed.netloc == "127.0.0.2:7787"
        return parsed.hostname in {"127.0.0.1", "::1", "localhost"}
    except ValueError:
        return False
