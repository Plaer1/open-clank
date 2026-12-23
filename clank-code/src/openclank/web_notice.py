"""Gentle public HTTPS watch transport and content comparison."""

import asyncio
import hashlib
import ipaddress
import json
import re
import time
import xml.etree.ElementTree as ET
from datetime import timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit, urlunsplit
from urllib.robotparser import RobotFileParser

import httpx

from services.search.content import BodyTooLargeError

from src.openclank.change_notices import settle_content, settle_unavailable

MIN_WEB_INTERVAL = 6 * 3600
ORIGIN_GAP = 3600
ROBOTS_LIFETIME = 7 * 86400
MAX_WEB_BYTES = 512 * 1024
MAX_ROBOTS_BYTES = 64 * 1024
USER_AGENT = 'OpenClankWatch'
HOSTNAME = re.compile(r'(?=.{1,253}$)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\Z')


def web_config(url, interval=86400):
    raw = url or ''
    if len(raw) > 2048 or any(c.isspace() or ord(c) < 32 for c in raw) or '\\' in raw:
        raise ValueError("Enter a public HTTPS page or feed URL")
    parsed = urlsplit(raw)
    raw_host = parsed.hostname or ''
    try:
        host = raw_host.encode('idna').decode('ascii').lower()
        if ':' in raw_host:
            host = str(ipaddress.ip_address(raw_host))
        port = parsed.port
    except (UnicodeError, ValueError) as exc:
        raise ValueError("Enter a public HTTPS page or feed URL") from exc
    if (parsed.scheme != 'https' or port not in {443, None} or parsed.netloc.endswith(':') or parsed.username is not None
            or parsed.password is not None or parsed.query or parsed.fragment or '?' in raw or '#' in raw
            or (not HOSTNAME.fullmatch(host) and ':' not in host)
            or not MIN_WEB_INTERVAL <= interval <= 7 * 86400):
        raise ValueError("Use public HTTPS on port 443, with no query, fragment or credentials")
    from services.search.content import _is_private_address

    netloc = f'[{host}]' if ':' in host else host
    cleaned = urlunsplit(('https', netloc, parsed.path or '/', '', ''))
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if (address is not None and _is_private_address(address) or host in {'localhost', 'metadata'}
            or not address and ('.' not in host or host.endswith(('.local', '.localhost', '.internal', '.lan', '.intranet')))):
        raise ValueError("Only public HTTPS destinations can be watched")
    return {'kind': 'web', 'url': cleaned, 'origin': 'https://' + netloc,
            'interval': interval, 'cooldown': MIN_WEB_INTERVAL}


class _Deadline:
    def __init__(self):
        self.end = time.monotonic() + 15

    def remaining_timeout(self):
        remaining = self.end - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Web watch observation timed out")
        return remaining


def watch_get(url, headers, cap):
    from services.search.content import _get_public_url

    # Connection is pinned to the validated resolver output. Refuse all
    # redirects to keep a request inside its original origin reservation.
    return _get_public_url(url, {'User-Agent': USER_AGENT, **headers}, 5, max_redirects=0,
                           max_bytes=cap, route=_Deadline(),
                           headers_only_statuses=(304, 401, 403, 404, 410, 429, 451, 503))


# A stalled OS resolver may outlive the async deadline. Retain its one slot
# until the blocking call actually exits so we never queue a second DNS job.
_active_transport = None


async def _bounded_request(transport, url, headers, cap):
    global _active_transport
    task = asyncio.create_task(asyncio.to_thread(transport, url, headers, cap))
    _active_transport = task

    def consume_error(completed):
        if not completed.cancelled():
            completed.exception()

    task.add_done_callback(consume_error)
    return await asyncio.wait_for(asyncio.shield(task), timeout=20)


def _retry_after(header, now):
    try:
        if header and header.isascii() and header.isdigit() and len(header) <= 12:
            return int(header)
        if header:
            when = parsedate_to_datetime(header)
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            return max(0, when.timestamp() - now)
    except (TypeError, ValueError, OverflowError, OSError):
        pass
    return 0


def _safe_validator(raw):
    return raw if raw and len(raw) <= 512 and all(32 <= ord(c) < 127 for c in raw) else ''


def _content_hash(response):
    mime = response.headers.get('content-type', '').partition(';')[0].strip().lower()
    if response.truncated or not mime:
        raise ValueError("Web response is too large or has no content type")
    body = response.content.decode(response.encoding or 'utf-8', errors='strict')
    if mime == 'text/html':
        from bs4 import BeautifulSoup
        document = BeautifulSoup(body, 'html.parser')
        for item in document(['script', 'style', 'noscript', 'template']):
            item.decompose()
        normalized = ' '.join(document.get_text(' ', strip=True).split())
    elif mime.endswith('/json') or mime.endswith('+json'):
        normalized = json.dumps(json.loads(body), sort_keys=True, separators=(',', ':'))
    elif mime.endswith('/xml') or mime.endswith('+xml'):
        if re.search(r'<!\s*(DOCTYPE|ENTITY)', body, flags=re.IGNORECASE):
            raise ValueError("XML declarations beyond the document type are unsupported")
        root = ET.fromstring(body)
        queue = [(root, 0)]
        count = 0
        while queue:
            element, depth = queue.pop()
            count += 1
            if count > 12000 or depth > 64:
                raise ValueError("Feed nesting or element count is too large")
            queue.extend((child, depth + 1) for child in element)
            element.text = ' '.join((element.text or '').split())
            element.tail = ' '.join((element.tail or '').split())
            attributes = sorted(element.attrib.items())
            element.attrib.clear()
            element.attrib.update(attributes)
        normalized = ET.tostring(root, encoding='unicode')
    elif mime.startswith('text/'):
        normalized = ' '.join(body.split())
    else:
        raise ValueError("Unsupported web watch content type")
    if not normalized:
        raise ValueError("No watchable content")
    return hashlib.sha256(normalized.encode()).hexdigest()


def _site_policy(response, now):
    if response.status_code in {404, 410}:
        return {'robots_until': now + ROBOTS_LIFETIME, 'robots': '', 'gap': ORIGIN_GAP}
    if response.status_code != 200 or response.truncated:
        raise ValueError("Site access rules were unavailable")
    text = response.content.decode('utf-8-sig', errors='strict')
    rules = [line.split('#', 1)[0].strip() for line in text.splitlines()]
    directives = [line for line in rules if line.partition(':')[0].strip().lower() in
                  {'user-agent', 'allow', 'disallow', 'crawl-delay', 'request-rate'}]
    if text.strip() and not directives:
        raise ValueError("Site access rules were unavailable")
    # urllib.robotparser uses first match. Use only Disallow rules to
    # conservatively honor restrictions, including any unsupported patterns.
    has_patterns = any(any(c in line.partition(':')[2] for c in '*$%')
                       for line in directives if line.partition(':')[0].strip().lower() == 'disallow')
    policy_text = '\n'.join(line for line in directives if line.partition(':')[0].strip().lower() != 'allow')
    return {'robots_until': now + ROBOTS_LIFETIME, 'robots': policy_text, 'gap': _robots_gap(policy_text),
            'patterns': has_patterns}


def _robot_parser(policy_text):
    parser = RobotFileParser()
    if policy_text:
        parser.parse(policy_text.splitlines())
    else:
        parser.allow_all = True
    return parser


def _robots_gap(policy_text):
    parser = _robot_parser(policy_text)
    rate = parser.request_rate(USER_AGENT)
    return max(ORIGIN_GAP, parser.crawl_delay(USER_AGENT) or 0,
               rate.seconds / rate.requests if rate and rate.requests else 0)


async def observe_web(store, watch, *, transport=watch_get):
    config = watch['config']
    url, origin = config['url'], config['origin']
    now = store.clock()
    jitter = int(watch['id'][:4], 16) % 1800
    due = now + config['interval'] + jitter
    if _active_transport is not None and not _active_transport.done():
        return lambda: store.settle(watch, status=watch['status'], due=now + 300,
                                    baseline=watch['baseline'], pending=watch['pending'])
    reservation, until, origin_state, cached = store.reserve_origin(origin, url, gap=ORIGIN_GAP)
    if reservation == 'cached':
        return lambda: settle_content(store, watch, cached['digest'], due=max(due, until + MIN_WEB_INTERVAL), state={})
    if reservation == 'wait':
        return lambda: store.settle(watch, status=watch['status'], due=until + 1 + jitter % 120,
                                    baseline=watch['baseline'], pending=watch['pending'])

    def failed(*, retry_after=0, refused=False):
        failures = int(watch['state'].get('failures', 0)) + 1
        backoff = max(retry_after, min(7 * 86400, MIN_WEB_INTERVAL * 2 ** min(5, failures - 1)))
        store.settle_origin(origin, hold=backoff)
        if refused and failures >= 3:
            return lambda: store.settle(watch, status='paused', due=now + backoff, baseline=watch['baseline'],
                                        pending=watch['pending'], state={'failures': failures})
        return lambda: settle_unavailable(store, watch, due=max(due, now + backoff), state={'failures': failures})

    try:
        if origin_state.get('robots_until', 0) <= now:
            response = await _bounded_request(transport, origin + '/robots.txt', {}, MAX_ROBOTS_BYTES)
            now = store.clock()
            if response.status_code in {401, 403, 429, 451, 503}:
                return failed(retry_after=_retry_after(response.headers.get('retry-after'), now), refused=True)
            policy = _site_policy(response, now)
            gap = policy['gap']
            store.settle_origin(origin, hold=gap, state=policy)
            return lambda: store.settle(watch, status=watch['status'], due=now + gap + 1, baseline=watch['baseline'],
                                        pending=watch['pending'])
        if origin_state.get('patterns') or not _robot_parser(origin_state.get('robots', '')).can_fetch(USER_AGENT, url):
            return lambda: store.settle(watch, status='paused', due=due, baseline=watch['baseline'],
                                        pending=watch['pending'])
        headers = {}
        if cached:
            for header, key in (('If-None-Match', 'etag'), ('If-Modified-Since', 'modified')):
                if cached.get(key):
                    headers[header] = cached[key]
        response = await _bounded_request(transport, url, headers, MAX_WEB_BYTES)
        now = store.clock()
        if response.status_code in {401, 403, 429, 451, 503}:
            return failed(retry_after=_retry_after(response.headers.get('retry-after'), now), refused=True)
        if response.status_code == 304 and cached:
            sample = {**cached, 'etag': _safe_validator(response.headers.get('etag')) or cached.get('etag', ''),
                      'modified': _safe_validator(response.headers.get('last-modified')) or cached.get('modified', '')}
        elif response.status_code == 200:
            sample = {'digest': _content_hash(response), 'etag': _safe_validator(response.headers.get('etag')),
                      'modified': _safe_validator(response.headers.get('last-modified'))}
        else:
            return failed(refused=True)
    except (OSError, LookupError, ValueError, OverflowError, ET.ParseError, httpx.HTTPError, BodyTooLargeError):
        # Transport failures and rejected bodies are unavailable. Never pass
        # remote URLs, headers, or content to the scheduler log or inbox.
        return failed(refused=True)
    store.settle_origin(origin, url=url, sample=sample)
    return lambda: settle_content(store, watch, sample['digest'], due=max(due, now + config['interval']), state={})
