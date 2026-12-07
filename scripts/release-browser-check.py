"""Disposable local UI smoke test; never targets the public deployment."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import re
root="http://localhost:3000"
out=Path("release-browser")
with sync_playwright() as p:
    browser=p.chromium.launch()
    context=browser.new_context(viewport={"width":1440,"height":900},accept_downloads=True)
    page=context.new_page()
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(root,wait_until="domcontentloaded")
    expect(page.locator("#manager-name")).to_be_visible(timeout=20000)
    page.locator("#manager-name").fill("Release QA")
    page.get_by_role("button",name=re.compile("CREATE AUCTION ROOM",re.I)).click()
    page.wait_for_url(re.compile("/room/[A-Z0-9-]+"),timeout=20000)
    expect(page.get_by_role("button",name=re.compile("START AUCTION",re.I))).to_be_visible(timeout=20000)
    room=page.url.split("/")[-1]
    token=page.evaluate("(room)=>localStorage.getItem('boundary-pid-'+room)",room)
    assert token
    page.screenshot(path=str(out/"waiting-desktop.png"))
    page.get_by_role("button",name=re.compile("START AUCTION",re.I)).click()
    expect(page.get_by_role("button",name=re.compile("Raise Paddle",re.I)).first).to_be_visible(timeout=20000)
    page.screenshot(path=str(out/"arena-desktop.png"))
    # Freeze via the real server to keep the current lot stable during responsive checks.
    headers={"x-participant-id":token}
    api="http://localhost:4000/api/rooms/"+room
    state=context.request.post(api+"/pause",headers=headers,data={})
    assert state.ok, state.text()
    for width in [360,390,768,1024,1280,1440,1920]:
        page.set_viewport_size({"width":width,"height":900})
        page.wait_for_timeout(300)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 2"),f"Horizontal overflow at {width}"
        page.screenshot(path=str(out/f"arena-{width}.png"))
    end=context.request.post(api+"/end",headers=headers,data={})
    assert end.ok,end.text()
    expect(page.get_by_role("heading",name=re.compile("Completed auction"))).to_be_visible(timeout=20000)
    expect(page.get_by_role("button",name="Download Excel")).to_be_visible(timeout=20000)
    with page.expect_download(timeout=20000) as d:
        page.get_by_role("button",name="Download Excel").click()
    d.value.save_as(str(out/"auction.xlsx"))
    with page.expect_download(timeout=20000) as d:
        page.get_by_role("button",name="Download PDF").click()
    d.value.save_as(str(out/"auction.pdf"))
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_role("heading",name="Final standings")).to_be_visible(timeout=20000)
    page.screenshot(path=str(out/"archive-desktop.png"))
    page.set_viewport_size({"width":390,"height":844})
    page.screenshot(path=str(out/"archive-mobile.png"))
    page.goto(root+"/archive")
    expect(page.get_by_role("link",name=re.compile(room))).to_be_visible(timeout=20000)
    assert not errors,errors
    print("Browser room creation, responsive layout, final results, downloads and reload passed.")
    browser.close()
