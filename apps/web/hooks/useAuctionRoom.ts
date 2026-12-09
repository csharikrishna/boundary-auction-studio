"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api, resolvePlayerImageSrc } from "../lib/api";
import { attachAudioUnlockListeners, playAuctionSound, unlockAuctionAudio, subscribeAudioState } from "../lib/sound";
import {
  buildTeamLookup,
  getManagerInitials,
  getTeamSafeMaxLakh,
  type DesktopSection,
  type QueueCategoryFilter,
  type RoomTab,
} from "../lib/squadUtils";
import { formatMoney, getTeamMeta } from "../lib/teams";
import type { Franchise, Player, RoomPoolResponse, RoomState } from "../lib/types";
import {audioBaseline,auctionCue,type AudioBaseline} from "../lib/auctionAudioEvents";
import { useAuctionSocket } from "./useAuctionSocket";
import { takeCreatedRoom } from "../lib/roomBootstrap";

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
  const [poolStatus, setPoolStatus] = useState<"pending" | "sold" | "unsold" | "all">("pending");
  const [poolCategory, setPoolCategory] = useState<QueueCategoryFilter>("all");
  const [poolSearch, setPoolSearch] = useState("");
  const [poolSet,setPoolSet]=useState("");
  const [poolOrigin,setPoolOrigin]=useState<"all"|"domestic"|"overseas">("all");
  const [poolCapped,setPoolCapped]=useState<"all"|"capped"|"uncapped">("all");
  const [shortlistOnly,setShortlistOnly]=useState(false);
  const [poolSortBy, setPoolSortBy] = useState<"order" | "base-desc" | "base-asc" | "name" | "matches">("order");
  const [poolPage, setPoolPage] = useState(0);
  const [watchlistIds, setWatchlistIds] = useState<string[]>([]);
  const [poolData, setPoolData] = useState<RoomPoolResponse | null>(null);
  const [poolLoading, setPoolLoading] = useState(false);
  const poolRequestRef = useRef(0);
  const [viewerSeatId, setViewerSeatId] = useState("");
  const [tradeDraftPlayerId, setTradeDraftPlayerId] = useState("");

  const [insightTeamCode, setInsightTeamCode] = useState<string | null>(null);
  const [dossierPlayer, setDossierPlayer] = useState<Player | null>(null);
  const [mediaModalQuery, setMediaModalQuery] = useState<string | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [copied, setCopied] = useState(false);

  const prevStateRef = useRef<AudioBaseline|null>(null);
  const welcomedRef=useRef("");
  const [audioReady,setAudioReady]=useState(false);
  useEffect(()=>subscribeAudioState(setAudioReady),[]);
  const loadSequence = useRef(0);
  const prefsReadyRef = useRef(false);
  const poolCacheRef = useRef<Map<string, { version: number; data: RoomPoolResponse }>>(new Map());
  const preloadedImagesRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const showToast = useCallback((msg: string) => setToast(msg), []);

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
    const pid = window.localStorage.getItem(pidKey) || "";
    setParticipantId(/^p1\./.test(pid) ? pid : "");
    setIdentityReadyRoom(normalizedRoomId);
    setWatchlistIds([]);
    try {
      const savedWatch = window.localStorage.getItem(`boundary-watchlist-${normalizedRoomId}`);
      if (savedWatch) {
        const parsed = JSON.parse(savedWatch);
        if (Array.isArray(parsed)) setWatchlistIds(parsed.filter((x): x is string => typeof x === "string").slice(0, 100));
      }
    } catch { /* ignore storage errors */ }
    prefsReadyRef.current = true;
    return attachAudioUnlockListeners();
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
    if (state.viewerSeatId) setViewerSeatId(state.viewerSeatId);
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
      window.localStorage.removeItem(`boundary-pid-${normalizedRoomId}`);
    }
    setParticipantId("");
    setViewerSeatId("");
    showToast(message || "Your session was revoked.");
  }, [normalizedRoomId, showToast]);

  const handleRoomDisbanded = useCallback((reason: string) => {
    setDisbandedReason(reason || "This open room was disbanded.");
  }, []);

  const { connected, busy, setBusy, emitWsOrRest, sendChatWsOrRest, emitRoomJoin } = useAuctionSocket({
    normalizedRoomId,
    participantId,
    enabled: identityReadyRoom === normalizedRoomId && room?.roomId===normalizedRoomId && room?.status!=="complete" && !requiresPasscode && !disbandedReason,
    applyRoomState,
    onViewerSeatId: setViewerSeatId,
    onSessionRevoked: handleSessionRevoked,
    onRoomDisbanded: handleRoomDisbanded,
    setRoom,
    getRoomState,
    showToast,
  });

  const fetchRoomSnapshot = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setNotFound(false);
    setDisbandedReason("");
    setStorageUnavailable(false);
    setLoadError("");
    setRequiresPasscode(false);
    try {
      const state = await api.room(normalizedRoomId);
      if (sequence !== loadSequence.current) return;
      applyRoomState(state);
      const firstOpen = state.teams.find((t) => !t.ownerParticipantId);
      if (firstOpen) setJoinTeam(firstOpen.code);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      if (err instanceof ApiError && err.requiresPasscode) {
        setRequiresPasscode(true);
      } else if (err instanceof ApiError && (err.status === 410 || err.disbanded)) {
        setDisbandedReason(err.message || "This open room was disbanded.");
      } else if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
      } else if (err instanceof ApiError && err.status === 503) {
        setStorageUnavailable(true);
        setLoadError(err.message || "Room storage is temporarily unavailable. Your seat is safe — please retry in a moment.");
      } else {
        setLoadError(err instanceof Error ? err.message : "Unable to reach the auction server.");
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [normalizedRoomId, applyRoomState]);

  useEffect(() => {
    // A successful create already returned the authorized snapshot. Render it
    // immediately; the socket join and disconnected polling reconcile fresh state.
    const created = takeCreatedRoom(normalizedRoomId);
    if (created) {
      applyRoomState(created);
      setRequiresPasscode(false);
      setLoading(false);
    } else {
      void fetchRoomSnapshot();
    }
    return () => { loadSequence.current++; };
  }, [normalizedRoomId, applyRoomState, fetchRoomSnapshot]);

  useEffect(() => {
    if (connected || !room || room.status==="complete") return;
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
      if (stopped || running) return;
      running = true;
      try {
        const state = await api.room(normalizedRoomId);
        if (!stopped) applyRoomState(state);
        failures = 0;
      } catch (err) {
        if (!stopped && err instanceof ApiError && (err.status === 410 || err.disbanded)) {
          setDisbandedReason(err.message || "This open room was disbanded.");
          stopped = true;
          return;
        }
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
  }, [connected, normalizedRoomId, Boolean(room), room?.status, applyRoomState, getRoomState]);

  const toggleWatchlist = useCallback(
    (playerId: string) => {
      setWatchlistIds((prev) => {
        const next = prev.includes(playerId) ? prev.filter((id) => id !== playerId) : [playerId, ...prev].slice(0, 100);
        try {
          window.localStorage.setItem(`boundary-watchlist-${normalizedRoomId}`, JSON.stringify(next));
        } catch { /* ignore storage errors */ }
        return next;
      });
    },
    [normalizedRoomId],
  );

  const poolRevision = room?.poolVersion ?? room?.version ?? 0;
  const shortlistKey=shortlistOnly?JSON.stringify(watchlistIds):"";
  const loadRoomPool = useCallback(async () => {
    const requestId = ++poolRequestRef.current;
    const cacheKey = JSON.stringify([normalizedRoomId,poolStatus,poolCategory,poolSearch.trim().toLowerCase(),poolSortBy,poolPage,poolSet,poolOrigin,poolCapped,shortlistOnly?watchlistIds:null]);
    const roomVer = poolRevision;
    const hit = poolCacheRef.current.get(cacheKey);
    if (hit && hit.version === roomVer && roomVer > 0) {
      poolCacheRef.current.delete(cacheKey);poolCacheRef.current.set(cacheKey,hit);
      setPoolData(hit.data);
      setPoolLoading(false);
      return;
    }
    setPoolLoading(true);
    try {
      const res = await api.roomPool(normalizedRoomId, {
        status: poolStatus,
        category: poolCategory,
        q: poolSearch.trim(),
        sortBy: poolSortBy,set:poolSet,origin:poolOrigin,capped:poolCapped,ids:shortlistOnly?watchlistIds:undefined,
        limit: 24,
        offset: poolPage * 24,
      });
      if(requestId!==poolRequestRef.current)return;
      if (poolCacheRef.current.size >= 40) {const first=poolCacheRef.current.keys().next().value;if(first!==undefined)poolCacheRef.current.delete(first);}
      const lastPage=Math.max(0,Math.ceil(res.total/24)-1);
      if(poolPage>lastPage){setPoolPage(lastPage);return;}
      poolCacheRef.current.set(cacheKey, { version: roomVer, data: res });
      if (requestId === poolRequestRef.current) setPoolData(res);
    } catch (error) {
      if (requestId === poolRequestRef.current) showToast(error instanceof Error ? error.message : "Pool unavailable.");
    } finally {
      if (requestId === poolRequestRef.current) setPoolLoading(false);
    }
  }, [normalizedRoomId, poolStatus, poolCategory, poolSearch, poolSortBy, poolPage, poolRevision, poolSet,poolOrigin,poolCapped,shortlistOnly,shortlistKey,showToast]);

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

  useEffect(() => {
    setPoolPage(0);
  }, [poolStatus, poolCategory, poolSearch,poolSortBy,poolSet,poolOrigin,shortlistOnly]);

  const poolActive = activeTab === "pool" || desktopSection === "pool";
  useEffect(() => {
    if (!poolActive) return;
    const t = window.setTimeout(() => void loadRoomPool(), poolSearch ? 180 : 0);
    return () => { window.clearTimeout(t); poolRequestRef.current++; };
  }, [poolActive, loadRoomPool, poolSearch]);

  const upcomingPreloadKey = useMemo(
    () =>
      (room?.upcomingPlayers || [])
        .slice(0, 4)
        .map((p) => `${p.id}:${p.primaryImage?.url || ""}`)
        .join("|"),
    [room?.upcomingPlayers],
  );

  useEffect(() => {
    const upcoming = room?.upcomingPlayers?.slice(0, 4) || [];
    for (const player of upcoming) {
      const src = resolvePlayerImageSrc(player.primaryImage?.url);
      if (!src || preloadedImagesRef.current.has(src)) continue;
      const img = new window.Image();
      img.decoding = "async";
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
    playAuctionSound(cue,muted||!audioReady);
    if(!muted&&(cue==="sold"||cue==="myBid")){try{window.navigator?.vibrate?.(cue==="sold"?[22,36,30]:14);}catch{}}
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
    const text = `Join my Cricket Auction War Room (${normalizedRoomId})! Pick your franchise & bid live: ${shareUrl}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }, [normalizedRoomId, shareUrl]);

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
    setBusy(true);
    try {
      const res = await api.logoutSession(normalizedRoomId);
      setParticipantId("");
      setViewerSeatId("");
      setControlsOpen(false);
      applyRoomState(res.state, true);
      showToast("Signed out of your franchise session.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not sign out.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeParticipant = async (seatId: string, name: string) => {
    setBusy(true);
    try {
      const res = await api.revokeParticipantSession(normalizedRoomId, seatId);
      applyRoomState(res.state, true);
      showToast(`Revoked ${name}'s session.`);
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
  const bidBlockReason = !myTeam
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
    normalizedRoomId, theme, setTheme, muted, setMuted, room, loading, notFound, disbandedReason, storageUnavailable, loadError, requiresPasscode, passcodeInput, setPasscodeInput, unlockBusy, unlockError, handleUnlockRoom, connected,
    clockOffsetMs, participantId, joinName, setJoinName, joinTeam, setJoinTeam, joinBusy,
    newTeamCode, setNewTeamCode, newTeamName, setNewTeamName, newTeamColor, setNewTeamColor,
    busy, setBusy, applyRoomState, activeTab, setActiveTab, desktopSection, setDesktopSection,
    inspectedTeamCode, setInspectedTeamCode, inspectedTeam, chatText, setChatText,
    expandedTeams, setExpandedTeams, squadFilter, setSquadFilter,
    poolStatus, setPoolStatus, poolCategory, setPoolCategory, poolSearch, setPoolSearch, poolSortBy, setPoolSortBy, poolPage, setPoolPage,
    watchlistIds, toggleWatchlist,
    poolData, poolLoading,poolSet,setPoolSet,poolOrigin,setPoolOrigin,poolCapped,setPoolCapped,shortlistOnly,setShortlistOnly, tradeDraftPlayerId, setTradeDraftPlayerId, openSellPlayerInTradeDesk, openTradeCount,
    insightTeamCode, setInsightTeamCode, dossierPlayer, setDossierPlayer,
    mediaModalQuery, setMediaModalQuery, controlsOpen, setControlsOpen, toast, showToast, copied,
    fetchRoomSnapshot, loadRoomPool, openFullPool, myParticipant, myTeam, isHost, teamLookup,
    shareUrl, copyText, shareWhatsApp, handleJoinTeam, handleSignOutSession, handleRevokeParticipant, handleVoteKick, emitWsOrRest, handleAddTeamInRoom, updateBidTimer,
    handleBid, sendChat, auction, nextBidLakh, incrementLabel, myOverseas, maxSafeBidLakh,
    liveStats, showMobileDock, isLeadingBid, bidBlockReason, claimedCount, spectatorCount: room?.spectatorCount ?? 0, leadingTeamObj,
    leadingMeta, myMeta, feedItems, activePlayer, nextUpPlayer, nextUpImg, managerInitials,
  };
}

export type AuctionRoomController = ReturnType<typeof useAuctionRoom>;
