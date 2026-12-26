"""Exercise the isolated Next/API schedule contract without sending any real posts."""
import json
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import hmac
import time
import os
from pathlib import Path
import subprocess
from urllib.error import HTTPError
from urllib.request import Request, urlopen

BASE = "http://127.0.0.1:5079/api/FacebookReelUploads"
OWNER = "schedule-test-user"
PAGE = "page-a"
TOKEN = "fixture-page-a-token"
A = {"dailyPostCount": 2, "startAt": "2090-01-02T08:00",
     "dailyTimes": ["08:15", "20:15"], "timezoneOffsetMinutes": -330}
B = {"dailyPostCount": 1, "startAt": "2090-01-02T09:00",
     "dailyTimes": ["09:15"], "timezoneOffsetMinutes": -330}


def call(path, method="GET", data=None, token=TOKEN):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = Request(BASE + path, data=json.dumps(data).encode() if data is not None else None,
                  headers=headers, method=method)
    try:
        with urlopen(req, timeout=10) as res:
            return res.status, json.load(res)
    except HTTPError as err:
        return err.code, None


def sql(statement):
    return subprocess.check_output(["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-c", statement], text=True).strip()


sql("""
INSERT INTO "FacebookPages" ("UserId", "PageId", "PageName", "AccessToken", "ConnectedAt")
VALUES ('schedule-test-user', 'page-a', 'Page A', 'fixture-page-a-token', now()),
       ('schedule-test-user', 'page-b', 'Page B', 'fixture-page-b-token', now()),
       ('other-user', 'page-a', 'Other account', 'fixture-other-token', now());
""")
base = f"/last-schedule/{OWNER}/{PAGE}"
assert call(base + "/TikTok", token=None)[0] == 404
assert call(base + "/TikTok", token="fixture-other-token")[0] == 404
assert call(base + "/TikTok") == (200, {"schedule": None})
assert call(base + "/TikTok", "PUT", {**A, "dailyTimes": ["08:15", "08:15"]})[0] == 400
assert call(base + "/TikTok", "PUT", A) == (200, {"schedule": A})
assert call(base + "/TikTok", "PUT", B) == (200, {"schedule": A})
assert call(base + "/TikTok") == (200, {"schedule": A})
assert call(base + "/RedNote") == (200, {"schedule": None})
assert call(f"/last-schedule/{OWNER}/page-b/TikTok", token="fixture-page-b-token") == (200, {"schedule": None})
assert call("/last-schedule/other-user/page-a/TikTok", token="fixture-other-token") == (200, {"schedule": None})
batch = {
    "userId": OWNER, "pageId": PAGE, "platform": "TikTok",
    **B, "startAt": "2090-01-02T03:30:00Z",
}
status, result = call("/batch", "POST", batch)
assert status == 202 and result["queuedCount"] == 0, (status, result)
assert call(base + "/TikTok") == (200, {"schedule": A})
assert sql('SELECT count(*) FROM "FacebookReelUploadJobs"') == "0"
print("Real database: first import, no stale overwrite, page/owner/source isolation, token validation, and no-op batch preservation passed.")


# The future fixture never reaches the worker's publishing window.
(Path(os.environ["LocalStorage__RootPath"]) / "schedule-fixture.mp4").write_bytes(b"fixture")
sql("""
INSERT INTO "FacebookPostUrls"
    ("UserId", "PageId", "Platform", "PermalinkUrl", "VideoUrl", "S3UploadStatus", "S3Key", "ScrapedAt")
VALUES ('schedule-test-user', 'page-a', 'TikTok', 'https://example.invalid/schedule-fixture',
        'https://example.invalid/schedule-fixture.mp4', 'Downloaded', 'schedule-fixture.mp4', now());
""")
status, result = call("/batch", "POST", batch)
assert status == 202 and result["queuedCount"] == 1, (status, result)
assert result["jobs"][0]["scheduledFor"].startswith("2090-01-02T03:45"), result
assert call(base + "/TikTok") == (200, {"schedule": B})
assert call(base + "/RedNote") == (200, {"schedule": None})
assert sql('SELECT count(*) FROM "FacebookReelUploadJobs"') == "1"
print("Accepted batch persisted the exact count, start time, time zone, and slots.")

sql("""
INSERT INTO "FacebookCommentEvents" ("UserId", "PageId", "CommentId", "Verb", "Status", "Attempts", "ReceivedAt", "UpdatedAt")
SELECT 'schedule-test-user', 'page-a', 'fixture-' || i, 'add', 'Skipped', 0, now(), now()
FROM generate_series(1,12) AS i ORDER BY i;
INSERT INTO "FacebookCommentEvents" ("UserId", "PageId", "CommentId", "Verb", "Status", "Attempts", "ReceivedAt", "UpdatedAt")
VALUES ('schedule-test-user', 'page-b', 'other-page-fixture', 'add', 'Skipped', 0, now(), now());
""")
comments = "http://127.0.0.1:5079/api/FacebookWebhooks/events?userId=schedule-test-user&pageId=page-a&take=5"
pages = []
for skip in (0, 5, 10):
    with urlopen(comments + f"&skip={skip}", timeout=10) as response:
        assert response.headers["X-Total-Count"] == "12"
        pages.append([row["commentId"] for row in json.load(response)])
assert [len(page) for page in pages] == [5, 5, 2], pages
assert sum(pages, []) == [f"fixture-{n}" for n in range(12, 0, -1)], pages
print("Comment inbox fetched 5, 5, and 2 records from the selected page only.")

# The Page's own echo is still in the unfiltered audit history, but not in the operator inbox.
sql("""
INSERT INTO "FacebookCommentEvents" ("UserId", "PageId", "CommentId", "Verb", "Status", "Attempts", "ReceivedAt", "UpdatedAt", "SkipReason")
VALUES ('schedule-test-user', 'page-a', 'page-own-reply', 'add', 'Skipped', 0, now(), now(),
        'Ignored the page''s own comment to avoid reply loops.');
""")
with urlopen(comments + "&skip=0", timeout=10) as response:
    assert response.headers["X-Total-Count"] == "13"
    assert json.load(response)[0]["commentId"] == "page-own-reply"
with urlopen(comments + "&skip=0&hidePageReplies=true", timeout=10) as response:
    assert response.headers["X-Total-Count"] == "12"
    assert [row["commentId"] for row in json.load(response)] == pages[0]
print("Own-Page replies are excluded before inbox count and pagination; other skipped events remain.")


# Use manual approval in the isolated test so it cannot send to Facebook.
sql("""
INSERT INTO "FacebookPages" ("UserId", "PageId", "PageName", "AccessToken", "ConnectedAt")
VALUES ('schedule-test-user', 'media-fixture-page', 'Fixture Media Page', 'fixture-media-token', now());
""")
webhooks = "http://127.0.0.1:5079/api/FacebookWebhooks"
data = {"userId": OWNER, "pageId": "media-fixture-page", "enabled": True,
        "mode": "ManualApproval", "language": "French/English", "ignoreKeywords": "fixture-ignore"}
with urlopen(Request(webhooks + "/settings", method="PUT", data=json.dumps(data).encode(),
                     headers={"Content-Type": "application/json"}), timeout=10) as response:
    assert response.status == 200
entries = [
    {"comment_id": "media-gif", "attachment": {"type": "animated_image_share"}, "from": {"id": "viewer"}},
    {"comment_id": "media-sticker", "sticker_id": "fixture-sticker", "from": {"id": "viewer"}},
    {"comment_id": "media-own", "attachment": {"type": "sticker"}, "from": {"id": "media-fixture-page"}},
    {"comment_id": "media-unknown-author", "attachment": {"type": "sticker"}},
    {"comment_id": "media-text", "message": "fixture-ignore", "from": {"id": "viewer"}},
]
payload = {"object": "page", "entry": [{"id": "media-fixture-page", "changes": [
    {"field": "feed", "value": {**item, "item": "comment", "verb": "add", "post_id": "fixture-post"}}
    for item in entries]}]}
body = json.dumps(payload).encode()
signature = hmac.new(os.environ["FacebookWebhook__AppSecret"].encode(), body, "sha256").hexdigest()
webhook = Request(webhooks + "/meta", data=body, headers={
    "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=" + signature,
})
with urlopen(webhook, timeout=10) as response:
    assert json.load(response)["savedCount"] == 5
with urlopen(webhook, timeout=10) as response:
    assert json.load(response)["savedCount"] == 0
for _ in range(20):
    with urlopen(webhooks + "/events?userId=schedule-test-user&pageId=media-fixture-page&skip=0&take=5",
                 timeout=10) as response:
        result = {row["commentId"]: row for row in json.load(response)}
    if all(result[key]["status"] == "PendingApproval" for key in ("media-gif", "media-sticker")):
        break
    time.sleep(1)
assert result["media-gif"]["mediaKind"] == "attachment" and result["media-sticker"]["mediaKind"] == "sticker"
for key in ("media-gif", "media-sticker"):
    assert result[key]["status"] == "PendingApproval" and result[key]["generatedReply"].startswith("Merci"), result[key]
    assert result[key]["replyCommentId"] is None
assert result["media-own"]["status"] == result["media-unknown-author"]["status"] == result["media-text"]["status"] == "Skipped"
assert "avoid reply loops" in result["media-own"]["skipReason"]
assert "ignore keyword" in result["media-text"]["skipReason"]
print("Signed GIF and sticker webhooks produce French drafts; duplicate, own-Page, missing author and ignore checks passed.")

settings_url = webhooks + "/settings/schedule-test-user/media-fixture-page"
with urlopen(settings_url, timeout=10) as response:
    assert json.load(response)["autoLikeAfterReply"] is False
with urlopen(Request(webhooks + "/settings", method="PUT",
                     data=json.dumps({**data, "autoLikeAfterReply": True}).encode(),
                     headers={"Content-Type": "application/json"}), timeout=10) as response:
    assert response.status == 200
# An older client saving unrelated settings must not overwrite the preference.
with urlopen(Request(webhooks + "/settings", method="PUT", data=json.dumps(data).encode(),
                     headers={"Content-Type": "application/json"}), timeout=10) as response:
    assert response.status == 200
with urlopen(settings_url, timeout=10) as response:
    assert json.load(response)["autoLikeAfterReply"] is True
with urlopen(webhooks + "/settings/schedule-test-user/page-b", timeout=10) as response:
    assert json.load(response)["autoLikeAfterReply"] is False
print("Like preference is opt-in, per Page, and compatible with older clients.")

# Real backend route and database, with a loopback-only Identity fixture and no Meta egress.
assert os.environ.get("ASPNETCORE_ENVIRONMENT") == "Testing"
assert os.environ.get("FacebookNativeScheduling__UseLoopbackIdentityFixture", "").lower() == "true"
assert os.environ.get("FacebookNativeScheduling__OperatorUserIds") == "native-fixture-operator"
identity_calls = []
class FixtureIdentity(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.path == "/api/Auth/login"
        assert self.headers.get("Authorization") is None
        assert self.headers.get("Cookie") is None
        try:
            payload = json.loads(self.read_json_body())
        except (ValueError, EOFError, OSError):
            self.reply(400, {"success": False})
            return
        identity_calls.append(payload["email"])
        if payload["password"] != "fixture-password":
            self.reply(401, {"success": False})
            return
        nameid = ("native-fixture-operator" if payload["email"] == "operator@example.invalid"
                  else "native-fixture-unlisted")
        claim = base64.urlsafe_b64encode(json.dumps({"nameid": nameid}).encode()).decode().rstrip("=")
        self.reply(200, {"success": True, "token": "fixture." + claim + ".fixture"})

    def read_json_body(self):
        maximum = 16_384
        self.connection.settimeout(3)
        encoding = self.headers.get("Transfer-Encoding", "").lower().strip()
        if not encoding:
            length = int(self.headers.get("Content-Length", ""))
            if not 0 <= length <= maximum:
                raise ValueError("Fixture body exceeds limit")
            body = self.rfile.read(length)
            if len(body) != length:
                raise EOFError("Truncated fixture request")
            return body
        if encoding != "chunked" or self.headers.get("Content-Length") is not None:
            raise ValueError("Unexpected fixture request framing")
        body = bytearray()
        while True:
            line = self.rfile.readline(256)
            if not line.endswith(b"\r\n"):
                raise ValueError("Malformed fixture chunk")
            size = int(line[:-2].split(b";", 1)[0], 16)
            if not 0 <= size <= maximum - len(body):
                raise ValueError("Fixture body exceeds limit")
            if not size:
                # JsonContent sends an empty trailer section; no other trailers are needed.
                if self.rfile.readline(256) != b"\r\n":
                    raise ValueError("Unexpected fixture trailer")
                return bytes(body)
            piece = self.rfile.read(size)
            if len(piece) != size or self.rfile.read(2) != b"\r\n":
                raise EOFError("Truncated fixture chunk")
            body.extend(piece)

    def reply(self, code, response):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(response).encode())

    def log_message(self, format, *args):
        pass

identity_server = ThreadingHTTPServer(("127.0.0.1", 5080), FixtureIdentity)
Thread(target=identity_server.serve_forever, daemon=True).start()

# API protection without egress: the normal row is years in the future, and the
# Facebook-managed fixture has no next check, so the worker will not send it.
normal_id = sql('SELECT "Id" FROM "FacebookReelUploadJobs" LIMIT 1')
native = {"userId": OWNER, "pageId": PAGE, "jobIds": [int(normal_id)],
          "operatorEmail": "operator@example.invalid", "operatorPassword": "fixture-password"}
assert call("/facebook-schedule", "POST", {key: value for key, value in native.items()
                                          if key != "operatorPassword"})[0] == 400
assert call("/facebook-schedule", "POST", native, token=None)[0] == 404
assert call("/facebook-schedule", "POST", native, token="fixture-other-token")[0] == 404
assert not identity_calls  # Page mismatch is rejected before password checks.
assert call("/facebook-schedule", "POST", {**native, "operatorPassword": "wrong"})[0] == 403
assert call("/facebook-schedule", "POST", {**native, "operatorEmail": "unlisted@example.invalid"})[0] == 403
status, rejected = call("/facebook-schedule", "POST", native)
assert status == 202 and rejected["results"][0]["status"] == "rejected", (status, rejected)
# Valid plus far-future in one request. Keep native dispatch disabled in this fixture.
assert os.environ.get("FacebookNativeScheduling__WorkerEnabled", "").lower() == "false"
(Path(os.environ["LocalStorage__RootPath"]) / "native-fixture.mp4").write_bytes(b"fixture")
valid_id = sql('''
INSERT INTO "FacebookReelUploadJobs"
    ("UserId","PageId","VideoSourceUrl","Status","GraphApiVersion","PublishAsStory",
     "Attempts","ScheduledFor","CreatedAt","UpdatedAt","S3Key")
VALUES ('schedule-test-user','page-a','https://example.invalid/native-valid','Queued','v24.0',false,0,
        date_trunc('second',now())+interval '5 days',now(),now(),'native-fixture.mp4') RETURNING "Id";
''')
due = sql('SELECT "ScheduledFor" FROM "FacebookReelUploadJobs" WHERE "Id" = ' + valid_id)
status, mixed = call("/facebook-schedule", "POST",
                     {**native, "jobIds": [int(normal_id), int(valid_id)], "autoDeleteLocalCopy": True})
assert status == 202 and [row["status"] for row in mixed["results"]] == ["rejected", "pending"], (status, mixed)
assert sql('SELECT "ScheduledFor" FROM "FacebookReelUploadJobs" WHERE "Id" = ' + valid_id) == due
assert sql('SELECT "Status" FROM "FacebookReelUploadJobs" WHERE "Id" = ' + normal_id) == "Queued"
assert sql('SELECT "AutoDeleteLocalCopy" FROM "FacebookReelUploadJobs" WHERE "Id" = ' + normal_id) == "f"
assert sql('SELECT "AutoDeleteLocalCopy" FROM "FacebookReelUploadJobs" WHERE "Id" = ' + valid_id) == "t"
managed_id = sql("""
INSERT INTO "FacebookReelUploadJobs"
    ("UserId","PageId","VideoSourceUrl","Status","GraphApiVersion","PublishAsStory",
     "Attempts","ScheduledFor","CreatedAt","UpdatedAt","S3Key","FacebookScheduleStatus")
VALUES ('schedule-test-user','page-a','https://example.invalid/native','FacebookManaged','v24.0',true,0,
        now()+interval '20 days',now(),now(),'schedule-fixture.mp4','scheduled') RETURNING "Id";
""")
status, repeat = call("/facebook-schedule", "POST", {**native, "jobIds": [int(managed_id), int(managed_id)]})
assert status == 202 and [row["status"] for row in repeat["results"]] == ["scheduled"]
assert call(f"/{managed_id}/retry", "POST")[0] == 409
assert call(f"/{managed_id}/pause", "POST")[0] == 409
assert call(f"/{managed_id}/resume", "POST", {"scheduledFor": "2090-01-02T08:00:00Z"})[0] == 409
assert call(f"/{managed_id}/story", "PATCH", {"publishAsStory": False})[0] == 409
assert call(f"/{managed_id}", "DELETE")[0] == 409
assert call(f"/{normal_id}", "DELETE")[0] == 409  # Shares the still-needed file.
status, jobs = call(f"/{OWNER}?pageId={PAGE}")
assert status == 200 and any(j["id"] == int(managed_id) and j["facebookScheduleStatus"] == "scheduled" for j in jobs)
try:
    urlopen(Request("http://127.0.0.1:5079/api/StorageBrowser/entry?path=schedule-fixture.mp4", method="DELETE"), timeout=10)
    raise AssertionError("The storage deletion should be blocked")
except HTTPError as error:
    assert error.code == 409, error.code
assert (Path(os.environ["LocalStorage__RootPath"]) / "schedule-fixture.mp4").exists()
print("Native scheduling API: authorization, 29-day window, duplicate handoff, old mutations, and shared storage guards passed.")
assert identity_calls.count("operator@example.invalid") >= 4
identity_server.shutdown()
identity_server.server_close()
