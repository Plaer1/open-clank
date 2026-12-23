"""Treehouse catalogue and upgraded account milestones."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from src.openclank.copal_treehouse_repository import TreeHouseRepository
from src.openclank.treehouse_achievements import AwardRecord, TreeHouseAchievementEngine
from src.openclank.treehouse_topics import topic_catalogue


class TopicTests(unittest.TestCase):
    def test_topic_coverage(self):
        catalogue = topic_catalogue()
        categories = catalogue["categories"]
        groups = [group for category in categories for group in category["groups"]]
        topics = [topic for group in groups for topic in group["topics"]]
        ids = {topic["id"] for topic in topics}
        self.assertEqual((len(categories), len(groups), len(topics), len(ids)), (4, 49, 291, 291))
        for topic in topics:
            self.assertEqual(set(topic), {"id", "title", "related"})
            self.assertTrue(set(topic["related"]) <= ids)
            self.assertEqual(len(topic["related"]), len(set(topic["related"])))
        self.assertTrue(set(catalogue["aliases"].values()) <= ids | {group["id"] for group in groups})

    def test_legacy_awards_preserved_and_hidden_across_restart(self):
        with TemporaryDirectory() as temp:
            path = Path(temp) / "treehouse.sqlite3"
            repo = TreeHouseRepository(path)
            account = "test-owner"
            now = "2026-12-21T00:00:00Z"
            repo.put_achievement_award(AwardRecord(account, "N28", now, (), "live"))
            repo.enqueue_award_notification(account, "N28")
            engine = TreeHouseAchievementEngine(repo)
            self.assertEqual(engine.presentation(account)["counter"], "0/4")
            events = [
                {"source_event_id": name, "event_family": name, "occurred_at": now, "actor_kind": "user",
                 "kind": "U" if name == "shell.ready" else "R",
                 "result": "acknowledged" if name == "shell.ready" else "committed", "facts": facts}
                for name, facts in [
                    ("shell.ready", {"accountResolved": True, "visiblyMounted": True}),
                    ("conversation.turn.completed", {"userTurnPersisted": True, "assistantCompleted": True, "origin": "user"}),
                    ("theme.preference.saved", {"confirmed": True, "themeDigest": "dark"}),
                    ("document.saved", {"confirmed": True}),
                ]
            ]
            result = engine.ingest(account, events)
            self.assertEqual(len(result["newAwards"]), 4, result)
            self.assertEqual(len(repo.list_pending_notifications(account, limit=1)), 1)
            self.assertEqual({r["achievement_id"] for r in repo.list_pending_notifications(account)},
                             {"N01", "N02", "N25", "N43"})
            repo = TreeHouseRepository(path)
            engine = TreeHouseAchievementEngine(repo)
            self.assertFalse(engine.ingest(account, events)["newAwards"])
            self.assertEqual(engine.presentation(account)["counter"], "4/4")
            self.assertEqual(engine.presentation("other")["counter"], "0/4")
            self.assertTrue(repo.get_achievement_award(account, "N28"))
