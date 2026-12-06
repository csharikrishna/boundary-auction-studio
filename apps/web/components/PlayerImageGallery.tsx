"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { ExternalLink } from "lucide-react";
import { API_URL, resolvePlayerImageSrc, resolveStockPlayerImageSrc } from "../lib/api";
import type { PlayerImageCollection } from "../lib/types";

export default function PlayerImageGallery({
  playerId,
  playerName,
  refreshKey = 0,
}: {
  playerId: string;
  playerName: string;
  refreshKey?: number;
}) {
  const [collection, setCollection] = useState<PlayerImageCollection | null>(null);
  const [selected, setSelected] = useState(0);
  const [failedSources, setFailedSources] = useState<string[]>([]);

  useEffect(() => {
    const controller = new AbortController();
    setCollection(null);
    setSelected(0);
    setFailedSources([]);
    fetch(`${API_URL}/api/players/${encodeURIComponent(playerId)}/images`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Image lookup failed")))
      .then((payload: PlayerImageCollection) => setCollection(payload))
      .catch((error: unknown) => { if (!(error instanceof Error && error.name === "AbortError")) setCollection({ playerId, playerName, status: "pending", images: [] }); });
    return () => controller.abort();
  }, [playerId, playerName, refreshKey]);

  // Surface reusable-licensed assets, locally cached files, or attributed TheSportsDB previews.
  const images = (collection?.images || []).filter((image) => image.verifiedLicense || image.localUrl || image.provider === "TheSportsDB").slice(0, 5);
  const requiresReview = (collection?.images?.length || 0) > 0 && images.length === 0;
  const available = images.filter((image) => !failedSources.includes(resolvePlayerImageSrc(image.localUrl || image.previewUrl)));
  const current = available.find((image) => image.rank === (images[selected]?.rank ?? -1)) || available[0];
  const heroUrl = resolvePlayerImageSrc(current?.localUrl || current?.previewUrl);
  const currentIndex = current ? images.findIndex((image) => image.rank === current.rank) : -1;

  const handleGalleryKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (!available.length) return;
    event.preventDefault();
    const availableIndexes = images
      .map((image, index) => ({ image, index }))
      .filter(({ image }) => !failedSources.includes(resolvePlayerImageSrc(image.localUrl || image.previewUrl)))
      .map(({ index }) => index);
    const position = Math.max(0, availableIndexes.indexOf(currentIndex));
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextPosition = (position + delta + availableIndexes.length) % availableIndexes.length;
    setSelected(availableIndexes[nextPosition]);
  };

  return (
    <div className="player-image-gallery" aria-label={`${playerName} player image gallery`} onKeyDown={handleGalleryKeyDown}>
      <div className={`player-gallery-hero ${heroUrl ? "has-photo" : "has-photo stock-fallback"}`}>
        {heroUrl ? (
          <img src={heroUrl} alt={`${playerName} portrait`} loading="eager" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedSources((items) => items.includes(heroUrl) ? items : [...items, heroUrl])}/>
        ) : (
          <img src={resolveStockPlayerImageSrc()} alt={`${playerName} — No image available`} loading="eager" decoding="async" />
        )}
        <span className="player-gallery-count" aria-live="polite">{currentIndex >= 0 ? `${String(currentIndex + 1).padStart(2, "0")} / ${String(images.length).padStart(2, "0")}` : requiresReview ? "STOCK (REVIEW)" : "STOCK IMAGE"}</span>
      </div>
      <div className="player-gallery-thumbs" aria-label="Choose player photo">
        {Array.from({ length: 5 }, (_, index) => {
          const image = images[index];
          const thumbUrl = resolvePlayerImageSrc(image?.localUrl || image?.previewUrl);
          const unavailable = !image || failedSources.includes(thumbUrl || "");
          return (
            <button
              type="button"
              key={`${playerId}-image-${index}`}
              className={`player-gallery-thumb ${current?.rank === image?.rank ? "selected" : ""} ${unavailable ? "empty" : ""}`}
              disabled={unavailable}
              onClick={() => setSelected(index)}
              aria-pressed={Boolean(image && current?.rank === image.rank)}
              aria-label={image ? `Show image ${index + 1} of ${playerName}` : `Image ${index + 1} not yet available`}
              title={image ? `${image.sourceName} · ${image.license}` : "Image not yet available"}
            >
              {thumbUrl && !unavailable ? <img src={thumbUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailedSources((items) => items.includes(thumbUrl) ? items : [...items, thumbUrl])}/> : <span>{String(index + 1).padStart(2, "0")}</span>}
            </button>
          );
        })}
      </div>
      <div className="player-gallery-credit">
        {current ? (
          <>
            <span title={current.license}>{current.verifiedLicense ? "LICENSED SOURCE" : "SOURCE REVIEW"}</span>
            {current.sourceUrl && <a href={current.sourceUrl} target="_blank" rel="noreferrer" title={`${current.sourceName}: ${current.license}`}>SOURCE <ExternalLink size={10}/></a>}
          </>
        ) : <span>{requiresReview ? "PHOTO CANDIDATES REQUIRE LICENSE REVIEW" : collection?.status === "failed" ? "NO MATCHING PHOTO FOUND" : "UP TO 5 PLAYER PHOTOS"}</span>}
      </div>
      {current && <div className="player-gallery-attribution" title={`${current.attribution || "Creator not listed"} · ${current.license}`}>{current.attribution || "Creator attribution not supplied"}</div>}
    </div>
  );
}
