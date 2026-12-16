"""Add Datadog metrics to the existing Lanka Price cron jobs."""
import re
import shlex
import sys

WRAPPER = "/opt/lankaprice-datadog/run-job.sh"
JOBS = {
    "backfill_and_verify.mjs": "price_backfill",
    "scrape_agri_news.mjs": "news_scrape",
    "crawl-official": "official_document_crawl",
}
line_pattern = re.compile(r"^(\s*(?:\S+\s+){5})([^\n]+)(\n?)$")
seen = set()
output = []
for line in sys.stdin:
    match = line_pattern.fullmatch(line)
    if not match or line.lstrip().startswith("#"):
        output.append(line)
        continue
    schedule, command, newline = match.groups()
    job = next((name for marker, name in JOBS.items() if marker in command), None)
    if job is None:
        output.append(line)
        continue
    if job in seen or "%" in command:
        sys.exit(f"Unexpected cron entry for {job}")
    seen.add(job)
    if not command.startswith(f"{WRAPPER} "):
        command = f"{WRAPPER} {job} /bin/sh -c {shlex.quote(command)}"
    output.append(schedule + command + newline)

if seen != set(JOBS.values()):
    sys.exit("Could not match all three Lanka Price cron jobs")
sys.stdout.writelines(output)
