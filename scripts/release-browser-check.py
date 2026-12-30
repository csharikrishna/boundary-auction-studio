"""Disposable local UI smoke test; never targets the public deployment."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import re
import os
import uuid
root="http://localhost:3000"
out=Path("release-browser")
with sync_playwright() as p:
    browser=p.chromium.launch()
    context=browser.new_context(viewport={"width":1440,"height":900},accept_downloads=True)
    page=context.new_page()
    # Keep normal Socket.IO forwarding, but allow a deterministic local transport outage.
    outage={"active":False}
    live_routes=[]
    def route_socket(ws):
        if outage["active"]:
            ws.close()
            return
        ws.connect_to_server()
        live_routes.append(ws)
    def route_polling(route):
        if outage["active"]: route.abort()
        else: route.continue_()
    page.route_web_socket("**/socket.io/**",route_socket)
    page.route("**/socket.io/**",route_polling)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    # Real build stamp and manifest, independent of the worker implementation.
    release=context.request.get(root+"/boundary-release.json")
    assert release.ok,release.text()
    assert "no-store" in release.headers.get("cache-control","")
    uuid.UUID(release.json()["version"])
    manifest=context.request.get(root+"/manifest.webmanifest").json()
    assert manifest["display"]=="standalone" and manifest["start_url"]=="/"
    for icon in manifest["icons"]:
        response=context.request.get(root+icon["src"])
        assert response.ok and response.body().startswith(b"\x89PNG\r\n\x1a\n")
    page.goto(root,wait_until="domcontentloaded")
    expect(page.locator("#manager-name")).to_be_visible(timeout=20000)
    expect(page.get_by_role("button",name="Save as app")).to_be_visible(timeout=20000)
    page.locator("#manager-name").fill("Release QA")
    page.get_by_role("button",name=re.compile("CREATE AUCTION ROOM",re.I)).click()
    page.wait_for_url(re.compile("/room/[A-Z0-9-]+"),timeout=20000)
    expect(page.get_by_role("button",name=re.compile("START AUCTION",re.I))).to_be_visible(timeout=20000)
    room=page.url.split("/")[-1]
    token=page.evaluate("(room)=>localStorage.getItem('boundary-pid-'+room)",room)
    assert token
    # New version while inside a room: no automatic refresh or credential loss.
    page.wait_for_function("(id)=>localStorage.getItem('boundary-resume-room-v1')===id",arg=room,timeout=20000)
    returning=context.new_page()
    fake_release=str(uuid.uuid4())
    returning.route("**/boundary-release.json",lambda route: route.fulfill(json={"version":fake_release},headers={"Cache-Control":"no-store"}))
    returning.goto(page.url,wait_until="domcontentloaded")
    expect(returning.get_by_role("button",name=re.compile("START AUCTION",re.I))).to_be_visible(timeout=20000)
    expect(returning.locator(".boundary-update-notice")).to_be_visible(timeout=20000)
    returning.wait_for_timeout(1600)
    assert returning.evaluate("sessionStorage.getItem('boundary-update-attempt-v1')") is None
    assert returning.evaluate("(id)=>localStorage.getItem('boundary-pid-'+id)",room)==token
    returning.close()
    # Closing a tab is not logout. Fresh page restores the same manager via homepage.
    resume=context.new_page()
    resume.goto(root,wait_until="domcontentloaded")
    expect(resume.get_by_role("link",name=re.compile("Resume your auction"))).to_be_visible(timeout=20000)
    resume.get_by_role("link",name=re.compile("Resume your auction")).click()
    resume.wait_for_url(re.compile("/room/"+room+"$"),timeout=20000)
    expect(resume.get_by_role("button",name=re.compile("START AUCTION",re.I))).to_be_visible(timeout=20000)
    resume.close()
    voice_ui=os.getenv("NEXT_PUBLIC_ENABLE_BOUNDARY_VOICE")=="true"
    voice_button=page.get_by_role("button",name=re.compile(r"^Voice chat:"))
    if voice_ui:
        expect(voice_button).to_be_visible()
        voice_button.click()
        panel=page.get_by_role("region",name="Auction voice")
        expect(panel).to_be_visible()
        expect(panel.get_by_text("Your microphone stays off",exact=False)).to_be_visible()
        panel.get_by_role("button",name="Join voice").click()
        expect(panel.get_by_role("alert")).to_be_visible(timeout=20000)
        expect(panel.get_by_role("button",name="Join voice")).to_be_visible()
        page.screenshot(path=str(out/"voice-unavailable-desktop.png"))
        panel.get_by_role("button",name="Close voice panel").click()
    else:
        expect(voice_button).to_have_count(0)
    page.screenshot(path=str(out/"waiting-desktop.png"))
    api="http://localhost:4000/api/rooms/"+room
    headers={"x-participant-id":token}
    initial=context.request.get(api,headers=headers).json()
    host=next(t for t in initial["teams"] if t["ownerParticipantId"]==initial["viewerSeatId"])
    rivals={}
    for team in initial["teams"]:
        if team["code"]==host["code"]: continue
        joined=context.request.post(api+"/join",data={"managerName":"QA "+team["code"],"teamCode":team["code"]})
        assert joined.ok,joined.text()
        rivals[team["code"]]=joined.json()["participantCredential"]
    assert len(rivals)==9
    spectator=browser.new_context(viewport={"width":1440,"height":900})
    watcher=spectator.new_page()
    watcher.goto(page.url,wait_until="domcontentloaded")
    page.get_by_role("button",name=re.compile("START AUCTION",re.I)).click()
    expect(watcher.locator(".spectator-broadcast-bar").get_by_text("Spectating", exact=True)).to_be_visible(timeout=20000)
    expect(page.get_by_role("button",name=re.compile("Raise Paddle",re.I)).first).to_be_visible(timeout=20000)
    page.screenshot(path=str(out/"arena-desktop.png"))
    expect(watcher.locator(".orbital-arena-card")).to_be_visible(timeout=20000)
    for width,height in [(1280,720),(1440,900),(1920,1080)]:
        watcher.set_viewport_size({"width":width,"height":height})
        watcher.wait_for_timeout(200)
        assert watcher.evaluate("document.documentElement.scrollHeight <= innerHeight + 3"),f"Spectator vertical overflow at {width}x{height}"
        assert watcher.locator(".desk-footer-bar").evaluate("(el)=>el.getBoundingClientRect().bottom <= innerHeight+1")
        watcher.screenshot(path=str(out/f"spectator-{width}x{height}.png"))
    watcher.get_by_role("button",name=re.compile("Enable browser audio|Toggle sound|Mute sound")).first.click()
    watcher.get_by_role("button",name=re.compile("^Pool")).first.click()
    expect(watcher.get_by_text("Current auction set",exact=True)).to_be_visible(timeout=20000)
    expect(watcher.get_by_label("Player origin")).to_be_visible()
    expect(watcher.locator(".pool-set-divider").first).to_be_visible(timeout=20000)
    watcher.get_by_label("Player origin").select_option("overseas")
    expect(watcher.locator(".pool-player-row").first).to_be_visible(timeout=20000)
    watcher.get_by_role("button",name="View current set").click()
    watcher.screenshot(path=str(out/"pool-sets-desktop.png"))
    watcher.set_viewport_size({"width":390,"height":844})
    if voice_ui:
        watcher.get_by_role("button",name=re.compile(r"^Voice chat:")).click()
        voice_panel=watcher.get_by_role("region",name="Auction voice")
        expect(voice_panel).to_be_visible()
        assert voice_panel.evaluate("(el)=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1}")
        watcher.screenshot(path=str(out/"voice-mobile-panel.png"))
        voice_panel.get_by_role("button",name="Close voice panel").click()

    watcher.get_by_role("button",name=re.compile("^Pool")).first.click(timeout=20000)
    expect(watcher.get_by_label("Player origin")).to_be_visible(timeout=20000)
    watcher.screenshot(path=str(out/"pool-sets-mobile.png"))
    watcher.close()
    spectator.close()
    page.get_by_role("button",name="Analytics",exact=True).click()
    expect(page.get_by_role("heading",name="Auction analytics",exact=True)).to_be_visible()
    page.screenshot(path=str(out/"analytics-empty.png"))
    page.get_by_role("button",name="Live Auction",exact=True).click()
    # AUD-08: lose live transport and REST reads together, miss an authoritative
    # event, then recover the real room without a page reload or duplicate mutation.
    def route_room_read(route):
        if outage["active"] and route.request.method=="GET": route.abort()
        else: route.continue_()
    page.route(api,route_room_read)
    expect(page.locator(".live-dot.on").first).to_be_attached(timeout=20000)
    outage["active"]=True
    for connection in live_routes[:]:
        try: connection.close()
        except Exception: pass
    expect(page.locator(".live-dot.on")).to_have_count(0,timeout=20000)
    missed=context.request.post(api+"/chat",headers=headers,data={"message":"Recovery QA missed event"})
    assert missed.ok,missed.text()
    outage["active"]=False
    expect(page.locator(".live-dot.on").first).to_be_attached(timeout=30000)
    # The dock deliberately freezes historical scroll. Select Chat explicitly
    # to inspect the recovered event without forcing a scroll reset in the UI.
    page.locator(".feed-filter-bar").get_by_role("button",name="Chat",exact=True).click()
    expect(page.locator(".feed-scroll").get_by_text("Recovery QA missed event",exact=True)).to_be_visible(timeout=20000)
    page.locator(".feed-filter-bar").get_by_role("button",name="All",exact=True).click()
    authoritative=context.request.get(api,headers=headers).json()
    assert sum(msg["message"]=="Recovery QA missed event" for msg in authoritative["chat"])==1
    page.unroute(api,route_room_read)
    page.screenshot(path=str(out/"recovered-after-outage.png"))
    # Fill the docked chat, scroll away, and ensure subsequent activity never yanks it back.
    for i in range(24):
        msg=context.request.post(api+"/chat",headers=headers,data={"message":f"Playtest message {i:02d}"})
        assert msg.ok,msg.text()
    feed=page.locator(".feed-scroll")
    expect(feed.get_by_text("Playtest message 23",exact=True)).to_be_visible(timeout=20000)
    feed.evaluate("(el)=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'))}")
    expect(page.get_by_role("button",name=re.compile("Jump to live"))).to_be_visible()
    prior=feed.evaluate("(el)=>el.scrollTop")
    msg=context.request.post(api+"/chat",headers=headers,data={"message":"Unread check"})
    assert msg.ok,msg.text()
    expect(page.get_by_role("button",name=re.compile(r"Jump to live \([1-9]"))).to_be_visible(timeout=10000)
    assert abs(feed.evaluate("(el)=>el.scrollTop")-prior)<4
    page.get_by_role("button",name=re.compile("Jump to live")).click()
    expect(feed.get_by_text("Unread check",exact=True)).to_be_visible()
    assert feed.evaluate("(el)=>el.scrollHeight-el.scrollTop-el.clientHeight<50")
    # Acquire one player at the live price, then use two real browser identities for a bilateral trade.
    now=context.request.get(api,headers=headers).json()
    if now["status"]=="ready":
        now=context.request.post(api+"/next",headers=headers,data={}).json()
    timer=context.request.patch(api+"/settings",headers=headers,data={"bidTimerSeconds":5})
    assert timer.ok,timer.text()
    now=context.request.get(api,headers=headers).json()
    lot=now["currentAuction"]
    bid=context.request.post(api+"/bid",headers=headers,data={"teamCode":host["code"],"playerId":lot["player"]["id"],"amountLakh":lot["nextBidLakh"]})
    assert bid.ok,bid.text()
    player_id=lot["player"]["id"]
    page.wait_for_timeout(6200)
    sold=context.request.get(api,headers=headers).json()
    seller=next(t for t in sold["teams"] if t["code"]==host["code"])
    player=next(p for p in seller["squad"] if p["playerId"]==player_id)
    buyer_code,buyer_token=next(iter(rivals.items()))
    page.get_by_role("button",name=re.compile("^Trades")).first.click()
    page.locator("#trade-player-select").select_option(player_id)
    page.locator("#trade-ask-crore").fill("4.75")
    page.get_by_role("button",name="Review listing").click()
    expect(page.get_by_role("dialog")).to_be_visible()
    page.screenshot(path=str(out/"cash-listing-review.png"))
    page.get_by_role("button",name=re.compile("Publish listing")).click()
    expect(page.get_by_role("dialog")).not_to_be_visible(timeout=20000)
    buyer_context=browser.new_context(viewport={"width":1440,"height":900})
    buyer_context.add_init_script(f"localStorage.setItem('boundary-pid-{room}',{buyer_token!r})")
    buyer=buyer_context.new_page()
    buyer.goto(page.url,wait_until="domcontentloaded")
    buyer.get_by_role("button",name=re.compile("^Trades")).first.click(timeout=20000)
    buyer.get_by_role("button",name=re.compile("Buy at asking price")).click(timeout=20000)
    expect(buyer.get_by_role("dialog")).to_be_visible(timeout=20000)
    buyer.get_by_role("dialog").get_by_role("button",name=re.compile("Confirm & send")).click()
    expect(buyer.get_by_role("dialog")).not_to_be_visible(timeout=20000)
    page.get_by_role("button",name=re.compile("^Trades")).first.click()
    expect(page.get_by_role("button",name=re.compile("Accept & confirm"))).to_be_visible(timeout=20000)
    expect(buyer.get_by_role("button",name=re.compile("Accept & confirm"))).to_be_visible(timeout=20000)
    page.screenshot(path=str(out/"trade-confirmation-seller.png"))
    buyer.screenshot(path=str(out/"trade-confirmation-buyer.png"))
    buyer.get_by_role("button",name=re.compile("Accept & confirm")).click()
    buyer.get_by_role("dialog").get_by_role("button",name=re.compile("Confirm Final Trade")).click()
    expect(buyer.get_by_role("button",name="Your confirmation recorded")).to_be_visible(timeout=20000)
    pending=context.request.get(api,headers=headers).json()
    assert any(p["playerId"]==player_id for p in next(t for t in pending["teams"] if t["code"]==host["code"])["squad"])
    assert not any(p["playerId"]==player_id for p in next(t for t in pending["teams"] if t["code"]==buyer_code)["squad"])
    page.get_by_role("button",name=re.compile("Accept & confirm")).click()
    page.get_by_role("dialog").get_by_role("button",name=re.compile("Confirm Final Trade")).click()
    expect(page.get_by_text(re.compile("Completed ·"))).to_be_visible(timeout=20000)
    settled=context.request.get(api,headers=headers).json()
    purchase=next(p for p in next(t for t in settled["teams"] if t["code"]==buyer_code)["squad"] if p["playerId"]==player_id)
    assert purchase["priceLakh"]==475 and purchase["auctionPriceLakh"]==player["priceLakh"]
    page.get_by_role("button",name="Analytics",exact=True).click()
    expect(page.get_by_role("heading",name="Auction analytics",exact=True)).to_be_visible()
    expect(page.locator(".analytics-kpis").get_by_text(player["playerName"],exact=True)).to_be_visible()
    page.screenshot(path=str(out/"analytics-after-trade.png"))
    # Obtain another player for the host, then exercise all three swap cash directions.
    page.get_by_role("button",name="Live Auction",exact=True).click()
    state=context.request.get(api,headers=headers).json()
    if state["status"]=="ready":
        assert context.request.post(api+"/next",headers=headers,data={}).ok
    state=context.request.get(api,headers=headers).json()
    lot=state["currentAuction"]
    assert context.request.post(api+"/bid",headers=headers,data={"teamCode":host["code"],"playerId":lot["player"]["id"],"amountLakh":lot["nextBidLakh"]}).ok
    page.wait_for_timeout(6200)
    page.get_by_role("button",name=re.compile("^Trades")).first.click()
    page.get_by_role("tab",name=re.compile("Swap players")).click()
    buyer.get_by_role("tab",name=re.compile("Swap players")).click()
    for direction,delta,width in [("none",0,1440),("we_add",200,390),("they_add",-200,768)]:
        buyer.set_viewport_size({"width":width,"height":800})
        buyer.get_by_role("button",name=re.compile("^Trades")).first.click(timeout=20000)
        buyer.get_by_role("tab",name=re.compile("Swap players")).click(timeout=20000)
        before=context.request.get(api,headers=headers).json()
        a=next(t for t in before["teams"] if t["code"]==host["code"])
        b=next(t for t in before["teams"] if t["code"]==buyer_code)
        page.locator("#swap-from-player").select_option(a["squad"][0]["playerId"])
        page.locator("#swap-target-team").select_option(buyer_code)
        page.locator("#swap-to-player").select_option(b["squad"][0]["playerId"])
        page.locator("#swap-cash-dir").select_option(direction)
        if delta:
            page.get_by_label("Extra money in Cr").fill("2.00")
        page.get_by_role("button",name="Review swap offer").click()
        expect(page.get_by_role("dialog")).to_be_visible()
        page.screenshot(path=str(out/f"swap-review-{direction}.png"))
        page.get_by_role("button",name="Confirm and send proposal").click()
        expect(buyer.get_by_role("button",name="Accept").first).to_be_visible(timeout=20000)
        buyer.get_by_role("button",name="Accept").first.click()
        expect(buyer.get_by_role("dialog")).to_be_visible()
        assert buyer.locator("dialog").evaluate("(el)=>el.getBoundingClientRect().width<=innerWidth && el.scrollWidth<=el.clientWidth+2")
        buyer.screenshot(path=str(out/f"swap-{direction}-{width}.png"))
        buyer.get_by_role("dialog").get_by_role("button",name=re.compile("Accept swap|Accept & pay")).click()
        expect(buyer.get_by_role("dialog")).not_to_be_visible(timeout=20000)
        after=context.request.get(api,headers=headers).json()
        aa=next(t for t in after["teams"] if t["code"]==host["code"])
        bb=next(t for t in after["teams"] if t["code"]==buyer_code)
        assert aa["purseLakh"]==a["purseLakh"]-delta and bb["purseLakh"]==b["purseLakh"]+delta
        assert any(p["playerId"]==b["squad"][0]["playerId"] for p in aa["squad"])
        assert any(p["playerId"]==a["squad"][0]["playerId"] for p in bb["squad"])
    buyer.set_viewport_size({"width":1440,"height":900})
    for width in [360,390,768,1024,1440,1920]:
        buyer.set_viewport_size({"width":width,"height":900})
        buyer.get_by_role("button",name=re.compile("^Trades")).first.click(timeout=20000)
        buyer.get_by_role("tab",name=re.compile("Swap players")).click(timeout=20000)
        for theme in ["light","dark"]:
            buyer.evaluate("(theme)=>localStorage.setItem('boundary-theme',theme)",theme)
            buyer.reload(wait_until="domcontentloaded")
            buyer.get_by_role("button",name=re.compile("^Trades")).first.click(timeout=20000)
            buyer.get_by_role("tab",name=re.compile("Swap players")).click(timeout=20000)
            assert buyer.evaluate("document.documentElement.scrollWidth <= innerWidth+2")
            buyer.screenshot(path=str(out/f"trade-centre-{width}-{theme}.png"))
    page.get_by_role("button",name="Live Auction",exact=True).click()
    current=context.request.get(api,headers=headers).json()
    if current["status"]=="ready":
        assert context.request.post(api+"/next",headers=headers,data={}).ok

    # Freeze via the real server to keep the current lot stable during responsive checks.
    headers={"x-participant-id":token}
    api="http://localhost:4000/api/rooms/"+room
    state=context.request.post(api+"/pause",headers=headers,data={})
    assert state.ok, state.text()
    # A real manager leaves a half-built franchise after trading. A new
    # browser claims the now-vacant franchise without losing its assets.
    before_handoff=state.json()
    inherited=next(t for t in before_handoff["teams"] if t["code"]==buyer_code)
    assert inherited["squad"],"Takeover fixture must contain a purchased/traded player"
    buyer.get_by_role("button",name="Open controls").click(timeout=20000)
    buyer.once("dialog",lambda dialog:dialog.accept())
    buyer.get_by_role("button",name="Permanently release franchise").click(timeout=20000)
    buyer.wait_for_function("(id)=>!localStorage.getItem('boundary-pid-'+id)",arg=room,timeout=20000)
    released=context.request.get(api,headers=headers).json()
    free=next(t for t in released["teams"] if t["code"]==buyer_code)
    assert not free.get("ownerParticipantId") and free["hasManagedBefore"]
    assert free["purseLakh"]==inherited["purseLakh"] and free["squad"]==inherited["squad"]
    assert context.request.post(api+"/chat",headers={"x-participant-id":buyer_token},data={"message":"Revoked owner"}).status==401
    buyer_context.close()
    replacement_context=browser.new_context(viewport={"width":1440,"height":900})
    replacement=replacement_context.new_page()
    replacement.goto(page.url,wait_until="domcontentloaded")
    replacement.get_by_role("button",name=re.compile("Play & Pick a Team")).click(timeout=20000)
    replacement.locator("#join-manager-name").fill("Replacement Manager")
    expect(replacement.get_by_text("You inherit this franchise",exact=False)).to_be_visible(timeout=20000)
    replacement.get_by_role("button",name="ENTER AS "+buyer_code).click(timeout=20000)
    replacement.wait_for_function("(id)=>!!localStorage.getItem('boundary-pid-'+id)",arg=room,timeout=20000)
    new_token=replacement.evaluate("(id)=>localStorage.getItem('boundary-pid-'+id)",room)
    after_handoff=replacement_context.request.get(api,headers={"x-participant-id":new_token}).json()
    taken=next(t for t in after_handoff["teams"] if t["code"]==buyer_code)
    assert taken["ownerParticipantId"]==after_handoff["viewerSeatId"] and taken["ownerName"]=="Replacement Manager"
    assert taken["purseLakh"]==inherited["purseLakh"] and taken["squad"]==inherited["squad"]
    assert after_handoff["hostParticipantId"]==before_handoff["hostParticipantId"]
    assert context.request.post(api+"/join",headers={"x-participant-id":buyer_token},data={"managerName":"Previous Manager","teamCode":buyer_code}).status==409
    replacement.screenshot(path=str(out/"franchise-takeover.png"))
    replacement_context.close()
    for width in [360,390,768,1024,1280,1440,1920]:
        page.set_viewport_size({"width":width,"height":900})
        page.wait_for_timeout(300)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 2"),f"Horizontal overflow at {width}"
        page.screenshot(path=str(out/f"arena-{width}.png"))
    end=context.request.post(api+"/end",headers=headers,data={})
    assert end.ok,end.text()
    final_result=end.json()["result"]
    assert final_result["policy"]=="championship-v1"
    assert final_result["outcome"] in ["early_finish","no_contest"]
    outcome_title={"early_finish":"Early finish · provisional results","no_contest":"No contest"}[final_result["outcome"]]
    expect(page.get_by_role("heading",name=re.compile("Completed auction"))).to_be_visible(timeout=20000)
    expect(page.get_by_role("heading",name=outcome_title,exact=True)).to_be_visible(timeout=20000)
    expect(page.get_by_role("heading",name="Market highlights")).to_be_visible(timeout=20000)
    page.locator(".results-download-menu > summary").click()
    with page.expect_download(timeout=20000) as d:
        page.get_by_role("button",name="Download Result PNG").click()
    d.value.save_as(str(out/"auction-results.png"))
    assert (out/"auction-results.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
    expect(page.get_by_role("button",name="Download Excel")).to_be_visible(timeout=20000)
    with page.expect_download(timeout=20000) as d:
        page.get_by_role("button",name="Download Excel").click()
    d.value.save_as(str(out/"auction.xlsx"))
    with page.expect_download(timeout=20000) as d:
        page.get_by_role("button",name="Download PDF").click()
    d.value.save_as(str(out/"auction.pdf"))
    with page.expect_download(timeout=90000) as d:
        page.get_by_role("button",name="Download Complete Results (.zip)").click()
    d.value.save_as(str(out/"auction-complete.zip"))
    import zipfile,json
    with zipfile.ZipFile(out/"auction-complete.zip") as z:
        names=z.namelist()
        assert {"auction.pdf","auction.xlsx","results.png","results.json"}.issubset(names)
        assert z.testzip() is None
        assert json.loads(z.read("results.json"))["result"]==final_result
        assert len([n for n in names if n.endswith("-squad.png")])==len(end.json()["teams"])
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_role("heading",name="Final standings")).to_be_visible(timeout=20000)
    page.screenshot(path=str(out/"archive-desktop.png"))
    page.set_viewport_size({"width":390,"height":844})
    expect(page.get_by_role("heading",name=outcome_title,exact=True)).to_be_visible(timeout=20000)
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+2")
    page.screenshot(path=str(out/"archive-mobile.png"))
    page.goto(root+"/archive")
    expect(page.get_by_role("link",name=re.compile(room))).to_be_visible(timeout=20000)
    # Pristine homepage can auto-update once; deliberately keep serving the
    # simulated version to prove there is no reload loop if rollout is skewed.
    update_context=browser.new_context()
    update_page=update_context.new_page()
    fake_home=str(uuid.uuid4())
    update_page.route("**/boundary-release.json",lambda route: route.fulfill(json={"version":fake_home},headers={"Cache-Control":"no-store"}))
    update_page.goto(root,wait_until="domcontentloaded")
    update_page.wait_for_function("(v)=>sessionStorage.getItem('boundary-update-attempt-v1')===v",arg=fake_home,timeout=20000)
    expect(update_page.locator("#manager-name")).to_be_visible(timeout=20000)
    expect(update_page.locator(".boundary-update-notice")).to_be_visible(timeout=20000)
    navigations=[]
    update_page.on("framenavigated",lambda frame: navigations.append(frame.url) if frame==update_page.main_frame else None)
    update_page.wait_for_timeout(1800)
    assert len(navigations)<=1,"Repeated automatic update reload"
    update_context.close()
    assert not errors,errors
    print("Browser room creation, recovery, PWA update policy, responsive layout, final results, downloads and reload passed.")
    browser.close()
