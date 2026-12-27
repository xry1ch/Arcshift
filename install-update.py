"""Install the runtime files from a GitHub source ZIP, leaving User and local data alone."""
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import zipfile


def runtime_file(name):
    if "/" not in name:
        return name.endswith((".mjs", ".py")) or name in (
            "package.json", "Start Arcshift.bat", "Start Arcshift.vbs", "arcshift-model-paths.yaml")
    if name.startswith("comfy_nodes/"):
        return name.endswith((".py", ".json")) and "h3_states" not in name.lower().split("/")
    return name.startswith(("public/", "workflows/"))


def unpack(archive, stage, version):
    files = set()
    size = 0
    prefix = archive.infolist()[0].filename.split("/")[0] + "/"
    for entry in archive.infolist():
        name = entry.filename.removeprefix(prefix)
        if entry.is_dir():
            continue
        if name == entry.filename or not re.fullmatch(r"[\w .+/-]+", name):
            raise ValueError("Invalid archive path")
        if any(not part or part.endswith((".", " ")) or Path(part).is_reserved()
               for part in name.split("/")) or stat.S_ISLNK(entry.external_attr >> 16):
            raise ValueError("Unsafe archive entry")
        if not runtime_file(name):
            continue
        size += entry.file_size
        if size > 128 * 1024 * 1024 or name.casefold() in files:
            raise ValueError("Invalid update size or duplicate file")
        files.add(name.casefold())
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as source, target.open("xb") as output:
            shutil.copyfileobj(source, output)
    manifest = json.loads((stage / "package.json").read_text("utf-8"))
    if manifest.get("name") != "arcshift" or manifest.get("version") != version:
        raise ValueError("Wrong release")
    for name in ("public/index.html", "public/app.js", "server.mjs", "start.mjs", "server-version.mjs"):
        if not (stage / name).is_file():
            raise ValueError("Incomplete update")


def install(root, archive, version):
    if os.path.lexists(root / ".git"):
        raise ValueError("Git checkout")
    work = Path(tempfile.mkdtemp(prefix=".arcshift-update-", dir=root))
    stage = work / "new"
    backup = work / "previous"
    changes = []
    try:
        unpack(archive, stage, version)
        # Commit the version last. Keep originals until every replacement succeeds.
        for source in sorted(stage.rglob("*"), key=lambda p: (p == stage / "package.json", p)):
            relative = source.relative_to(stage)
            target = root / relative
            if os.path.lexists(target):
                attributes = target.lstat()
                if stat.S_ISLNK(attributes.st_mode) or (os.name == "nt" and
                        attributes.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                    raise ValueError("Linked destination")
            if source.is_dir():
                target.mkdir(exist_ok=True)
                continue
            original = None
            if target.exists():
                if not target.is_file():
                    raise ValueError("Expected a regular file")
                if target.read_bytes() == source.read_bytes():
                    continue
                original = backup / relative
                original.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(target, original)
            source.replace(target)
            changes.append((target, original))
    except Exception:
        for target, original in reversed(changes):
            if original:
                original.replace(target)
            else:
                target.unlink()
        shutil.rmtree(work, ignore_errors=True)
        raise
    shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as release:
        install(Path(__file__).resolve().parent, release, sys.argv[1])
