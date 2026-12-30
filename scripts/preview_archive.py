"""Build and inspect the non-Windows desktop previews without unpacking platform symlinks."""
import hashlib
import io
import json
import os
import plistlib
import posixpath
from pathlib import Path
import re
import shutil
import stat
import struct
import sys
import tarfile
import zipfile


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


opt = json.load(sys.stdin)
target = opt['target']
require(target in ('linux-x64', 'linux-arm64', 'darwin-arm64', 'darwin-x64'), 'target')
mac = bool(opt['darwin'])
arm = target.endswith('arm64')
folder = Path(opt['folder'])
output = Path(opt['output'])
archive = Path(opt['archive'])
engine = folder / 'engine'
require(re.fullmatch(r'\d+\.\d+\.\d+', opt['version']), 'version')
release = Path('release-' + opt['version']).resolve()
network = ('StarPair', 'StarMobile')
binaries = Path('build/native', target.replace('darwin-', 'mac-'))
require(folder.resolve() == Path('build/preview', target).resolve(), 'staging path')
require(output.resolve().parent == release / '其他平台预览', 'output path')
require(archive.resolve() == release / '星渡远程/resources/app.asar', 'app archive')
output.parent.mkdir(exist_ok=True)
resources = 'Starferry.app/Contents/Resources/' if mac else 'starferry/resources/'
executable = 'Starferry.app/Contents/MacOS/Starferry' if mac else 'starferry/starferry'
framework = 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'
original = 'Electron.app/' + framework if mac else 'electron'
modified = 'Starferry.app/' + framework if mac else executable
app_name = 'Starferry.app'
notices = release / '星渡远程/THIRD_PARTY_NOTICES.txt'
doc = release / '星渡使用手册.html'
vendor = Path(opt['runtime'])


def safe(name):
    require(bool(name) and not name.startswith('/') and '\\' not in name and ':' not in name and
            not any(item in ('', '.', '..', '.env', '.git', '.scratch', 'node_modules') for item in name.split('/')) and
            not name.lower().endswith(('.pfx', '.pem', '.key', '.p12', '.log')), 'unexpected path '+name)


def symlink(path, dest):
    require(not dest.startswith('/') and '\\' not in dest, 'invalid symlink')
    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(path), dest))
    require(resolved.startswith(app_name + '/Contents/Frameworks/') and
            path.startswith(app_name + '/Contents/Frameworks/'), 'unexpected framework link')
    return resolved


def zipped(dest, name, data, mode=0o644, link=False):
    safe(name)
    item = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
    item.create_system = 3
    item.compress_type = zipfile.ZIP_DEFLATED
    item.external_attr = ((stat.S_IFLNK if link else stat.S_IFREG) | (mode & 0o777)) << 16
    if isinstance(data, bytes):
        dest.writestr(item, data, compresslevel=5)
    else:
        with dest.open(item, 'w') as stream:
            shutil.copyfileobj(data, stream, 2**20)


def included(dest):
    proof = json.loads((binaries / 'network-build.json').read_text(encoding='utf-8'))
    require(proof['target'] == target, 'invalid network helper target')
    for part in (*network, 'Network-NOTICES.txt'):
        require(hashlib.sha256((binaries / part).read_bytes()).hexdigest() == proof['digests'][part],
                'unexpected network file ' + part)
    zipped(dest, 'Network-NOTICES.txt', (binaries / 'Network-NOTICES.txt').read_bytes())
    zipped(dest, '星渡使用手册.html', doc.read_bytes())
    zipped(dest, 'THIRD_PARTY_NOTICES.txt', notices.read_bytes())
    details = Path('docs/其他桌面平台.md')
    if details.is_file():
        zipped(dest, '预览版说明.txt', details.read_bytes())


def linux_package(dest):
    with zipfile.ZipFile(vendor) as raw:
        for entry in raw.infolist():
            name = entry.filename
            if entry.is_dir() or name in ('resources/default_app.asar', 'version'):
                continue
            if name.startswith('locales/') and name not in ('locales/en-US.pak', 'locales/zh-CN.pak', 'locales/zh-TW.pak'):
                continue
            require(not stat.S_ISLNK(entry.external_attr >> 16), 'unexpected Linux symlink')
            if name == original:
                with engine.open('rb') as stream:
                    zipped(dest, executable, stream, 0o755)
            else:
                with raw.open(entry) as stream:
                    zipped(dest, 'starferry/' + name, stream, entry.external_attr >> 16)
    zipped(dest, resources + 'app.asar', archive.read_bytes())
    helper = Path('build/native', target, 'StarInput').read_bytes()
    check_cpu(helper)
    zipped(dest, resources + 'native/StarInput', helper, 0o755)
    for name in network:
        part = (binaries / name).read_bytes()
        check_cpu(part)
        zipped(dest, resources + 'native/' + name, part, 0o755)
    zipped(dest, 'StarInput-NOTICES.txt', Path('build/native/linux-notice.txt').read_bytes())


def check_cpu(data):
    if mac:
        require(data[:4] == b'\xcf\xfa\xed\xfe', 'Mach-O expected')
        require(struct.unpack_from('<I', data, 4)[0] == (0x100000c if arm else 0x1000007), 'Mac CPU')
    else:
        require(data[:5] == b'\x7fELF\x02', 'ELF expected')
        require(struct.unpack_from('<H', data, 18)[0] == (183 if arm else 62), 'Linux CPU')


def check():
    with zipfile.ZipFile(output) as data:
        names = set(data.namelist())
        require(len(names) == len(data.namelist()), 'duplicate paths')
        for name in names:
            safe(name)
            require('default_app.asar' not in name, 'original sample app present')
        require(data.testzip() is None, 'bad ZIP checksum')
        require(hashlib.sha256(data.read(resources + 'app.asar')).hexdigest() == opt['sha'], 'desktop code mismatch')
        require(data.read('星渡使用手册.html') == doc.read_bytes(), 'manual mismatch')
        require(data.read('THIRD_PARTY_NOTICES.txt') == notices.read_bytes(), 'notices mismatch')
        require(data.read('Network-NOTICES.txt') == (binaries / 'Network-NOTICES.txt').read_bytes(), 'network notices')
        require((data.getinfo(executable).external_attr >> 16) & 0o111 == 0o111, 'executable permission')
        with data.open(executable) as file:
            check_cpu(file.read(32))
        with data.open(modified) as source, engine.open('wb') as dest:
            shutil.copyfileobj(source, dest, 2**20)
        if mac:
            inspect_mac(data)
        else:
            require({'starferry/chrome-sandbox', 'starferry/icudtl.dat', 'starferry/LICENSE',
                     'starferry/locales/zh-CN.pak', 'starferry/locales/en-US.pak'} <= names, 'missing runtime resource')
            require(all(not ((i.external_attr >> 16) & 0o6000) for i in data.infolist()), 'must not grant additional permissions')
            helper = resources + 'native/StarInput'
            require((data.getinfo(helper).external_attr >> 16) & 0o777 == 0o755, 'input helper permissions')
            check_cpu(data.read(helper))
            require(data.read(helper) == Path('build/native', target, 'StarInput').read_bytes(), 'input mismatch')
            require(data.read('StarInput-NOTICES.txt') == Path('build/native/linux-notice.txt').read_bytes(), 'input notices')
            require(all('InputCheck' not in n for n in names), 'input test fixture must not ship')
            for part in network:
                path = resources + 'native/' + part
                require((data.getinfo(path).external_attr >> 16) & 0o777 == 0o755, 'helper permissions')
                check_cpu(data.read(path))
                require(data.read(path) == (binaries / part).read_bytes(), 'helper mismatch ' + part)
        print(output.name, len(names), 'entries', round(output.stat().st_size / 1048576, 1), 'MiB')


def save_zip(builder):
    temporary = folder / 'desktop.zip'
    with zipfile.ZipFile(temporary, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=5) as dest:
        included(dest)
        builder(dest)
    os.replace(temporary, output)



# Build a relocatable bundle in a Unix tar so it can be signed on a Unix host even
# when the development machine cannot create symlinks. No elevated unzip step.
content_dir = app_name + '/Contents/'
helper_path = content_dir + 'Helpers/StarInput'
bundle_id = 'app.starferry.desktop'
suffixes = ('', ' (GPU)', ' (Plugin)', ' (Renderer)')


def bundle_files():
    for suffix in suffixes:
        label = 'Starferry Helper' + suffix
        name = 'Frameworks/' + label + '.app'
        ident = bundle_id + '.helper' + ('.' + suffix[2:-1] if suffix else '')
        yield name, label, ident


def asar_section():
    return {'Resources/app.asar': {'algorithm': 'SHA256', 'hash': opt['integrity']}}


def mac_icon():
    png = Path('build/web/star-512.png').read_bytes()
    require(png[16:24] == struct.pack('>II', 512, 512), 'expected a 512px PNG')
    return struct.pack('>4sI4sI', b'icns', 16 + len(png), b'ic09', 8 + len(png)) + png


def adjust_plist(name, data):
    info = plistlib.loads(data)
    if name == content_dir + 'Info.plist':
        info.update({
            'CFBundleIdentifier': bundle_id,
            'CFBundleName': 'Starferry',
            'CFBundleDisplayName': '星渡远程',
            'CFBundleExecutable': 'Starferry',
            'CFBundleVersion': opt['version'],
            'CFBundleShortVersionString': opt['version'],
            'LSApplicationCategoryType': 'public.app-category.productivity',
            'NSMicrophoneUsageDescription': '在已同意语音的会话中，打开麦克风后才会向对方传送您的声音。',
            'NSLocalNetworkUsageDescription': '发现和连接同一局域网中的其他星渡设备。',
            'NSScreenCaptureUsageDescription': '仅在您同意会话并选择共享范围后，才会向对方传送画面。',
            'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
            'ElectronAsarIntegrity': asar_section()
        })
        for key in ('NSCameraUsageDescription', 'NSBluetoothAlwaysUsageDescription',
                    'NSBluetoothPeripheralUsageDescription', 'NSAudioCaptureUsageDescription'):
            info.pop(key, None)
    else:
        for app, label, ident in bundle_files():
            if name == content_dir + app + '/Contents/Info.plist':
                info.update({'CFBundleName': label, 'CFBundleIdentifier': ident,
                             'CFBundleExecutable': label, 'CFBundleVersion': opt['version'],
                             'CFBundleShortVersionString': opt['version']})
                break
        else:
            return data
    return plistlib.dumps(info, fmt=plistlib.FMT_XML)


def prepare_mac():
    added = set()
    with zipfile.ZipFile(vendor) as raw, tarfile.open(folder / 'unsigned.tar', 'w', format=tarfile.GNU_FORMAT) as dest:
        def put(name, mode, data, link=None):
            safe(name)
            require(name not in added and name.startswith(content_dir), 'invalid bundle member ' + name)
            added.add(name)
            item = tarfile.TarInfo(name)
            item.mode = mode & 0o777
            item.mtime = 1767225600
            if link is not None:
                symlink(name, link)
                item.type = tarfile.SYMTYPE
                item.linkname = link
                dest.addfile(item)
            else:
                item.size = len(data)
                dest.addfile(item, io.BytesIO(data))

        for entry in raw.infolist():
            before = entry.filename
            if entry.is_dir() or not before.startswith('Electron.app/') or before.endswith(('/.DS_Store', '/default_app.asar')):
                continue
            name = app_name + before[len('Electron.app'):]
            name = name.replace('/Electron Helper', '/Starferry Helper')
            if name == content_dir + 'MacOS/Electron':
                name = executable
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode):
                put(name, mode, None, raw.read(entry).decode())
                continue
            if before == original:
                blob = engine.read_bytes()
            elif name == resources + 'electron.icns':
                blob = mac_icon()
            elif name.endswith('/Info.plist'):
                blob = adjust_plist(name, raw.read(entry))
            else:
                blob = raw.read(entry)
            put(name, mode, blob)
            del blob
        put(resources + 'app.asar', 0o644, archive.read_bytes())
        helper = Path('build/native', 'mac-arm64' if arm else 'mac-x64', 'StarInput').read_bytes()
        check_cpu(helper)
        put(helper_path, 0o755, helper)
        for name in network:
            part = (binaries / name).read_bytes()
            check_cpu(part)
            put(content_dir + 'Helpers/' + name, 0o755, part)
        require(executable in added and modified in added, 'expected macOS app layout')


def mac_package(dest):
    with zipfile.ZipFile(vendor) as raw:
        for name in ('LICENSE', 'LICENSES.chromium.html'):
            zipped(dest, name, raw.read(name))
    zipped(dest, 'StarInput-NOTICES.txt', Path('build/native/mac-notice.txt').read_bytes())
    with tarfile.open(folder / 'unsigned.tar', 'r:') as before, tarfile.open(folder / 'signed.tar', 'r:') as signed:
        names = set()
        expected = {entry.name: entry for entry in before}
        for entry in signed:
            name = entry.name
            safe(name)
            require(name == app_name or name.startswith(content_dir) or name == content_dir[:-1], 'bundle root')
            if entry.isdir():
                continue
            require(name not in names and (entry.isreg() or entry.issym()), 'unexpected bundle member')
            names.add(name)
            original_item = expected.get(name)
            if entry.issym():
                symlink(name, entry.linkname)
                require(original_item and original_item.issym() and original_item.linkname == entry.linkname, 'changed link')
                zipped(dest, name, entry.linkname.encode(), entry.mode, True)
            else:
                require((original_item and original_item.isreg()) or name.endswith('/_CodeSignature/CodeResources'),
                        'unexpected signed file ' + name)
                with signed.extractfile(entry) as source:
                    zipped(dest, name, source, entry.mode)
        require(set(expected) <= names, 'bundle is missing original files')


def inspect_macho(raw):
    check_cpu(raw)
    count, size = struct.unpack_from('<II', raw, 16)
    pos = 32
    require(count < 1024 and pos + size <= len(raw), 'Mach-O command table')
    found = False
    for _ in range(count):
        cmd, length = struct.unpack_from('<II', raw, pos)
        require(length >= 8 and pos + length <= 32 + size, 'Mach-O command size')
        if cmd == 0x1d:
            offset, amount = struct.unpack_from('<II', raw, pos + 8)
            require(amount >= 12 and offset + amount <= len(raw), 'missing code signature')
            magic, total, indexes = struct.unpack_from('>III', raw, offset)
            require(magic == 0xfade0cc0 and 12 + 8 * indexes <= total <= amount, 'signature data')
            for i in range(indexes):
                kind, start = struct.unpack_from('>II', raw, offset + 12 + 8 * i)
                if kind != 0:
                    continue
                slot = offset + start
                code, length_cd = struct.unpack_from('>II', raw, slot)
                require(code == 0xfade0c02 and start + length_cd <= total, 'code directory')
                hashes = struct.unpack_from('>I', raw, slot + 16)[0]
                pages, limit = struct.unpack_from('>II', raw, slot + 28)
                width, algo, _, page_log = struct.unpack_from('>BBBB', raw, slot + 36)
                require(algo == 2 and width == 32 and page_log in (12, 14), 'expected SHA-256 signature')
                step = 1 << page_log
                require(limit == offset and pages == (limit + step - 1) // step and
                        hashes + pages * width <= length_cd, 'signature coverage')
                body = memoryview(raw)
                for j in range(pages):
                    ix = slot + hashes + j * width
                    digest = hashlib.sha256(body[j * step:min(limit, (j + 1) * step)]).digest()
                    require(raw[ix:ix + width] == digest, 'signed code changed')
                found = True
        pos += length
    require(found, 'no code directory')


def inspect_mac(data):
    meta = plistlib.loads(data.read(content_dir + 'Info.plist'))
    require(meta['CFBundleIdentifier'] == bundle_id and meta['CFBundleExecutable'] == 'Starferry' and
            meta['CFBundleShortVersionString'] == opt['version'] and
            meta['ElectronAsarIntegrity'] == asar_section(), 'macOS metadata')
    require(data.read(resources + 'electron.icns') == mac_icon(), 'app icon')
    require('StarInput-NOTICES.txt' in data.namelist(), 'input notices')
    links = {}
    for entry in data.infolist():
        if stat.S_ISLNK(entry.external_attr >> 16):
            links[entry.filename] = symlink(entry.filename, data.read(entry).decode())
    require(len(links) == 14, 'missing framework symlinks')
    names = set(data.namelist())
    for target_path in links.values():
        for _ in range(3):
            for link, dest in links.items():
                if target_path == link or target_path.startswith(link + '/'):
                    target_path = dest + target_path[len(link):]
                    break
            else:
                break
        require(target_path in names or any(s.startswith(target_path + '/') for s in names), 'dangling framework link')
    seal = plistlib.loads(data.read(content_dir + '_CodeSignature/CodeResources'))['files2']
    require(seal['Resources/app.asar']['hash2'].hex() == opt['sha'], 'unsealed app code')
    require('Helpers/StarInput' in seal, 'missing input component seal')
    signed_files = [executable, modified, helper_path]
    for part in network:
        require('Helpers/' + part in seal, 'missing network component seal')
        signed_files.append(content_dir + 'Helpers/' + part)
    for app, label, ident in bundle_files():
        base = content_dir + app + '/Contents/'
        helper = plistlib.loads(data.read(base + 'Info.plist'))
        require(helper['CFBundleIdentifier'] == ident and helper['CFBundleExecutable'] == label and
                app in seal and base + '_CodeSignature/CodeResources' in names, 'helper ' + label)
        signed_files.append(base + 'MacOS/' + label)
    for name in signed_files:
        require((data.getinfo(name).external_attr >> 16) & 0o111 == 0o111, 'execute bit ' + name)
        inspect_macho(data.read(name))


def main():
    action = sys.argv[1]
    if action == 'engine':
        with zipfile.ZipFile(vendor) as raw, raw.open(original) as source, engine.open('wb') as dest:
            shutil.copyfileobj(source, dest, 2**20)
        with engine.open('rb') as source:
            check_cpu(source.read(32))
    elif action == 'build':
        if mac:
            prepare_mac()
        else:
            save_zip(linux_package)
    elif action == 'finish' and mac:
        save_zip(mac_package)
    elif action == 'check':
        check()
    else:
        raise ValueError('unknown action')


if __name__ == '__main__':
    main()
