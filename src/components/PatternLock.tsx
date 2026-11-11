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

  // Calculate 9 dot centers based on size
  const padding = size * 0.16;
  const gridStep = (size - 2 * padding) / 2;

  const dotCenters: Point[] = Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3);
    const col = index % 3;
    return {
      x: padding + col * gridStep,
      y: padding + row * gridStep,
    };
  });

  const getDotUnderPosition = useCallback(
    (clientX: number, clientY: number): number | null => {
      if (!containerRef.current) return null;
      const rect = containerRef.current.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      const hitRadius = gridStep * 0.45;
      for (let i = 0; i < dotCenters.length; i++) {
        const dot = dotCenters[i];
        const dist = Math.hypot(dot.x - x, dot.y - y);
        if (dist <= hitRadius) {
          return i;
        }
      }
      return null;
    },
    [dotCenters, gridStep]
  );

  const handleStart = (clientX: number, clientY: number) => {
    if (disabled) return;
    isDrawingRef.current = true;
    setIsDrawing(true);

    const dot = getDotUnderPosition(clientX, clientY);
    if (dot !== null) {
      selectedDotsRef.current = [dot];
      setSelectedDots([dot]);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(12);
      }
    } else {
      selectedDotsRef.current = [];
      setSelectedDots([]);
    }

    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setCurrentPos({ x: clientX - rect.left, y: clientY - rect.top });
    }
  };

  const handleMove = (clientX: number, clientY: number) => {
    if (!isDrawingRef.current || disabled) return;

    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setCurrentPos({ x: clientX - rect.left, y: clientY - rect.top });
    }

    const dot = getDotUnderPosition(clientX, clientY);
    if (dot !== null && !selectedDotsRef.current.includes(dot)) {
      const nextDots = [...selectedDotsRef.current, dot];
      selectedDotsRef.current = nextDots;
      setSelectedDots(nextDots);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(15);
      }
    }
  };

  const handleEnd = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    setIsDrawing(false);
    setCurrentPos(null);

    const completed = [...selectedDotsRef.current];
    if (completed.length > 0) {
      onComplete(completed);
      // Immediately reset internal drawn dots so no frozen lines remain on screen
      setTimeout(() => {
        selectedDotsRef.current = [];
        setSelectedDots([]);
      }, 150);
    } else {
      selectedDotsRef.current = [];
      setSelectedDots([]);
    }
  };

  const onTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    handleStart(touch.clientX, touch.clientY);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    handleMove(touch.clientX, touch.clientY);
  };

  const onTouchCancel = () => {
    isDrawingRef.current = false;
    setIsDrawing(false);
    setCurrentPos(null);
    selectedDotsRef.current = [];
    setSelectedDots([]);
  };

  const onMouseDown = (e: React.MouseEvent) => {
    handleStart(e.clientX, e.clientY);
  };

  const onMouseMove = (e: React.MouseEvent) => {
    handleMove(e.clientX, e.clientY);
  };

  // Clear on unmount or after error
  useEffect(() => {
    if (isError) {
      const timer = setTimeout(() => {
        selectedDotsRef.current = [];
        setSelectedDots([]);
      }, 500);
      return () => clearTimeout(timer);
    }
  }, [isError]);

  const strokeColor = isError ? '#EF4444' : '#10B981';

  return (
    <div
      ref={containerRef}
      className={`relative select-none touch-none mx-auto cursor-pointer rounded-3xl p-2 transition-all duration-200 ${
        isError ? 'animate-shake' : ''
      }`}
      style={{ width: size, height: size }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={handleEnd}
      onTouchCancel={onTouchCancel}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={handleEnd}
      onMouseLeave={handleEnd}
    >
      {/* SVG Connecting Lines with glowing filter */}
      <svg
        className="absolute inset-0 pointer-events-none"
        width={size}
        height={size}
      >
        <defs>
          <filter id="lineGlow" x="-20%" y="-20%" width="140%" height="140%">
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
              filter="url(#lineGlow)"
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
            filter="url(#lineGlow)"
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
              width: gridStep * 0.72,
              height: gridStep * 0.72,
            }}
          >
            {/* Outer halo when active */}
            <div
              className={`w-full h-full rounded-full transition-all duration-200 flex items-center justify-center ${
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
                    : 'w-3.5 h-3.5 bg-slate-500/70 dark:bg-slate-600/80'
                }`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
