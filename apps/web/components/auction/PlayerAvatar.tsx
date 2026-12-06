"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { resolvePlayerImageSrc, resolveStockPlayerImageSrc } from "../../lib/api";

/**
 * Reusable player thumbnail avatar with automatic fallback from verified player portrait
 * to the bespoke "No Image Available" stock portrait, and initials only as a last resort.
 */
export function PlayerAvatar({
  playerName,
  imageUrl,
  className = "",
  fallbackClassName = "",
  style,
  alt,
  decorative = false,
  loading = "lazy",
}: {
  playerName: string;
  imageUrl?: string | null;
  className?: string;
  fallbackClassName?: string;
  style?: CSSProperties;
  alt?: string;
  decorative?: boolean;
  loading?: "eager" | "lazy";
}) {
  const primarySrc = resolvePlayerImageSrc(imageUrl);
  const stockSrc = resolveStockPlayerImageSrc();
  const [stage, setStage] = useState<"primary" | "stock" | "initials">(primarySrc ? "primary" : "stock");

  useEffect(() => {
    setStage(primarySrc ? "primary" : "stock");
  }, [primarySrc]);

  if (stage === "initials") {
    return (
      <span
        className={fallbackClassName || className}
        style={{ display: "inline-grid", placeItems: "center", fontWeight: 800, ...style }}
        aria-hidden={decorative || undefined}
      >
        {playerName.slice(0, 2).toUpperCase()}
      </span>
    );
  }

  const activeSrc = stage === "primary" ? primarySrc : stockSrc;
  const imgAlt = decorative ? "" : alt || (stage === "stock" ? `${playerName} — No image available` : playerName);

  return (
    <img
      src={activeSrc}
      alt={imgAlt}
      className={className}
      style={style}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      aria-hidden={decorative || undefined}
      onError={() => {
        setStage((prev) => (prev === "primary" ? "stock" : "initials"));
      }}
    />
  );
}
