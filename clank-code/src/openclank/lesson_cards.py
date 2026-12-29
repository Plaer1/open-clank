"""Optional per-chat FSRS-6 decks, one schedule per cue across decks."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from .lesson import require, text

DEFAULT = dict(retention=.9, learning=[1, 10], relearning=[10], hour=4, zone="UTC")


def scheduler(options):
    from fsrs import Scheduler
    retention, hour = options.get("retention"), options.get("hour")
    require(type(retention) in (float, int) and .7 <= retention <= .99)
    require(type(hour) is int and 0 <= hour <= 23)
    try:
        ZoneInfo(text(options.get("zone"), 100))
    except ZoneInfoNotFoundError as exc:
        raise ValueError("Unknown time zone.") from exc
    def steps(values):
        require(isinstance(values, list) and 1 <= len(values) <= 10 and
                all(type(v) is int and 1 <= v <= 1440 for v in values), "Use steps of 1–1440 minutes.")
        return tuple(timedelta(minutes=v) for v in values)
    return Scheduler(desired_retention=retention, learning_steps=steps(options.get("learning")),
                     relearning_steps=steps(options.get("relearning")))


def due(card, options, now):
    stamp = datetime.fromisoformat(card["schedule"]["due"])
    if card["schedule"]["state"] != 2:
        return stamp <= now
    def day(t):
        return (t.astimezone(ZoneInfo(options["zone"])) - timedelta(hours=options["hour"])).date()
    return day(stamp) <= day(now)


def cards(s, data):
    from fsrs import Card, Rating
    action = data["action"]
    deck = s.setdefault("cards", [])
    if action == "cardSettings":
        options = {k:data.get(k) for k in DEFAULT}
        scheduler(options)
        s["options"] = options
        return
    card = next((c for c in deck if c["id"] == data.get("id")), None)
    if action in ("cardAdd", "cardEdit"):
        name = text(data.get("deck"), 80).strip()
        front, back = text(data.get("front"), 500), text(data.get("back"), 1500)
        normalize = lambda x: " ".join(x.casefold().split())
        prior = next((c for c in deck if normalize(c["front"]) == normalize(front)), None)
        if action == "cardAdd":
            if prior:
                require(normalize(prior["back"]) == normalize(back), "Cue already exists with a different answer. Edit the original.")
                if name not in prior["decks"]:
                    prior["decks"].append(name)
                prior["archived"] = False
                return
            card = dict(id=uuid4().hex, decks=[name], schedule=Card().to_dict(), reviews=[], archived=False)
            deck.append(card)
        else:
            require(card and (not prior or prior is card), "Duplicate or missing card.")
        card.update(front=front, back=back)
        return
    require(card, "Unknown card.")
    if action == "cardArchive":
        card["archived"] = not card["archived"]
        return
    require(action == "cardRate" and not card["archived"])
    rating = data.get("rating")
    require(type(rating) is int and 0 <= rating <= 4)
    now = datetime.now(timezone.utc)
    if rating:
        options = s.get("options", DEFAULT)
        require(due(card, options, now), "Use unrated practice before this card is due.")
        next_card, _ = scheduler(options).review_card(Card.from_dict(card["schedule"]), Rating(rating), now)
        card["schedule"] = next_card.to_dict()
    card["reviews"].append(dict(at=now.isoformat(), rating=rating))


def deck_view(state):
    options = state.get("options", DEFAULT)
    now = datetime.now(timezone.utc)
    rows = []
    for c in state.get("cards", []):
        ratings = [r["rating"] for r in c["reviews"]]
        rows.append(dict(id=c["id"], decks=c["decks"], front=c["front"], back=c["back"],
                         archived=c["archived"], due=due(c, options, now), date=c["schedule"]["due"],
                         rated=sum(bool(r) for r in ratings), extra=ratings.count(0), again=ratings.count(1)))
    return dict(cards=rows, options=options)
