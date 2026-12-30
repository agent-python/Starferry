"""Build a static AltStore Classic / SideStore feed from the local iOS build."""
import datetime
import json
from pathlib import Path
import plistlib
import sys
from urllib.parse import urlsplit
from zipfile import ZipFile


def generate(ipa, base):
    parts = urlsplit(base)
    if (parts.scheme != "https" or not parts.hostname or parts.username is not None
            or parts.query or parts.fragment or "\\" in base or any(c.isspace() for c in base)):
        raise ValueError("Expected a public HTTPS directory URL without credentials or query")
    base = base.rstrip("/") + "/"
    root = "Payload/Starferry.app/"
    with ZipFile(ipa) as bundle:
        info = plistlib.loads(bundle.read(root + "Info.plist"))
        icon = bundle.read(root + "Icon.png")
        if not bundle.getinfo(root + "Starferry").file_size:
            raise ValueError("Empty executable")
    privacy = {k: v for k, v in info.items() if k.endswith("UsageDescription")}
    version = dict(version=info["CFBundleShortVersionString"], buildVersion=info["CFBundleVersion"],
                   date=datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                   minOSVersion=info["MinimumOSVersion"], size=ipa.stat().st_size,
                   downloadURL=base + ipa.name)
    app = dict(name=info["CFBundleDisplayName"], bundleIdentifier=info["CFBundleIdentifier"],
               developerName="Starferry", localizedDescription="星渡远程 iPhone 与 iPad 主控预览版",
               iconURL=base + "Icon.png", versions=[version],
               appPermissions=dict(entitlements=[], privacy=privacy))
    feed = dict(name="星渡远程", identifier="org.starferry.source", sourceURL=base + "source.json",
                apps=[app], news=[])
    (ipa.parent / "Icon.png").write_bytes(icon)
    (ipa.parent / "source.json").write_text(json.dumps(feed, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    generate(Path(__file__).resolve().parents[1] / "build/ios/Starferry-unsigned.ipa", sys.argv[1])
