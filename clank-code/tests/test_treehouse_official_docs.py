"""TreeHouse handbook identity/alias/privacy contracts; no prose-size checks."""
import json
from src.openclank.official_docs import article_by_id, known_names, official_reference, official_payloads, OFFICIAL_DOCS_SEED_VERSION


def test_treehouse_title_change_keeps_stable_identity_and_previous_aliases():
    article=article_by_id("openclank-docs-treehouse")
    assert article["name"]=="OpenClank/TreeHouse"
    assert "TreeHouse and Field Guide" in article["aliases"]
    assert "OpenClank/TreeHouse and Field Guide" in known_names()
    reference=official_reference(article["id"])
    assert reference["version"]==OFFICIAL_DOCS_SEED_VERSION
    assert reference["docId"]==article["id"]


def test_learning_body_contains_no_private_author_payload_or_executable_source():
    article=article_by_id("openclank-docs-treehouse")
    assert ".clanker/" not in article["body"]
    assert '"completionCriteria"' not in article["body"]
    payload=next(p for p in official_payloads() if p.get("docId")==article["id"])
    assert payload["read_only"] is True
    record=json.loads(payload["content"])
    properties={p["key"]:p.get("value") for p in record["properties"]}
    assert properties["docId"]==article["id"]
    assert properties["builtin"] is True


def test_treehouse_media_resolves_with_provenance_and_file_integrity():
    from pathlib import Path
    import hashlib
    from src.openclank.official_docs_assets import ASSETS
    from src.openclank.official_docs_content import ARTICLE_ASSETS
    active = ARTICLE_ASSETS.get("openclank-docs-treehouse", ())
    body = article_by_id("openclank-docs-treehouse")["body"]
    for asset_id in active:
        asset = ASSETS[asset_id]
        assert asset["state"] == "ready"
        assert asset["alt"] and asset["caption"] and asset["qualification"]
        provenance = asset["provenance"]
        assert provenance["kind"] and provenance["license"]
        if asset["qualification"] == "source-candidate-normal-auth":
            assert provenance["source_digest"].startswith("sha256:")
            assert asset["masters"][0]["mime"] == "image/png"
        else:
            assert provenance.get("source_digest") or provenance.get("source")
        assert next(item["url"] for item in asset["variants"] if item["role"] == "image") in body

    # The topic list has no course screenshots. Keep validating the files and
    # provenance of any new illustration when one is attached to this guide.
    assert "/static/docs/media/treehouse-" not in body
    assert "/static/docs/media/manual-treehouse-" not in body
    if not active:
        assert "/static/docs/media/" not in body
    for asset_id in active:
        asset = ASSETS[asset_id]
        for item in asset["masters"] + asset["variants"]:
            file = Path(item.get("path") or item["url"].lstrip("/"))
            assert file.stat().st_size == item["bytes"]
            assert hashlib.sha256(file.read_bytes()).hexdigest() == item["sha256"]
    assert 'treehouse-player-20261007' not in body


def test_topic_search_and_achievements_match_the_shipped_guide():
    body = article_by_id("openclank-docs-treehouse")["body"]
    topics, awards = body.split("## Achievements")
    assert "[TreeHouse](clank://treehouse)" in topics
    for name in ("Programming", "Games", "AI", "Open Clank", "**All topics**"):
        assert name in topics
    for action in ("search", "Expand a topic", "Clear the search"):
        assert action in topics
    for label in ("**Copal → Achievements**", "**Settings → Advanced → Achievements**",
                  "first launch", "first chat reply", "first saved theme", "first file saved", "once per account"):
        assert label in awards
    for retired in ("Explore Quests", "Save draft", "Submit response", "Completion evidence",
                    "Save attempt", "Recheck shared quests", "Search learning"):
        assert retired not in body


def test_topic_list_upgrade_preserves_old_learning_records_without_activation():
    from pathlib import Path
    guide = Path("docs/upgrading.md").read_text()
    section = guide.split("## TreeHouse catalogue and old defaults")[1].split("## ")[0]
    instructions = " ".join(section.split())
    assert "Existing courses, drafts and progress stay on disk" in instructions
    assert "TREEHOUSE_REPOSITORY_PATH" in instructions
    assert "requires no course migration, activation or retirement command" in instructions
    assert "Retired awards stay out of the count and notifications" in instructions
    for retired in ("activate_treehouse_storage.py", "retire_treehouse_defaults.py"):
        assert retired not in instructions


def test_released_manual_translations_use_topics_and_keep_the_launcher_link():
    from pathlib import Path
    catalogs = Path("static/i18n")
    locales = json.loads((catalogs / "registry.json").read_text())["released_locales"]
    for locale in locales:
        messages = json.loads((catalogs / f"{locale}.json").read_text())
        body = messages["docs.openclank-docs-treehouse.body"]
        assert "[TreeHouse](clank://treehouse)" in body, locale
        assert "Copal" in body and "Orb" in body, locale
        assert "/static/docs/media/treehouse-" not in body, locale
