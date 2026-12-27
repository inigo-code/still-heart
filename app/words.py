"""What the window says when something goes wrong.

The reason goes on screen in plain words. The technical text goes to
stillheart.log, or to the job's own log, where it is useful.
"""

from __future__ import annotations

import errno
import re
import sys
import traceback
import urllib.error

NO_CONNECTION = "No connection. Check your internet and try again."
SIGN_IN = "This site needs your account. Open Settings, then Accounts, and sign in."
WAIT = "The site asked for a slower pace. Wait a while, or raise the pause between requests in Settings."
NOTHING_SENT = "The site didn't send these files. Try again in a while, or open the log to see why."
SOME_MISSING = "Some files didn't download. Try again to get the rest."

_RAW = re.compile(r"[\\/\[\]{}<>=]|0x|errno|error|exception|expected|codec|traceback", re.IGNORECASE)

# What gallery-dl prints, and what that means. The first match wins.
_GALLERY = tuple(
    (re.compile(pattern, re.IGNORECASE), text)
    for pattern, text in (
        (r"refresh-token", "Pixiv needs your account. Open Settings, then Accounts, and sign in to Pixiv."),
        (
            r"unable to (read|extract|find).*cookie|cookies? database|dpapi|failed to decrypt",
            "That browser's cookies couldn't be read. Close the browser and try again, or sign in under Accounts in Settings.",
        ),
        (
            r"redirect to home",
            "The site turned your sign-in away. Sign in again under Accounts in Settings, then retry.",
        ),
        (r"no space left|errno 28|disk full", "The disk is full. Free some space and try again."),
        (
            r"permission ?(error|denied)|errno 13",
            "Windows didn't allow files to be saved there. Choose another download folder in Settings.",
        ),
        (r"unsupported url|no suitable extractor", "Still Heart can't read this kind of link. The Sites page shows the links each site accepts."),
        (r"\b429\b|rate.?limit|too many requests", WAIT),
        (r"\b401\b|unauthorized|login required|authentication|authrequired|authorization", SIGN_IN),
        (
            r"challenge|cloudflare|captcha|ddos-guard",
            "The site is checking for robots and blocked the download. Try again in a while, or sign in under Accounts in Settings.",
        ),
        (r"\b403\b|forbidden", "The site refused this link. Sign in under Accounts in Settings, or try again in a while."),
        (r"\b404\b|\b410\b|not ?found|could not be found|does not exist|deleted|removed", "Nothing is at this link any more. It may have been moved or deleted."),
        (r"\b5\d\d (server|internal|bad|service|gateway)|\b50[0234]\b", "The site is having trouble. Try again in a while."),
        (
            r"getaddrinfo|name resolution|resolve host|max retries|connection ?(error|aborted|reset|refused)|network is unreachable|failed to establish",
            NO_CONNECTION,
        ),
        (r"timed? ?out", "The site took too long to answer. Try again in a while."),
        (r"\bprivate\b|protected", "These pictures are private. Sign in with an account that can see them."),
        (r"returned no files|no results|no images", "No pictures were found at this link."),
        (r"trampoline|cannot find the file|gallery-dl (was )?not found", "The downloader didn't start. Update it in Settings, then try again."),
    )
)


def gallery(text: str, fallback: str = NOTHING_SENT) -> str:
    """One plain sentence for a line gallery-dl printed."""
    # A link can hold any number or word, so it must not decide the reason.
    clean = re.sub(r"https?://\S+", "", text or "")
    for pattern, plain_text in _GALLERY:
        if pattern.search(clean):
            return plain_text
    return fallback


def kept(text: str, fallback: str = NOTHING_SENT) -> str:
    """An error saved in History. Earlier versions kept gallery-dl's own text there."""
    if text.endswith(".") and text[:1].isupper() and not _RAW.search(text):
        return text
    return gallery(text, fallback)


def _reason(error: BaseException, fallback: str) -> str:
    text = str(error).strip()
    code = getattr(error, "errno", None)
    windows = getattr(error, "winerror", None)
    if isinstance(error, MemoryError) or code == errno.ENOMEM:
        return "There isn't enough memory for this."
    if code == errno.ENOSPC or windows in {39, 112}:
        return "The disk is full. Free some space and try again."
    if isinstance(error, (urllib.error.URLError, TimeoutError, ConnectionError)):
        return NO_CONNECTION
    if windows in {32, 33}:
        return "Another app is using this file. Close it there and try again."
    if isinstance(error, PermissionError):
        return "Windows didn't allow this folder to be used."
    if isinstance(error, FileNotFoundError):
        return "That isn't there any more."
    if isinstance(error, OSError):
        return fallback
    # A sentence the app wrote itself ends in a full stop and holds no code or path.
    if text.endswith(".") and text[:1].isupper() and not _RAW.search(text):
        return text
    return fallback


def plain(error: BaseException, fallback: str = "Something went wrong. Try again.") -> str:
    """One plain sentence for the screen. The technical text goes to the log."""
    if sys.stderr is not None:
        traceback.print_exception(error, file=sys.stderr)
    return _reason(error, fallback)
