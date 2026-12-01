"""Accept Google Drive share links as inputs: download them to a local cache."""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

CACHE = Path.home() / ".cache" / "driftcut"
DRIVE_RE = re.compile(r"drive\.google\.com/(?:file/d/|open\?id=|uc\?id=)([\w-]{20,})")


def is_url(s: str) -> bool:
    return s.startswith("http://") or s.startswith("https://")


FOLDER_RE = re.compile(r"drive\.google\.com/drive/(?:u/\d+/)?folders/([\w-]{20,})")


def list_drive_folder(url: str) -> list[tuple[str, str]]:
    """(file_id, name) for every file in a public ('Anyone with the link') Drive folder, sub-folders included."""
    m = FOLDER_RE.search(url)
    fid = m.group(1) if m else url
    seen, out, todo = set(), [], [fid]
    while todo:
        f = todo.pop()
        if f in seen:
            continue
        seen.add(f)
        html = subprocess.run(["curl", "-sL", "-m", "120", f"https://drive.google.com/embeddedfolderview?id={f}"],
                              capture_output=True, text=True).stdout
        if "flip-entry" not in html and "<title>Google Drive: Sign-in" in html:
            raise SystemExit("That Drive folder isn't public - set it to 'Anyone with the link' and try again.")
        for eid, href, title in re.findall(
                r'id="entry-([\w-]+)".*?<a href="([^"]+)".*?class="flip-entry-title">([^<]*)<', html, re.S):
            if "/folders/" in href:
                todo.append(eid)
            else:
                out.append((eid, title))
    return out


def fetch(url: str, log=print) -> Path:
    m = DRIVE_RE.search(url)
    if not m and re.fullmatch(r"[\w-]{20,}", url):
        m = re.match(r"(.*)", url)
    if not m:
        if "drive.google.com/drive/folders" in url:
            raise SystemExit("Use `driftcut youtube <folder link>` for whole folders.")
        raise SystemExit(f"Don't know how to download {url} (Google Drive file links are supported).")
    fid = m.group(1)
    CACHE.mkdir(parents=True, exist_ok=True)
    out = CACHE / f"{fid}.mov"
    if out.exists() and out.stat().st_size > 100_000:
        return out
    log(f"  downloading {fid} from Google Drive...")
    tmp = out.with_suffix(".part")
    dl = f"https://drive.usercontent.google.com/download?id={fid}&export=download&confirm=t"
    if shutil.which("curl"):
        subprocess.run(["curl", "-sL", "-m", "1800", "-o", str(tmp), dl], check=True)
    else:
        import urllib.request
        urllib.request.urlretrieve(dl, tmp)
    head = tmp.read_bytes()[:2000].lower()
    if b"<html" in head or b"<!doctype" in head:
        tmp.unlink(missing_ok=True)
        raise SystemExit(f"Google Drive returned a sign-in page for {url}. Set the file's sharing to "
                         "'Anyone with the link' and try again.")
    tmp.rename(out)
    return out
