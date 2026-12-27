"""The small Windows parts of a Heart App window.

Folder and file dialogs, the taskbar button's progress, and the window's last
place on screen. The dialogs are the ones Explorer uses. They open inside this
process and belong to the app's window, so they appear at once and on top.

Frame Heart, Still Heart and Rush Heart share this file. Keep the copies the same.
"""

from __future__ import annotations

import ctypes
import json
import os
import sys
import threading
import uuid
from ctypes import wintypes
from pathlib import Path

_WINDOWS = sys.platform == "win32"
_CANCELLED = 0x800704C7
_FOLDERS = 0x20
_FILE_SYSTEM = 0x40
_NO_CHANGE_DIR = 0x8
_MANY = 0x200
_MUST_EXIST = 0x800 | 0x1000
_PATH_NAME = 0x80058000


class DialogError(RuntimeError):
    """The dialog could not open. The text is ready for the screen."""


class _Guid(ctypes.Structure):
    _fields_ = [("raw", ctypes.c_ubyte * 16)]

    def __init__(self, text: str) -> None:
        super().__init__((ctypes.c_ubyte * 16)(*uuid.UUID(text).bytes_le))


class _Filter(ctypes.Structure):
    _fields_ = [("name", wintypes.LPCWSTR), ("spec", wintypes.LPCWSTR)]


def _call(item: ctypes.c_void_p, slot: int, *args, types: tuple = ()) -> int:
    """Call one COM method by its place in the interface. Returns the HRESULT."""
    table = ctypes.cast(item, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    method = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, *types)(table[slot])
    return method(item, *args) & 0xFFFFFFFF


def _release(item: ctypes.c_void_p) -> None:
    if item:
        _call(item, 2)


def _create(clsid: str, iid: str) -> ctypes.c_void_p:
    item = ctypes.c_void_p()
    code = ctypes.windll.ole32.CoCreateInstance(
        ctypes.byref(_Guid(clsid)), None, 1, ctypes.byref(_Guid(iid)), ctypes.byref(item)
    )
    if code & 0x80000000 or not item:
        raise DialogError("The file dialog could not open. Try again.")
    return item


def _start_folder(initial: str) -> str:
    text = (initial or "").strip()
    if not text:
        return ""
    path = Path(text).expanduser()
    try:
        # A save folder may not exist yet. Its parent is the nearest useful place.
        for candidate in (path, *path.parents[:2]):
            if candidate.is_dir():
                return str(candidate)
    except (OSError, ValueError):
        pass
    return ""


def _item_path(item: ctypes.c_void_p) -> str:
    name = ctypes.c_void_p()
    if _call(item, 5, _PATH_NAME, ctypes.byref(name), types=(wintypes.DWORD, ctypes.c_void_p)):
        return ""
    try:
        return ctypes.wstring_at(name.value) if name.value else ""
    finally:
        ctypes.windll.ole32.CoTaskMemFree(name)


def _show(folder: bool, initial: str, title: str, filters, many: bool) -> list[str]:
    dialog = _create("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7", "D57C7288-D4AD-4768-BE02-9D969532D960")
    try:
        options = wintypes.DWORD()
        _call(dialog, 10, ctypes.byref(options), types=(ctypes.c_void_p,))
        flags = options.value | _FILE_SYSTEM | _NO_CHANGE_DIR | _MUST_EXIST
        flags |= _FOLDERS if folder else 0
        flags |= _MANY if many else 0
        _call(dialog, 9, flags, types=(wintypes.DWORD,))
        _call(dialog, 17, title, types=(wintypes.LPCWSTR,))
        if folder:
            _call(dialog, 18, "Choose folder", types=(wintypes.LPCWSTR,))
        elif filters:
            kinds = (_Filter * len(filters))(*[_Filter(name, spec) for name, spec in filters])
            _call(dialog, 4, len(filters), kinds, types=(wintypes.UINT, ctypes.c_void_p))
        start = _start_folder(initial)
        if start:
            place = ctypes.c_void_p()
            ctypes.windll.shell32.SHCreateItemFromParsingName(
                ctypes.c_wchar_p(start),
                None,
                ctypes.byref(_Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")),
                ctypes.byref(place),
            )
            if place:
                _call(dialog, 12, place, types=(ctypes.c_void_p,))
                _release(place)
        code = _call(dialog, 3, main_window(), types=(wintypes.HWND,))
        if code == _CANCELLED:
            return []
        if code & 0x80000000:
            raise DialogError("The file dialog could not open. Try again.")
        chosen = ctypes.c_void_p()
        if _call(dialog, 27, ctypes.byref(chosen), types=(ctypes.c_void_p,)) or not chosen:
            return []
        try:
            count = wintypes.DWORD()
            _call(chosen, 7, ctypes.byref(count), types=(ctypes.c_void_p,))
            paths = []
            for index in range(count.value):
                item = ctypes.c_void_p()
                if _call(chosen, 8, index, ctypes.byref(item), types=(wintypes.DWORD, ctypes.c_void_p)) == 0 and item:
                    paths.append(_item_path(item))
                    _release(item)
            return [path for path in paths if path]
        finally:
            _release(chosen)
    finally:
        _release(dialog)


_OPEN = threading.Lock()


def _in_com_thread(work):
    """COM wants its own single-threaded apartment, so every job gets a fresh thread."""
    box: dict = {}

    def run() -> None:
        started = ctypes.windll.ole32.CoInitializeEx(None, 0x2 | 0x4)
        try:
            box["value"] = work()
        except BaseException as error:
            box["error"] = error
        finally:
            if started in (0, 1):
                ctypes.windll.ole32.CoUninitialize()

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    thread.join()
    if "error" in box:
        raise box["error"]
    return box.get("value")


def _pick(folder: bool, initial: str, title: str, filters=(), many: bool = False) -> list[str]:
    if not _WINDOWS:
        raise DialogError("The file dialog is only available on Windows.")
    # A second click while a dialog is open must not open another one.
    if not _OPEN.acquire(blocking=False):
        return []
    try:
        return _in_com_thread(lambda: _show(folder, initial, title, filters, many)) or []
    finally:
        _OPEN.release()


def pick_folder(initial: str = "", title: str = "Choose a folder") -> str:
    """The chosen folder, or an empty string when the dialog is closed."""
    chosen = _pick(True, initial, title)
    return chosen[0] if chosen else ""


def pick_files(filters, initial: str = "", title: str = "Choose files", many: bool = False) -> list[str]:
    """Chosen files. `filters` holds (name, "*.a;*.b") pairs."""
    return _pick(False, initial, title, tuple(filters), many)


# The window


def main_window() -> int:
    """This app's own top-level window, or 0 before it opens."""
    if not _WINDOWS:
        return 0
    user32 = ctypes.windll.user32
    found: list[int] = []
    mine = os.getpid()

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _data) -> bool:
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(wintypes.HWND(hwnd), ctypes.byref(owner))
        if owner.value == mine and user32.IsWindowVisible(wintypes.HWND(hwnd)):
            name = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(wintypes.HWND(hwnd), name, 64)
            if name.value.startswith("WindowsForms"):
                found.append(int(hwnd))
                return False
        return True

    user32.EnumWindows(visit, 0)
    return found[0] if found else 0


def set_taskbar(ratio: float | None, paused: bool = False) -> None:
    """Progress on the taskbar button. None clears it, and a ratio below 0 means working."""
    hwnd = main_window()
    if not hwnd:
        return

    def work() -> None:
        bar = _create("56FDF344-FD6D-11D0-958A-006097C9A090", "EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF")
        try:
            _call(bar, 3)
            if ratio is None:
                state = 0
            elif ratio < 0:
                state = 1
            else:
                state = 8 if paused else 2
                done = int(max(0.0, min(1.0, ratio)) * 1000)
                _call(bar, 9, hwnd, done, 1000, types=(wintypes.HWND, ctypes.c_ulonglong, ctypes.c_ulonglong))
            _call(bar, 10, hwnd, state, types=(wintypes.HWND, ctypes.c_int))
        finally:
            _release(bar)

    try:
        _in_com_thread(work)
    except Exception:
        pass


class _Flash(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.UINT),
        ("hwnd", wintypes.HWND),
        ("flags", wintypes.DWORD),
        ("count", wintypes.UINT),
        ("timeout", wintypes.DWORD),
    ]


def call_attention() -> None:
    """Light the taskbar button until the window is opened. Nothing happens when it is already in front."""
    hwnd = main_window()
    if not hwnd or ctypes.windll.user32.GetForegroundWindow() == hwnd:
        return
    flash = _Flash(ctypes.sizeof(_Flash), hwnd, 0x2 | 0xC, 2, 0)
    ctypes.windll.user32.FlashWindowEx(ctypes.byref(flash))


class _Placement(ctypes.Structure):
    _fields_ = [
        ("length", wintypes.UINT),
        ("flags", wintypes.UINT),
        ("show", wintypes.UINT),
        ("least", wintypes.POINT),
        ("most", wintypes.POINT),
        ("normal", wintypes.RECT),
    ]


def save_place(path: Path) -> None:
    """Remember the window's size, position, and whether it was maximised."""
    hwnd = main_window()
    if not hwnd:
        return
    place = _Placement()
    place.length = ctypes.sizeof(_Placement)
    if not ctypes.windll.user32.GetWindowPlacement(wintypes.HWND(hwnd), ctypes.byref(place)):
        return
    box = place.normal
    data = {"left": box.left, "top": box.top, "right": box.right, "bottom": box.bottom, "maximized": place.show == 3}
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")
    except OSError:
        pass


def saved_place(path: Path, width: int, height: int, least: tuple[int, int]) -> dict:
    """Window arguments for pywebview: the last place, or the given size when that is gone."""
    fresh = {"width": width, "height": height}
    if not _WINDOWS:
        return fresh
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        box = wintypes.RECT(*(int(data[key]) for key in ("left", "top", "right", "bottom")))
    except (OSError, ValueError, TypeError, KeyError):
        return fresh
    user32 = ctypes.windll.user32
    try:
        user32.SetProcessDPIAware()
        scale = max(1.0, user32.GetDpiForSystem() / 96.0)
        # The title bar must land on a screen that is still connected.
        bar = wintypes.RECT(box.left + 40, box.top, box.right - 40, box.top + 40)
        seen = user32.MonitorFromRect(ctypes.byref(bar), 0)
    except (AttributeError, OSError):
        return fresh
    wide, tall = (box.right - box.left) / scale, (box.bottom - box.top) / scale
    if wide < least[0] - 1 or tall < least[1] - 1:
        wide, tall = width, height
    place = {"width": round(wide), "height": round(tall), "maximized": bool(data.get("maximized"))}
    if seen:
        place["x"] = round(box.left / scale)
        place["y"] = round(box.top / scale)
    return place
