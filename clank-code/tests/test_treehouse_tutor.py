"""Disposable learning sessions, without providers or external reminders."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from src.openclank import treehouse_tutor as tutor

OUTLINE = """[S1] Retry safely | Identify a lost receipt.
[S2] Recover after a restart | Requires S1. Trace the durable record.
[D1] Diagnose retry knowledge.
[F1] Combine persistence and retry.
[Ask S1] What if the receipt never arrives?"""


class TreeHouseTutorTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.repo = tutor.TreeHouseRepository(Path(folder.name) / "catalogue.sqlite3",
                                             course_files_root=Path(folder.name) / "vaults")
        self.clock = patch.object(tutor.time, "time", return_value=1000000)
        self.now = self.clock.start()
        self.addCleanup(self.clock.stop)

    def begin(self, request="Make me a course on queue delivery", **kwargs):
        state = tutor.start(tutor.parse_request(request), account_id="alice",
                            workspace_id="default", turn_id="first", **kwargs)
        return tutor.reply(state, OUTLINE, turn_id="first", username="alice", repo=self.repo)

    def exchange(self, state, answer, feedback):
        identity = str(len(state["seen"]))
        pending = tutor.turn(state, answer, turn_id=identity)
        return tutor.reply(pending, feedback, turn_id=identity, username="alice", repo=self.repo)

    def test_explicit_only(self):
        for text in ("Explain a course", "I said quiz me", "> quiz me", '"quiz me"',
                     "quiz me\nquoted material", "Please explain the final exam"):
            self.assertIsNone(tutor.parse_request(text))
        for text, mode in (("quiz me", "quiz"), ("review this with me over time", "review"),
                           ("give me a final exam", "exam"), ("turn this question into a course", "course"),
                           ("create a course about retries for my team", "author")):
            self.assertEqual(tutor.parse_request(text)["mode"], mode)
        quiz = self.exchange(self.begin("quiz me"), "retry", "[Result +] Yes")
        self.assertNotIn("dueAt", quiz["skills"]["S1"])
        self.assertIn("memory-only", tutor.guidance(self.begin(temporary=True)))
        self.assertEqual(self.repo.get_catalogue("alice", "default"), (None, 0))

    def test_course(self):
        s = self.begin()
        private, _ = self.repo.get_catalogue("alice", "default")
        self.assertEqual(private["courses"][s["id"]]["status"], "draft")
        self.assertEqual(len(private["activities"]), 2)
        self.assertEqual(len(private["assignments"]), 2)
        for field in ("enrollments", "evidence", "submissions"):
            self.assertFalse(private[field])
        self.assertEqual(self.repo.get_catalogue("bob", "default"), (None, 0))
        self.assertNotIn("level", s["skills"]["S2"])
        s = self.exchange(s, "I don't know", "[Result -] Receipt loss is ambiguous.\n[Ask S1] Why?")
        s = self.exchange(s, "Could be accepted.", "[Result +] Correct.\n[Ask S2] Where is it stored?")
        s = self.exchange(s, "Disk", "[Result +] Right. Adjust placement?")
        self.assertEqual(s["phase"], "placement")
        s = self.exchange(s, "Continue", "[Ask S1] What should survive receipt loss?")
        s = self.exchange(s, "hint", "[Ask S1] Think of a stable identifier.")
        s = self.exchange(s, "request ID", "[Result +] Yes.")
        self.assertTrue(s["skills"]["S1"]["assisted"])
        self.assertEqual(s["skills"]["S1"]["level"], 3)
        self.assertIs(tutor.reply(s, "[Result R]", turn_id=s["seen"][-1], username="alice"), s)
        self.now.return_value += 86401
        s = self.exchange(s, "continue", "[Ask S1] A delayed duplicate arrives. Now what?")
        self.assertNotIn("S1", tutor.turn(s, "wait", turn_id="later")["due"])
        s = self.exchange(s, "Reuse the durable result", "[Result R] Correct.")
        self.assertEqual(s["skills"]["S1"]["interval"], 3)
        self.assertLess(s["skills"]["S1"]["level"], 4)
        s = self.exchange(s, "start final exam", "[Ask S1] Retry twice. How many results?")
        s = self.exchange(s, "one", "[Result +] Yes.\n[Ask S2] Restart now. What remains?")
        self.assertEqual(s["skills"]["S1"]["level"], 4)
        self.assertEqual(s["phase"], "final")
        s = self.exchange(json.loads(json.dumps(s)), "saved ID",
                          "[Result +] Yes.\n[Ask combined] Server restarted before retry. What happens?")
        s = self.exchange(s, "process twice", "[Result -] Check the persisted ID.")
        self.assertEqual(s["phase"], "feedback")
        self.assertEqual(s["final"]["combined"], "-")
        s = self.exchange(s, "retest", "[Ask S1] A new timeout occurs. Predict the result.")
        self.assertFalse(s["final"])
        self.assertEqual(s["phase"], "final")

    def test_file_authority_and_edited_curriculum(self):
        with patch.object(self.repo, "course_files_enabled", return_value=True):
            s = self.begin()
        state, _ = self.repo.get_catalogue("alice", "default")
        pointer = state["_courseFileSources"][s["id"]]
        store = self.repo.course_source_store()
        item = next(iter(state["activities"].values()))
        self.assertNotIn("content", item)
        s = self.exchange(s, "retry", "[Result +] Yes.\n[Ask S2] Why?")
        self.assertNotIn("changed", s)
        (store.vault(pointer) / item["contentFile"]["path"]).write_text("New material")
        s = self.exchange(s, "wrong", "[Result -] No.")
        self.assertTrue(s["changed"])
        self.assertNotIn("level", s["skills"]["S2"])

    def test_intervals_and_missed_review(self):
        s = self.begin("review this with me over time")
        for days in (1, 3, 7, 14, 14):
            s = self.exchange(s, "saved ID", "[Result R] Correct.\n[Ask S1] Try a new case.")
            self.assertEqual(s["skills"]["S1"]["interval"], days)
            self.now.return_value += days * 86400
        s = self.exchange(s, "don't know", "[Result -] Retry after a lost receipt.")
        self.assertEqual(s["skills"]["S1"]["interval"], 1)
        self.assertFalse(s["skills"]["S1"]["success"])
        self.assertEqual(self.repo.get_catalogue("alice", "default"), (None, 0))

    def test_incomplete_outline_and_mode_switch(self):
        s = tutor.start(tutor.parse_request("make a course on delivery"),
                        account_id="alice", workspace_id="default", turn_id="one")
        s = tutor.reply(s, "[S1] Retry | Predict receipt loss", turn_id="one",
                        username="alice", repo=self.repo)
        self.assertTrue(s["incompleteOutline"])
        self.assertEqual(self.repo.get_catalogue("alice", "default"), (None, 0))
        s = self.exchange(s, "try again", OUTLINE)
        self.assertIn("digest", s)
        self.assertNotIn("incompleteOutline", s)
        s = self.exchange(s, "Please give me a final exam on queues", "[Ask S1] What survives?")
        self.assertEqual(s["phase"], "final")
        self.assertIn("digest", s)

    def test_author_and_skip(self):
        s = self.begin("write a course for my team on queues")
        self.assertNotIn("question", s)
        s = self.exchange(self.begin(temporary=True), "skip", "[Result +] Materials")
        self.assertEqual(s["phase"], "practice")
        self.assertEqual(s["diagnostic"], 0)


if __name__ == "__main__":
    unittest.main()
