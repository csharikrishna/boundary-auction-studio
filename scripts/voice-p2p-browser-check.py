"""Live browser WebRTC media smoke, isolated localhost + Redis, no provider credentials."""
from playwright.sync_api import sync_playwright, expect
from pathlib import Path
import re
import time
root="http://localhost:3000"
out=Path("release-browser")
out.mkdir(exist_ok=True)
instrument="""(() => {
 const Original=window.RTCPeerConnection;
 window.__voicePCs=[];
 window.RTCPeerConnection=class extends Original {
   constructor(...args){ super(...args);window.__voicePCs.push(this); }
 };
})()"""
packet_check="""async () => {
 for(const pc of window.__voicePCs){
   if(pc.connectionState!=="connected")continue;
   const stats=await pc.getStats();
   if([...stats.values()].some(s=>s.type==="inbound-rtp"&&s.kind==="audio"&&s.packetsReceived>10&&s.bytesReceived>0))return true;
 }
 return false;
}"""
def wait_predicate(page, expression, timeout=20000):
    # Timer polling via evaluate avoids background-tab requestAnimationFrame
    # throttling and respects the application's production CSP.
    deadline=time.monotonic()+timeout/1000
    while time.monotonic()<deadline:
        if page.evaluate(expression):
            return
        page.wait_for_timeout(200)
    states=page.evaluate("""async () => Promise.all(window.__voicePCs.map(async pc => ({
        connection:pc.connectionState, ice:pc.iceConnectionState, signaling:pc.signalingState,
        directions:pc.getTransceivers().map(t=>({direction:t.direction,current:t.currentDirection})),
        audio: [...(await pc.getStats().catch(()=>new Map())).values()].filter(s=>s.type==="inbound-rtp"||s.type==="outbound-rtp").map(s=>({type:s.type,packets:s.packetsReceived??s.packetsSent}))
    })))""")
    print("Peer connection states:",states,flush=True)
    print("Voice panel:",page.get_by_role("region",name="Auction voice").inner_text(),flush=True)
    raise AssertionError("WebRTC predicate did not pass: "+expression)

with sync_playwright() as p:
    browser=p.chromium.launch(args=["--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream","--autoplay-policy=no-user-gesture-required"])
    def context():
        c=browser.new_context(viewport={"width":1440,"height":900},permissions=["microphone"])
        c.add_init_script(instrument)
        return c
    a=context(); host=a.new_page();host.goto(root)
    host.locator("#manager-name").fill("Direct QA")
    host.get_by_role("button",name=re.compile("CREATE AUCTION ROOM",re.I)).click()
    host.wait_for_url(re.compile("/room/[A-Z0-9-]+"),timeout=20000)
    room=host.url.split("/")[-1]
    token=host.evaluate("(room)=>localStorage.getItem('boundary-pid-'+room)",room)
    assert token
    api="http://localhost:4000/api/rooms/"+room
    state=a.request.get(api,headers={"x-participant-id":token}).json()
    rival=next(t for t in state["teams"] if not t["ownerParticipantId"])
    result=a.request.post(api+"/join",data={"managerName":"Voice peer","teamCode":rival["code"]})
    assert result.ok,result.text()
    b=context();b.add_init_script(f"localStorage.setItem('boundary-pid-{room}',{result.json()['participantCredential']!r})")
    peer=b.new_page();peer.goto(host.url)
    def join(page):
        page.get_by_role("button",name="Voice chat",exact=True).click(timeout=20000)
        panel=page.get_by_role("region",name="Auction voice")
        panel.get_by_role("button",name="Join voice").click()
        expect(panel.get_by_text(re.compile("joined · Direct"))).to_be_visible(timeout=20000)
        return panel
    h=join(host);r=join(peer)
    expect(h.get_by_text("Voice peer",exact=True)).to_be_visible()
    host.get_by_role("button",name="Turn microphone on",exact=True).click()
    wait_predicate(peer,packet_check,timeout=45000)
    peer.get_by_role("button",name="Turn microphone on",exact=True).click()
    wait_predicate(host,packet_check,timeout=45000)
    wait_predicate(peer,packet_check,timeout=45000)
    for page in (host,peer):
        wait_predicate(page,"() => window.__voicePCs.filter(pc=>pc.connectionState==='connected').length===1")
    for page in (host,peer):
        wait_predicate(page,packet_check)
    print("Actual two-way RTP verified in Chromium.")
    host.screenshot(path=str(out/"direct-voice-two-way.png"))
    peer.get_by_role("button",name="Turn voice speaker off",exact=True).click()
    wait_predicate(peer,"""() => [...document.querySelectorAll('audio')].filter(a=>a.srcObject instanceof MediaStream).every(a=>a.muted)""",timeout=10000)
    host.get_by_role("button",name="Turn microphone off",exact=True).click()
    peer.get_by_role("button",name="Turn microphone off",exact=True).click()
    for page in (host,peer):
        wait_predicate(page,"() => window.__voicePCs.every(pc=>pc.connectionState==='closed')")
    print("Direct WebRTC: real browser RTP received in both directions; one active PC per client; mic-off closes media.")
    browser.close()
