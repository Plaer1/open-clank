"""Origin checks for credentialed calls from managed tools back to their host."""

from urllib.parse import urlsplit


def is_instance_broker_url(url: str) -> bool:
    try:
        parsed = urlsplit(url)
        if parsed.scheme != "http" or parsed.username is not None or parsed.password is not None:
            return False
        return parsed.hostname in {"127.0.0.1", "::1", "localhost"}
    except ValueError:
        return False
