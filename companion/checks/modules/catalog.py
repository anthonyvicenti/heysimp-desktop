"""From companion, run against a fresh localCatalog({assets:true}) origin with disposable accounts."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys

from playwright.sync_api import sync_playwright

origin, folder = sys.argv[1:]
if not re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}", origin) or int(origin.rsplit(":", 1)[1]) > 65535:
    raise ValueError("Use the loopback URL of the disposable catalog.")
output = Path(folder)
output.mkdir(exist_ok=True, parents=True)
fixture = Path("examples/match/battlegrounds.heymod").resolve()
body = fixture.read_bytes()
module = json.loads(body)
digest = hashlib.sha256(body).hexdigest()
qid = module["publisherId"] + "." + module["moduleId"]
edition = module["edition"]
listing = f"/m/{qid}/{edition}"
handoff = f"heysimp://module/{qid}?version={edition}"
row = f"{qid} · {edition}"
notes = "A close finish, an uncertain reading and a second shop. Includes three original replays."
report = "Synthetic local report about a replay."
errors = []


def loopback(route):
    if route.request.url.startswith(origin + "/"):
        route.continue_()
    else:
        errors.append("Blocked non-catalog request")
        route.abort()


def open_page(browser, role=None):
    context = browser.new_context(viewport={"width": 1240, "height": 970}, service_workers="block",
                                  accept_downloads=True)
    context.route("**/*", loopback)
    page = context.new_page()
    page.set_default_timeout(6000)
    page.on("pageerror", lambda error: errors.append(str(error)))
    if role:
        page.goto(origin + "/local")
        page.get_by_role("heading", name="Local catalog", exact=True).wait_for()
        page.get_by_role("button", name=role, exact=True).click()
    return page


def inspect_file(page):
    page.get_by_text(digest, exact=True).wait_for()
    steps = sum(len(example["steps"]) for example in module["examples"])
    page.get_by_text(f"{steps} of {steps} steps passed.", exact=False).wait_for()
    assert page.locator("pre").text_content().encode() == body


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),
                                headless=True, args=["--disable-background-networking", "--mute-audio",
                                                     "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
    publisher = open_page(browser, "Publisher · example.studio")
    publisher.wait_for_url(origin + "/publish")
    publisher.get_by_label("Module file").set_input_files(fixture)
    inspect_file(publisher)
    publisher.get_by_label("What changed", exact=False).fill(notes)
    publisher.get_by_label("Tags,", exact=False).fill("Solo, Recorded games")
    publisher.get_by_role("checkbox").check()
    with publisher.expect_response(lambda res: res.request.method == "POST" and res.url == origin + "/v1/submissions") as upload:
        publisher.get_by_text("Submit for private review").click()
    assert upload.value.ok and upload.value.json()["digest"] == digest
    publisher.get_by_role("button", name=row, exact=True).wait_for()
    publisher.get_by_text("pending", exact=True).first.wait_for()
    publisher.screenshot(path=output / "pending.png", full_page=True)

    # A third, signed-out browser profile sees only the public catalog.
    visitor = open_page(browser)
    with visitor.expect_response(origin + "/v1/index") as pending:
        visitor.goto(origin + "/")
    assert all((entry["qualifiedId"], entry["edition"]) != (qid, edition)
               for entry in json.loads(pending.value.json()["payload"])["entries"])

    reviewer = open_page(browser, "Reviewer")
    reviewer.wait_for_url(origin + "/review")
    reviewer.get_by_role("button", name=row, exact=True).click()
    inspect_file(reviewer)
    reviewer.get_by_text(notes, exact=True).wait_for()
    reviewer.get_by_label("Reason for this decision").fill("Synthetic check of the local example and its replays.")
    reviewer.get_by_label("I checked authorship", exact=False).check()
    reviewer.get_by_label("I checked the replay", exact=False).check()
    reviewer.screenshot(path=output / "review.png", full_page=True)
    reviewer.get_by_text("Approve release").click()
    assert reviewer.get_by_label("Share this link").input_value() == origin + listing
    publisher.get_by_role("button", name="Refresh", exact=True).click()
    publisher.locator(".row").filter(has_text=row).get_by_text("published", exact=True).wait_for()
    publisher.get_by_role("button", name=row, exact=True).click()
    assert publisher.get_by_label("Share this link").input_value() == origin + listing

    visitor.reload()
    visitor.get_by_role("searchbox").fill("solo studio")
    result = visitor.get_by_role("link", name=module["title"], exact=True)
    assert result.get_attribute("href") == listing
    result.click()
    visitor.wait_for_url(origin + listing)
    # Inspect the handoff string only. Do not invoke an OS protocol handler.
    assert visitor.get_by_role("link", name="Open in HeySimp").get_attribute("href") == handoff
    visitor.get_by_text(notes, exact=True).wait_for()
    visitor.get_by_text("Inspect the recipe and replay").click()
    inspect_file(visitor)
    visitor.screenshot(path=output / "listing.png", full_page=True)
    download = visitor.get_by_role("link", name="Download file", exact=True)
    assert download.get_attribute("href") == "/v1/files/" + digest
    with visitor.expect_download() as event:
        download.click()
    saved = output / "download.heymod"
    event.value.save_as(saved)
    assert saved.read_bytes() == body
    visitor.get_by_text("Report a problem").click()
    visitor.get_by_label("What happened?").fill(report)
    with visitor.expect_response(origin + "/v1/reports") as response:
        visitor.get_by_text("Send report").click()
    assert response.value.status == 202
    assert response.value.request.post_data_json == dict(qualifiedId=qid, edition=edition, description=report)
    visitor.get_by_text("Report received.", exact=False).wait_for()
    visitor.screenshot(path=output / "reported.png", full_page=True)
    assert not errors, errors
    print(json.dumps(dict(browser=browser.version, qualifiedId=qid, edition=edition, handoff=handoff, digest=digest,
                          bytes=len(body), report=response.value.status, errors=errors)))
    for page in (visitor, reviewer, publisher):
        page.context.close()
    browser.close()
