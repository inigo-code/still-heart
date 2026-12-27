"""The saved files in the download folder, listed once and searched in memory.

Reading the folder again for every letter typed took seconds on a large one.
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path

from app.engine import IMAGE_EXTS, VIDEO_EXTS

KEEP_SECONDS = 20.0
SORTS = {
    "newest": (lambda f: f["mtime"], True),
    "oldest": (lambda f: f["mtime"], False),
    "largest": (lambda f: f["size"], True),
    "name": (lambda f: f["name"].lower(), False),
}

_lock = threading.Lock()
_files: list[dict] = []
_root = ""
_read_at = 0.0
_stamp = -1


def _walk(root: str) -> list[dict]:
    found: list[dict] = []
    folders = [root]
    while folders:
        try:
            with os.scandir(folders.pop()) as entries:
                for entry in entries:
                    name = entry.name
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if not name.startswith("."):
                                folders.append(entry.path)
                            continue
                        ext = name.rpartition(".")[2].lower() if "." in name else ""
                        if ext not in IMAGE_EXTS and ext not in VIDEO_EXTS:
                            continue
                        # Windows already sent the size and date with the listing.
                        info = entry.stat()
                    except OSError:
                        continue
                    found.append(
                        {
                            "name": name,
                            "path": entry.path,
                            "rel": os.path.relpath(entry.path, root).replace("\\", "/"),
                            "ext": ext,
                            "kind": "video" if ext in VIDEO_EXTS else "gif" if ext == "gif" else "image",
                            "size": info.st_size,
                            "mtime": info.st_mtime,
                        }
                    )
        except OSError:
            continue
    return found


def forget() -> None:
    """Read the folder again next time."""
    global _read_at
    with _lock:
        _read_at = 0.0


def _listing(root: Path, stamp: int, fresh: bool) -> list[dict]:
    global _files, _root, _read_at, _stamp
    text = str(root)
    with _lock:
        current = text == _root and stamp == _stamp and time.monotonic() - _read_at < KEEP_SECONDS
        if fresh or not _read_at or not current:
            _files = _walk(text)
            _root, _stamp, _read_at = text, stamp, time.monotonic()
        return _files


def _shape(item: dict) -> None:
    """A picture's width and height, read from the start of the file and remembered."""
    if "w" in item or item["kind"] == "video":
        return
    item["w"] = item["h"] = 0
    try:
        from PIL import Image

        with Image.open(item["path"]) as im:
            width, height = im.size
            # A photo taken on its side is stored flat, with a note to turn it.
            turned = im.format == "JPEG" and im.getexif().get(274) in {5, 6, 7, 8}
        item["w"], item["h"] = (height, width) if turned else (width, height)
    except Exception:
        pass


def page(
    root: Path,
    *,
    query: str = "",
    kind: str = "all",
    sort: str = "newest",
    offset: int = 0,
    limit: int = 120,
    stamp: int = 0,
    fresh: bool = False,
) -> dict:
    """One page of saved files. ``stamp`` changes when a download saves something."""
    files = _listing(root, stamp, fresh)
    needle = query.strip().lower()
    if needle:
        files = [f for f in files if needle in f["rel"].lower()]
    counts = {"all": len(files), "image": 0, "gif": 0, "video": 0}
    for item in files:
        counts[item["kind"]] += 1
    if kind in {"image", "gif", "video"}:
        files = [f for f in files if f["kind"] == kind]
    key, backwards = SORTS.get(sort, SORTS["newest"])
    ordered = sorted(files, key=key, reverse=backwards)
    start = max(0, offset)
    shown = ordered[start : start + max(1, min(800, limit))]
    for item in shown:
        _shape(item)
    return {
        "root": str(root),
        "files": shown,
        "total": len(ordered),
        "size": sum(f["size"] for f in ordered),
        "counts": counts,
        "offset": start,
    }
