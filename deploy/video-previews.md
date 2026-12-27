# Archived automatic browser previews

Post-Infra now plays only the original file and offers a download for a local
HEVC player. Keep the preview service and timer disabled; the notes below
describe the old worker.

The isolated Linux timer scans recent Post-Infra downloads for HEVC after the
worker is first enabled. It leaves H.264 and historic files alone. Each generated
H.264 preview is separate, preserves frame dimensions and audio, and is used only
by the browser drawer when the original cannot play. The original is never
rewritten and the publishing worker, queue, database and Meta tokens are not
changed. The worker checks the unchanged source hash and validates dimensions and
duration before making a preview available.

Install the Python file at `/usr/local/lib/post-infra/sm_video_previews.py` and
both units under `/etc/systemd/system`. Before enabling, run the script with
`--check` on the server to check the storage mount and media binaries; run
`systemd-analyze verify` on both units. Enable with
`systemctl enable --now sm-video-preview.timer`. Stop future work with
`systemctl disable --now sm-video-preview.timer`; this does not affect originals,
publishing, or existing previews. Use the service journal to check outcomes.
