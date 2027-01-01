"""Build and verify two optional offline Windows packages from the canonical release ZIP.

Usage after packaging: python -B -X utf8 scripts/windows_update.py --previous <root>
Use Python 3.10+, py7zr 0.22+ and the Windows .NET Framework compiler.
No dependencies are fetched. The update creates a fresh folder; it never replaces
an installed client or loads user configuration.
"""
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZIP_DEFLATED
from io import BytesIO
from hashlib import sha256
from contextlib import ExitStack
import argparse
import json
import os
import re
import struct
import subprocess
import tempfile

TITLE = "星渡远程"
VERSION = "1.5.5"
# Folder, Windows build, bundled mobile build, SHA-256 of the published ZIP.
SOURCES = [
    ("release-1.5.2", "1.5.2", "1.5.2-preview.1",
     "9bf6f4973f5c8bc55c9fca8c7986d20fbeeb7bf1dc29cf3d68afe2c4f212d5ec"),
    ("release-android-1.5.2-preview.2", "1.5.2", "1.5.2-preview.2",
     "129869980d2b6e335d2cbc78d30bb393304060986cded81e1b32b44672f92773"),
    ("release-1.5.3", "1.5.3", "1.5.3-preview.1",
     "566fd52bccb4922e14b13f6500804ca39e0025e99b018f66b366be6d3903f844"),
    ("Starferry-1.5.3-merged-test", "1.5.3", "1.5.3-preview.1",
     "212b465d44284237f299bc3668b368ce318ad3c04fd8ca4a8f69674531afcad6"),
    ("release-1.5.4", "1.5.4", "1.5.4-preview.1",
     "deb906ceef7bcb38ddcf80471e54b24a286652b3406a9f85335d087522853225"),
    ("Starferry-1.5.4-merged-test", "1.5.4", "1.5.4-preview.1",
     "cf753af3d160d0ae1def05bfb9178d879363e0c47612a79007bb1b351dce78b0"),
]
WINDOWS = "Starferry-Windows-x64-" + VERSION
UPGRADE = "Starferry-Upgrade-x64-to-" + VERSION + ".exe"
COMPACT = WINDOWS + ".7z"
APP = TITLE + ".exe"


def require(condition, message="Inconsistent update data"):
    if not condition:
        raise ValueError(message)


def digest(file):
    h = sha256()
    with file.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def plain(file):
    require(file.resolve() == file.absolute() and file.is_file() and file.stat().st_nlink == 1,
            "Expected a regular file: " + file.name)
    return file


def contents(zipfile):
    names = []
    for entry in zipfile.infolist():
        name = entry.filename
        require(name.startswith(TITLE + "/") and not entry.is_dir())
        parts = name.split("/")
        require(all(re.fullmatch(r"[\w\-\u4e00-\u9fff][\w.\-%\u4e00-\u9fff]*", part)
                    and not part.endswith(".") for part in parts))
        require(str(PurePosixPath(name)) == name and entry.file_size <= 512 * 1024**2)
        names.append(name[len(TITLE)+1:])
    require(APP in names and "resources/app.asar" in names)
    require(len(names) == len({name.casefold() for name in names}) < 128)
    return names


def source_name(name, index):
    if name.endswith(".apk"):
        return name.replace("-" + VERSION + "-preview.1.apk", "-" + SOURCES[index][2] + ".apk")
    return name


def apk_parts(data):
    # Compare each ZIP member's exact on-disk payload. Offsets in the earlier
    # APKs differ. Every local header and signing block comes from the new APK.
    result = {}
    with ZipFile(BytesIO(data)) as apk:
        for entry in apk.infolist():
            if entry.compress_size < 16384:
                continue
            offset = entry.header_offset
            name_len, extra_len = struct.unpack_from("<HH", data, offset + 26)
            first = offset + 30 + name_len + extra_len
            result[entry.filename] = (first, entry.compress_size)
    return result


def spans(name, new, old):
    """Return non-overlapping exact copies shared by all source editions."""
    if new and all(new == item for item in old):
        yield 0, len(new), [0] * len(old)
    elif name.endswith(".apk"):
        old_parts = [apk_parts(data) for data in old]
        for key, (start, size) in sorted(apk_parts(new).items(), key=lambda i: i[1][0]):
            if any(key not in pieces for pieces in old_parts):
                continue
            offsets = [pieces[key][0] for pieces in old_parts]
            if all(data[pos:pos+size] == new[start:start+size] for data, pos in zip(old, offsets)):
                yield start, size, offsets
    elif name.endswith(".html"):
        # Documentation images tend to be unchanged even when the prose moves.
        for match in re.finditer(rb"data:image/[\w+.-]+;base64,[a-zA-Z0-9+/=]{16384,}", new):
            image = match.group()
            offsets = [data.find(image) for data in old]
            if min(offsets) >= 0:
                yield match.start(), len(image), offsets
    else:
        # Electron's runtime sections stay at their original offsets. Include
        # complete new bytes for every changed 16 KiB page, including PE resources.
        first = None
        size = 16384
        for start in range(0, len(new), size):
            block = new[start:start+size]
            if all(block == data[start:start+size] for data in old):
                if first is None:
                    first = start
            elif first is not None:
                yield first, start - first, [first] * len(old)
                first = None
        if first is not None:
            yield first, len(new) - first, [first] * len(old)


def add_file(bundle, lines, name, new, old_names, old, report, literals):
    h = sha256(new).hexdigest()
    lines.append("\t".join(["file", name, str(len(new)), h] + old_names))
    # Standard and private APKs contain identical compressed JS/CSS. Keep their
    # original ZIP headers and signature blocks, sharing large payloads by value.
    cuts = []
    if name.endswith(".apk"):
        for start, size in apk_parts(new).values():
            cuts.extend((start, start + size))
        cuts.sort()
    previous = copied = shared = 0
    for first, length, offsets in [*spans(name, new, old), (len(new), 0, [])]:
        require(previous <= first <= first + length <= len(new))
        if first > previous:
            for end in [*(cut for cut in cuts if previous < cut < first), first]:
                if end == previous:
                    continue
                payload = new[previous:end]
                key = "data-" + sha256(payload).hexdigest()
                if key in literals:
                    require(payload == literals[key])
                    shared += len(payload)
                else:
                    bundle.writestr(key, payload)
                    literals[key] = payload
                lines.append("\t".join(["data", key, str(len(payload))]))
                previous = end
        if length:
            require(len(offsets) == len(old))
            lines.append("\t".join(["copy", *map(str, offsets), str(length)]))
            copied += length
        previous = first + length
    lines.append("end")
    report[name] = {"sha256": h, "length": len(new), "reused": copied, "shared": shared}


def compile_tool(work, test=False):
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    target = work / ("verify-update.exe" if test else UPGRADE)
    args = [str(csc), "/nologo", "/optimize+", "/platform:x64", "/codepage:65001",
            "/r:System.Windows.Forms.dll", "/r:System.IO.Compression.dll", "/r:System.Drawing.dll",
            "/resource:" + str(work / "blocks.zip") + ",Starferry.Update,private",
            "/out:" + str(target)]
    if test:
        args += ["/target:exe", "/define:CHECK_UPDATE"]
    else:
        args += ["/target:winexe", "/win32icon:" + str(Path("build/star.ico").resolve())]
    subprocess.run(args + [str(Path("native/OfflineUpgrade.cs").resolve())], check=True)
    return plain(target)


def verify_files(root, report):
    require(root.is_dir() and root.resolve() == root.absolute())
    files = {file.relative_to(root).as_posix(): file for file in root.rglob("*") if file.is_file()}
    require(set(files) == set(report), "File list mismatch")
    for name, file in files.items():
        require(digest(plain(file)) == report[name]["sha256"], "File mismatch: " + name)


def run_check(exe, *args, success=True):
    rc = subprocess.run([str(exe), *map(str, args)], timeout=90,
                        creationflags=subprocess.CREATE_NO_WINDOW).returncode
    require(rc == (0 if success else 1), "Unexpected update result " + str(rc))


def upgrade(previous, new_zip, work, report):
    source_zips = [plain(previous / folder / ("Starferry-Windows-x64-" + version + ".zip"))
                   for folder, version, _, _ in SOURCES]
    for source, (_, _, _, expected) in zip(source_zips, SOURCES):
        require(digest(source) == expected, "Use the original published ZIP for " + source.parent.name)
    lines = ["Starferry 1.5.2/1.5.3/1.5.4 > " + VERSION]
    details, literals = {}, {}
    with ExitStack() as stack, ZipFile(new_zip) as new, \
            ZipFile(work / "blocks.zip", "x", ZIP_DEFLATED, compresslevel=9) as bundle:
        old = [stack.enter_context(ZipFile(src)) for src in source_zips]
        earlier = [contents(edition) for edition in old]
        for name in sorted(contents(new), key=lambda n: n == APP):
            old_names = [source_name(name, i) for i in range(len(old))]
            data = [edition.read(TITLE + "/" + old_names[i]) if old_names[i] in earlier[i] else b""
                    for i, edition in enumerate(old)]
            add_file(bundle, lines, name, new.read(TITLE + "/" + name), old_names, data, details, literals)
            del data
        lines.insert(1, str(len(details)))
        bundle.writestr("plan.tsv", ("\n".join(lines) + "\n").encode("utf-8"))
    report["files"] = details
    report["shared"] = sum(row["shared"] for row in details.values())
    report["reused"] = sum(row["reused"] for row in details.values())
    report["unpacked"] = sum(row["length"] for row in details.values())
    tool = compile_tool(work)
    writer = compile_tool(work, test=True)
    for edition, source in enumerate(source_zips):
        # All prior kits are read only. Use isolated copies so the tests don't
        # depend on any user's current installation.
        extracted = work / ("old" + str(edition))
        with ZipFile(source) as z:
            contents(z)
            z.extractall(extracted)
        origin = extracted / TITLE / APP
        parent = work / ("assembled" + str(edition))
        parent.mkdir()
        run_check(tool, "--check", origin)
        run_check(writer, "--cancel-test", origin, parent, success=False)
        require(not list(parent.iterdir()), "Partial files left after cancellation")
        run_check(writer, origin, parent)
        dest = parent / (TITLE + "-" + VERSION)
        verify_files(dest, details)
        run_check(writer, origin, parent, success=False)
        require(digest(dest / APP) == details[APP]["sha256"])
        # Corrupt a reused file in the disposable test fixture only.
        bad = plain(extracted / TITLE / "icudtl.dat")
        require(work in bad.parents and details["icudtl.dat"]["reused"] > 0)
        with bad.open("r+b") as f:
            changed = bytes([f.read(1)[0] ^ 1])
            f.seek(0)
            f.write(changed)
        run_check(tool, "--check", origin, success=False)
        failed = work / ("invalid" + str(edition))
        failed.mkdir()
        run_check(writer, origin, failed, success=False)
        require(not list(failed.iterdir()), "Partial files left after a failed upgrade")
    report.update(verifiedBases=len(source_zips), collisionRejected=True, damagedBaseRejected=True,
                  cancellationCleanup=True, damagedBaseCleanup=True)
    return tool


def compact(release, work, report):
    import py7zr
    result = work / COMPACT
    filters = [{"id": py7zr.FILTER_X86}, {"id": py7zr.FILTER_LZMA2, "preset": 7}]
    # py7zr 0.22 does not flush a mode="x" header on close. Own the
    # exclusive file handle and leave format finalization to mode="w".
    with result.open("x+b") as stream, py7zr.SevenZipFile(stream, mode="w", filters=filters) as z:
        for name, entry in report["files"].items():
            path = plain(release / TITLE / name)
            require(digest(path) == entry["sha256"], "Unpacked release changed: " + name)
            z.write(path, arcname=TITLE + "/" + name)
    check = work / "compact"
    check.mkdir()
    with py7zr.SevenZipFile(result,"r") as z:
        require(sorted(z.getnames()) == sorted(TITLE + "/" + f for f in report["files"]))
        z.extractall(check)
    verify_files(check / TITLE, report["files"])
    # Check that the Windows system extractor can also read every entry.
    tar = Path(os.environ["WINDIR"]) / "System32/tar.exe"
    if tar.is_file():
        native = work / "system-unpacked"
        native.mkdir()
        subprocess.run([str(tar), "-xf", str(result), "-C", str(native)], check=True,
                       timeout=240, creationflags=subprocess.CREATE_NO_WINDOW)
        verify_files(native / TITLE, report["files"])
        report["windowsExtractVerified"] = True
    report["compactVerified"] = True
    return result


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--previous", type=Path, default=Path.cwd())
    args.add_argument("--publish", action="store_true")
    args.add_argument("--no-compact", action="store_true")
    opts = args.parse_args()
    root = Path.cwd().resolve()
    release = root / ("release-" + VERSION)
    require(release.resolve() == release and root == Path(__file__).resolve().parents[1])
    manifest = plain(release / "SHA256SUMS.txt")
    sums = {}
    for line in manifest.read_text(encoding="utf-8").splitlines():
        expected, name = line.split("  ", 1)
        require(name not in sums)
        sums[name] = expected
    canonical = plain(release / (WINDOWS + ".zip"))
    require(sums[canonical.name] == digest(canonical))
    tempbase = root / ".scratch"
    require(tempbase.resolve() == tempbase and tempbase.is_dir())
    report = {"windows": digest(canonical), "zipBytes": canonical.stat().st_size}
    with tempfile.TemporaryDirectory(prefix="windows-delta-", dir=tempbase) as path:
        work = Path(path).resolve()
        require(work.parent == tempbase)
        products = [upgrade(opts.previous.resolve(), canonical, work, report)]
        if not opts.no_compact:
            products.append(compact(release, work, report))
        details = {p.name: {"bytes": p.stat().st_size, "sha256": digest(p)} for p in products}
        report["products"] = details
        if opts.publish:
            for p in products:
                dest = release / p.name
                require(not dest.exists() and dest.resolve() == dest and p.name not in sums,
                        "Use a fresh release directory for publishing " + p.name)
            for p in products:
                dest = release / p.name
                with dest.open("xb") as out:
                    out.write(p.read_bytes())
                sums[p.name] = digest(plain(dest))
                require(sums[p.name] == details[p.name]["sha256"])
            manifest.write_text("".join(v+"  "+k+"\n" for k,v in sums.items()), encoding="utf-8", newline="\n")
    report["state"] = "passed"
    output = root / "test-results/windows-update.json"
    require(output.resolve() == output and (not output.exists() or plain(output)))
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k:v for k,v in report.items() if k!="files"}, indent=2))


if __name__ == "__main__":
    main()
