"""Published topics replaced the offline Markdown curriculum converter."""
from scripts.qualify_treehouse import ROOT_IDS
from src.openclank.treehouse_global_catalogue import assignment_requirement_digest
from src.openclank.treehouse_topics import topic_catalogue


def test_requirement_identity_changes_only_by_reviewed_semantics():
    assignment = {"id": "cs:values:assessment:x", "unitId": "cs:values:x", "completionEvidence": "response", "requirementRevision": 1, "prompt": "First wording"}
    initial = assignment_requirement_digest(assignment)
    assignment["prompt"] = "Typographic correction"
    assert assignment_requirement_digest(assignment) == initial
    assignment["requirementRevision"] = 2
    assert assignment_requirement_digest(assignment) != initial
    assignment["requirementRevision"] = 1
    assignment["completionEvidence"] = "observed-success"
    assert assignment_requirement_digest(assignment) != initial


def test_published_topics_have_unique_ids_and_resolvable_links():
    catalogue = topic_catalogue()
    categories = catalogue["categories"]
    assert {c["id"] for c in categories} == ROOT_IDS
    groups = [group for category in categories for group in category["groups"]]
    topics = [topic for group in groups for topic in group["topics"]]
    ids = {topic["id"] for topic in topics}
    assert len(ids) == len(topics) == 291
    assert len({g["id"] for g in groups}) == len(groups) == 49
    assert all(t["title"].strip() and set(t["related"]) <= ids for t in topics)
    assert set(catalogue["aliases"].values()) <= ids | {g["id"] for g in groups}
