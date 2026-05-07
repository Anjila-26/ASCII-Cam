'use client';

import { useEffect, useRef, useState, useCallback, CSSProperties } from 'react';
import { Camera, CameraOff, Download, Palette, Scissors, ImageIcon, Video, Square } from 'lucide-react';
import { ImageSegmenter, FilesetResolver } from '@mediapipe/tasks-vision';

type Theme = (typeof COLOR_THEMES)[keyof typeof COLOR_THEMES];

// ASCII character ramps — from light/sparse to dense/dark
const RAMPS = {
standard: ' .:-=+*#%@',
detailed: ' .\'`^",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
blocks: ' ░▒▓█',
binary: ' 01',
minimal: ' .oO@',
};

const COLOR_THEMES = {
phosphor: { bg: '#0a0e0a', fg: '#33ff66', accent: '#00ff41', name: 'PHOSPHOR' },
amber: { bg: '#0d0700', fg: '#ffb000', accent: '#ffcc33', name: 'AMBER CRT' },
paper: { bg: '#f4f1ea', fg: '#1a1a1a', accent: '#c8102e', name: 'NEWSPRINT' },
cyan: { bg: '#000814', fg: '#00d9ff', accent: '#7df9ff', name: 'CYAN WAVE' },
matrix: { bg: '#000000', fg: '#00ff00', accent: '#39ff14', name: 'MATRIX' },
};

export default function AsciiCamera() {
const videoRef = useRef<HTMLVideoElement | null>(null);
const canvasRef = useRef<HTMLCanvasElement | null>(null);
const outputRef = useRef<HTMLPreElement | null>(null);
const animFrameRef = useRef<number | null>(null);
const streamRef = useRef<MediaStream | null>(null);
const segmenterRef = useRef<ImageSegmenter | null>(null);
const asciiCanvasRef = useRef<HTMLCanvasElement | null>(null);
const recorderRef = useRef<MediaRecorder | null>(null);
const recordedChunksRef = useRef<Blob[]>([]);
const recordingRef = useRef(false);
const pendingCaptureRef = useRef(false);

const [isStreaming, setIsStreaming] = useState(false);
const [error, setError] = useState<string | null>(null);
const [resolution, setResolution] = useState(120); // characters per row
const [rampKey, setRampKey] = useState<keyof typeof RAMPS>('standard');
const [themeKey, setThemeKey] = useState<keyof typeof COLOR_THEMES>('phosphor');
const [contrast, setContrast] = useState(1.0);
const [screenScale, setScreenScale] = useState(100); // % of viewport width
const [invert, setInvert] = useState(false);
const [colorMode, setColorMode] = useState(false); // colored ASCII based on pixel
const [bgRemove, setBgRemove] = useState(false);
const [bgRemoveLoading, setBgRemoveLoading] = useState(false);
const [isRecording, setIsRecording] = useState(false);
const [recordExt, setRecordExt] = useState<'mp4' | 'webm'>('webm');
const [fps, setFps] = useState(0);

useEffect(() => {
  if (typeof MediaRecorder === 'undefined') return;
  const mp4Candidates = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=h264', 'video/mp4'];
  if (mp4Candidates.some(c => MediaRecorder.isTypeSupported(c))) {
    setRecordExt('mp4');
  }
}, []);

const theme = COLOR_THEMES[themeKey];

const startCamera = useCallback(async () => {
  try {
    setError(null);
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' },
      audio: false,
    });
    streamRef.current = stream;
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      await videoRef.current.play();
      setIsStreaming(true);
    }
  } catch (e) {
    setError(e instanceof Error ? e.message : 'Could not access camera');
    setIsStreaming(false);
  }
}, []);

const stopCamera = useCallback(() => {
  if (recorderRef.current && recordingRef.current) {
    recorderRef.current.stop();
    recorderRef.current = null;
    recordingRef.current = false;
    setIsRecording(false);
  }
  if (streamRef.current) {
    streamRef.current.getTracks().forEach(t => t.stop());
    streamRef.current = null;
  }
  if (videoRef.current) videoRef.current.srcObject = null;
  if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
  setIsStreaming(false);
}, []);

const ensureSegmenter = useCallback(async () => {
  if (segmenterRef.current) return segmenterRef.current;
  setBgRemoveLoading(true);
  try {
    const fileset = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm'
    );
    const segmenter = await ImageSegmenter.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      outputCategoryMask: true,
      outputConfidenceMasks: false,
    });
    segmenterRef.current = segmenter;
    return segmenter;
  } finally {
    setBgRemoveLoading(false);
  }
}, []);

const toggleBgRemove = useCallback(async () => {
  if (!bgRemove && !segmenterRef.current) {
    try {
      await ensureSegmenter();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load segmenter');
      return;
    }
  }
  setBgRemove(v => !v);
}, [bgRemove, ensureSegmenter]);

useEffect(() => () => {
  segmenterRef.current?.close();
  segmenterRef.current = null;
}, []);

const capturePicture = useCallback(() => {
  if (!isStreaming) return;
  pendingCaptureRef.current = true;
}, [isStreaming]);

const startRecording = useCallback(() => {
  const canvas = asciiCanvasRef.current;
  if (!canvas || !isStreaming) return;
  if (canvas.width === 0 || canvas.height === 0) {
    canvas.width = 1;
    canvas.height = 1;
  }
  const stream = canvas.captureStream(30);
  recordedChunksRef.current = [];
  const candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=h264',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  const mime = candidates.find(c => MediaRecorder.isTypeSupported(c)) ?? '';
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  recorder.ondataavailable = e => {
    if (e.data.size > 0) recordedChunksRef.current.push(e.data);
  };
  recorder.onstop = () => {
    const blob = new Blob(recordedChunksRef.current, { type: mime || 'video/webm' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ascii-recording-${Date.now()}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
    recordedChunksRef.current = [];
  };
  recorder.start();
  recorderRef.current = recorder;
  recordingRef.current = true;
  setIsRecording(true);
}, [isStreaming]);

const stopRecording = useCallback(() => {
  recorderRef.current?.stop();
  recorderRef.current = null;
  recordingRef.current = false;
  setIsRecording(false);
}, []);

const toggleRecording = useCallback(() => {
  if (recordingRef.current) stopRecording();
  else startRecording();
}, [startRecording, stopRecording]);

// Main render loop
useEffect(() => {
  if (!isStreaming) return;

  const video = videoRef.current;
  const canvas = canvasRef.current;
  const output = outputRef.current;
  if (!video || !canvas || !output) return;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;
  const ramp = RAMPS[rampKey];
  const rampLen = ramp.length;

  // Character aspect ratio: monospace chars are ~2x tall as wide,
  // so we sample fewer rows to keep image proportions correct
  const charAspect = 0.5;
  const cols = resolution;

  let lastTime = performance.now();
  let frameCount = 0;
  let fpsUpdate = lastTime;

  const render = () => {
    if (!video.videoWidth) {
      animFrameRef.current = requestAnimationFrame(render);
      return;
    }

    const videoAspect = video.videoWidth / video.videoHeight;
    const rows = Math.floor((cols / videoAspect) * charAspect);

    canvas.width = cols;
    canvas.height = rows;

    // Mirror the video horizontally so it feels like a mirror
    ctx.save();
    ctx.scale(-1, 1);
    ctx.drawImage(video, -cols, 0, cols, rows);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, cols, rows).data;

    // Optional person/background segmentation. Mask is sampled in mirrored
    // coords so it lines up with the mirrored video draw above.
    let mask: Uint8Array | null = null;
    let maskW = 0;
    let maskH = 0;
    if (bgRemove && segmenterRef.current) {
      const result = segmenterRef.current.segmentForVideo(video, performance.now());
      const cm = result.categoryMask;
      if (cm) {
        mask = cm.getAsUint8Array();
        maskW = cm.width;
        maskH = cm.height;
        cm.close();
      }
    }

    // Set up offscreen canvas for capture/recording. Match the on-screen pre's
    // computed font-size so glyphs look identical to what's rendered, then
    // multiply by EXPORT_SCALE for sharpness in the saved file.
    const asciiCanvas = asciiCanvasRef.current;
    const drawToCanvas = !!(asciiCanvas && (recordingRef.current || pendingCaptureRef.current));
    let aCtx: CanvasRenderingContext2D | null = null;
    let cellW = 0;
    let cellH = 0;
    if (drawToCanvas && asciiCanvas) {
      const screenFontPx = parseFloat(window.getComputedStyle(output).fontSize) || 10;
      const EXPORT_SCALE = 2;
      const fontPx = Math.max(8, screenFontPx * EXPORT_SCALE);
      aCtx = asciiCanvas.getContext('2d');
      if (aCtx) {
        aCtx.font = `${fontPx}px "JetBrains Mono", "Courier New", monospace`;
        aCtx.textBaseline = 'top';
        const metrics = aCtx.measureText('M');
        cellW = metrics.width;
        cellH = fontPx; // matches lineHeight: 1 on the pre
        const wantW = Math.ceil(cols * cellW);
        const wantH = Math.ceil(rows * cellH);
        if (asciiCanvas.width !== wantW) asciiCanvas.width = wantW;
        if (asciiCanvas.height !== wantH) asciiCanvas.height = wantH;
        // Re-set after canvas resize (which clears state)
        aCtx.font = `${fontPx}px "JetBrains Mono", "Courier New", monospace`;
        aCtx.textBaseline = 'top';
        aCtx.fillStyle = theme.bg;
        aCtx.fillRect(0, 0, wantW, wantH);
        if (!colorMode) {
          aCtx.fillStyle = theme.fg;
          aCtx.shadowColor = theme.accent;
          aCtx.shadowBlur = 2 * EXPORT_SCALE;
        } else {
          aCtx.shadowColor = 'transparent';
          aCtx.shadowBlur = 0;
        }
      }
    }

    let result = '';
    let coloredHtml = '';

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const i = (y * cols + x) * 4;
        const r = imgData[i];
        const g = imgData[i + 1];
        const b = imgData[i + 2];

        let isBackground = false;
        if (mask) {
          // mirror x because the displayed canvas is horizontally flipped
          const mx = Math.floor((cols - 1 - x) * maskW / cols);
          const my = Math.floor(y * maskH / rows);
          // selfie_segmenter category mask: 0 = person (foreground), non-zero = background
          isBackground = mask[my * maskW + mx] !== 0;
        }

        if (isBackground) {
          if (colorMode) coloredHtml += '\u00A0';
          else result += ' ';
          continue;
        }

        // luminance (Rec. 709)
        let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

        // contrast adjust around 0.5
        lum = (lum - 0.5) * contrast + 0.5;
        lum = Math.max(0, Math.min(1, lum));

        if (invert) lum = 1 - lum;

        const idx = Math.floor(lum * (rampLen - 1));
        const char = ramp[idx];

        if (colorMode) {
          const safe = char === ' ' ? '\u00A0' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '&' ? '&amp;' : char;
          coloredHtml += `<span style="color:rgb(${r},${g},${b})">${safe}</span>`;
        } else {
          result += char;
        }

        if (aCtx && char !== ' ') {
          if (colorMode) aCtx.fillStyle = `rgb(${r},${g},${b})`;
          aCtx.fillText(char, x * cellW, y * cellH);
        }
      }
      if (colorMode) coloredHtml += '<br/>';
      else result += '\n';
    }

    if (colorMode) {
      output.innerHTML = coloredHtml;
    } else {
      output.textContent = result;
    }

    if (pendingCaptureRef.current && asciiCanvas) {
      pendingCaptureRef.current = false;
      asciiCanvas.toBlob(blob => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `ascii-snapshot-${Date.now()}.png`;
        a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    }

    // FPS calculation
    frameCount++;
    const now = performance.now();
    if (now - fpsUpdate >= 1000) {
      setFps(Math.round((frameCount * 1000) / (now - fpsUpdate)));
      frameCount = 0;
      fpsUpdate = now;
    }

    animFrameRef.current = requestAnimationFrame(render);
  };

  render();

  return () => {
    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
  };
}, [isStreaming, resolution, rampKey, contrast, invert, colorMode, bgRemove]);

useEffect(() => () => stopCamera(), [stopCamera]);

const downloadAscii = () => {
  if (!outputRef.current) return;
  const text = outputRef.current.textContent ?? '';
  const blob = new Blob([text], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ascii-snapshot-${Date.now()}.txt`;
  a.click();
  URL.revokeObjectURL(url);
};

const cssVars = {
  '--bg': theme.bg,
  '--fg': theme.fg,
  '--accent': theme.accent,
} as CSSProperties;

return (
  <div
    style={{
      ...cssVars,
      backgroundColor: 'var(--bg)',
      color: 'var(--fg)',
      minHeight: '100vh',
      fontFamily: '"JetBrains Mono", "Fira Code", "Courier New", monospace',
      padding: '1rem',
      backgroundImage: `repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,0,0,0.15) 2px, rgba(0,0,0,0.15) 3px)`,
    }}
  >
    {/* Hidden video + canvases — engines of the effect */}
    <video ref={videoRef} playsInline muted style={{ display: 'none' }} />
    <canvas ref={canvasRef} style={{ display: 'none' }} />
    <canvas ref={asciiCanvasRef} style={{ display: 'none' }} />

    {/* Header */}
    <div style={{ borderBottom: `1px solid var(--fg)`, paddingBottom: '0.75rem', marginBottom: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '1rem' }}>
      <div>
        <div style={{ fontSize: '0.7rem', opacity: 0.6, letterSpacing: '0.2em' }}>// TERMINAL_VISION_v1.0</div>
        <h1 style={{ fontSize: '1.8rem', margin: 0, letterSpacing: '0.05em', textTransform: 'uppercase' }}>
          ASCII<span style={{ color: 'var(--accent)' }}>::</span>CAM
        </h1>
      </div>
      <div style={{ fontSize: '0.75rem', opacity: 0.7, textAlign: 'right' }}>
        <div>STATUS: <span style={{ color: 'var(--accent)' }}>{isStreaming ? 'STREAMING' : 'STANDBY'}</span></div>
        <div>FPS: {fps} | RES: {resolution}c | THEME: {theme.name}</div>
      </div>
    </div>

    {/* Controls */}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem', alignItems: 'center' }}>
      {!isStreaming ? (
        <button
          onClick={startCamera}
          style={btnStyle(theme, true)}
        >
          <Camera size={14} /> START_FEED
        </button>
      ) : (
        <button onClick={stopCamera} style={btnStyle(theme)}>
          <CameraOff size={14} /> STOP
        </button>
      )}

      <button onClick={downloadAscii} style={btnStyle(theme)} disabled={!isStreaming}>
        <Download size={14} /> EXPORT.txt
      </button>

      <button onClick={capturePicture} style={btnStyle(theme)} disabled={!isStreaming}>
        <ImageIcon size={14} /> CAPTURE.png
      </button>

      <button
        onClick={toggleRecording}
        style={btnStyle(theme, isRecording)}
        disabled={!isStreaming}
      >
        {isRecording ? <Square size={14} /> : <Video size={14} />}
        {isRecording ? 'STOP_REC' : `RECORD.${recordExt}`}
      </button>

      <button onClick={() => setInvert(v => !v)} style={btnStyle(theme, invert)}>
        {invert ? '◐' : '◑'} INVERT
      </button>

      <button onClick={() => setColorMode(v => !v)} style={btnStyle(theme, colorMode)}>
        <Palette size={14} /> {colorMode ? 'COLOR' : 'MONO'}
      </button>

      <button
        onClick={toggleBgRemove}
        style={btnStyle(theme, bgRemove)}
        disabled={bgRemoveLoading}
      >
        <Scissors size={14} /> {bgRemoveLoading ? 'LOADING…' : bgRemove ? 'BG_OFF' : 'BG_ON'}
      </button>
    </div>

    {/* Sliders + selectors */}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1.5rem', fontSize: '0.75rem' }}>
      <label>
        <div style={{ marginBottom: '0.25rem', opacity: 0.7 }}>RESOLUTION [{resolution}]</div>
        <input
          type="range" min="40" max="220" value={resolution}
          onChange={e => setResolution(+e.target.value)}
          style={{ width: '100%', accentColor: theme.accent }}
        />
      </label>
      <label>
        <div style={{ marginBottom: '0.25rem', opacity: 0.7 }}>CONTRAST [{contrast.toFixed(1)}]</div>
        <input
          type="range" min="0.3" max="2.5" step="0.1" value={contrast}
          onChange={e => setContrast(+e.target.value)}
          style={{ width: '100%', accentColor: theme.accent }}
        />
      </label>
      <label>
        <div style={{ marginBottom: '0.25rem', opacity: 0.7 }}>SCREEN_SIZE [{screenScale}%]</div>
        <input
          type="range" min="40" max="100" step="5" value={screenScale}
          onChange={e => setScreenScale(+e.target.value)}
          style={{ width: '100%', accentColor: theme.accent }}
        />
      </label>
      <label>
        <div style={{ marginBottom: '0.25rem', opacity: 0.7 }}>CHAR_RAMP</div>
        <select
          value={rampKey}
          onChange={e => setRampKey(e.target.value as keyof typeof RAMPS)}
          style={selectStyle(theme)}
        >
          {Object.keys(RAMPS).map(k => (
            <option key={k} value={k}>{k.toUpperCase()}</option>
          ))}
        </select>
      </label>
      <label>
        <div style={{ marginBottom: '0.25rem', opacity: 0.7 }}>THEME</div>
        <select
          value={themeKey}
          onChange={e => setThemeKey(e.target.value as keyof typeof COLOR_THEMES)}
          style={selectStyle(theme)}
        >
          {Object.entries(COLOR_THEMES).map(([k, v]) => (
            <option key={k} value={k}>{v.name}</option>
          ))}
        </select>
      </label>
    </div>

    {/* Output viewport */}
    <div style={{
      border: `1px solid var(--fg)`,
      padding: '0.5rem',
      backgroundColor: theme.bg,
      boxShadow: `inset 0 0 60px rgba(0,0,0,0.5), 0 0 30px ${theme.accent}22`,
      position: 'relative',
      overflow: 'hidden',
      width: `${screenScale}%`,
      margin: '0 auto',
    }}>
      {error && (
        <div style={{ color: '#ff4444', padding: '2rem', textAlign: 'center' }}>
          ERROR: {error}
          <div style={{ fontSize: '0.7rem', opacity: 0.6, marginTop: '0.5rem' }}>
            // camera permission required
          </div>
        </div>
      )}
      {!isStreaming && !error && (
        <div style={{ padding: '3rem 1rem', textAlign: 'center', opacity: 0.6, fontSize: '0.85rem', lineHeight: 1.8 }}>
          <pre style={{ margin: 0, fontSize: 'clamp(0.5rem, 1.5vw, 0.75rem)' }}>{`
  ╔════════════════════════╗
  ║   AWAITING SIGNAL...   ║
  ║                        ║
  ║   [press START_FEED]   ║
  ╚════════════════════════╝
          `}</pre>
        </div>
      )}
      <pre
        ref={outputRef}
        style={{
          margin: 0,
          fontSize: `calc(((100vw - 3rem) * ${screenScale / 100}) / ${resolution} / 0.6)`,
          lineHeight: '1',
          letterSpacing: '0',
          fontFamily: '"JetBrains Mono", "Courier New", monospace',
          whiteSpace: 'pre',
          color: colorMode ? 'inherit' : 'var(--fg)',
          textShadow: colorMode ? 'none' : `0 0 2px var(--accent)`,
          display: isStreaming ? 'block' : 'none',
        }}
      />
    </div>

    <div style={{ marginTop: '1rem', fontSize: '0.65rem', opacity: 0.5, textAlign: 'center', letterSpacing: '0.1em' }}>
      ── PROCESSING LOCAL ── NO DATA LEAVES YOUR DEVICE ──
    </div>
  </div>
);
}

function btnStyle(theme: Theme, active = false): CSSProperties {
return {
  backgroundColor: active ? theme.accent : 'transparent',
  color: active ? theme.bg : theme.fg,
  border: `1px solid ${theme.fg}`,
  padding: '0.5rem 0.9rem',
  fontFamily: 'inherit',
  fontSize: '0.75rem',
  letterSpacing: '0.1em',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '0.4rem',
  textTransform: 'uppercase',
  transition: 'all 0.15s',
};
}

function selectStyle(theme: Theme): CSSProperties {
return {
  width: '100%',
  backgroundColor: 'transparent',
  color: theme.fg,
  border: `1px solid ${theme.fg}`,
  padding: '0.4rem',
  fontFamily: 'inherit',
  fontSize: '0.75rem',
};
}