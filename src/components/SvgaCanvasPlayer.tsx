import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ParsedSvgaMovie, SvgaRgbaColor, SvgaShape } from '../services/svgaEncoder';

interface SvgaCanvasPlayerProps {
  movie: ParsedSvgaMovie;
  className?: string;
  showAdvancedControls?: boolean;
}

type BackdropMode = 'grid' | 'dark' | 'light';

function rgbaToCss(color?: SvgaRgbaColor): string {
  if (!color) return 'rgba(0,0,0,0)';
  const r = Math.max(0, Math.min(255, Math.round((color.r <= 1 ? color.r * 255 : color.r))));
  const g = Math.max(0, Math.min(255, Math.round((color.g <= 1 ? color.g * 255 : color.g))));
  const b = Math.max(0, Math.min(255, Math.round((color.b <= 1 ? color.b * 255 : color.b))));
  const a = Math.max(0, Math.min(1, color.a));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function drawShape(ctx: CanvasRenderingContext2D, shape: SvgaShape): void {
  ctx.save();
  if (shape.transform) {
    ctx.transform(
      shape.transform.a,
      shape.transform.b,
      shape.transform.c,
      shape.transform.d,
      shape.transform.tx,
      shape.transform.ty
    );
  }

  let path: Path2D | null = null;
  if (shape.type === 'shape' && shape.d) {
    try {
      path = new Path2D(shape.d);
    } catch {
      path = null;
    }
  } else if (shape.type === 'rect' && shape.rect) {
    const { x, y, width, height, cornerRadius } = shape.rect;
    path = new Path2D();
    if (cornerRadius > 0 && typeof path.roundRect === 'function') {
      path.roundRect(x, y, width, height, cornerRadius);
    } else {
      path.rect(x, y, width, height);
    }
  } else if (shape.type === 'ellipse' && shape.ellipse) {
    const { x, y, radiusX, radiusY } = shape.ellipse;
    path = new Path2D();
    path.ellipse(x, y, Math.max(0, radiusX), Math.max(0, radiusY), 0, 0, Math.PI * 2);
  }

  if (path) {
    const styles = shape.styles;
    if (styles?.fill && styles.fill.a > 0.001) {
      ctx.fillStyle = rgbaToCss(styles.fill);
      ctx.fill(path);
    }
    if (styles?.stroke && styles.stroke.a > 0.001 && (styles.strokeWidth ?? 1) > 0) {
      ctx.strokeStyle = rgbaToCss(styles.stroke);
      ctx.lineWidth = styles.strokeWidth ?? 1;
      if (styles.lineCap) ctx.lineCap = styles.lineCap as CanvasLineCap;
      if (styles.lineJoin) ctx.lineJoin = styles.lineJoin as CanvasLineJoin;
      if (styles.miterLimit) ctx.miterLimit = styles.miterLimit;
      if (styles.lineDash && typeof ctx.setLineDash === 'function') {
        ctx.setLineDash(styles.lineDash);
      }
      ctx.stroke(path);
    }
  }
  ctx.restore();
}

export function SvgaCanvasPlayer({
  movie,
  className = '',
  showAdvancedControls = false,
}: SvgaCanvasPlayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(true);
  const [frameIndex, setFrameIndex] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [backdrop, setBackdrop] = useState<BackdropMode>('grid');
  const [showAvatarGuide, setShowAvatarGuide] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const bitmapsRef = useRef<Map<string, ImageBitmap>>(new Map());
  const [ready, setReady] = useState(false);
  const prevFrameRef = useRef<number>(0);

  const activeAudioMeta = useMemo(() => {
    return movie.audios?.[0] || null;
  }, [movie]);

  const activeAudioKey = useMemo(() => {
    return (
      activeAudioMeta?.audioKey ||
      movie.audioKeys?.[0] ||
      movie.assetMetadata.find((m) => m.isAudio)?.key ||
      null
    );
  }, [activeAudioMeta, movie]);

  const animDurationSec = useMemo(
    () => Math.max(0.1, movie.frameCount / Math.max(1, movie.fps)),
    [movie.fps, movie.frameCount]
  );

  const maxAudioSec = useMemo(() => {
    const metaSec =
      activeAudioMeta?.totalTime && activeAudioMeta.totalTime > 0
        ? activeAudioMeta.totalTime / 1000
        : animDurationSec;
    return Math.max(0.1, movie.frameCount > 1 ? Math.min(animDurationSec, metaSec) : metaSec);
  }, [activeAudioMeta, animDurationSec, movie.frameCount]);

  const tryPlayAudio = useCallback(
    (fromSeconds?: number) => {
      const el = audioRef.current;
      if (!el || !audioUrl) return;
      el.muted = muted;
      el.playbackRate = speed;
      if (typeof fromSeconds === 'number' && Number.isFinite(fromSeconds)) {
        try {
          el.currentTime = Math.max(0, fromSeconds);
        } catch {
          // Ignore seek errors before metadata finishes loading
        }
      }
      if (muted) {
        setAutoplayBlocked(false);
        return;
      }
      const playPromise = el.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      }
    },
    [audioUrl, muted, speed]
  );

  useEffect(() => {
    setAutoplayBlocked(false);
    if (!activeAudioKey) {
      setAudioUrl(null);
      return;
    }
    const audioBytes = movie.images.get(activeAudioKey);
    if (!audioBytes || audioBytes.byteLength === 0) {
      setAudioUrl(null);
      return;
    }
    const blob = new Blob([audioBytes as BlobPart], { type: 'audio/mpeg' });
    const objectUrl = URL.createObjectURL(blob);
    setAudioUrl(objectUrl);
    return () => {
      const el = audioRef.current;
      if (el) {
        el.pause();
        try {
          el.currentTime = 0;
        } catch {
          // ignore
        }
      }
      URL.revokeObjectURL(objectUrl);
    };
  }, [activeAudioKey, movie]);

  // Always pause audio when tab/app goes into the background so sound never plays nonstop
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.hidden) {
        const el = audioRef.current;
        if (el) el.pause();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      const el = audioRef.current;
      if (el) {
        el.pause();
        try {
          el.currentTime = 0;
        } catch {
          // ignore
        }
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setFrameIndex(0);
    prevFrameRef.current = 0;
    setPlaying(movie.frameCount > 1 || Boolean(activeAudioKey));

    const loadBitmaps = async () => {
      const nextMap = new Map<string, ImageBitmap>();
      const metaByKey = new Map(movie.assetMetadata.map((m) => [m.key, m]));
      for (const [key, bytes] of movie.images.entries()) {
        if (cancelled) break;
        const meta = metaByKey.get(key);
        if (meta?.isAudio) continue;
        const mime =
          meta?.format === 'JPEG'
            ? 'image/jpeg'
            : meta?.format === 'WebP'
              ? 'image/webp'
              : meta?.format === 'GIF'
                ? 'image/gif'
                : 'image/png';
        try {
          const blob = new Blob([bytes as BlobPart], { type: mime });
          const bmp = await createImageBitmap(blob);
          nextMap.set(key, bmp);
        } catch {
          // Skip unreadable image or non-bitmap entry
        }
      }
      if (cancelled) {
        nextMap.forEach((b) => b.close());
        return;
      }
      bitmapsRef.current.forEach((b) => b.close());
      bitmapsRef.current = nextMap;
      setReady(true);
    };

    void loadBitmaps();

    return () => {
      cancelled = true;
      bitmapsRef.current.forEach((b) => b.close());
      bitmapsRef.current = new Map();
    };
  }, [movie, activeAudioKey]);

  useEffect(() => {
    if (!ready || !playing || movie.frameCount <= 1) return;
    const intervalMs = Math.max(12, Math.round(1000 / Math.max(1, movie.fps * speed)));
    const id = window.setInterval(() => {
      setFrameIndex((prev) => {
        const next = prev + 1;
        if (next >= movie.frameCount) {
          return loop ? 0 : prev;
        }
        return next;
      });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [loop, movie.fps, movie.frameCount, playing, ready, speed]);

  // In "Once" mode, stop playback and rewind audio cleanly when the final frame completes
  useEffect(() => {
    if (!loop && playing && movie.frameCount > 1 && frameIndex >= movie.frameCount - 1) {
      const stopTimer = window.setTimeout(() => {
        setPlaying(false);
        const el = audioRef.current;
        if (el) {
          el.pause();
          try {
            el.currentTime = 0;
          } catch {
            // ignore
          }
        }
      }, Math.max(12, Math.round(1000 / Math.max(1, movie.fps * speed))));
      return () => window.clearTimeout(stopTimer);
    }
    return undefined;
  }, [frameIndex, loop, movie.fps, movie.frameCount, playing, speed]);

  // Keep embedded audio strictly synced with play/pause, mute, playbackRate, bounds, and loop wrap-around
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    el.muted = muted;
    el.playbackRate = speed;

    if (!ready || !playing) {
      el.pause();
      return;
    }

    const wrappedToStart = prevFrameRef.current > 0 && frameIndex === 0;
    prevFrameRef.current = frameIndex;

    if (wrappedToStart) {
      try {
        el.currentTime = 0;
      } catch {
        // Ignore seek error before readyState allows seeking
      }
      if (!muted) {
        tryPlayAudio(0);
      }
    } else if (el.paused && !muted) {
      const targetSec = frameIndex / Math.max(1, movie.fps);
      if (targetSec < maxAudioSec - 0.05) {
        tryPlayAudio(targetSec);
      }
    }
  }, [audioUrl, frameIndex, maxAudioSec, movie.fps, muted, playing, ready, speed, tryPlayAudio]);

  useEffect(() => {
    if (!ready) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = movie.width;
    canvas.height = movie.height;
    ctx.clearRect(0, 0, movie.width, movie.height);

    for (const sprite of movie.sprites) {
      const frame = sprite.frames[frameIndex];
      if (!frame || frame.alpha <= 0.001) continue;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, frame.alpha));
      ctx.transform(
        frame.transform.a,
        frame.transform.b,
        frame.transform.c,
        frame.transform.d,
        frame.transform.tx,
        frame.transform.ty
      );

      if (frame.clipPath) {
        try {
          ctx.clip(new Path2D(frame.clipPath));
        } catch {
          // Ignore malformed SVG clipPath strings
        }
      }

      const bmp = sprite.imageKey ? bitmapsRef.current.get(sprite.imageKey) : undefined;
      if (bmp) {
        const drawW = frame.layout.width > 0 ? frame.layout.width : bmp.width;
        const drawH = frame.layout.height > 0 ? frame.layout.height : bmp.height;
        ctx.drawImage(bmp, frame.layout.x, frame.layout.y, drawW, drawH);
      }

      // Resolve vector shapes (including SVGA 'keep' inheritance from earlier frames)
      let activeShapes = frame.shapes;
      if (activeShapes?.some((s) => s.type === 'keep')) {
        for (let back = frameIndex - 1; back >= 0; back -= 1) {
          const prevShapes = sprite.frames[back]?.shapes;
          if (prevShapes && prevShapes.length > 0 && !prevShapes.some((s) => s.type === 'keep')) {
            activeShapes = prevShapes;
            break;
          }
        }
      }
      if (activeShapes && activeShapes.length > 0) {
        for (const shape of activeShapes) {
          if (shape.type !== 'keep') {
            drawShape(ctx, shape);
          }
        }
      }

      ctx.restore();
    }
  }, [frameIndex, movie, ready]);

  const backdropClass =
    backdrop === 'grid'
      ? 'bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] dark:bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:14px_14px] bg-slate-100 dark:bg-slate-900'
      : backdrop === 'dark'
        ? 'bg-slate-950'
        : 'bg-white';

  const maxIdx = Math.max(0, movie.frameCount - 1);
  const syncAudioTime = (nextFrame: number) => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    try {
      el.currentTime = Math.max(0, nextFrame / Math.max(1, movie.fps));
    } catch {
      // Ignore seek error before metadata loads
    }
  };

  const stepFrame = (delta: number) => {
    if (movie.frameCount <= 1) return;
    setPlaying(false);
    setFrameIndex((prev) => {
      const next = (prev + delta + movie.frameCount) % movie.frameCount;
      prevFrameRef.current = next;
      syncAudioTime(next);
      return next;
    });
  };

  const handleTogglePlay = () => {
    const nextPlaying = !playing;
    const atEndInOnceMode =
      nextPlaying && !loop && movie.frameCount > 1 && frameIndex >= movie.frameCount - 1;
    if (atEndInOnceMode) {
      prevFrameRef.current = 0;
      setFrameIndex(0);
    }
    setPlaying(nextPlaying);
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    if (nextPlaying) {
      tryPlayAudio(atEndInOnceMode ? 0 : frameIndex / Math.max(1, movie.fps));
    } else {
      el.pause();
    }
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    el.muted = nextMuted;
    if (nextMuted) {
      setAutoplayBlocked(false);
    } else if (playing) {
      el.playbackRate = speed;
      try {
        el.currentTime = Math.max(0, frameIndex / Math.max(1, movie.fps));
      } catch {
        // Ignore seek errors
      }
      const p = el.play();
      if (p && typeof p.then === 'function') {
        p.then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
      }
    }
  };

  const handleUnlockAudio = () => {
    setMuted(false);
    if (!playing) {
      setPlaying(true);
    }
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    el.muted = false;
    el.playbackRate = speed;
    try {
      el.currentTime = Math.max(0, frameIndex / Math.max(1, movie.fps));
    } catch {
      // Ignore seek errors
    }
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => setAutoplayBlocked(false)).catch(() => setAutoplayBlocked(true));
    }
  };

  return (
    <div className={`space-y-3 ${className}`}>
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          preload="auto"
          playsInline
          loop={false}
          muted={muted}
          onCanPlay={() => {
            if (playing && !muted && audioRef.current?.paused) {
              const targetSec = frameIndex / Math.max(1, movie.fps);
              if (targetSec < maxAudioSec - 0.05) {
                tryPlayAudio(targetSec);
              }
            }
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            if (el.currentTime >= maxAudioSec) {
              el.pause();
              if (!loop && movie.frameCount <= 1) {
                setPlaying(false);
                try {
                  el.currentTime = 0;
                } catch {
                  // ignore
                }
              }
            }
          }}
          onEnded={() => {
            if (movie.frameCount <= 1) {
              if (loop && playing) {
                tryPlayAudio(0);
              } else {
                setPlaying(false);
              }
            }
          }}
        />
      )}
      <div
        className={`relative rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden flex items-center justify-center min-h-[240px] max-h-[340px] p-4 ${backdropClass}`}
      >
        {showAvatarGuide && (
          <div
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center pointer-events-none"
          >
            <div className="w-32 h-32 rounded-full border-2 border-dashed border-blue-500/70 bg-slate-400/15 flex items-center justify-center">
              <CircleUserRound className="w-12 h-12 text-slate-400/60" />
            </div>
          </div>
        )}
        <canvas
          ref={canvasRef}
          className="relative z-10 max-w-full max-h-[290px] w-auto h-auto object-contain"
        />
        {audioUrl && autoplayBlocked && !muted && playing && (
          <button
            type="button"
            onClick={handleUnlockAudio}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 min-h-[38px] px-4 rounded-full border border-amber-300 dark:border-amber-600 bg-amber-500 hover:bg-amber-600 text-white shadow-lg inline-flex items-center gap-2 text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <Volume2 className="w-4 h-4" />
            <span>Tap for Sound</span>
          </button>
        )}
      </div>

      {showAdvancedControls && movie.frameCount > 1 && (
        <div className="space-y-1.5">
          <input
            type="range"
            min={0}
            max={maxIdx}
            value={frameIndex}
            onChange={(e) => {
              const nextFrame = Number(e.target.value);
              setPlaying(false);
              prevFrameRef.current = nextFrame;
              syncAudioTime(nextFrame);
              setFrameIndex(nextFrame);
            }}
            aria-label="Scrub SVGA frame"
            className="w-full accent-indigo-600 cursor-pointer"
          />
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
            <span>Frame 1</span>
            <span>
              {(frameIndex / Math.max(1, movie.fps)).toFixed(2)}s /{' '}
              {(movie.frameCount / Math.max(1, movie.fps)).toFixed(2)}s
            </span>
            <span>Frame {movie.frameCount}</span>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(movie.frameCount > 1 || Boolean(audioUrl)) && (
            <>
              <button
                type="button"
                onClick={handleTogglePlay}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 font-medium transition-colors whitespace-nowrap"
              >
                {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{playing ? 'Pause' : 'Play'}</span>
              </button>

              {audioUrl && (
                <button
                  type="button"
                  onClick={handleToggleMute}
                  className={`min-h-[36px] px-2.5 rounded-lg border inline-flex items-center gap-1.5 font-medium transition-colors whitespace-nowrap ${
                    muted
                      ? 'border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                  }`}
                >
                  {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  <span>{muted ? 'Muted' : 'Sound On'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setLoop((v) => !v)}
                aria-label={loop ? 'Looping enabled' : 'Play once'}
                className={`min-h-[36px] px-2.5 rounded-lg border inline-flex items-center gap-1.5 font-medium transition-colors whitespace-nowrap ${
                  loop
                    ? 'border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                <span>{loop ? 'Loop' : 'Once'}</span>
              </button>

              {audioUrl && autoplayBlocked && !muted && playing && (
                <button
                  type="button"
                  onClick={handleUnlockAudio}
                  className="min-h-[36px] px-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-200 inline-flex items-center gap-1.5 font-semibold transition-colors whitespace-nowrap"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>Tap for Sound</span>
                </button>
              )}

              {showAdvancedControls && movie.frameCount > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => stepFrame(-1)}
                    aria-label="Previous frame"
                    className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => stepFrame(1)}
                    aria-label="Next frame"
                    className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      prevFrameRef.current = 0;
                      setFrameIndex(0);
                      setPlaying(true);
                      if (audioUrl) {
                        tryPlayAudio(0);
                      }
                    }}
                    aria-label="Restart animation"
                    className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
            </>
          )}
          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400 px-1">
            Frame {frameIndex + 1} / {movie.frameCount} · {movie.fps} FPS
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {showAdvancedControls && movie.frameCount > 1 && (
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-xs font-medium"
            >
              <option value={0.5}>0.5x</option>
              <option value={1}>1x</option>
              <option value={1.5}>1.5x</option>
              <option value={2}>2x</option>
            </select>
          )}

          {showAdvancedControls && (
            <button
              type="button"
              onClick={() => setShowAvatarGuide((v) => !v)}
              className={`min-h-[36px] px-2.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                showAvatarGuide
                  ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              Avatar Ring
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setBackdrop((b) => (b === 'grid' ? 'dark' : b === 'dark' ? 'light' : 'grid'))
            }
            className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium transition-colors whitespace-nowrap"
          >
            {backdrop === 'grid' ? 'Grid BG' : backdrop === 'dark' ? 'Dark BG' : 'White BG'}
          </button>
        </div>
      </div>
    </div>
  );
}
