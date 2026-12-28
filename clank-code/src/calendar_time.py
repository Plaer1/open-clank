"""Source time zones and stored UTC occurrence keys for iCalendar events."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def source_zone(tzid):
    if not tzid:
        return None
    try:
        return ZoneInfo(tzid)
    except (ZoneInfoNotFoundError, ValueError):
        return None


def source_tzid(dt):
    tz = getattr(dt, "tzinfo", None)
    name = getattr(tz, "key", None) or getattr(tz, "zone", None)
    return name if name and name.upper() not in {"UTC", "ETC/UTC"} and source_zone(name) else None


def imported_exdates(component):
    """Use the same date or UTC-minute keys as the calendar's delete action."""
    values = component.get("EXDATE", [])
    keys = set()
    for field in values if isinstance(values, list) else [values]:
        for item in field.dts:
            dt = item.dt
            if isinstance(dt, datetime):
                if dt.tzinfo:
                    dt = dt.astimezone(timezone.utc)
                keys.add(dt.strftime("%Y-%m-%dT%H:%M"))
            else:
                keys.add(dt.isoformat())
    return sorted(keys)


def recurrence_data(event):
    """Older rows store only an EXDATE array. Imported series also carry ICS metadata."""
    import json
    try:
        raw = json.loads(getattr(event, "recurrence_exdates", "") or "[]")
    except (ValueError, TypeError):
        return {}
    if isinstance(raw, dict):
        return raw
    return {"exdates": raw} if isinstance(raw, list) else {}


def import_metadata(component):
    from icalendar import Event
    retained = Event()
    for field in ("UID", "RECURRENCE-ID", "ATTENDEE", "ORGANIZER", "RDATE", "STATUS"):
        if field in component:
            retained[field] = component[field]
    for child in component.subcomponents:
        if child.name == "VALARM":
            retained.add_component(child)
    return retained.to_ical().decode()
