"""Folder and file pickers for the settings screen, opened by the app itself."""

from __future__ import annotations

from app import winui

_COOKIES = (("Cookie files", "*.txt"), ("All files", "*.*"))


def pick_path(kind: str, initial: str = "") -> str:
    """The chosen path, or an empty string when the dialog is closed."""
    if kind == "folder":
        return winui.pick_folder(initial, "Choose the download folder")
    if kind == "file":
        chosen = winui.pick_files(_COOKIES, initial, "Choose a cookies.txt file")
        return chosen[0] if chosen else ""
    raise ValueError("Choose a folder or a file.")
