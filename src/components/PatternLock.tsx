import React, { useState, useRef, useEffect, useCallback } from 'react';

interface PatternLockProps {
  onComplete: (pattern: number[]) => void;
  isError?: boolean;
  disabled?: boolean;
  size?: number; // size in pixels (default 280)
}

interface Point {
  x: number;
  y: number;
}

// Android Pattern Lock Intermediate Bridge Table (3x3 grid)
// When swiping across two collinear nodes, automatically bridges the center node if not already selected
const INTERMEDIATE_BRIDGES: Record<string, number> = {
  '0-2': 1, '2-0': 1,
  '0-6': 3, '6-0': 3,
  '0-8': 4, '8-0': 4,
  '2-6': 4, '6-2': 4,
  '2-8': 5, '8-2': 5,
  '6-8': 7, '8-6': 7,
  '1-7': 4, '7-1': 4,
  '3-5': 4, '5-3': 4,
};

export const PatternLock: React.FC<PatternLockProps> = ({
  onComplete,
  isError = false,
  disabled = false,
  size = 280,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [selectedDots, setSelectedDots] = useState<number[]>([]);
  const selectedDotsRef = useRef<number[]>([]);
  const [currentPos, setCurrentPos] = useState<Point | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const isDrawingRef = useRef(false);

  // Exact 3x3 layout with balanced padding
  const padding = size * 0.18; // ~50.4px on 280px
  const gridStep = (size - 2 * padding) / 2; // ~89.6px on 280px

  const dotCenters: Point[] = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const col = index % 3;
    return {
      x: padding + col * gridStep,
      y: padding + row * gridStep,
    };
  });

  // Strict hit radius: 24px radius leaves a 41px deadzone between nodes
  const hitRadius = 24;

  const getDotAt = useCallback(
    (x: number, y: number): number | null => {
      for (let i = 0; i < dotCenters.length; i++) {
        const dot = dotCenters[i];
        const dist = Math.hypot(dot.x - x, dot.y - y);
        if (dist <= hitRadius) {
          return i;
        }
      }
      return null;
    },
    [dotCenters, hitRadius]
  );

  const vibrate = (ms: number) => {
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch {}
    }
  };

  // Clear when error state is cleared or on explicit error
  useEffect(() => {
    if (isError) {
      const timer = setTimeout(() => {
        selectedDotsRef.current = [];
        setSelectedDots([]);
        setCurrentPos(null);
      }, 700);
      return () => clearTimeout(timer);
    }
  }, [isError]);

  // Keep ref in sync with latest props
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  // Rock-solid Native Touch & Pointer Event Handlers attached to window during drag
  // This guarantees that touch-up / pointer-up is NEVER swallowed by mobile Chrome/Brave.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const getRelativeCoords = (clientX: number, clientY: number): Point | null => {
      if (!containerRef.current) return null;
      const rect = containerRef.current.getBoundingClientRect();
      return {
        x: clientX - rect.left,
        y: clientY - rect.top,
      };
    };

    const handleStart = (clientX: number, clientY: number, e: Event) => {
      if (disabledRef.current) return;
      if (e.cancelable) e.preventDefault();

      const coords = getRelativeCoords(clientX, clientY);
      if (!coords) return;

      isDrawingRef.current = true;
      setIsDrawing(true);
      selectedDotsRef.current = [];
      setSelectedDots([]);
      setCurrentPos(coords);

      const dot = getDotAt(coords.x, coords.y);
      if (dot !== null) {
        selectedDotsRef.current = [dot];
        setSelectedDots([dot]);
        vibrate(12);
      }
    };

    const handleMove = (clientX: number, clientY: number, e: Event) => {
      if (!isDrawingRef.current || disabledRef.current) return;
      if (e.cancelable) e.preventDefault();

      const coords = getRelativeCoords(clientX, clientY);
      if (!coords) return;
      setCurrentPos(coords);

      const dot = getDotAt(coords.x, coords.y);
      if (dot !== null && !selectedDotsRef.current.includes(dot)) {
        const lastDot =
          selectedDotsRef.current.length > 0
            ? selectedDotsRef.current[selectedDotsRef.current.length - 1]
            : null;

        let next = [...selectedDotsRef.current];

        // Check if an intermediate collinear dot should be bridged automatically
        if (lastDot !== null) {
          const bridgeKey = `${lastDot}-${dot}`;
          const intermediate = INTERMEDIATE_BRIDGES[bridgeKey];
          if (intermediate !== undefined && !next.includes(intermediate)) {
            next.push(intermediate);
          }
        }

        next.push(dot);
        selectedDotsRef.current = next;
        setSelectedDots(next);
        vibrate(15);
      }
    };

    const handleEnd = (e: Event) => {
      if (!isDrawingRef.current) return;
      if (e.cancelable) e.preventDefault();

      isDrawingRef.current = false;
      setIsDrawing(false);
      setCurrentPos(null);

      const completed = [...selectedDotsRef.current];
      if (completed.length > 0) {
        onCompleteRef.current(completed);
      }
    };

    // Native Touch Listeners with non-passive preventDefault
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        handleStart(t.clientX, t.clientY, e);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length > 0) {
        const t = e.touches[0];
        handleMove(t.clientX, t.clientY, e);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      handleEnd(e);
    };

    const onTouchCancel = (e: TouchEvent) => {
      handleEnd(e);
    };

    // Native Mouse Listeners (for desktop interaction)
    const onMouseDown = (e: MouseEvent) => {
      handleStart(e.clientX, e.clientY, e);
    };

    const onMouseMove = (e: MouseEvent) => {
      handleMove(e.clientX, e.clientY, e);
    };

    const onMouseUp = (e: MouseEvent) => {
      handleEnd(e);
    };

    // Attach start listener directly to container with passive: false
    container.addEventListener('touchstart', onTouchStart, { passive: false });
    container.addEventListener('mousedown', onMouseDown);

    // Attach move & end to window so dragging or releasing outside the container is 100% captured
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: false });
    window.addEventListener('touchcancel', onTouchCancel, { passive: false });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchCancel);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };
  }, [getDotAt]);

  const strokeColor = isError ? '#EF4444' : '#10B981';

  return (
    <div
      ref={containerRef}
      className={`relative select-none touch-none mx-auto cursor-pointer rounded-3xl p-0 transition-all duration-200 ${
        isError ? 'animate-shake' : ''
      }`}
      style={{ width: size, height: size, touchAction: 'none' }}
    >
      {/* SVG Connecting Lines with glowing filter */}
      <svg
        className="absolute inset-0 pointer-events-none"
        width={size}
        height={size}
        style={{ pointerEvents: 'none' }}
      >
        <defs>
          <filter id="patternGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3" result="blur" />
            <feComposite in="SourceGraphic" in2="blur" operator="over" />
          </filter>
        </defs>

        {/* Lines between connected dots */}
        {selectedDots.map((dotIndex, i) => {
          if (i === 0) return null;
          const prev = dotCenters[selectedDots[i - 1]];
          const curr = dotCenters[dotIndex];
          return (
            <line
              key={`line-${i}`}
              x1={prev.x}
              y1={prev.y}
              x2={curr.x}
              y2={curr.y}
              stroke={strokeColor}
              strokeWidth="4"
              strokeLinecap="round"
              filter="url(#patternGlow)"
              className="transition-colors duration-200"
            />
          );
        })}

        {/* Dynamic active line from last dot to current pointer */}
        {isDrawing && selectedDots.length > 0 && currentPos && !isError && (
          <line
            x1={dotCenters[selectedDots[selectedDots.length - 1]].x}
            y1={dotCenters[selectedDots[selectedDots.length - 1]].y}
            x2={currentPos.x}
            y2={currentPos.y}
            stroke="#10B981"
            strokeWidth="3.5"
            strokeLinecap="round"
            opacity="0.85"
            filter="url(#patternGlow)"
          />
        )}
      </svg>

      {/* 9 Grid Nodes */}
      {dotCenters.map((center, index) => {
        const isSelected = selectedDots.includes(index);
        return (
          <div
            key={`dot-${index}`}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex items-center justify-center pointer-events-none"
            style={{
              left: center.x,
              top: center.y,
              width: 52,
              height: 52,
            }}
          >
            {/* Outer halo when active */}
            <div
              className={`w-full h-full rounded-full transition-all duration-150 flex items-center justify-center ${
                isSelected
                  ? isError
                    ? 'bg-rose-500/20 scale-100 ring-2 ring-rose-500/50 shadow-lg shadow-rose-500/30'
                    : 'bg-emerald-500/20 scale-100 ring-2 ring-emerald-400/50 shadow-lg shadow-emerald-500/30'
                  : 'scale-75'
              }`}
            >
              {/* Inner Dot */}
              <div
                className={`rounded-full transition-all duration-150 ${
                  isSelected
                    ? isError
                      ? 'w-4 h-4 bg-rose-500 shadow-md shadow-rose-500/60 scale-110'
                      : 'w-4 h-4 bg-emerald-400 shadow-md shadow-emerald-400/60 scale-110'
                    : 'w-3 h-3 bg-slate-500/70 dark:bg-slate-600/80'
                }`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
