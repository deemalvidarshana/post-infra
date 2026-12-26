#!/usr/bin/env python3
"""Pull the newest tested SM frontend without running a compiler on Lightsail."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import traceback
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

REPO = "deemalvidarshana/post-infra"
FLOW = "sm-frontend-release.yml"
PROJECT = "sm-automate"
CONTAINER = "sm-frontend"
CHECKOUT = Path("/opt/sm-automate")
# This reviewed production-only patch is mirrored in main. It is NOT applied here.
SETTINGS = "post-infra/src/app/(dashboard)/settings/page.tsx"
STATE = Path("/var/lib/sm-frontend-cd")
MAX_ARCHIVE = 700 * 1024 * 1024
SHA = re.compile(r"[a-f0-9]{40}")
DIGEST = re.compile(r"[a-f0-9]{64}")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def command(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, text=True, timeout=140).stdout.strip()


def inspect(*names):
    return json.loads(command("docker", "inspect", *names))


def git(*args):
    return command("git", "-c", f"safe.directory={CHECKOUT}", "-C", str(CHECKOUT), *args)


def others():
    ids = command("docker", "ps", "-q").split()
    return {
        c["Name"]: (c["Id"], c["State"]["StartedAt"])
        for c in (inspect(*ids) if ids else [])
        if c["Name"] != "/" + CONTAINER
    }


def env_map(items):
    return dict(s.split("=", 1) for s in items if "=" in s)


def container_contract(c):
    return (
        c["HostConfig"]["PortBindings"] or {},
        set(c["NetworkSettings"]["Networks"]),
        sorted((m["Type"], m["Source"], m["Destination"], m["RW"]) for m in c["Mounts"]),
        c["HostConfig"]["RestartPolicy"],
        {k: v for k, v in env_map(c["Config"]["Env"]).items() if k not in {"NODE_VERSION", "YARN_VERSION"}},
    )


def compose(files, *args):
    cmd = ["docker", "compose", "--project-directory", str(CHECKOUT), "-p", PROJECT]
    for file in files:
        cmd.extend(("-f", str(file)))
    return command(*cmd, *args)


def preflight():
    require(CHECKOUT.is_dir(), "SM checkout unavailable")
    c = inspect(CONTAINER)[0]
    labels = c["Config"]["Labels"]
    require(c["State"]["Running"] and labels.get("com.docker.compose.project") == PROJECT
            and labels.get("com.docker.compose.service") == "frontend", "Not the running SM frontend")
    require(labels.get("com.docker.compose.project.working_dir") == str(CHECKOUT), "Compose path changed")
    config_files = labels.get("com.docker.compose.project.config_files", "").split(",")
    approved = STATE / "compose-files.json"
    require(approved.is_file(), "Missing approved Compose file list")
    checks = json.loads(approved.read_text())
    require(isinstance(checks, dict) and 1 <= len(checks) <= 5, "Invalid Compose file list")
    expected = list(checks)
    require(expected[0] == str(CHECKOUT / "docker-compose.yml"), "Unexpected primary Compose file")
    require(config_files in (expected, expected + [str(STATE / "active.json")]), "Unexpected compose files")
    for path, digest in checks.items():
        file = Path(path)
        require(file.is_file() and file.resolve().parent == CHECKOUT and file.suffix in {".yml", ".yaml"}
                and isinstance(digest, str) and DIGEST.fullmatch(digest), "Invalid Compose file")
        require(hashlib.sha256(file.read_bytes()).hexdigest() == digest, "Live Compose configuration changed")
    allowed_hash = STATE / "approved-settings.sha256"
    diff = git("diff", "--ignore-space-at-eol", "--name-only", "HEAD", "--", "post-infra").splitlines()
    if diff:
        require(diff == [SETTINGS] and allowed_hash.is_file(), "Unapproved live frontend source differences")
        observed = hashlib.sha256((CHECKOUT / SETTINGS).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        require(observed == allowed_hash.read_text().strip(), "Live Settings changed since compatibility review")
    require(not git("ls-files", "--others", "--exclude-standard", "--", "post-infra"),
            "Unexpected untracked frontend files")
    cfg = json.loads(compose(expected, "config", "--format", "json"))
    frontend = cfg["services"]["frontend"]
    require(frontend.get("container_name") == CONTAINER, "Compose frontend identity changed")
    require(not frontend.get("ports") and not c["HostConfig"]["PortBindings"], "Frontend port mappings changed")
    require(not frontend.get("volumes") and not c["Mounts"], "Unexpected frontend mounts")
    require(set(c["NetworkSettings"]["Networks"]) == {PROJECT + "_default"} and
            set(frontend.get("networks", {})) == {"default"}, "Unexpected frontend networks")
    current_env = env_map(c["Config"]["Env"])
    require(all(current_env.get(k) == str(v) for k, v in frontend.get("environment", {}).items()),
            "Compose frontend environment differs from the live container")
    require(shutil.disk_usage("/var/lib/docker").free >= 3 * 1024**3, "Insufficient Docker disk headroom")
    require(any(x["Name"] == "/sm-3x-ui" and x["State"]["Running"] for x in inspect("sm-3x-ui")),
            "VPN health precheck failed")
    return c, expected


def approved_run(api, sha):
    payload = api(f"/actions/workflows/{FLOW}/runs?branch=main&status=success&head_sha={sha}&per_page=10")
    return next((r for r in payload.get("workflow_runs", []) if r.get("head_sha") == sha
                 and r.get("head_branch") == "main" and r.get("conclusion") == "success"
                 and r.get("event") in {"push", "workflow_dispatch"} and type(r.get("id")) is int), None)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api_client(token):
    opener = urllib.request.build_opener(NoRedirect())
    def api(path, download=False):
        req = urllib.request.Request("https://api.github.com/repos/" + REPO + path,
            headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json",
                     "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "sm-frontend-cd"})
        try:
            with opener.open(req, timeout=15) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if download and e.code == 302:
                uri = e.headers["Location"]
                parts = urllib.parse.urlparse(uri)
                require(parts.scheme == "https" and parts.hostname and not parts.username and (
                    parts.hostname.endswith(".blob.core.windows.net") or parts.hostname.endswith(".githubusercontent.com")
                    or parts.hostname.endswith(".actions.githubusercontent.com")), "Unexpected artifact storage host")
                # Do not forward repository credentials to signed storage.
                return opener.open(urllib.request.Request(uri, headers={"User-Agent": "sm-frontend-cd"}), timeout=30)
            raise RuntimeError(f"GitHub API HTTP {e.code}") from None
    return api


def copy_limited(src, dest, limit):
    count = 0
    h = hashlib.sha256()
    with dest.open("xb") as f:
        for ch in iter(lambda: src.read(256 * 1024), b""):
            count += len(ch)
            require(count <= limit, "Artifact exceeds configured size limit")
            h.update(ch)
            f.write(ch)
    return h.hexdigest()


def download_image(api, run, sha, tmp):
    arts = api(f"/actions/runs/{run['id']}/artifacts?per_page=20").get("artifacts", [])
    candidates = [a for a in arts if a.get("name") == f"sm-frontend-{sha}" and not a.get("expired")]
    require(len(candidates) == 1, "Expected one matching tested frontend artifact")
    a = candidates[0]
    require(type(a.get("id")) is int and 0 < a.get("size_in_bytes", 0) <= MAX_ARCHIVE, "Bad artifact metadata")
    with api(f"/actions/artifacts/{a['id']}/zip", download=True) as src:
        digest = copy_limited(src, tmp / "artifact.zip", MAX_ARCHIVE)
    if a.get("digest"):
        require(a["digest"] == "sha256:" + digest, "Artifact integrity check failed")
    with zipfile.ZipFile(tmp / "artifact.zip") as z:
        entries = z.infolist()
        require({v.filename for v in entries} == {"revision.txt", "sm-frontend.tar.gz.sha256", "sm-frontend.tar.gz"}
                and len(entries) == 3, "Unexpected archive entries")
        require(z.getinfo("revision.txt").file_size <= 128 and z.getinfo("sm-frontend.tar.gz.sha256").file_size <= 256,
                "Bad release metadata size")
        require(z.read("revision.txt").decode().strip() == sha, "Release revision does not match main")
        wanted = z.read("sm-frontend.tar.gz.sha256").decode().split()[0]
        require(DIGEST.fullmatch(wanted), "Invalid release digest")
        img = tmp / "sm-frontend.tar.gz"
        with z.open("sm-frontend.tar.gz") as src:
            require(copy_limited(src, img, MAX_ARCHIVE) == wanted, "Image integrity check failed")
    return img


def healthy(image):
    for _ in range(12):
        try:
            c = inspect(CONTAINER)[0]
            if c["State"]["Running"] and c["Image"] == image:
                out = command("curl", "-fsS", "--connect-timeout", "2", "--max-time", "4",
                              "--resolve", "smautomate.duckdns.org:443:127.0.0.1",
                              "https://smautomate.duckdns.org/login")
                if "Post-Infra" in out:
                    return c
        except (subprocess.SubprocessError, KeyError):
            pass
        time.sleep(2)
    raise RuntimeError("Frontend health check failed")


def save_override(path, tag):
    next_path = path.with_suffix(".new")
    next_path.write_text(json.dumps({"services":{"frontend":{"image":tag,"pull_policy":"never"}}}) + "\n")
    os.replace(next_path, path)


def deploy(sha, source, old, base):
    tag = "sm-frontend:" + sha
    command("docker", "load", "-i", str(source))
    new = json.loads(command("docker", "image", "inspect", tag))[0]
    require(new["Config"]["Labels"].get("org.opencontainers.image.revision") == sha, "Image label does not match release")
    if new["Id"] == old["Image"]:
        print("Frontend already on this image")
        return
    rollback = "sm-frontend:rollback-" + old["Image"].split(":")[-1][:16]
    command("docker", "image", "tag", old["Image"], rollback)
    active = STATE / "active.json"
    old_contract = container_contract(old)
    baseline = others()
    save_override(active, tag)
    try:
        compose(base + [active], "up", "-d", "--no-deps", "--no-build", "--pull", "never",
                "--force-recreate", "frontend")
        fresh = healthy(new["Id"])
        require(container_contract(fresh) == old_contract, "Unexpected frontend runtime configuration change")
        require(others() == baseline, "An unrelated container changed during deployment")
        require(command("docker", "exec", CONTAINER, "cat", "/app/public/release/sm-frontend.txt") == sha,
                "Runtime release marker mismatch")
    except Exception:
        save_override(active, rollback)
        compose(base + [active], "up", "-d", "--no-deps", "--no-build", "--pull", "never",
                "--force-recreate", "frontend")
        healthy(old["Image"])
        raise
    print("Verified SM frontend release", sha)


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--check", action="store_true")
    mode = args.parse_args()
    if mode.check:
        preflight()
        print("Read-only preflight passed; no deployment attempted")
        return
    require((STATE / "enabled").is_file(), "CD is not armed")
    token_file = STATE / "github-actions-read.token"
    require(token_file.is_file() and not token_file.is_symlink() and token_file.stat().st_mode & 0o077 == 0, "Token file must be private")
    token = token_file.read_text().strip()
    require(token and not re.search(r"\s", token), "Missing Actions read token")
    api = api_client(token)
    with (STATE / "lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        old, base = preflight()
        sha = api("/git/ref/heads/main").get("object", {}).get("sha", "")
        require(SHA.fullmatch(sha), "Bad GitHub main revision")
        live = json.loads(command("docker", "image", "inspect", old["Image"]))[0]
        if (live.get("Config", {}).get("Labels") or {}).get("org.opencontainers.image.revision") == sha:
            return
        run = approved_run(api, sha)
        if not run:
            print("No successful build for current main; production unchanged")
            return
        with tempfile.TemporaryDirectory(dir=STATE) as tx:
            image = download_image(api, run, sha, Path(tx))
            require(api("/git/ref/heads/main").get("object", {}).get("sha") == sha, "Main changed while downloading")
            require(inspect(CONTAINER)[0]["Id"] == old["Id"], "Frontend changed while downloading")
            deploy(sha, image, old, base)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Never include remote signed URLs or token-bearing command output in logs.
        print("SM frontend CD stopped:", str(error) if isinstance(error, RuntimeError) else f"{type(error).__name__} at line {traceback.extract_tb(error.__traceback__)[-1].lineno}")
        raise SystemExit(1) from None
