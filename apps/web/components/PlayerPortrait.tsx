"use client";

import { useEffect, useState } from "react";
import { ExternalLink, User } from "lucide-react";
import { resolveApiUrl, resolvePlayerImageSrc, resolveStockPlayerImageSrc } from "../lib/api";
import { edgeRequest } from "../lib/apiTransport";
import type { PlayerImageAsset, PlayerImageCollection, PlayerPrimaryImage } from "../lib/types";

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
}

export default function PlayerPortrait({
  playerId,
  playerName,
  role,
  primaryImage,
}: {
  playerId: string;
  playerName: string;
  role: string;
  primaryImage?: PlayerPrimaryImage | null;
}) {
  const [fallbackCollection, setFallbackCollection] = useState<PlayerImageCollection | null>(null);
  const [failedUrls, setFailedUrls] = useState<string[]>([]);
  const [stockFailed, setStockFailed] = useState(false);

  useEffect(() => {
    setFallbackCollection(null);
    setFailedUrls([]);
    setStockFailed(false);
    if (primaryImage?.url) return;

    const controller = new AbortController();
    edgeRequest<PlayerImageCollection>(`/api/players/${encodeURIComponent(playerId)}/images`, controller.signal)
      .then((payload: PlayerImageCollection) => { if (!controller.signal.aborted) setFallbackCollection(payload); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
          setFallbackCollection({ playerId, playerName, status: "failed", images: [] });
        }
      });
    return () => controller.abort();
  }, [playerId, playerName, primaryImage?.url]);

  let activeUrl = "";
  let activeSourceUrl = "";
  let activeProvider = "";
  let activeAttribution = "";
  let isCutout = false;

  const primaryCandidates = primaryImage?.url ? [resolvePlayerImageSrc(primaryImage.url), ...(primaryImage.url.startsWith("/player-images/") ? [`${resolveApiUrl()}${primaryImage.url}`] : [])] : [];
  const primarySrc = primaryCandidates.find(url => url && !failedUrls.includes(url));
  if (primaryImage?.url && primarySrc) {
    activeUrl = primarySrc;
    activeSourceUrl = primaryImage.sourceUrl;
    activeProvider = primaryImage.provider;
    activeAttribution = primaryImage.attribution;
    isCutout = Boolean(primaryImage.isCutout);
  } else {
    const candidates: PlayerImageAsset[] = (fallbackCollection?.images || []).filter(
      (img) => img.verifiedLicense || img.localUrl || img.provider === "TheSportsDB",
    );
    const usable = candidates.find((img) => {
      const url = resolvePlayerImageSrc(img.localUrl || img.previewUrl);
      return Boolean(url) && !failedUrls.includes(url);
    });
    if (usable) {
      activeUrl = resolvePlayerImageSrc(usable.localUrl || usable.previewUrl);
      activeSourceUrl = usable.sourceUrl;
      activeProvider = usable.provider;
      activeAttribution = usable.attribution;
      isCutout = usable.title.toLowerCase().includes("(cutout)");
    }
  }

  const stockUrl = resolveStockPlayerImageSrc();
  const usingStockFallback = !activeUrl && !stockFailed;
  const displayUrl = activeUrl || (usingStockFallback ? stockUrl : "");
  const providerLabel = activeUrl
    ? activeProvider === "TheSportsDB"
      ? "TheSportsDB"
      : activeProvider.startsWith("Admin")
        ? "Admin Photo"
        : "Wikimedia"
    : "Stock Image";

  return (
    <div className="arena-portrait">
      <div
        className={`arena-portrait-frame ${activeUrl ? "has-photo" : usingStockFallback ? "has-photo stock-fallback" : "no-photo"} ${isCutout ? "cutout" : ""}`}
      >
        {displayUrl ? (
          <img
            src={displayUrl}
            alt={activeUrl ? playerName : `${playerName} — No image available`}
            loading="eager"
            decoding="async"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            onError={() => {
              if (activeUrl) {
                setFailedUrls((prev) => (prev.includes(activeUrl) ? prev : [...prev, activeUrl]));
              } else {
                setStockFailed(true);
              }
            }}
          />
        ) : (
          <div className="arena-portrait-fallback">
            <User size={24} />
            <strong>{initials(playerName)}</strong>
            <span>{role.toUpperCase()}</span>
          </div>
        )}
      </div>
      {displayUrl && (
        <div className="arena-portrait-credit">
          {activeUrl && activeSourceUrl && !activeSourceUrl.startsWith("/player-images/") ? (
            <a href={activeSourceUrl} target="_blank" rel="noreferrer" title={activeAttribution || activeProvider}>
              <span>{providerLabel}</span>
              <ExternalLink size={9} />
            </a>
          ) : (
            <span title={activeUrl ? activeAttribution || providerLabel : "Generated Stock Placeholder"}>{providerLabel}</span>
          )}
        </div>
      )}
    </div>
  );
}
