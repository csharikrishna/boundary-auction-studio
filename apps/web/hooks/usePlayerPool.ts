"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type { QueueCategoryFilter } from "../lib/squadUtils";
import type { RoomPoolResponse } from "../lib/types";
import { ScopedPoolCache, poolCredentialScope } from "../lib/scopedPoolCache";

interface PlayerPoolOptions {
  roomId: string;
  participantId: string;
  enabled: boolean;
  active: boolean;
  revision: number;
  showToast(message: string): void;
}

/** Owns pool filters, pagination, shortlist, cache and request lifecycle. */
export function usePlayerPool({ roomId, participantId, enabled, active, revision, showToast }: PlayerPoolOptions) {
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
  const [result, setResult] = useState<{ scope: string; data: RoomPoolResponse } | null>(null);
  const [poolLoading, setPoolLoading] = useState(false);
  const requests = useRef(new ScopedPoolCache<RoomPoolResponse>());
  const identityScope = JSON.stringify([roomId, participantId, enabled]);
  const scopeRef = useRef(identityScope);
  scopeRef.current = identityScope;

  useEffect(() => {
    setWatchlistIds([]);
    try {
      const saved = window.localStorage.getItem(`boundary-watchlist-${roomId}`);
      const parsed = saved ? JSON.parse(saved) : [];
      if (Array.isArray(parsed)) setWatchlistIds(parsed.filter((x): x is string => typeof x === "string").slice(0, 100));
    } catch { /* unavailable browser storage must not block the pool */ }
  }, [roomId]);

  const toggleWatchlist = useCallback((playerId: string) => {
    setWatchlistIds(prev => {
      const next = prev.includes(playerId) ? prev.filter(id => id !== playerId) : [playerId, ...prev].slice(0, 100);
      try { window.localStorage.setItem(`boundary-watchlist-${roomId}`, JSON.stringify(next)); } catch {}
      return next;
    });
  }, [roomId]);

  const shortlistKey = shortlistOnly ? JSON.stringify(watchlistIds) : "";
  const loadRoomPool = useCallback(async () => {
    if (!enabled) return;
    const credentials = () => poolCredentialScope(roomId, window.localStorage, window.sessionStorage);
    const scope = JSON.stringify([identityScope, credentials()]);
    const request = requests.current.begin(scope);
    const key = JSON.stringify([poolStatus, poolCategory, poolSearch.trim().toLowerCase(), poolSortBy, poolPage, poolSet, poolOrigin, poolCapped, shortlistKey]);
    const current = () => scopeRef.current === identityScope &&
      scope === JSON.stringify([identityScope, credentials()]) &&
      requests.current.isCurrent(request);
    const hit = requests.current.get(request, key, revision);
    if (hit) {
      setResult({ scope: identityScope, data: hit });
      setPoolLoading(false);
      return;
    }
    setPoolLoading(true);
    try {
      const response = await api.roomPool(roomId, {
        status: poolStatus, category: poolCategory, q: poolSearch.trim(),
        sortBy: poolSortBy, set: poolSet, origin: poolOrigin, capped: poolCapped,
        ids: shortlistOnly ? JSON.parse(shortlistKey) as string[] : undefined,
        limit: 24, offset: poolPage * 24,
      });
      if (!current()) return;
      const lastPage = Math.max(0, Math.ceil(response.total / 24) - 1);
      if (poolPage > lastPage) { setPoolPage(lastPage); return; }
      requests.current.put(request, key, revision, response);
      setResult({ scope: identityScope, data: response });
    } catch (error) {
      if (current()) showToast(error instanceof Error ? error.message : "Pool unavailable.");
    } finally {
      if (current()) setPoolLoading(false);
    }
  }, [roomId, enabled, identityScope, revision, poolStatus, poolCategory, poolSearch, poolSortBy, poolPage, poolSet, poolOrigin, poolCapped, shortlistOnly, shortlistKey, showToast]);

  useEffect(() => { setPoolPage(0); }, [roomId, poolStatus, poolCategory, poolSearch, poolSortBy, poolSet, poolOrigin, poolCapped, shortlistOnly, shortlistKey]);
  useEffect(() => {
    requests.current.invalidate();
    setPoolLoading(false);
    if (!enabled || !active) return;
    const timer = window.setTimeout(() => void loadRoomPool(), poolSearch ? 180 : 0);
    return () => { window.clearTimeout(timer); requests.current.invalidate(); };
  }, [enabled, active, loadRoomPool, poolSearch]);

  return {
    poolStatus, setPoolStatus, poolCategory, setPoolCategory, poolSearch, setPoolSearch,
    poolSortBy, setPoolSortBy, poolPage, setPoolPage, poolSet, setPoolSet,
    poolOrigin, setPoolOrigin, poolCapped, setPoolCapped, shortlistOnly, setShortlistOnly,
    watchlistIds, toggleWatchlist, poolData: enabled && result?.scope === identityScope ? result.data : null,
    poolLoading, loadRoomPool,
  };
}
