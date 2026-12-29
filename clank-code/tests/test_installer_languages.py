"""Exercise the offline installer translation assets without compiling a release."""
import json
import re

from scripts import installer_languages, installer_notices


def test_released_french_wizard_and_windows_notices(tmp_path):
    bundle = tmp_path / "languages.js"
    installer_languages.bundle(bundle)
    languages = json.loads(bundle.read_text(encoding="utf-8").split("=", 1)[1].strip().removesuffix(";"))
    french = languages["fr"]
    assert french["Welcome"] == "Bienvenue"
    assert french["Continue"] == "Continuer"
    assert french["Install Open Clank"] == "Installer Open Clank"
    assert any(key.startswith("Thank you to the contributors") for key in french)

    labels = installer_notices.notice_labels({"ACKNOWLEDGMENTS.md": "", "LICENSE": ""})
    installer_notices.windows_indexes(tmp_path, labels)
    credits = (tmp_path / "credits-fr.txt").read_text(encoding="utf-8-sig").splitlines()
    assert credits[0] == french["Licenses & credits"]
    assert credits[2] == french["Acknowledgments"]
    assert set(credits[3:]) == {"0\t" + french["Acknowledgments"], "1\t" + french["Open Clank license"]}
    terms = (tmp_path / "terms-fr.txt").read_text(encoding="utf-8-sig")
    original = installer_notices.TERMS.read_text(encoding="utf-8").strip()
    translated = [french[part] for part in original.split("\n\n")]
    assert terms == "\n\n".join([*translated, french["Original terms (English)"], original])


def test_french_wizard_has_custom_strings_and_language_resources():
    script = (installer_languages.ROOT / "scripts/windows-installer.iss").read_text(encoding="utf-8-sig")
    messages = script.split("[CustomMessages]", 1)[1].split("[Tasks]", 1)[0]
    used = set(re.findall(r"CustomMessage\('([A-Za-z]+)'\)|\{cm:([A-Za-z]+)\}", script))
    names = {left or right for left, right in used}
    assert "WelcomeCopy" in names
    for name in names:
        assert re.search(rf"^{name}=.+$", messages, re.M)
        assert re.search(rf"^fr\.{name}=.+$", messages, re.M)
    assert r'Name: "fr"; MessagesFile: "compiler:Languages\French.isl"' in script
    assert "$0c: Result := 'fr'" in script
    assert "TermsFile := 'terms-fr.txt'" in script
