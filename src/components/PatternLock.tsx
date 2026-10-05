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
  const [currentPos, setCurrentPos] = useState<Point | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);

  // Calculate 9 dot centers based on size
  const padding = size * 0.15;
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
    setIsDrawing(true);
    const dot = getDotUnderPosition(clientX, clientY);
    if (dot !== null) {
      setSelectedDots([dot]);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(12);
      }
    } else {
      setSelectedDots([]);
    }

    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setCurrentPos({ x: clientX - rect.left, y: clientY - rect.top });
    }
  };

  const handleMove = (clientX: number, clientY: number) => {
    if (!isDrawing || disabled) return;

    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setCurrentPos({ x: clientX - rect.left, y: clientY - rect.top });
    }

    const dot = getDotUnderPosition(clientX, clientY);
    if (dot !== null && !selectedDots.includes(dot)) {
      const nextDots = [...selectedDots, dot];
      setSelectedDots(nextDots);
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate(15);
      }
    }
  };

  const handleEnd = () => {
    if (!isDrawing) return;
    setIsDrawing(false);
    setCurrentPos(null);

    if (selectedDots.length > 0) {
      onComplete(selectedDots);
    }
  };

  // Touch event handlers
  const onTouchStart = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    handleStart(touch.clientX, touch.clientY);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const touch = e.touches[0];
    handleMove(touch.clientX, touch.clientY);
  };

  // Mouse event handlers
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
        setSelectedDots([]);
      }, 700);
      return () => clearTimeout(timer);
    }
  }, [isError]);

  return (
    <div
      ref={containerRef}
      className="relative select-none touch-none mx-auto cursor-pointer"
      style={{ width: size, height: size }}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={handleEnd}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={handleEnd}
      onMouseLeave={handleEnd}
    >
      {/* SVG Connecting Lines */}
      <svg
        className="absolute inset-0 pointer-events-none"
        width={size}
        height={size}
      >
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
              stroke={isError ? '#EF4444' : '#10B981'}
              strokeWidth="4"
              strokeLinecap="round"
              className="transition-colors duration-200"
            />
          );
        })}

        {/* Dynamic active line from last dot to current finger/mouse */}
        {isDrawing && selectedDots.length > 0 && currentPos && !isError && (
          <line
            x1={dotCenters[selectedDots[selectedDots.length - 1]].x}
            y1={dotCenters[selectedDots[selectedDots.length - 1]].y}
            x2={currentPos.x}
            y2={currentPos.y}
            stroke="#10B981"
            strokeWidth="3.5"
            strokeLinecap="round"
            opacity="0.8"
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
              width: gridStep * 0.7,
              height: gridStep * 0.7,
            }}
          >
            {/* Outer halo when active */}
            <div
              className={`w-full h-full rounded-full transition-all duration-200 flex items-center justify-center ${
                isSelected
                  ? isError
                    ? 'bg-rose-500/20 scale-100'
                    : 'bg-emerald-500/20 scale-100 ring-2 ring-emerald-500/40'
                  : 'scale-75'
              }`}
            >
              {/* Inner Dot */}
              <div
                className={`rounded-full transition-all duration-150 ${
                  isSelected
                    ? isError
                      ? 'w-4 h-4 bg-rose-500 shadow-md shadow-rose-500/50 scale-110'
                      : 'w-4 h-4 bg-emerald-500 shadow-md shadow-emerald-500/50 scale-110'
                    : 'w-3.5 h-3.5 bg-slate-300 dark:bg-slate-700'
                }`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};
