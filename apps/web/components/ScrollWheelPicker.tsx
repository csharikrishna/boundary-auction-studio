"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";

const WHEEL_ITEM_HEIGHT = 34;

interface AppleScrollWheelProps {
  options: number[];
  value: number;
  onChange: (next: number) => void;
  unitLabel: string;
  formatValue?: (n: number) => string;
  disabled?: boolean;
  ariaLabel: string;
}

export function AppleScrollWheel({
  options,
  value,
  onChange,
  unitLabel,
  formatValue,
  disabled = false,
  ariaLabel,
}: AppleScrollWheelProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const lockRef = useRef(false);
  const settleRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const selectedIndex = Math.max(0, options.indexOf(value));
  const [visualIndex, setVisualIndex] = useState(selectedIndex);

  const syncPosition = (el: HTMLDivElement | null) => {
    if (!el || el.clientHeight === 0) return;
    const targetTop = selectedIndex * WHEEL_ITEM_HEIGHT;
    if (Math.abs(el.scrollTop - targetTop) > 2) {
      lockRef.current = true;
      el.scrollTop = targetTop;
      window.setTimeout(() => {
        lockRef.current = false;
      }, 60);
    }
  };

  useEffect(() => {
    setVisualIndex(selectedIndex);
    const el = scrollerRef.current;
    syncPosition(el);
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncPosition(el));
    ro.observe(el);
    return () => ro.disconnect();
  }, [selectedIndex]);

  useEffect(() => {
    return () => {
      if (settleRef.current) window.clearTimeout(settleRef.current);
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleScroll = () => {
    const el = scrollerRef.current;
    if (!el || lockRef.current || disabled) return;

    if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      const idx = Math.min(options.length - 1, Math.max(0, Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT)));
      setVisualIndex(idx);
    });

    if (settleRef.current) window.clearTimeout(settleRef.current);
    settleRef.current = window.setTimeout(() => {
      const idx = Math.min(options.length - 1, Math.max(0, Math.round(el.scrollTop / WHEEL_ITEM_HEIGHT)));
      const nextVal = options[idx];
      if (nextVal !== undefined && nextVal !== value) onChange(nextVal);
    }, 45);
  };

  const scrollToOption = (idx: number) => {
    if (disabled) return;
    const nextVal = options[idx];
    if (nextVal === undefined) return;
    setVisualIndex(idx);
    const el = scrollerRef.current;
    if (el) {
      lockRef.current = true;
      el.scrollTo({ top: idx * WHEEL_ITEM_HEIGHT, behavior: "smooth" });
      window.setTimeout(() => {
        lockRef.current = false;
      }, 220);
    }
    if (nextVal !== value) onChange(nextVal);
  };

  return (
    <div className="ios-wheel-col">
      <div
        ref={scrollerRef}
        className="ios-wheel-scroller"
        onScroll={handleScroll}
        role="listbox"
        aria-label={ariaLabel}
      >
        <div className="ios-wheel-spacer" aria-hidden="true" />
        {options.map((opt, idx) => {
          const dist = Math.abs(idx - visualIndex);
          return (
            <button
              key={opt}
              type="button"
              role="option"
              aria-selected={idx === visualIndex}
              disabled={disabled}
              onClick={() => scrollToOption(idx)}
              className={`ios-wheel-item ${dist === 0 ? "selected" : dist === 1 ? "near" : ""}`}
            >
              {formatValue ? formatValue(opt) : opt}
            </button>
          );
        })}
        <div className="ios-wheel-spacer" aria-hidden="true" />
      </div>
      <span className="ios-wheel-unit" aria-hidden="true">
        {unitLabel}
      </span>
    </div>
  );
}

interface SmoothScrubSliderProps {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
  readout: string;
  ticks: string[];
  ariaLabel: string;
  disabled?: boolean;
}

export function SmoothScrubSlider({
  min,
  max,
  step,
  value,
  onChange,
  readout,
  ticks,
  ariaLabel,
  disabled = false,
}: SmoothScrubSliderProps) {
  const clamped = Math.min(max, Math.max(min, value));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;

  return (
    <div className={`timer-scrub-row ${disabled ? "is-disabled" : ""}`}>
      <button
        type="button"
        className="timer-step-btn"
        disabled={disabled || clamped <= min}
        onClick={() => onChange(Math.max(min, clamped - step))}
        aria-label={`Decrease ${ariaLabel}`}
      >
        <Minus size={12} />
      </button>

      <div className="timer-range-track-wrap">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={clamped}
          disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))}
          className="smooth-scrub-input"
          style={{ "--fill-pct": `${pct.toFixed(1)}%` } as React.CSSProperties}
          aria-label={ariaLabel}
        />
        <div className="timer-scale-ticks" aria-hidden="true">
          {ticks.map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="timer-step-btn"
        disabled={disabled || clamped >= max}
        onClick={() => onChange(Math.min(max, clamped + step))}
        aria-label={`Increase ${ariaLabel}`}
      >
        <Plus size={12} />
      </button>

      <span className="timer-readout-pill">{readout}</span>
    </div>
  );
}
