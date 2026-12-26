"""Exercise the isolated Next/API schedule contract without sending any real posts."""
import json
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
