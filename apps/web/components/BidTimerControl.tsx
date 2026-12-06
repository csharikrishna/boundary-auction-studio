"use client";

import { AppleScrollWheel, SmoothScrubSlider } from "./ScrollWheelPicker";

const TIMER_VALUES = Array.from({ length: 56 }, (_, idx) => idx + 5);

interface BidTimerControlProps {
  value: number;
  onChange: (nextSeconds: number) => void;
  disabled?: boolean;
  label?: string;
}

export function BidTimerControl({ value, onChange, disabled = false, label }: BidTimerControlProps) {
  const clamped = Math.min(60, Math.max(5, Math.round(value || 10)));

  return (
    <div className={`timer-control-wrap ${disabled ? "is-disabled" : ""}`}>
      <div className="timer-desktop-scrub">
        <SmoothScrubSlider
          min={5}
          max={60}
          step={1}
          value={clamped}
          onChange={onChange}
          readout={`${clamped}s`}
          ticks={["5s", "15s", "30s", "45s", "60s"]}
          ariaLabel={label || "Bid timer duration in seconds"}
          disabled={disabled}
        />
      </div>

      <div className="timer-mobile-wheel-shell">
        <div className="ios-wheel-deck single">
          <div className="ios-wheel-center-pill" aria-hidden="true" />
          <AppleScrollWheel
            options={TIMER_VALUES}
            value={clamped}
            onChange={onChange}
            unitLabel="SEC"
            disabled={disabled}
            ariaLabel={label || "Bid timer seconds"}
          />
        </div>
      </div>
    </div>
  );
}
