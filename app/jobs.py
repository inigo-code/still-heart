from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path
from threading import Lock, Timer
from typing import Any

from app import signin, words
from app.paths import moved_path, HISTORY_PATH, SCANS_PATH, ensure_dirs

TERMINAL = {"done", "error", "stopped", "partial"}
ACTIVE = {"queued", "starting", "scanning", "downloading", "stopping"}
# "Load more" appends to one scan, so keep enough for several pages.
SCAN_ITEMS_KEPT = 2000
HISTORY_KEPT = 120

# A burst of changes, such as 80 pasted links, is saved once.
SAVE_DELAY = 0.4

_lock = Lock()
_jobs: dict[str, dict[str, Any]] = {}
_listeners: list = []
_revision = 0
_saved_files = 0
# job id -> the revision its last change belongs to
_touched: dict[str, int] = {}
# job id -> its files as a set, so a long list isn't searched for each new one
_file_sets: dict[str, set[str]] = {}
_items_changed = False
_save_gate = Lock()
_write_gate = Lock()
_saver: Timer | None = None
# job id -> (files counted, finished?, total bytes)
_size_cache: dict[str, tuple[int, bool, int]] = {}
_speed_state: dict[str, tuple[float, int, float]] = {}


def revision() -> int:
    return _revision


def saved_count() -> int:
    """Goes up whenever a download saves a file."""
    return _saved_files


def _touch(job_id: str) -> None:
    # Called with the lock held. A quiet change is sent with the next loud one.
    _touched[job_id] = _revision + 1


def _forget(job_id: str) -> None:
    global _items_changed
    job = _jobs.pop(job_id, None)
    if job and job.get("kind") == "scan":
        _items_changed = True
    for store in (_size_cache, _speed_state, _touched, _file_sets):
        store.pop(job_id, None)


def _now() -> float:
    return time.time()


def new_id() -> str:
    return uuid.uuid4().hex[:10]


def _card_note(job: dict[str, Any]) -> str:
    kind = job.get("kind")
    progress = job.get("progress") or {}
    if kind == "scan":
        found = len(job.get("items") or [])
        if job.get("status") == "scanning":
            return f"Found {found} file{'s' if found != 1 else ''}…"
        if found:
            return f"{found} files in preview"
    saved = int(progress.get("saved") or 0)
    skipped = int(progress.get("skipped") or 0)
    if job.get("checked_again") and job.get("status") == "done":
        return f"{saved} new" if saved else "Nothing new"
    total = progress.get("total")
    if total:
        return f"{saved} of {total} saved"
    if saved or skipped:
        extra = f", {skipped} skipped" if skipped else ""
        return f"{saved} saved{extra}"
    if job.get("status") in {"downloading", "starting"}:
        return "Downloading…"
    return ""


def snapshot(job: dict[str, Any]) -> dict[str, Any]:
    items = job.get("items") or []
    thumbs = [it.get("thumb") for it in items[:8] if isinstance(it, dict) and it.get("thumb")]
    return {
        "id": job.get("id"),
        "url": job.get("url"),
        "kind": job.get("kind"),
        "title": job.get("title"),
        "extractor": job.get("extractor") or "",
        "author": job.get("author") or "",
        "thumbnail": job.get("thumbnail") or (thumbs[0] if thumbs else ""),
        "preview_thumbs": thumbs[:6],
        "range": job.get("range") or "",
        "status": job.get("status"),
        "progress": dict(job.get("progress") or {}),
        "output_path": job.get("output_path") or "",
        "files_count": len(job.get("files") or []),
        "item_count": len(items),
        "error": job.get("error") or "",
        "sign_in": signin.needs(job),
        "created_at": job.get("created_at"),
        "started_at": job.get("started_at"),
        "ended_at": job.get("ended_at"),
        "pid": job.get("pid"),
        "from_scan": job.get("from_scan"),
        "parent": job.get("parent"),
        "status_line": _card_note(job),
    }


def _stat_total(paths: list[str]) -> int:
    total = 0
    for p in paths:
        try:
            total += os.stat(p).st_size
        except OSError:
            pass
    return total


def _files_size(job_id: str, paths: list[str], status: str) -> int:
    """Bytes on disk for a job's files.

    ``files`` only grows while a job runs, so only new paths are stat'ed; a full
    recount happens once when the job finishes or if the list shrank (retry).
    """
    finished = status in TERMINAL
    cached = _size_cache.get(job_id)
    if cached and cached[0] == len(paths) and cached[1] == finished:
        return cached[2]
    if cached and not finished and not cached[1] and cached[0] < len(paths):
        total = cached[2] + _stat_total(paths[cached[0]:])
    else:
        total = _stat_total(paths)
    _size_cache[job_id] = (len(paths), finished, total)
    return total


def _live_speed(job_id: str, size: int, status: str) -> float:
    """Smoothed bytes/sec from growth of the job's files on disk."""
    if status not in ACTIVE:
        _speed_state.pop(job_id, None)
        return 0.0
    now = time.monotonic()
    prev = _speed_state.get(job_id)
    if prev is None:
        _speed_state[job_id] = (now, size, 0.0)
        return 0.0
    t0, s0, smoothed = prev
    dt = now - t0
    if dt < 0.8:
        return smoothed
    inst = max(0, size - s0) / dt
    smoothed = inst if smoothed <= 0 else 0.6 * inst + 0.4 * smoothed
    _speed_state[job_id] = (now, size, smoothed)
    return smoothed


def all_jobs() -> list[dict[str, Any]]:
    with _lock:
        rows = [(snapshot(j), list(j.get("files") or [])) for j in _jobs.values()]
    for snap, paths in rows:
        snap["size"] = _files_size(snap["id"], paths, snap.get("status") or "")
        snap["size_speed"] = round(_live_speed(snap["id"], snap["size"], snap.get("status") or ""))
    rows.sort(key=lambda r: r[0].get("created_at") or 0, reverse=True)
    return [r[0] for r in rows]


def changes(since: int) -> dict[str, Any]:
    """Jobs that changed after a revision, and the order of the whole list."""
    with _lock:
        now = _revision
        ordered = sorted(_jobs.items(), key=lambda pair: pair[1].get("created_at") or 0, reverse=True)
        ids = [jid for jid, _job in ordered]
        rows = [
            (snapshot(job), list(job.get("files") or []))
            for jid, job in ordered
            if since < 0 or _touched.get(jid, 0) > since
        ]
    for snap, paths in rows:
        snap["size"] = _files_size(snap["id"], paths, snap.get("status") or "")
        snap["size_speed"] = round(_live_speed(snap["id"], snap["size"], snap.get("status") or ""))
    return {"rev": now, "ids": ids, "jobs": [r[0] for r in rows]}


def overall() -> tuple[int, float | None]:
    """Running jobs, and how far along they are together. None when that isn't known."""
    with _lock:
        running = [
            (job.get("progress") or {}).get("percent")
            for job in _jobs.values()
            if job.get("status") in ACTIVE and job.get("status") != "queued"
        ]
    if not running or any(percent is None for percent in running):
        return len(running), None
    return len(running), sum(float(percent) for percent in running) / (100 * len(running))


def get_job(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        snap = snapshot(job)
        paths = list(job.get("files") or [])
    snap["size"] = _files_size(job_id, paths, snap.get("status") or "")
    snap["size_speed"] = round(_live_speed(job_id, snap["size"], snap.get("status") or ""))
    return snap


def peek(job_id: str) -> dict[str, Any] | None:
    """Cheap read of a job's scalar fields: no snapshot, no disk stats.

    For per-line hot paths in the engine, where get_job would stat files.
    """
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        copied = {k: v for k, v in job.items() if k not in {"log", "files", "items"}}
        copied["progress"] = dict(job.get("progress") or {})
        return copied


def get_log(job_id: str) -> list[str]:
    with _lock:
        job = _jobs.get(job_id)
        return list(job.get("log") or []) if job else []


def get_items(job_id: str) -> list[dict[str, Any]] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        return list(job.get("items") or [])


def active_count() -> int:
    with _lock:
        return sum(1 for j in _jobs.values() if j.get("status") in ACTIVE and j.get("status") != "queued")


def finished_before(url: str) -> bool:
    clean = url.strip()
    with _lock:
        return any(j.get("url") == clean and j.get("kind") == "download" and j.get("status") == "done" for j in _jobs.values())


def create_job(
    url: str,
    *,
    kind: str = "download",
    range_spec: str = "",
    title: str = "",
    extra: dict | None = None,
) -> dict[str, Any]:
    clean_url = url.strip()
    with _lock:
        if kind in {"download", "scan"}:
            for existing in _jobs.values():
                if (
                    existing.get("url") == clean_url
                    and existing.get("kind") == kind
                    and (existing.get("range") or "") == (range_spec or "")
                    and existing.get("status") in ACTIVE
                ):
                    copied = snapshot(existing)
                    copied["already"] = True
                    return copied
        job = {
            "id": new_id(),
            "url": clean_url,
            "kind": kind,
            "title": title or clean_url,
            "extractor": "",
            "author": "",
            "thumbnail": "",
            "range": range_spec,
            "status": "queued",
            "progress": {
                "percent": None,
                "current": 0,
                "total": None,
                "saved": 0,
                "skipped": 0,
                "speed": None,
                "eta": None,
                "elapsed": 0,
            },
            "output_path": "",
            "files": [],
            "items": [],
            "error": "",
            "created_at": _now(),
            "started_at": None,
            "ended_at": None,
            "log": [],
            "stop_requested": False,
            "pid": None,
            "stop_reason": "",
        }
        if extra:
            job.update(extra)
        _jobs[job["id"]] = job
        _touch(job["id"])
        copied = snapshot(job)
    _persist()
    _notify()
    return copied


def take_queued() -> dict[str, Any] | None:
    with _lock:
        waiting = [
            j
            for j in _jobs.values()
            if j.get("status") == "queued"
        ]
        waiting.sort(key=lambda j: j.get("created_at") or 0)
        if not waiting:
            return None
        job = waiting[0]
        job["status"] = "starting"
        job["started_at"] = _now()
        _touch(job["id"])
        copied = snapshot(job)
    _notify()
    return copied


def update_job(job_id: str, **fields: Any) -> dict[str, Any] | None:
    global _items_changed, _saved_files
    quiet = bool(fields.pop("quiet", False))
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        progress = fields.pop("progress", None)
        if progress:
            job["progress"].update(progress)
        log_line = fields.pop("log_line", None)
        if log_line:
            job["log"].append(str(log_line)[:2000])
            if len(job["log"]) > 120:
                job["log"] = job["log"][-80:]
        add_file = fields.pop("add_file", None)
        if add_file:
            path = str(add_file)
            known = _file_sets.get(job_id)
            if known is None or len(known) != len(job["files"]):
                known = _file_sets[job_id] = set(job["files"])
            if path not in known:
                known.add(path)
                job["files"].append(path)
                _saved_files += 1
                if not job.get("output_path"):
                    job["output_path"] = path
        add_item = fields.pop("add_item", None)
        if add_item:
            job["items"].append(add_item)
            _items_changed = True
        if "items" in fields:
            _items_changed = True
        job.update(fields)
        _touch(job_id)
        copied = snapshot(job)
    if not quiet:
        _notify()
    if copied.get("status") in TERMINAL:
        _persist()
    return copied


def touch() -> None:
    _notify()


def request_stop(job_id: str) -> dict[str, Any] | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return None
        if job["status"] in TERMINAL:
            return snapshot(job)
        job["stop_requested"] = True
        if job["status"] == "queued":
            job["status"] = "stopped"
            job["ended_at"] = _now()
        else:
            job["status"] = "stopping"
        _touch(job_id)
        copied = snapshot(job)
    _notify()
    return copied


def should_stop(job_id: str) -> bool:
    with _lock:
        job = _jobs.get(job_id)
        return bool(job and job.get("stop_requested"))


def requeue_job(job_id: str) -> dict[str, Any] | None:
    global _items_changed
    with _lock:
        job = _jobs.get(job_id)
        if not job or job.get("status") not in TERMINAL:
            return None
        again = job.get("kind") != "scan" and job.get("status") == "done"
        job["checked_again"] = again
        job["problem"] = ""
        job["status"] = "queued"
        job["error"] = ""
        job["stop_reason"] = ""
        job["stop_requested"] = False
        job["ended_at"] = None
        job["started_at"] = None
        job["pid"] = None
        if job.get("kind") == "scan":
            # The re-run lists the album again; keeping old items would double them.
            # Start again from the first page, or Load more's range loses the start.
            job["items"] = []
            _items_changed = True
            job["range"] = job.pop("first_range", job.get("range") or "")
        elif not again:
            # Checking a finished album for new files keeps what it already saved.
            job["files"] = []
            job["output_path"] = ""
            job["thumbnail"] = ""
        job["progress"] = {
            "percent": None,
            "current": 0,
            "total": None,
            "saved": 0,
            "skipped": 0,
            "speed": None,
            "eta": None,
            "elapsed": 0,
        }
        _touch(job_id)
        copied = snapshot(job)
    _persist()
    _notify()
    return copied


def extend_scan(job_id: str, range_spec: str) -> dict[str, Any] | None:
    """Re-queue a finished scan for its next range; new items append to it."""
    with _lock:
        job = _jobs.get(job_id)
        if not job or job.get("kind") != "scan" or job.get("status") not in TERMINAL:
            return None
        job.setdefault("first_range", job.get("range") or "")
        job["status"] = "queued"
        job["range"] = range_spec
        job["error"] = ""
        job["problem"] = ""
        job["stop_reason"] = ""
        job["stop_requested"] = False
        job["ended_at"] = None
        job["started_at"] = None
        job["pid"] = None
        _touch(job_id)
        copied = snapshot(job)
    _persist()
    _notify()
    return copied


def append_log(job_id: str, line: str) -> None:
    update_job(job_id, log_line=line)


def files_of(job_id: str) -> list[str]:
    with _lock:
        job = _jobs.get(job_id)
        return [str(path) for path in (job.get("files") or [])] if job else []


def finished_files() -> list[str]:
    """Files saved by the jobs that Clear history would remove."""
    with _lock:
        return [str(path) for j in _jobs.values() if j.get("status") in TERMINAL for path in (j.get("files") or [])]


def knows_file(path: str) -> bool:
    """True when a job saved this file."""
    wanted = os.path.normcase(os.path.normpath(path))
    with _lock:
        for job in _jobs.values():
            for known in [job.get("output_path") or ""] + list(job.get("files") or []):
                if known and os.path.normcase(os.path.normpath(str(known))) == wanted:
                    return True
    return False


def clear_history() -> int:
    with _lock:
        ids = [jid for jid, job in _jobs.items() if job.get("status") in TERMINAL]
        for jid in ids:
            _forget(jid)
        count = len(ids)
    _persist()
    _notify()
    return count


def remove_job(job_id: str) -> bool:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return False
        if job.get("status") in ACTIVE and job.get("status") != "queued":
            return False
        _forget(job_id)
    _persist()
    _notify()
    return True


def subscribe(callback) -> None:
    with _lock:
        _listeners.append(callback)


def _notify() -> None:
    global _revision
    with _lock:
        _revision += 1
        if not _listeners:
            return
        listeners = list(_listeners)
        payload = [snapshot(j) for j in _jobs.values()]
    for cb in listeners:
        try:
            cb(payload)
        except Exception:
            pass


def _trim() -> None:
    """Keep the newest 120 finished jobs."""
    with _lock:
        finished = sorted(
            (job.get("created_at") or 0, jid) for jid, job in _jobs.items() if job.get("status") not in ACTIVE
        )
        for _made, jid in finished[: max(0, len(finished) - HISTORY_KEPT)]:
            _forget(jid)


def _persist() -> None:
    """Save the list shortly, together with any changes that follow."""
    global _saver
    _trim()
    with _save_gate:
        if _saver is None:
            _saver = Timer(SAVE_DELAY, _save, args=(HISTORY_PATH, SCANS_PATH))
            _saver.daemon = True
            _saver.start()


def flush() -> None:
    """Save now, before the app closes."""
    with _save_gate:
        waiting = _saver
        if waiting is not None:
            waiting.cancel()
    if waiting is not None:
        _save(HISTORY_PATH, SCANS_PATH)


def _write_json(path: Path, data: list) -> bool:
    tmp = path.with_suffix(".json.tmp")
    try:
        tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, path)
        return True
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def _save(history: Path, scans: Path) -> None:
    global _saver, _items_changed
    with _save_gate:
        _saver = None
    with _write_gate:
        with _lock:
            rows = []
            for job in _jobs.values():
                row = {key: value for key, value in job.items() if key not in {"log", "items"}}
                row["files"] = list(job.get("files") or [])
                row["progress"] = dict(job.get("progress") or {})
                rows.append(row)
            pictures = None
            if _items_changed:
                pictures = [
                    {"id": jid, "items": list(job.get("items") or [])[:SCAN_ITEMS_KEPT]}
                    for jid, job in _jobs.items()
                    if job.get("kind") == "scan" and job.get("items")
                ]
                _items_changed = False
        # The scanned pictures go first: the list alone no longer holds them.
        if pictures is not None and not _write_json(scans, pictures):
            with _lock:
                _items_changed = True
            return
        _write_json(history, rows)


def _read_list(path: Path) -> list[dict[str, Any]]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict) and item.get("id")]


def _restore(item: dict[str, Any]) -> None:
    """Put one saved job back, whatever state its saved values are in."""
    if item.get("status") in ACTIVE:
        item["status"] = "stopped"
        item["error"] = item.get("error") or "Interrupted when Still Heart closed."
        item["ended_at"] = item.get("ended_at") or _now()
    for key, empty in (("log", list), ("files", list), ("items", list), ("progress", dict)):
        if not isinstance(item.get(key), empty):
            item[key] = empty()
    for key in ("output_path", "thumbnail"):
        item[key] = moved_path(item[key]) if isinstance(item.get(key), str) else ""
    item["files"] = [moved_path(path) for path in item["files"] if isinstance(path, str)]
    item["pid"] = None
    if item.get("error"):
        item["error"] = words.kept(str(item["error"]), words.SOME_MISSING if item.get("status") == "partial" else words.NOTHING_SENT)
    _jobs[item["id"]] = item


def load_history() -> None:
    global _items_changed
    ensure_dirs()
    with _lock:
        if _jobs:
            return
        for item in _read_list(HISTORY_PATH):
            if item["id"] not in _jobs:
                _restore(item)
        for item in _read_list(SCANS_PATH):
            known = _jobs.get(item["id"])
            if known is None:
                # Earlier versions kept whole scans here. A bare list of pictures has no link.
                if item.get("url"):
                    _restore(item)
            elif not known["items"] and isinstance(item.get("items"), list):
                known["items"] = item["items"]
        _items_changed = True
