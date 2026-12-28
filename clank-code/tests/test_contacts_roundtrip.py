"""Regression cases from @quackadoodlegpt, including CSV round trips."""
import asyncio
import csv
import io

import pytest
from routes.contacts import contacts_routes as contacts


@pytest.fixture
def local(tmp_path, monkeypatch):
    monkeypatch.setattr(contacts, "LOCAL_CONTACTS_FILE", tmp_path / "contacts.json")
    monkeypatch.setattr(contacts, "DATA_DIR", tmp_path)
    monkeypatch.setattr(contacts, "_get_carddav_config", lambda: {})
    monkeypatch.setattr(contacts, "_contact_cache", {"contacts": [], "fetched_at": None})
    return {r.endpoint.__name__: r.endpoint for r in contacts.setup_contacts_routes().routes}


def test_identity_and_stale_edit(local):
    card = "BEGIN:VCARD\nVERSION:4.0\nUID:pat\nTEL:123\nEND:VCARD"
    assert contacts._import_vcards(card)["imported"] == 1
    assert contacts._import_vcards(card)["skipped"] == 1
    edit = local["edit_contact"]
    assert asyncio.run(edit("pat", {"phones": ["456"]}))["success"]
    assert contacts._load_local_contacts()[0]["phones"] == ["456"]
    contact = dict(uid="robin", name="Robin", emails=["old@example.org"], address="10 Test St")
    for row in (contact, dict(contact, emails=["desk@example.org"]),
                dict(contact, name="Bo", uid="bo", emails=["desk@example.org"])):
        assert contacts._import_vcards(contacts._contacts_to_vcf([row]))["imported"] == 1
    assert asyncio.run(edit("robin", {"address": ""}))["success"]
    rows = contacts._load_local_contacts()
    assert len(rows) == 3 and rows[1]["address"] == "" and rows[2]["address"] == "10 Test St"
    assert rows[1]["emails"] == ["desk@example.org"]
    assert contacts._delete_contact("robin")
    assert not asyncio.run(edit("robin", {"name": "stale"}))["success"]
    assert [r["uid"] for r in contacts._load_local_contacts()] == ["pat", "bo"]


def test_csv_roundtrip(local):
    rows = [dict(name="李, Pat", uid="p", emails=["a@example.org", "b@example.org"],
                 phones=["+123", "003"], address="Flat 1, Main St"),
            dict(name="Bo", uid="b", phones=["555"], emails=[], address="")]
    data = contacts._contacts_to_csv(rows)
    assert len(list(csv.reader(io.StringIO(data)))) == 3
    assert contacts._import_csv_contacts("\ufeff" + data)["imported"] == 2
    assert contacts._load_local_contacts() == rows
    assert contacts._import_csv_contacts(data)["skipped"] == 2
    assert contacts._import_csv_contacts("name;phone\nAna;123")["imported"] == 1
    assert contacts._import_csv_contacts("Joe,joe@example.org,456")["imported"] == 1


def test_legacy_duplicate_ids(local):
    contacts._save_local_contacts([dict(name="A", uid="one"), dict(name="B", uid="one")])
    a, b = contacts._load_local_contacts()
    assert a["uid"] != b["uid"]
    assert asyncio.run(local["edit_contact"](b["uid"], {"name": "Bee"}))["success"]
    assert [r["name"] for r in contacts._load_local_contacts()] == ["A", "Bee"]
    contacts._delete_contact(a["uid"])
    assert [r["name"] for r in contacts._load_local_contacts()] == ["Bee"]


def test_add_contacts_sharing_reception(local):
    for name in ("Ari", "Bo", "Ari"):
        assert asyncio.run(local["add_contact"]({
            "name": name, "email": "desk@example.org", "phone": "123",
        }))["success"]
    assert [c["name"] for c in contacts._load_local_contacts()] == ["Ari", "Bo"]
