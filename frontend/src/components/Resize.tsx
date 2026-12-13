import { useState } from "react";
export function usePanel(
  initial: number,
  min: number,
  max: number,
  label: string,
  right = false,
) {
  const [width, setWidth] = useState(initial);
  const adjust = (v: number) => setWidth(Math.max(min, Math.min(max, v)));
  const direction = right ? -1 : 1;
  const handle = (
    <div
      className={"resize " + (right ? "left" : "right")}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.dataset.start = String(e.clientX);
        e.currentTarget.dataset.width = String(width);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          adjust(
            Number(e.currentTarget.dataset.width) +
              direction * (e.clientX - Number(e.currentTarget.dataset.start)),
          );
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          adjust(width + direction * (e.key === "ArrowRight" ? 16 : -16));
        }
      }}
    />
  );
  return { width, handle };
}
