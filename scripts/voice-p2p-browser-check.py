"""Live browser WebRTC P2P media QA across 6 scenarios, isolated localhost + Redis."""
from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = os.environ.get("VOICE_WEB_URL", "http://localhost:3000").rstrip("/")
API_BASE = os.environ.get("VOICE_API_URL", "http://localhost:4000").rstrip("/")
OUT = Path(os.environ.get("VOICE_QA_OUT", "release-browser"))
OUT.mkdir(parents=True, exist_ok=True)

INSTRUMENT_JS = """(() => {
  const OriginalPC = window.RTCPeerConnection;
  let nextPcId = 1;
  window.__voicePCs = [];
  window.__voiceTracks = [];
  window.__voiceAudioContexts = [];

  window.RTCPeerConnection = class extends OriginalPC {
    constructor(...args) {
      super(...args);
      const pc = this;
      pc.__pcId = nextPcId++;
      pc.__createdAt = performance.now();
      pc.__iceGatheringCompleteMs = null;
      pc.__connectedMs = null;
      pc.__firstInboundRtpMs = null;
      pc.__offerCount = 0;
      pc.__answerCount = 0;
      pc.__retryCount = 0;
      if (typeof pc.restartIce === "function") {
        const origRestart = pc.restartIce.bind(pc);
        pc.restartIce = (...rArgs) => {
          pc.__retryCount += 1;
          return origRestart(...rArgs);
        };
      }
      pc.addEventListener("icegatheringstatechange", () => {
        if (pc.iceGatheringState === "complete" && pc.__iceGatheringCompleteMs === null) {
          pc.__iceGatheringCompleteMs = Math.round(performance.now() - pc.__createdAt);
        }
      });
      pc.addEventListener("connectionstatechange", () => {
        if (pc.connectionState === "connected" && pc.__connectedMs === null) {
          pc.__connectedMs = Math.round(performance.now() - pc.__createdAt);
        }
      });
      const origOffer = pc.createOffer.bind(pc);
      pc.createOffer = async (...oArgs) => {
        pc.__offerCount += 1;
        return origOffer(...oArgs);
      };
      const origAnswer = pc.createAnswer.bind(pc);
      pc.createAnswer = async (...aArgs) => {
        pc.__answerCount += 1;
        return origAnswer(...aArgs);
      };
      window.__voicePCs.push(pc);
    }
  };

  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    const origGUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (...args) => {
      const stream = await origGUM(...args);
      for (const track of stream.getTracks()) {
        window.__voiceTracks.push(track);
      }
      return stream;
    };
  }

  const wrapAudioCtx = (Orig) => {
    if (!Orig) return Orig;
    return class extends Orig {
      constructor(...args) {
        super(...args);
        window.__voiceAudioContexts.push(this);
      }
    };
  };
  if (window.AudioContext) window.AudioContext = wrapAudioCtx(window.AudioContext);
  if (window.webkitAudioContext) window.webkitAudioContext = wrapAudioCtx(window.webkitAudioContext);

  window.__voiceMetrics = async () => {
    const pcs = await Promise.all(window.__voicePCs.map(async (pc) => {
      let inboundPackets = 0;
      let inboundBytes = 0;
      let outboundPackets = 0;
      let outboundBytes = 0;
      try {
        const stats = await pc.getStats();
        for (const s of stats.values()) {
          if (s.type === "inbound-rtp" && s.kind === "audio") {
            inboundPackets += Number(s.packetsReceived || 0);
            inboundBytes += Number(s.bytesReceived || 0);
            if (inboundPackets > 0 && pc.__firstInboundRtpMs === null) {
              pc.__firstInboundRtpMs = Math.round(performance.now() - pc.__createdAt);
            }
          }
          if (s.type === "outbound-rtp" && s.kind === "audio") {
            outboundPackets += Number(s.packetsSent || 0);
            outboundBytes += Number(s.bytesSent || 0);
          }
        }
      } catch { /* closed PC */ }
      return {
        id: pc.__pcId,
        connectionState: pc.connectionState,
        iceConnectionState: pc.iceConnectionState,
        iceGatheringState: pc.iceGatheringState,
        signalingState: pc.signalingState,
        offerCount: pc.__offerCount,
        answerCount: pc.__answerCount,
        retryCount: pc.__retryCount,
        iceGatheringCompleteMs: pc.__iceGatheringCompleteMs,
        connectedMs: pc.__connectedMs,
        firstInboundRtpMs: pc.__firstInboundRtpMs,
        inboundPackets,
        inboundBytes,
        outboundPackets,
        outboundBytes,
      };
    }));
    const remoteAudios = [...document.querySelectorAll("audio")].filter((a) => a.srcObject instanceof MediaStream);
    return {
      totalPcs: pcs.length,
      connectedPcs: pcs.filter((p) => p.connectionState === "connected").length,
      closedPcs: pcs.filter((p) => p.connectionState === "closed").length,
      activeLocalTracks: window.__voiceTracks.filter((t) => t.readyState === "live").length,
      totalLocalTracksCreated: window.__voiceTracks.length,
      remoteAudioElements: remoteAudios.length,
      unmutedAudioElements: remoteAudios.filter((a) => !a.muted).length,
      playingAudioElements: remoteAudios.filter((a) => !a.paused && !a.muted).length,
      playsInlineAll: remoteAudios.every((a) => Boolean(a.playsInline)),
      audioContextsTotal: window.__voiceAudioContexts.length,
      audioContextsOpen: window.__voiceAudioContexts.filter((c) => c.state !== "closed").length,
      pcs,
    };
  };
})()"""

MOBILE_AUTOPLAY_BLOCK_JS = """(() => {
  window.__autoplayUnlocked = false;
  window.__autoplayBlockedCount = 0;
  window.__autoplayArmUnlock = false;
  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function(...args) {
    if (!window.__autoplayUnlocked && this.srcObject instanceof MediaStream) {
      window.__autoplayBlockedCount += 1;
      return Promise.reject(new DOMException("Autoplay prevented by policy", "NotAllowedError"));
    }
    return origPlay.apply(this, args);
  };
  document.addEventListener("click", (e) => {
    if (e.isTrusted && window.__autoplayArmUnlock) {
      window.__autoplayUnlocked = true;
    }
  }, true);
})()"""

PACKET_CHECK = """async () => {
  for (const pc of window.__voicePCs) {
    if (pc.connectionState !== "connected") continue;
    const stats = await pc.getStats();
    if ([...stats.values()].some(s => s.type === "inbound-rtp" && s.kind === "audio" && s.packetsReceived > 10 && s.bytesReceived > 0)) {
      return true;
    }
  }
  return false;
}"""


def wait_predicate(page, expression: str, timeout: int = 25000, label: str = ""):
    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        if page.evaluate(expression):
            return
        page.wait_for_timeout(200)
    metrics = page.evaluate("() => window.__voiceMetrics()")
    print(f"Metrics on failure ({label or expression}):", json.dumps(metrics, indent=2), flush=True)
    panel = page.get_by_role("region", name="Auction voice")
    if panel.count():
        print("Voice panel:", panel.inner_text(), flush=True)
    raise AssertionError(f"WebRTC predicate failed ({label}): {expression}")


def get_inbound_packets(page) -> int:
    return page.evaluate("""async () => {
      let total = 0;
      for (const pc of window.__voicePCs) {
        if (pc.connectionState !== "connected") continue;
        const stats = await pc.getStats();
        for (const s of stats.values()) {
          if (s.type === "inbound-rtp" && s.kind === "audio") total += Number(s.packetsReceived || 0);
        }
      }
      return total;
    }""")


def wait_packets_increase(page, baseline: int, delta: int = 5, timeout: int = 15000, label: str = ""):
    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        current = get_inbound_packets(page)
        if current >= baseline + delta:
            return current
        page.wait_for_timeout(200)
    raise AssertionError(f"Inbound RTP did not increase ({label}): baseline={baseline}, current={get_inbound_packets(page)}")


def open_voice_panel(page):
    trigger = page.get_by_role("button", name=re.compile(r"^Voice chat:"))
    expect(trigger).to_be_visible(timeout=20000)
    if trigger.get_attribute("aria-expanded") != "true":
        trigger.click(timeout=20000)
    panel = page.get_by_role("region", name="Auction voice")
    expect(panel.get_by_role("button", name="Join voice")).to_be_visible(timeout=20000)
    return panel


def open_voice_and_join(page, expect_blocked=False, expect_denied=False):
    panel = open_voice_panel(page)
    panel.get_by_role("button", name="Join voice").click()
    expect(panel.get_by_role("button", name=re.compile(r"^Leave", re.I))).to_be_visible(timeout=20000)
    if expect_blocked:
        expect(panel.get_by_role("button", name="Tap to hear room audio")).to_be_visible(timeout=20000)
    elif expect_denied:
        # Browser Permissions may report denied before getUserMedia is attempted.
        expect(panel.locator(".boundary-voice-head-status")).to_contain_text(re.compile(r"Direct|Microphone permission denied", re.I), timeout=20000)
    else:
        expect(panel.locator(".boundary-voice-head-status")).to_contain_text(re.compile(r"Direct", re.I), timeout=20000)
    return panel


def set_mic(page, on: bool):
    target_name = "Turn microphone on" if on else "Turn microphone off"
    btn = page.get_by_role("button", name=target_name, exact=True)
    expect(btn).to_be_enabled(timeout=15000)
    btn.click()
    after_name = "Turn microphone off" if on else "Turn microphone on"
    expect(page.get_by_role("button", name=after_name, exact=True)).to_be_visible(timeout=15000)


def set_speaker(page, on: bool):
    target_name = "Turn voice speaker on" if on else "Turn voice speaker off"
    btn = page.get_by_role("button", name=target_name, exact=True)
    expect(btn).to_be_enabled(timeout=15000)
    btn.click()
    after_name = "Turn voice speaker off" if on else "Turn voice speaker on"
    expect(page.get_by_role("button", name=after_name, exact=True)).to_be_visible(timeout=15000)


def create_room_and_peers(browser):
    def make_ctx(viewport=None, is_mobile=False, has_touch=False, permissions=None, extra_js=None):
        kwargs = {
            "viewport": viewport or {"width": 1440, "height": 900},
            "is_mobile": is_mobile,
            "has_touch": has_touch,
        }
        if permissions is not None:
            kwargs["permissions"] = permissions
        ctx = browser.new_context(**kwargs)
        ctx.add_init_script(INSTRUMENT_JS)
        if extra_js:
            ctx.add_init_script(extra_js)
        return ctx

    ctx_a = make_ctx(permissions=["microphone"])
    host = ctx_a.new_page()
    host.goto(ROOT)
    host.locator("#manager-name").fill("Direct QA")
    host.get_by_role("button", name=re.compile("CREATE AUCTION ROOM", re.I)).click()
    host.wait_for_url(re.compile("/room/[A-Z0-9-]+"), timeout=20000)
    room = host.url.split("/")[-1]
    token = host.evaluate("(room) => localStorage.getItem('boundary-pid-' + room)", room)
    assert token, "Host participant token missing"

    api = f"{API_BASE}/api/rooms/{room}"
    state = ctx_a.request.get(api, headers={"x-participant-id": token}).json()
    rival = next(t for t in state["teams"] if not t["ownerParticipantId"])
    res_b = ctx_a.request.post(api + "/join", data={"managerName": "Voice peer", "teamCode": rival["code"]})
    assert res_b.ok, res_b.text()

    ctx_b = make_ctx(permissions=["microphone"])
    ctx_b.add_init_script(f"localStorage.setItem('boundary-pid-{room}', {res_b.json()['participantCredential']!r})")
    peer = ctx_b.new_page()
    peer.goto(host.url)

    return room, api, state, ctx_a, host, ctx_b, peer, make_ctx


def run_all():
    report: dict[str, object] = {"scenarios": {}, "metrics": {}}
    with sync_playwright() as p:
        browser = p.chromium.launch(
            args=[
                "--use-fake-device-for-media-stream",
                "--use-fake-ui-for-media-stream",
                "--autoplay-policy=no-user-gesture-required",
            ]
        )
        room, api, state, ctx_a, host, ctx_b, peer, make_ctx = create_room_and_peers(browser)
        # Opening the panel is a trusted gesture that can initialize the separate
        # auction-sound context. Measure after that gesture, before joining voice.
        open_voice_panel(host)
        open_voice_panel(peer)
        baseline_audio_ctx_a = host.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen")
        baseline_audio_ctx_b = peer.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen")

        panel_a = open_voice_and_join(host)
        panel_b = open_voice_and_join(peer)
        assert host.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen") > baseline_audio_ctx_a, "Voice AudioContext not observed"
        assert peer.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen") > baseline_audio_ctx_b, "Voice AudioContext not observed"
        expect(panel_a.get_by_text("Voice peer", exact=True)).to_be_visible(timeout=15000)

        # Scenario 1: Listening with mic OFF (Peer A mic OFF + speaker ON receives inbound RTP & plays audio from Peer B)
        set_mic(peer, True)
        wait_predicate(host, PACKET_CHECK, timeout=45000, label="S1 host inbound RTP with mic OFF")
        wait_predicate(
            host,
            "() => { const a=[...document.querySelectorAll('audio')].filter(x=>x.srcObject instanceof MediaStream); return a.length===1 && !a[0].muted && !a[0].paused; }",
            timeout=15000,
            label="S1 host remote audio playing",
        )
        m_a1 = host.evaluate("() => window.__voiceMetrics()")
        assert m_a1["connectedPcs"] == 1 and m_a1["activeLocalTracks"] == 0, m_a1
        report["scenarios"]["1_listen_mic_off"] = "PASS"
        print("Scenario 1 PASS: Peer A listens with mic OFF and receives RTP + plays audio.")

        # Scenario 2: Mute during active call (PC count remains 1, no teardown/renegotiation, Peer A still receives inbound RTP)
        set_mic(host, True)
        wait_predicate(peer, PACKET_CHECK, timeout=45000, label="S2 peer inbound RTP")
        m_a_before = host.evaluate("() => window.__voiceMetrics()")
        m_b_before = peer.evaluate("() => window.__voiceMetrics()")
        pc_id_a = m_a_before["pcs"][0]["id"]
        pc_id_b = m_b_before["pcs"][0]["id"]
        offers_before = m_a_before["pcs"][0]["offerCount"] + m_a_before["pcs"][0]["answerCount"]
        pkts_a_before = get_inbound_packets(host)

        set_mic(host, False)
        wait_predicate(host, "() => window.__voiceTracks.filter(t => t.readyState === 'live').length === 0", timeout=10000, label="S2 host local track released")
        wait_packets_increase(host, pkts_a_before, delta=5, timeout=15000, label="S2 host continues receiving RTP after mute")
        m_a_after = host.evaluate("() => window.__voiceMetrics()")
        m_b_after = peer.evaluate("() => window.__voiceMetrics()")
        assert m_a_after["connectedPcs"] == 1 and m_a_after["totalPcs"] == 1, m_a_after
        assert m_b_after["connectedPcs"] == 1 and m_b_after["totalPcs"] == 1, m_b_after
        assert m_a_after["pcs"][0]["id"] == pc_id_a and m_b_after["pcs"][0]["id"] == pc_id_b, "PC recreated on mute"
        offers_after = m_a_after["pcs"][0]["offerCount"] + m_a_after["pcs"][0]["answerCount"]
        assert offers_after == offers_before, f"Unexpected renegotiation on mute: {offers_before} -> {offers_after}"
        report["scenarios"]["2_mute_during_active_call"] = "PASS"
        print("Scenario 2 PASS: Mute releases local track, preserves PC & inbound RTP, zero renegotiation.")

        # Scenario 3: Independent speaker control (Peer A speaker OFF while mic ON -> Peer B receives; speaker ON resumes without recreating PC)
        set_mic(host, True)
        pkts_b_before = get_inbound_packets(peer)
        set_speaker(host, False)
        wait_predicate(
            host,
            "() => [...document.querySelectorAll('audio')].filter(a=>a.srcObject instanceof MediaStream).every(a=>a.muted)",
            timeout=10000,
            label="S3 host audio muted when speaker OFF",
        )
        wait_packets_increase(peer, pkts_b_before, delta=5, timeout=15000, label="S3 peer still receives while host speaker OFF")
        set_speaker(host, True)
        wait_predicate(
            host,
            "() => [...document.querySelectorAll('audio')].filter(a=>a.srcObject instanceof MediaStream).every(a=>!a.muted && !a.paused)",
            timeout=10000,
            label="S3 host audio resumed when speaker ON",
        )
        m_a3 = host.evaluate("() => window.__voiceMetrics()")
        assert m_a3["connectedPcs"] == 1 and m_a3["pcs"][0]["id"] == pc_id_a, "PC recreated on speaker toggle"
        report["scenarios"]["3_independent_speaker_control"] = "PASS"
        print("Scenario 3 PASS: Speaker OFF/ON independent of mic ON, no PC recreation.")

        # Scenario 4: Rapid mic toggling (>=10 cycles: no duplicate PCs, no leaked tracks, no duplicate audio elements, inbound audio uninterrupted)
        pkts_a_s4 = get_inbound_packets(host)
        for _ in range(10):
            set_mic(host, False)
            set_mic(host, True)
        set_mic(host, False)
        wait_packets_increase(host, pkts_a_s4, delta=5, timeout=15000, label="S4 inbound RTP uninterrupted after 10 cycles")
        m_a4 = host.evaluate("() => window.__voiceMetrics()")
        assert m_a4["connectedPcs"] == 1 and m_a4["totalPcs"] == 1, m_a4
        assert m_a4["activeLocalTracks"] == 0, f"Leaked local tracks: {m_a4}"
        assert m_a4["remoteAudioElements"] == 1, f"Duplicate audio elements: {m_a4}"
        report["scenarios"]["4_rapid_mic_toggling"] = "PASS"
        print("Scenario 4 PASS: 10 rapid mic mute/unmute cycles clean (1 PC, 0 leaked tracks, 1 audio element).")
        host.screenshot(path=str(OUT / "direct-voice-two-way.png"))

        # Scenario 5: Channel transitions (Floor -> Team -> Floor -> Private Call -> Floor + termination, verifying isolation)
        panel_a.get_by_role("button", name="Team", exact=True).click()
        expect(panel_a.get_by_text("Team channel")).to_be_visible(timeout=15000)
        wait_predicate(host, "() => window.__voicePCs.every(pc => pc.connectionState === 'closed')", timeout=15000, label="S5 team channel isolation closes floor PC")
        expect(panel_a.get_by_text("Voice peer", exact=True)).to_have_count(0)

        panel_a.get_by_role("button", name="Floor", exact=True).click()
        expect(panel_a.get_by_text("Auction floor")).to_be_visible(timeout=15000)
        wait_predicate(host, PACKET_CHECK, timeout=30000, label="S5 floor return restores inbound RTP")

        # Private call invite -> accept -> verify isolation -> return to Floor
        panel_a.get_by_label("Options for Voice peer").click()
        panel_a.get_by_role("button", name="Private call", exact=True).click()
        expect(panel_b.get_by_role("button", name="Accept", exact=True)).to_be_visible(timeout=15000)
        panel_b.get_by_role("button", name="Accept", exact=True).click()
        expect(panel_a.locator(".boundary-voice-head-status")).to_contain_text("Private call", timeout=15000)
        expect(panel_b.locator(".boundary-voice-head-status")).to_contain_text("Private call", timeout=15000)
        expect(peer.get_by_role("button", name="Turn microphone on", exact=True)).to_be_visible(timeout=10000)
        set_mic(peer, True)
        wait_predicate(host, PACKET_CHECK, timeout=30000, label="S5 private call RTP")

        # Host terminates private call by returning to Floor; peer in private call is isolated until returning to Floor
        panel_a.get_by_role("button", name="Floor", exact=True).click()
        expect(panel_a.get_by_text("Auction floor")).to_be_visible(timeout=15000)
        wait_predicate(host, "() => window.__voicePCs.filter(pc => pc.connectionState === 'connected').length === 0", timeout=15000, label="S5 floor isolated from private call")
        panel_b.get_by_role("button", name="Floor", exact=True).click()
        expect(panel_b.get_by_text("Auction floor")).to_be_visible(timeout=15000)
        expect(peer.get_by_role("button", name="Turn microphone on", exact=True)).to_be_visible(timeout=10000)
        set_mic(peer, True)
        wait_predicate(host, PACKET_CHECK, timeout=30000, label="S5 both back on floor")
        report["scenarios"]["5_channel_transitions"] = "PASS"
        print("Scenario 5 PASS: Floor -> Team -> Floor -> Private Call -> Floor isolation verified.")

        # Leave desktop host before mobile peer test, verify cleanup
        report["metrics"]["desktop_host_before_leave"] = host.evaluate("() => window.__voiceMetrics()")
        report["metrics"]["desktop_peer_before_leave"] = peer.evaluate("() => window.__voiceMetrics()")
        panel_a.get_by_role("button", name=re.compile(r"^Leave", re.I)).click()
        wait_predicate(host, "() => window.__voicePCs.every(pc => pc.connectionState === 'closed')", timeout=15000, label="host leave closes PCs")
        wait_predicate(host, "async () => (await window.__voiceMetrics()).audioContextsOpen <= " + str(baseline_audio_ctx_a), timeout=5000, label="host leave closes voice AudioContext")
        m_host_left = host.evaluate("() => window.__voiceMetrics()")
        assert m_host_left["activeLocalTracks"] == 0 and m_host_left["remoteAudioElements"] == 0, m_host_left
        assert m_host_left["audioContextsOpen"] <= baseline_audio_ctx_a, m_host_left
        report["metrics"]["desktop_host_after_leave"] = m_host_left

        # Scenario 6: Mobile playback/autoplay recovery (playsInline, autoplay rejection -> Tap to hear room audio -> gesture unlock, mic permissions, speaker controls)
        host_token = host.evaluate("(r) => localStorage.getItem('boundary-pid-' + r)", room)
        state_now = ctx_a.request.get(api, headers={"x-participant-id": host_token}).json()
        free_teams = [t for t in state_now["teams"] if not t["ownerParticipantId"]]
        rival3 = free_teams[0]
        rival4 = free_teams[1]
        res_m = ctx_a.request.post(api + "/join", data={"managerName": "Mobile peer", "teamCode": rival3["code"]})
        assert res_m.ok, res_m.text()
        ctx_m = make_ctx(
            viewport={"width": 390, "height": 844},
            is_mobile=True,
            has_touch=True,
            permissions=["microphone"],
            extra_js=MOBILE_AUTOPLAY_BLOCK_JS,
        )
        ctx_m.add_init_script(f"localStorage.setItem('boundary-pid-{room}', {res_m.json()['participantCredential']!r})")
        mobile = ctx_m.new_page()
        mobile.goto(host.url)
        open_voice_panel(mobile)
        baseline_audio_ctx_m = mobile.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen")
        panel_m = open_voice_and_join(mobile, expect_blocked=True)
        assert mobile.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen") > baseline_audio_ctx_m, "Mobile voice AudioContext not observed"
        wait_predicate(mobile, PACKET_CHECK, timeout=45000, label="S6 mobile receives RTP from peer B")
        wait_predicate(mobile, "() => window.__autoplayBlockedCount > 0", timeout=15000, label="S6 autoplay blocked triggered")

        unlock_btn = panel_m.get_by_role("button", name=re.compile(r"Tap to hear room audio|Enable audio playback", re.I))
        expect(unlock_btn).to_be_visible(timeout=15000)
        m_mob_pre = mobile.evaluate("() => window.__voiceMetrics()")
        assert m_mob_pre["playsInlineAll"] is True, f"playsInline missing on mobile audio element: {m_mob_pre}"

        mobile.evaluate("() => { window.__autoplayArmUnlock = true; }")
        unlock_btn.click()
        expect(unlock_btn).to_have_count(0, timeout=15000)
        expect(panel_m.locator(".boundary-voice-head-status")).to_contain_text(re.compile(r"Direct", re.I), timeout=15000)
        wait_predicate(
            mobile,
            "() => [...document.querySelectorAll('audio')].filter(a=>a.srcObject instanceof MediaStream).every(a=>!a.paused && !a.muted)",
            timeout=10000,
            label="S6 mobile audio unlocked and playing",
        )
        panel_m.get_by_role("button", name="Speaker ON", exact=True).click()
        expect(panel_m.get_by_role("button", name="Speaker OFF", exact=True)).to_be_visible(timeout=10000)
        panel_m.get_by_role("button", name="Speaker OFF", exact=True).click()
        expect(panel_m.get_by_role("button", name="Speaker ON", exact=True)).to_be_visible(timeout=10000)
        panel_m.get_by_role("button", name="Mic OFF", exact=True).click()
        expect(panel_m.get_by_role("button", name="Mic ON", exact=True)).to_be_visible(timeout=10000)
        wait_predicate(peer, PACKET_CHECK, timeout=30000, label="S6 mobile mic sends RTP")
        panel_m.get_by_role("button", name="Mic ON", exact=True).click()
        expect(panel_m.get_by_role("button", name="Mic OFF", exact=True)).to_be_visible(timeout=10000)

        # Verify no horizontal overflow on mobile
        overflow = mobile.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
        assert not overflow, "Mobile horizontal overflow detected"
        mobile.screenshot(path=str(OUT / "mobile-voice-unlocked.png"))

        panel_m.get_by_role("button", name=re.compile(r"^Leave", re.I)).click()
        panel_b.get_by_role("button", name=re.compile(r"^Leave", re.I)).click()
        for pg, lbl, base_ctx in ((mobile, "mobile leave", baseline_audio_ctx_m), (peer, "peer leave", baseline_audio_ctx_b)):
            wait_predicate(pg, "() => window.__voicePCs.every(pc => pc.connectionState === 'closed')", timeout=15000, label=lbl)
            wait_predicate(pg, "async () => (await window.__voiceMetrics()).audioContextsOpen <= " + str(base_ctx), timeout=5000, label=lbl + " audio ctx")
            m_left = pg.evaluate("() => window.__voiceMetrics()")
            assert m_left["activeLocalTracks"] == 0 and m_left["remoteAudioElements"] == 0, m_left
            assert m_left["audioContextsOpen"] <= base_ctx, m_left
            report["metrics"][lbl.replace(" ", "_") + "_after_leave"] = m_left

        # Verify mic permission denied handling on mobile without breaking auction UI
        res_denied = ctx_a.request.post(api + "/join", data={"managerName": "Denied peer", "teamCode": rival4["code"]})
        assert res_denied.ok, res_denied.text()
        ctx_d = make_ctx(
            viewport={"width": 390, "height": 844},
            is_mobile=True,
            has_touch=True,
            permissions=[],
            extra_js="""(() => {
              window.__deniedMicRequests = 0;
              if (navigator.mediaDevices) {
                navigator.mediaDevices.getUserMedia = async () => {
                  window.__deniedMicRequests += 1;
                  throw new DOMException("Permission denied", "NotAllowedError");
                };
              }
            })()""",
        )
        ctx_d.add_init_script(f"localStorage.setItem('boundary-pid-{room}', {res_denied.json()['participantCredential']!r})")
        denied = ctx_d.new_page()
        denied.goto(host.url)
        open_voice_panel(denied)
        baseline_audio_ctx_d = denied.evaluate("async () => (await window.__voiceMetrics()).audioContextsOpen")
        panel_d = open_voice_and_join(denied, expect_denied=True)
        mic_d = panel_d.get_by_role("button", name="Mic OFF", exact=True)
        expect(mic_d).to_be_enabled(timeout=15000)
        mic_d.click()
        expect(panel_d.get_by_role("alert")).to_contain_text(re.compile(r"permission denied|denied", re.I), timeout=10000)
        expect(mic_d).to_be_enabled(timeout=10000)
        assert denied.evaluate("() => window.__deniedMicRequests") > 0, "Permission rejection was not exercised"
        assert denied.evaluate("async () => (await window.__voiceMetrics()).activeLocalTracks") == 0
        panel_d.get_by_role("button", name=re.compile(r"^Leave", re.I)).click()
        wait_predicate(denied, "() => window.__voicePCs.every(pc => pc.connectionState === 'closed')", timeout=15000, label="denied peer leave closes PCs")
        wait_predicate(denied, "async () => (await window.__voiceMetrics()).audioContextsOpen <= " + str(baseline_audio_ctx_d), timeout=5000, label="denied peer leave closes audio context")

        report["scenarios"]["6_mobile_autoplay_and_permissions"] = "PASS"
        print("Scenario 6 PASS: Mobile playsInline, autoplay unlock, speaker/mic controls, and permission denied handled.")
        browser.close()

    (OUT / "voice-qa-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("Voice P2P QA Report:", json.dumps(report, indent=2), flush=True)


if __name__ == "__main__":
    run_all()
