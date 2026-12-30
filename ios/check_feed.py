from pathlib import Path
import json
import tempfile
from zipfile import ZipFile
from feed import generate

with tempfile.TemporaryDirectory() as directory:
    ipa = Path(directory) / "Starferry-unsigned.ipa"
    with ZipFile(ipa, "w") as z:
        for name in ("Info.plist", "Icon.png"):
            z.write(Path(__file__).with_name(name), "Payload/Starferry.app/" + name)
        z.writestr("Payload/Starferry.app/Starferry", b"fixture")
    for invalid in ["http://example.org", "https://a:b@example.org", "https://example.org/?secret=1"]:
        try:
            generate(ipa, invalid)
        except ValueError:
            continue
        raise AssertionError(invalid)
    base = "https://example.org/ios/"
    generate(ipa, base)
    feed = json.loads((ipa.parent / "source.json").read_text(encoding="utf-8"))
    app = feed["apps"][0]
    version = app["versions"][0]
    assert version["size"] == ipa.stat().st_size
    assert version["downloadURL"] == base + ipa.name
    assert app["bundleIdentifier"] == "org.starferry.controller"
    assert "NSMicrophoneUsageDescription" in app["appPermissions"]["privacy"]
    assert (ipa.parent / "Icon.png").read_bytes() == Path(__file__).with_name("Icon.png").read_bytes()
    print("Feed checks passed")
