"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, resolvePlayerImageSrc } from "../lib/api";
import { attachAudioUnlockListeners, playAuctionSound, unlockAuctionAudio, subscribeAudioState } from "../lib/sound";
import {
  buildTeamLookup,
  getManagerInitials,
  getTeamSafeMaxLakh,
  type DesktopSection,
  type RoomTab,
} from "../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../lib/teams";
import type { Franchise, Player, RoomState } from "../lib/types";
import {audioBaseline,auctionCue,type AudioBaseline} from "../lib/auctionAudioEvents";
import { playInteractionHaptic } from "../lib/interactionFeedback";
import { useAuctionSocket } from "./useAuctionSocket";
import { usePlayerPool } from "./usePlayerPool";
import { takeCreatedRoom } from "../lib/roomBootstrap";
import { forgetResumeRoom, isBrowserOffline, parseStoredParticipant, readPendingCredential, rememberResumeRoom, roomRecoveryDelay } from "../lib/roomRecovery";

export function useAuctionRoom(roomId: string) {
  const normalizedRoomId = roomId.trim().toUpperCase();
  const [theme, setTheme] = useState<"dark" | "light">("light");
  const [muted, setMuted] = useState(false);
  const [room, setRenderedRoom] = useState<RoomState | null>(null);
  // REST, socket snapshots and deltas all advance the same synchronous state boundary.
  const roomRef = useRef<RoomState | null>(null);
  const getRoomState = useCallback(() => roomRef.current, []);
  const setRoom = useCallback((update: React.SetStateAction<RoomState | null>) => {
    const next = typeof update === "function" ? update(roomRef.current) : update;
    if (next === roomRef.current) return;
    roomRef.current = next;
    setRenderedRoom(next);
  }, []);
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState(true);
  const initialRetry = useRef(0);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const rotationAttempt = useRef("");
  const [notFound, setNotFound] = useState(false);
  const [disbandedReason, setDisbandedReason] = useState("");
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [identityReadyRoom, setIdentityReadyRoom] = useState("");
  const [requiresPasscode, setRequiresPasscode] = useState(false);
  const [passcodeInput, setPasscodeInput] = useState("");
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState("");
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [participantId, setParticipantId] = useState("");
  const [joinName, setJoinName] = useState("");
  const [joinTeam, setJoinTeam] = useState("PBKS");
  const [joinBusy, setJoinBusy] = useState(false);
  const [newTeamCode, setNewTeamCode] = useState("");
  const [newTeamName, setNewTeamName] = useState("");
  const [newTeamColor, setNewTeamColor] = useState("#16a34a");

  const [activeTab, setActiveTab] = useState<RoomTab>("activity");
  const [desktopSection, setDesktopSectionState] = useState<DesktopSection>("live");
  const [inspectedTeamCode, setInspectedTeamCodeState] = useState<string>("");
  const [chatText, setChatText] = useState("");
  const [expandedTeams, setExpandedTeams] = useState<Record<string, boolean>>({});
  const [squadFilter, setSquadFilter] = useState<"all" | "mine" | "opponents">("all");
  const [viewerSeatId, setViewerSeatId] = useState("");
  const [tradeDraftPlayerId, setTradeDraftPlayerId] = useState("");

  const [insightTeamCode, setInsightTeamCode] = useState<string | null>(null);
  const [dossierPlayer, setDossierPlayer] = useState<Player | null>(null);
  const [mediaModalQuery, setMediaModalQuery] = useState<string | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [copied, setCopied] = useState(false);

  const prevStateRef = useRef<AudioBaseline|null>(null);
  const welcomedRef=useRef("");
  const [audioReady,setAudioReady]=useState(false);
  useEffect(()=>subscribeAudioState(setAudioReady),[]);
  const loadSequence = useRef(0);
  const prefsReadyRef = useRef(false);
  const preloadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const showToast = useCallback((msg: string) => setToast(msg), []);
  const {
    poolStatus, setPoolStatus, poolCategory, setPoolCategory, poolSearch, setPoolSearch,
    poolSortBy, setPoolSortBy, poolPage, setPoolPage, watchlistIds, toggleWatchlist,
    poolData, poolLoading, poolSet, setPoolSet, poolOrigin, setPoolOrigin,
    poolCapped, setPoolCapped, shortlistOnly, setShortlistOnly, loadRoomPool,
  } = usePlayerPool({
    roomId: normalizedRoomId, participantId,
    enabled: identityReadyRoom === normalizedRoomId && room?.roomId === normalizedRoomId && !requiresPasscode && !disbandedReason,
    active: activeTab === "pool" || desktopSection === "pool",
    revision: room?.poolVersion ?? room?.version ?? 0, showToast,
  });

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    const savedTheme = window.localStorage.getItem("boundary-theme");
    if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
    const savedMuted = window.localStorage.getItem("boundary-muted");
    if (savedMuted === "true") setMuted(true);
    const savedName = window.localStorage.getItem("boundary-manager-name");
    if (savedName) setJoinName(savedName);

    const pidKey = `boundary-pid-${normalizedRoomId}`;
    const parseStoredPid = parseStoredParticipant;
    const rawPid = window.localStorage.getItem(pidKey);
    const validFormat = parseStoredPid(rawPid);
    if (rawPid && !validFormat) window.localStorage.removeItem(pidKey);
    setParticipantId(validFormat);
    setIdentityReadyRoom(normalizedRoomId);
    prefsReadyRef.current = true;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== pidKey && event.key !== null) return;
      const nextPid = parseStoredPid(event.key === null ? null : event.newValue);
      setParticipantId(nextPid);
      setViewerSeatId("");
    };
    window.addEventListener("storage", onStorage);
    const detachAudio = attachAudioUnlockListeners();
    return () => {
      window.removeEventListener("storage", onStorage);
      detachAudio();
    };
  }, [normalizedRoomId]);

  useEffect(() => {
    if (!prefsReadyRef.current) return;
    window.localStorage.setItem("boundary-theme", theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    if (!prefsReadyRef.current) return;
    window.localStorage.setItem("boundary-muted", String(muted));
    if (!muted) unlockAuctionAudio();
  }, [muted]);

  const applyRoomState = useCallback((state: RoomState, reset = false) => {
    if (state.roomId !== normalizedRoomId) return;
    const current = roomRef.current;
    if (current?.roomId === state.roomId && (state.version ?? 0) < (current.version ?? 0)) return;
    if(reset)prevStateRef.current=audioBaseline(state);
    setNotFound(false);
    setDisbandedReason("");
    setStorageUnavailable(false);
    setLoadError("");
    setViewerSeatId(previous => {
      // A direct authorized read explicitly clears identity; broadcast snapshots omit it.
      const candidate = "viewerSeatId" in state ? state.viewerSeatId : previous;
      return candidate && state.participants?.some(p => p.id === candidate) ? candidate : "";
    });
    initialRetry.current = 0;
    setRoom(state);
    if (state.serverNow) setClockOffsetMs(state.serverNow - Date.now());
    if (state.status === "complete") {
      try{const old=JSON.parse(localStorage.getItem("boundary-recent-rooms")||"[]");localStorage.setItem("boundary-recent-rooms",JSON.stringify([state.roomId,...(Array.isArray(old)?old.filter(x=>x!==state.roomId):[])].slice(0,30)));}catch{}
      setActiveTab((prev) => (prev === "squads" || prev === "activity" ? prev : "leaderboard"));
      setDesktopSectionState((prev) => (prev === "squads" || prev === "teams" || prev === "pool" ? prev : "leaderboard"));
    }
  }, [normalizedRoomId, setRoom]);

  const handleSessionRevoked = useCallback((message: string) => {
    if (typeof window !== "undefined") {
      const pidKey = `boundary-pid-${normalizedRoomId}`;
      const stored = window.localStorage.getItem(pidKey) || "";
      if (stored && stored !== participantId && /^p[12]\./.test(stored)) {
        setParticipantId(stored);
        return;
      }
      window.localStorage.removeItem(pidKey);
    }
    setParticipantId("");
    setViewerSeatId("");
    void api.recoverSession(normalizedRoomId).then(recovered => {
      if (!recovered || getRoomState()?.roomId !== normalizedRoomId) return;
      setParticipantId(recovered.participantCredential);
      applyRoomState(recovered.state, true);
    }).catch(() => {});
    showToast(message || "Your session was revoked.");
  }, [normalizedRoomId, participantId, showToast, getRoomState, applyRoomState]);

  const handleRoomDisbanded = useCallback((reason: string) => {
    setDisbandedReason(reason || "This open room was disbanded.");
    try { forgetResumeRoom(window.localStorage, normalizedRoomId); } catch {}
  }, [normalizedRoomId]);

  const handleRoomAccessLost = useCallback(() => {
    try { window.sessionStorage.removeItem(`boundary-access-${normalizedRoomId}`); } catch {}
    setRoom(null);
    setViewerSeatId("");
    setRequiresPasscode(true);
  }, [normalizedRoomId, setRoom]);

  const { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin } = useAuctionSocket({
    normalizedRoomId,
    participantId,
    enabled: identityReadyRoom === normalizedRoomId && room?.roomId===normalizedRoomId && room?.status!=="complete" && !requiresPasscode && !disbandedReason,
    applyRoomState,
    onViewerSeatId: setViewerSeatId,
    onSessionRevoked: handleSessionRevoked,
    onRoomDisbanded: handleRoomDisbanded,
    onRoomAccessLost: handleRoomAccessLost,
    setRoom,
    getRoomState,
    showToast,
  });

  const fetchRoomSnapshot = useCallback(async (background = false) => {
    const sequence = ++loadSequence.current;
    if (!background && !roomRef.current) setLoading(true);
    setNotFound(false);
    setDisbandedReason("");
    if (!background) { setStorageUnavailable(false); setLoadError(""); }
    setRequiresPasscode(false);
    try {
      const recovered = await api.recoverSession(normalizedRoomId);
      const state = recovered?.state ?? await api.room(normalizedRoomId);
      if (sequence !== loadSequence.current) return;
      if (recovered) setParticipantId(recovered.participantCredential);
      applyRoomState(state);
      const firstOpen = state.teams.find((t) => !t.ownerParticipantId);
      if (firstOpen) setJoinTeam(firstOpen.code);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      if (err instanceof ApiError && err.requiresPasscode) {
        handleRoomAccessLost();
      } else if (err instanceof ApiError && (err.status === 410 || err.disbanded)) {
        handleRoomDisbanded(err.message);
      } else if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
        try { forgetResumeRoom(window.localStorage, normalizedRoomId); } catch {}
      } else if (err instanceof ApiError && err.status === 503) {
        setStorageUnavailable(true);
        setLoadError(err.message || "Room storage is temporarily unavailable. Your seat is safe — please retry in a moment.");
      } else {
        setLoadError(err instanceof Error ? err.message : "Unable to reach the auction server.");
      }
    } finally {
      if (sequence === loadSequence.current) {
        setLoading(false);
        // A repeated identical network error may not change React state. Rearm
        // the bounded retry explicitly rather than flashing the opening screen.
        if (background) setRetryEpoch(value => value + 1);
      }
    }
  }, [normalizedRoomId, applyRoomState, handleRoomAccessLost, handleRoomDisbanded]);

  useEffect(() => {
    const update = () => setOnline(!isBrowserOffline());
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  useEffect(() => {
    if (!online || loading || room || !loadError || notFound || requiresPasscode || disbandedReason) return;
    const timer = window.setTimeout(() => { if (!isBrowserOffline()) void fetchRoomSnapshot(true); }, roomRecoveryDelay(initialRetry.current++));
    return () => window.clearTimeout(timer);
  }, [online, loading, room, loadError, notFound, requiresPasscode, disbandedReason, fetchRoomSnapshot, retryEpoch]);

  useEffect(() => {
    if (identityReadyRoom !== normalizedRoomId) return;
    try {
      if (disbandedReason || room?.status === "complete" || (!participantId && !readPendingCredential(window.localStorage, normalizedRoomId))) forgetResumeRoom(window.localStorage, normalizedRoomId);
      else if (room?.roomId === normalizedRoomId && viewerSeatId && room.participants?.some(p => p.id === viewerSeatId)) rememberResumeRoom(window.localStorage, normalizedRoomId);
    } catch {}
  }, [identityReadyRoom, normalizedRoomId, participantId, viewerSeatId, room?.roomId, room?.status, room?.participants, disbandedReason]);

  useEffect(() => {
    if (!online || room?.roomId !== normalizedRoomId || room.status === "complete" || !participantId || !viewerSeatId || !room.participants?.some(p => p.id === viewerSeatId)) return;
    const expiry = participantId.match(/^p2\.(\d{9,12})\./);
    if (!participantId.startsWith("p1.") && (!expiry || Number(expiry[1]) - Math.floor(Date.now()/1000) >= 86400)) return;
    const key = normalizedRoomId + ":" + participantId;
    if (rotationAttempt.current === key) return;
    rotationAttempt.current = key;
    void api.rotateSession(normalizedRoomId).then(res => {
      if (getRoomState()?.roomId !== normalizedRoomId) return;
      setParticipantId(res.participantCredential);
      applyRoomState(res.state, true);
    }).catch(() => {
      // A committed rotation may have lost its response without delivering
      // the socket notification. Recover by read, never replay the mutation.
      void api.recoverSession(normalizedRoomId).then(recovered => {
        if (!recovered || getRoomState()?.roomId !== normalizedRoomId) return;
        setParticipantId(recovered.participantCredential);
        applyRoomState(recovered.state, true);
      }).catch(() => {});
    });
  }, [online, normalizedRoomId, participantId, viewerSeatId, room?.roomId, room?.status, room?.participants, getRoomState, applyRoomState]);

  useEffect(() => {
    if (!online || identityReadyRoom !== normalizedRoomId || !room) return;
    let active = true;
    void api.recoverSession(normalizedRoomId).then(recovered => {
      if (!active || !recovered) return;
      setParticipantId(recovered.participantCredential);
      applyRoomState(recovered.state, true);
    }).catch(() => {});
    return () => { active = false; };
  }, [online, identityReadyRoom, normalizedRoomId, Boolean(room), applyRoomState]);

  useEffect(() => {
    // A successful create already returned the authorized snapshot. Render it
    // immediately; the socket join and disconnected polling reconcile fresh state.
    if (roomRef.current?.roomId !== normalizedRoomId) {
      setRoom(null);
      setViewerSeatId("");
      initialRetry.current = 0;
    }
    const created = takeCreatedRoom(normalizedRoomId);
    if (created) {
      applyRoomState(created);
      setRequiresPasscode(false);
      setLoading(false);
    } else {
      void fetchRoomSnapshot();
    }
    return () => { loadSequence.current++; };
  }, [normalizedRoomId, applyRoomState, fetchRoomSnapshot, setRoom]);

  useEffect(() => {
    if (!online || connected || !room || room.status === "complete" || disbandedReason || requiresPasscode) return;
    let stopped = false;
    let running = false;
    let failures = 0;
    let timer: number | undefined;
    const schedule = (immediate = false) => {
      if (stopped) return;
      window.clearTimeout(timer);
      const current = getRoomState();
      const base = document.hidden ? 15000 : current?.status === "active" && !current.paused ? 3000 : 6000;
      const delay = immediate ? 0 : Math.min(30000, base * 2 ** Math.min(failures, 3)) + Math.floor(Math.random() * 400);
      timer = window.setTimeout(poll, delay);
    };
    const poll = async () => {
      if (stopped || running || isBrowserOffline()) return;
      running = true;
      try {
        const state = await api.room(normalizedRoomId);
        if (!stopped) applyRoomState(state);
        failures = 0;
      } catch (err) {
        if (!stopped && err instanceof ApiError && (err.status === 410 || err.disbanded)) {
          handleRoomDisbanded(err.message);
          stopped = true;
          return;
        }
        if (!stopped && err instanceof ApiError && err.requiresPasscode) { handleRoomAccessLost(); stopped = true; return; }
        if (!stopped && err instanceof ApiError && err.revoked) { handleSessionRevoked(err.message); stopped = true; return; }
        failures++;
      } finally {
        running = false;
        schedule();
      }
    };
    const visible = () => { if (!document.hidden && !running) schedule(true); };
    document.addEventListener("visibilitychange", visible);
    schedule();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [online, connected, normalizedRoomId, Boolean(room), room?.status, disbandedReason, requiresPasscode, applyRoomState, getRoomState, handleRoomAccessLost, handleRoomDisbanded, handleSessionRevoked]);

  const setDesktopSection = useCallback(
    (section: DesktopSection) => {
      playAuctionSound("select", muted);
      setDesktopSectionState(section);
    },
    [muted],
  );

  const setInspectedTeamCode = useCallback(
    (code: string) => {
      if (code && code !== inspectedTeamCode) playAuctionSound("select", muted);
      setInspectedTeamCodeState(code);
    },
    [inspectedTeamCode, muted],
  );

  const openFullPool = useCallback(
    (status: "pending" | "sold" | "unsold" | "all" = "pending") => {
      playAuctionSound("select", muted);
      setActiveTab("pool");
      setDesktopSectionState("pool");
      setPoolStatus(status);
      document.getElementById("room-tabs-anchor")?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [muted],
  );

  const openSellPlayerInTradeDesk = useCallback(
    (playerId = "") => {
      playAuctionSound("select", muted);
      if (playerId) setTradeDraftPlayerId(playerId);
      setActiveTab("trades");
      setDesktopSectionState("trades");
      document.getElementById("room-tabs-anchor")?.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    [muted],
  );

  const upcomingPreloadKey = useMemo(
    () =>
      (room?.upcomingPlayers || [])
        .slice(0, 4)
        .map((p) => `${p.id}:${p.primaryImage?.url || ""}`)
        .join("|"),
    [room?.upcomingPlayers],
  );

  useEffect(() => {
    if (document.hidden) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    const count = connection?.saveData || /(?:^|-)2g$/.test(connection?.effectiveType || "") ? 0 : window.matchMedia("(max-width: 1199px)").matches ? 1 : 3;
    const upcoming = room?.upcomingPlayers?.slice(0, count) || [];
    for (const player of upcoming) {
      const src = resolvePlayerImageSrc(player.primaryImage?.url);
      if (!src || preloadedImagesRef.current.has(src)) continue;
      const img = new window.Image();
      img.decoding = "async";
      img.fetchPriority = "low";
      img.src = src;
      preloadedImagesRef.current.set(src, img);
    }
    if (preloadedImagesRef.current.size > 40) {
      const oldestKey = preloadedImagesRef.current.keys().next().value;
      if (oldestKey) preloadedImagesRef.current.delete(oldestKey);
    }
  }, [upcomingPreloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(()=>{
    if(!room||!audioReady||muted||welcomedRef.current===room.roomId)return;
    welcomedRef.current=room.roomId;
    playAuctionSound("welcome",false);
  },[room?.roomId,audioReady,muted]);
  useEffect(()=>{
    if(!room)return;
    const cue=auctionCue(prevStateRef.current,room,viewerSeatId);
    prevStateRef.current=audioBaseline(room);
    if(!cue)return;
    if (document.hidden) return;
    playAuctionSound(cue,muted||!audioReady);
    if (!muted && (cue !== "sold" || room.currentAuction?.status === "sold" || room.lastLot?.status === "sold")) playInteractionHaptic(cue);
  },[room,audioReady,viewerSeatId,muted]);

  const activeSeatId = viewerSeatId || participantId;
  const myParticipant = useMemo(
    () => (room?.participants || []).find((p) => p.id === activeSeatId) || null,
    [room?.participants, activeSeatId],
  );
  const myTeam: Franchise | null = useMemo(
    () => (myParticipant ? room?.teams.find((t) => t.code === myParticipant.teamCode) || null : null),
    [room?.teams, myParticipant],
  );
  const isHost = Boolean(myParticipant && room?.hostParticipantId === myParticipant.id);
  const teamLookup = useMemo(() => buildTeamLookup(room?.teams), [room?.teams]);

  useEffect(() => {
    if (!room) return;
    if (inspectedTeamCode && teamLookup.has(inspectedTeamCode)) return;
    setInspectedTeamCodeState(myTeam?.code || room.teams[0]?.code || "");
  }, [room, inspectedTeamCode, teamLookup, myTeam?.code]);

  const inspectedTeam: Franchise | null = useMemo(
    () => teamLookup.get(inspectedTeamCode) || myTeam || room?.teams[0] || null,
    [teamLookup, inspectedTeamCode, myTeam, room?.teams],
  );

  const shareUrl = useMemo(() => {
    if (typeof window === "undefined") return `/room/${normalizedRoomId}`;
    return `${window.location.origin}/room/${normalizedRoomId}`;
  }, [normalizedRoomId]);

  const copyText = useCallback(
    async (value: string, label: string) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        showToast(label);
        window.setTimeout(() => setCopied(false), 1800);
      } catch {
        showToast(value);
      }
    },
    [showToast],
  );

  const shareWhatsApp = useCallback(() => {
    const text = `Join my Boundary auction (${normalizedRoomId}) — pick your team and bid live.`;
    if (navigator.share) {
      void navigator.share({ title: "Join Boundary Auction", text, url: shareUrl }).catch(error => {
        if (error?.name !== "AbortError") void copyText(shareUrl, "Room link copied!");
      });
      return;
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text} ${shareUrl}`)}`, "_blank", "noopener,noreferrer");
  }, [normalizedRoomId, shareUrl, copyText]);

  const handleJoinTeam = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = joinName.trim();
    if (clean.length < 2) {
      showToast("Enter your unique manager name (at least 2 characters).");
      return;
    }
    setJoinBusy(true);
    try {
      window.localStorage.setItem("boundary-manager-name", clean);
      const updated = await api.joinRoom(normalizedRoomId, {
        participantId,
        managerName: clean,
        teamCode: joinTeam,
      });
      if (updated.participantCredential) setParticipantId(updated.participantCredential);
      applyRoomState(updated);
      setInspectedTeamCodeState(joinTeam);
    } catch (err) {
      // Enrollment might have committed before a lost response. Confirm by
      // read, never replay the seat mutation blindly.
      try {
        if (!isBrowserOffline()) {
          const recovered = await api.recoverSession(normalizedRoomId);
          if (recovered) {
            setParticipantId(recovered.participantCredential);
            applyRoomState(recovered.state, true);
            return;
          }
        }
      } catch {}
      showToast(err instanceof Error ? err.message : "Could not join room.");
    } finally {
      setJoinBusy(false);
    }
  };

  const handleUnlockRoom = async (event: React.FormEvent) => {
    event.preventDefault();
    const clean = passcodeInput.trim();
    if (!clean) {
      setUnlockError("Enter the room passcode.");
      return;
    }
    setUnlockBusy(true);
    setUnlockError("");
    try {
      await api.unlockRoom(normalizedRoomId, clean);
      setPasscodeInput("");
      await fetchRoomSnapshot();
      emitRoomJoin();
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : "Incorrect passcode.");
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleSignOutSession = async () => {
    if (!online || busy) return;
    if (!window.confirm("Permanently release your franchise? Your squad, purse and current commitments stay with the team. Another manager can claim it, and your old session cannot reclaim it.")) return;
    setBusy(true);
    try {
      const res = await api.logoutSession(normalizedRoomId);
      setParticipantId("");
      setViewerSeatId("");
      setControlsOpen(false);
      applyRoomState(res.state, true);
      showToast("Franchise released. You may spectate or return to the lobby.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not sign out.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeParticipant = async (seatId: string, name: string, onlyAway = false) => {
    if (!online || busy) return;
    if (!window.confirm(`Release ${name} from their franchise? The team keeps its squad and purse. Their old session will no longer control the team.`)) return;
    setBusy(true);
    try {
      const res = await api.revokeParticipantSession(normalizedRoomId, seatId, onlyAway);
      applyRoomState(res.state, true);
      showToast(`Released ${name}’s franchise. It is available for a new manager.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not revoke session.");
    } finally {
      setBusy(false);
    }
  };

  const handleVoteKick = async (seatId: string, name: string) => {
    setBusy(true);
    try {
      const res = await api.voteKickParticipant(normalizedRoomId, seatId);
      applyRoomState(res.state, true);
      showToast(res.kicked ? `${name} removed by majority vote.` : `Vote kick for ${name}: ${res.voteCount}/${res.requiredVotes}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not submit vote kick.");
    } finally {
      setBusy(false);
    }
  };

  const handleAddTeamInRoom = async (code: string, name: string, color?: string) => {
    const cleanCode = code.trim().toUpperCase();
    const cleanName = name.trim();
    if (!cleanCode || !cleanName) {
      showToast("Enter both a team code (2–5 chars) and team name.");
      return;
    }
    await emitWsOrRest(
      "room:add_team",
      { roomId: normalizedRoomId, code: cleanCode, name: cleanName, color },
      () => api.addExpansionTeam(normalizedRoomId, { code: cleanCode, name: cleanName, color }),
    );
    setNewTeamCode("");
    setNewTeamName("");
  };

  const handleBid = useCallback(() => {
    const lot = room?.currentAuction;
    if (!myTeam || busy || room?.paused || !lot || lot.status !== "active" || lot.highestTeamCode === myTeam.code) return;
    const amountLakh = lot.nextBidLakh ?? lot.player.basePrice;
    unlockAuctionAudio();
    if (myTeam.squad.length >= myTeam.maxSquadSize || myTeam.purseLakh < amountLakh) return;
    if (lot.player.isOverseas && myTeam.squad.filter((p) => p.isOverseas).length >= myTeam.maxOverseasPlayers) return;
    void emitWsOrRest(
      "auction:bid",
      { roomId: normalizedRoomId, teamCode: myTeam.code, playerId: lot.player.id, amountLakh },
      () => api.bid(normalizedRoomId, myTeam.code, lot.player.id, amountLakh),
    );
  }, [myTeam, busy, muted, emitWsOrRest, normalizedRoomId, room?.currentAuction, room?.paused]);

  const sendChat = async (messageOverride?: string) => {
    const text = (messageOverride ?? chatText).trim();
    if (!text) return;
    if (!messageOverride) setChatText("");
    await sendChatWsOrRest(text);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!window.matchMedia("(min-width: 1200px)").matches || desktopSection !== "live") return;
      if (controlsOpen || dossierPlayer || mediaModalQuery || insightTeamCode || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (target?.closest('input,textarea,select,button,a,[contenteditable],[role="button"],[role="tab"]')) return;
      if ((e.key === " " || e.key.toLowerCase() === "b") && room?.status === "active" && !room.paused && myTeam) {
        e.preventDefault();
        handleBid();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [room?.status, room?.paused, myTeam, handleBid, desktopSection, controlsOpen, dossierPlayer, mediaModalQuery, insightTeamCode]);

  const auction = room?.currentAuction || null;
  const nextBidLakh =
    auction && room
      ? (auction.nextBidLakh ??
        (auction.highestTeamCode ? auction.currentBidLakh + room.settings.bidIncrementLakh : auction.player.basePrice))
      : 0;
  const incrementLabel = auction?.highestTeamCode
    ? `(+${formatMoney(nextBidLakh - auction.currentBidLakh).replace("₹", "")})`
    : "";

  const myOverseas = myTeam ? myTeam.squad.filter((p) => p.isOverseas).length : 0;
  const maxSafeBidLakh = myTeam ? getTeamSafeMaxLakh(myTeam) : 0;
  const fallbackSpentLakh = (room?.teams || []).reduce((sum, t) => sum + t.spentLakh, 0);
  const fallbackSoldCount = (room?.teams || []).reduce((sum, t) => sum + t.squad.length, 0);
  const liveStats = room?.stats || {
    soldCount: fallbackSoldCount,
    unsoldCount: room ? Math.max(0, (room.currentPlayerIndex >= 0 ? room.currentPlayerIndex : 0) - fallbackSoldCount) : 0,
    processedCount: fallbackSoldCount,
    remainingCount: room ? Math.max(0, room.queueLength - fallbackSoldCount) : 0,
    totalSpentLakh: fallbackSpentLakh,
    totalRemainingPurseLakh: (room?.teams || []).reduce((sum, t) => sum + t.purseLakh, 0),
    totalBids: 0,
    topSale: null,
  };

  const showMobileDock = Boolean(
    room && (room.status === "active" || room.status === "ready") && auction?.status === "active" && myParticipant,
  );
  const isLeadingBid = Boolean(myTeam && auction?.highestTeamCode === myTeam.code);
  const bidBlockReason = !online ? "Offline — reconnect to bid" : !myTeam
    ? "Claim a team first"
    : room?.paused
      ? room.pausedReason === "inactivity"
        ? "Paused for inactivity"
        : room.pausedReason === "disconnect"
          ? "Paused — managers away"
          : "Paused by host"
      : !auction || auction.status !== "active"
        ? "Waiting"
        : isLeadingBid
          ? "Leading bid!"
          : myTeam.squad.length >= myTeam.maxSquadSize
            ? `Squad full (${myTeam.maxSquadSize}/${myTeam.maxSquadSize})`
            : auction.player.isOverseas && myOverseas >= myTeam.maxOverseasPlayers
              ? `Overseas cap (${myTeam.maxOverseasPlayers}/${myTeam.maxOverseasPlayers})`
              : myTeam.purseLakh < nextBidLakh
                ? "Insufficient purse"
                : "";

  const claimedCount = (room?.teams || []).filter((t) => Boolean(t.ownerParticipantId)).length;
  const leadingTeamObj = auction?.highestTeamCode ? teamLookup.get(auction.highestTeamCode) || null : null;
  const leadingMeta = auction?.highestTeamCode ? getTeamMeta(auction.highestTeamCode, leadingTeamObj) : null;
  const myMeta = myTeam ? getTeamMeta(myTeam.code, myTeam) : null;

  const roomEvents = room?.events;
  const roomChat = room?.chat;
  const feedItems = useMemo(() => {
    if (!roomEvents && !roomChat) return [];
    return [
      ...(roomEvents || []).map((e) => ({ kind: "event" as const, id: e.id, at: e.at, event: e })),
      ...(roomChat || []).map((c) => ({ kind: "chat" as const, id: c.id, at: c.at, chat: c })),
    ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  }, [roomEvents, roomChat]);

  const activePlayer = auction?.player;
  const nextUpPlayer = room?.upcomingPlayers?.[0] || null;
  const nextUpImg = resolvePlayerImageSrc(nextUpPlayer?.primaryImage?.url);

  const managerInitials = getManagerInitials(myParticipant?.name);
  const openTradeCount = useMemo(
    () =>
      (room?.transfers || []).filter((item) => item.status === "open").length +
      (room?.swaps || []).filter((item) => item.status === "pending").length,
    [room?.transfers, room?.swaps],
  );

  const updateBidTimer = useCallback(
    (nextSeconds: number) => {
      if (!isHost) return;
      void emitWsOrRest(
        "room:update_settings",
        { roomId: normalizedRoomId, bidTimerSeconds: nextSeconds, participantId },
        () => api.updateSettings(normalizedRoomId, { bidTimerSeconds: nextSeconds, participantId }),
      );
    },
    [isHost, emitWsOrRest, normalizedRoomId, participantId],
  );

  return {
    normalizedRoomId, theme, setTheme, muted, setMuted, room, loading, notFound, disbandedReason, storageUnavailable, loadError, requiresPasscode, passcodeInput, setPasscodeInput, unlockBusy, unlockError, handleUnlockRoom, connected, online,
    clockOffsetMs, participantId, joinName, setJoinName, joinTeam, setJoinTeam, joinBusy,
    newTeamCode, setNewTeamCode, newTeamName, setNewTeamName, newTeamColor, setNewTeamColor,
    busy, setBusy, applyRoomState, activeTab, setActiveTab, desktopSection, setDesktopSection,
    inspectedTeamCode, setInspectedTeamCode, inspectedTeam, chatText, setChatText,
    expandedTeams, setExpandedTeams, squadFilter, setSquadFilter,
    poolStatus, setPoolStatus, poolCategory, setPoolCategory, poolSearch, setPoolSearch, poolSortBy, setPoolSortBy, poolPage, setPoolPage,
    watchlistIds, toggleWatchlist,
    poolData, poolLoading,poolSet,setPoolSet,poolOrigin,setPoolOrigin,poolCapped,setPoolCapped,shortlistOnly,setShortlistOnly, tradeDraftPlayerId, setTradeDraftPlayerId, openSellPlayerInTradeDesk, openTradeCount,
    insightTeamCode, setInsightTeamCode, dossierPlayer, setDossierPlayer,
    mediaModalQuery, setMediaModalQuery, controlsOpen, setControlsOpen, endConfirmOpen, setEndConfirmOpen, toast, showToast, copied,
    fetchRoomSnapshot, loadRoomPool, openFullPool, myParticipant, myTeam, isHost, teamLookup,
    shareUrl, copyText, shareWhatsApp, handleJoinTeam, handleSignOutSession, handleRevokeParticipant, handleVoteKick, emitWsOrRest, handleAddTeamInRoom, updateBidTimer,
    handleBid, sendChat, auction, nextBidLakh, incrementLabel, myOverseas, maxSafeBidLakh,
    liveStats, showMobileDock, isLeadingBid, bidBlockReason, claimedCount, spectatorCount: room?.spectatorCount ?? 0, leadingTeamObj,
    leadingMeta, myMeta, feedItems, activePlayer, nextUpPlayer, nextUpImg, managerInitials,
  };
}

export type AuctionRoomController = ReturnType<typeof useAuctionRoom>;
