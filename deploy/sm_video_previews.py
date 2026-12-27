#!/usr/bin/env python3
"""Prepare browser-only H.264 copies of newly stored HEVC videos."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import tempfile
import time

BYTES_RESERVED = 3 * 1024**3
MAX_BYTES = 350 * 1024**2
MAX_DURATION = 600
CONTAINER_ROOT = PurePosixPath("/app/downloads")


def sig(path):
    s = path.lstat()
    if not stat.S_ISREG(s.st_mode):
        raise ValueError("not a regular file")
    return [s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns]


def fingerprint(path):
    with path.open("rb") as media:
        h = hashlib.sha256()
        for chunk in iter(lambda: media.read(1024 * 1024), b""):
            h.update(chunk)
        return h.digest()


def command(args, timeout):
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          timeout=timeout).stdout


def probe(prefix, path):
    result = json.loads(command(prefix + [
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,width,height:format=duration",
        "-of", "json", path], 20))
    return result["streams"][0], float(result["format"]["duration"])


def path_to_tool(path, root, local):
    return str(path) if local else str(CONTAINER_ROOT / path.relative_to(root).as_posix())


def make_preview(source, target, identity, root, prefix, local, source_info, duration):
    original = fingerprint(source)
    fd, name = tempfile.mkstemp(prefix=".compat-preview-", suffix=".mp4", dir=source.parent)
    os.close(fd)
    temp = Path(name)
    try:
        ffmpeg = ["ffmpeg"] if local else ["timeout", "600", "nice", "-n", "10", "ffmpeg"]
        command(prefix + ffmpeg + [
            "-nostdin", "-y", "-v", "error", "-threads", "2",
            "-i", path_to_tool(source, root, local), "-map", "0:v:0",
            "-map", "0:a:0?", "-c:v", "libx264", "-threads", "2",
            "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p",
            "-fps_mode", "passthrough", "-c:a", "copy", "-movflags", "+faststart",
            "-fs", str(1024**3), "-f", "mp4", path_to_tool(temp, root, local)], 615)
        output, new_duration = probe(prefix, path_to_tool(temp, root, local))
        if (output["codec_name"] != "h264" or any(output[k] != source_info[k] for k in ("width", "height"))
                or abs(duration - new_duration) > 0.2 or sig(source) != identity or fingerprint(source) != original):
            raise ValueError("output dimensions, duration, or source verification failed")
        temp.chmod(0o644)
        try:
            # Publish atomically without touching either the original or an existing preview.
            os.link(temp, target)
        except FileExistsError:
            return False
        return True
    finally:
        temp.unlink(missing_ok=True)


def load_state(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path, data):
    fd, name = tempfile.mkstemp(prefix=".preview-state-", dir=path.parent)
    temp = Path(name)
    try:
        with os.fdopen(fd, "w") as out:
            json.dump(data, out, separators=(",", ":"))
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def discard_obsolete_previews(records, root):
    # Only delete preview files created by this worker, never originals or manual copies.
    for key, record in list(records.items()):
        if not record.get("output_sig"):
            continue
        source = root / key
        target = source.with_name("video.preview-h264.mp4")
        try:
            if (source.name != "video.mp4" or not source.is_relative_to(root)
                    or target.resolve() != target or sig(target) != record["output_sig"]):
                records.pop(key)
                continue
            if not source.exists() or sig(source) != record["sig"]:
                target.unlink()
                records.pop(key)
        except (OSError, ValueError):
            continue


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path("/opt/sm-automate/downloads"))
    parser.add_argument("--state", type=Path, default=Path("/var/lib/sm-video-preview"))
    parser.add_argument("--local", action="store_true", help="Use host ffmpeg for an isolated test")
    parser.add_argument("--check", action="store_true", help="Check ffmpeg and the named storage mount without editing")
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    prefix = [] if args.local else ["docker", "exec", "smapi-api"]
    if not args.local:
        mount = command(["docker", "inspect", "-f",
                         '{{range .Mounts}}{{if eq .Destination "/app/downloads"}}{{.Source}}{{end}}{{end}}',
                         "smapi-api"], 15).strip()
        if not mount or Path(mount).resolve(strict=True) != root:
            raise ValueError("storage mount does not match")
    if args.check:
        command(prefix + ["ffmpeg", "-version"], 15)
        command(prefix + ["ffprobe", "-version"], 15)
        print("Preview tools and storage verified.")
        return

    args.state.mkdir(parents=True, exist_ok=True)
    state = args.state / "files.json"
    start_file = args.state / "started-at"
    if not start_file.exists():
        start_file.write_text(str(time.time()))
    now = time.time()
    # Allow catch-up after a short outage, but never turn on a historical mass backfill.
    cutoff = max(float(start_file.read_text()), now - 3 * 86400)
    previous = load_state(state)
    pending = []
    from datetime import datetime, timedelta, timezone
    utc = datetime.fromtimestamp(now, timezone.utc)
    for offset in range(4):
        day = (utc - timedelta(days=offset)).strftime("%Y/%m/%d")
        for source in root.glob("*/*/" + day + "/*/video.mp4"):
            try:
                rel = source.relative_to(root)
                if source.resolve(strict=True) != source or not rel.parts[-2].isdigit():
                    continue
                identity = sig(source)
                mtime = identity[-1] / 1e9
                if not (cutoff <= mtime <= now - 45) or not (0 < identity[2] <= MAX_BYTES):
                    continue
                pending.append((mtime, source, identity))
            except (OSError, ValueError):
                continue

    # Prefer the most recent downloads; skip entries already handled with unchanged content.
    pending.sort(reverse=True)
    records = {k: v for k, v in previous.items() if isinstance(v, dict)
               and (v.get("output_sig") or v.get("checked", 0) >= now - 4 * 86400)}
    discard_obsolete_previews(records, root)
    if records != previous:
        save_state(state, records)
    made = probes = 0
    for _, source, identity in pending:
        if made >= 2 or probes >= 60:
            break
        key = source.relative_to(root).as_posix()
        old = records.get(key, {})
        target = source.with_name("video.preview-h264.mp4")
        if target.is_file() or target.is_symlink():
            continue
        if old.get("sig") == identity and (old.get("state") == "skip" or old.get("retry", 0) > now):
            continue
        result = {"sig": identity, "checked": now, "state": "retry", "retry": now + 900}
        try:
            probes += 1
            track, duration = probe(prefix, path_to_tool(source, root, args.local))
            if track.get("codec_name") != "hevc" or not (0 < duration <= MAX_DURATION):
                result["state"] = "skip"
            elif shutil.disk_usage(root).free < BYTES_RESERVED + identity[2] * 10:
                print("Preview skipped: storage reserve. Retrying later.", flush=True)
                break
            elif make_preview(source, target, identity, root, prefix, args.local, track, duration):
                result["state"] = "ready"
                result["output_sig"] = sig(target)
                made += 1
                print(f"Prepared compatible preview for item {source.parent.name} "
                      f"at {track['width']}x{track['height']}; original unchanged.", flush=True)
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError):
            print(f"Preview not ready for item {source.parent.name}; will retry.", flush=True)
        records[key] = result
        save_state(state, records)


if __name__ == "__main__":
    main()
