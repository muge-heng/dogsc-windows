import {
  evaluateCameraFrame,
  evaluateClickRippleGeometry,
  evaluateCursorAtOutputTime,
  projectScreenQuad,
} from '../core/motionEvaluator';
import { mapOutputTimeToSource } from '../core/timelineMap';
import type {
  AspectRatioPreset,
  BackgroundStyleKind,
  ProjectState,
  SceneAppearance,
} from '../core/types';

export interface CompositorRenderOptions {
  outputTime: number;
  allowAnimatedBg: boolean;
  blurRadiusFactor: number;
  videoElement: HTMLVideoElement | null;
  cameraVideoElement?: HTMLVideoElement | null;
  wallpaperVideoElement?: HTMLVideoElement | null;
  wallpaperImageElement?: HTMLImageElement | null;
  includeHtmlMotionsOnCanvas?: boolean;
}

let beautyCanvas: HTMLCanvasElement | null = null;
function getBeautyCanvas(size: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!beautyCanvas) beautyCanvas = document.createElement('canvas');
  const s = Math.max(32, Math.ceil(size));
  if (beautyCanvas.width !== s || beautyCanvas.height !== s) {
    beautyCanvas.width = s;
    beautyCanvas.height = s;
  }
  return beautyCanvas;
}

// Persistent last-decoded video frame cache to eliminate seek-frame flicker / SVG flash
let lastGoodVideoCanvas: HTMLCanvasElement | null = null;
let lastGoodVideoKey = '';

function captureLastGoodVideoFrame(video: HTMLVideoElement, key: string): void {
  if (typeof document === 'undefined' || video.videoWidth <= 0 || video.videoHeight <= 0) return;
  if (!lastGoodVideoCanvas) lastGoodVideoCanvas = document.createElement('canvas');
  if (
    lastGoodVideoCanvas.width !== video.videoWidth ||
    lastGoodVideoCanvas.height !== video.videoHeight
  ) {
    lastGoodVideoCanvas.width = video.videoWidth;
    lastGoodVideoCanvas.height = video.videoHeight;
  }
  const lctx = lastGoodVideoCanvas.getContext('2d');
  if (lctx) {
    lctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight);
    lastGoodVideoKey = key;
  }
}

// Reusable offscreen buffer for true trapezoidal 3D perspective slice projection
let offscreenCardCanvas: HTMLCanvasElement | null = null;

function getOffscreenCardCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!offscreenCardCanvas) {
    offscreenCardCanvas = document.createElement('canvas');
  }
  const cw = Math.max(2, Math.ceil(w));
  const ch = Math.max(2, Math.ceil(h));
  if (offscreenCardCanvas.width !== cw || offscreenCardCanvas.height !== ch) {
    offscreenCardCanvas.width = cw;
    offscreenCardCanvas.height = ch;
  }
  return offscreenCardCanvas;
}

export function getAspectDimensions(
  aspect: AspectRatioPreset,
  baseHeight: number
): { width: number; height: number } {
  const h = Math.max(360, Math.round(baseHeight));
  switch (aspect) {
    case '9:16':
      return { width: Math.round((h * 9) / 16), height: h };
    case '1:1':
      return { width: h, height: h };
    case '4:3':
      return { width: Math.round((h * 4) / 3), height: h };
    case '16:9':
    default:
      return { width: Math.round((h * 16) / 9), height: h };
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawCoverMedia(
  ctx: CanvasRenderingContext2D,
  media: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  w: number,
  h: number,
  blurPx: number,
  opacityPct: number
) {
  if (srcW <= 0 || srcH <= 0) return;
  const scale = Math.max(w / srcW, h / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (w - drawW) / 2;
  const dy = (h - drawH) / 2;
  ctx.save();
  ctx.globalAlpha = Math.max(0.2, Math.min(1, opacityPct / 100));
  if (blurPx > 0.5) {
    ctx.filter = `blur(${Math.round(blurPx)}px)`;
  }
  ctx.drawImage(media, dx, dy, drawW, drawH);
  ctx.filter = 'none';
  ctx.restore();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  appearance: SceneAppearance,
  time: number,
  allowAnimated: boolean,
  wallpaperVideo?: HTMLVideoElement | null,
  wallpaperImage?: HTMLImageElement | null,
  blurRadiusFactor = 1
) {
  const kind: BackgroundStyleKind = appearance.backgroundKind;
  if (kind === 'solid') {
    ctx.fillStyle = appearance.solidColor;
    ctx.fillRect(0, 0, w, h);
    return;
  }
  if (kind === 'video-wallpaper' && wallpaperVideo && wallpaperVideo.readyState >= 2) {
    ctx.fillStyle = '#0F1012';
    ctx.fillRect(0, 0, w, h);
    drawCoverMedia(
      ctx,
      wallpaperVideo,
      wallpaperVideo.videoWidth,
      wallpaperVideo.videoHeight,
      w,
      h,
      (appearance.wallpaperBlur ?? 0) * blurRadiusFactor,
      appearance.wallpaperOpacity ?? 100
    );
    return;
  }
  if (kind === 'image-wallpaper' && wallpaperImage && wallpaperImage.complete && wallpaperImage.naturalWidth > 0) {
    ctx.fillStyle = '#0F1012';
    ctx.fillRect(0, 0, w, h);
    drawCoverMedia(
      ctx,
      wallpaperImage,
      wallpaperImage.naturalWidth,
      wallpaperImage.naturalHeight,
      w,
      h,
      (appearance.wallpaperBlur ?? 0) * blurRadiusFactor,
      appearance.wallpaperOpacity ?? 100
    );
    return;
  }

  const drift = allowAnimated && appearance.animatedBackground ? Math.sin(time * 0.45) * 0.08 : 0;
  const driftY = allowAnimated && appearance.animatedBackground ? Math.cos(time * 0.35) * 0.06 : 0;

  const grad = ctx.createLinearGradient(w * (0.1 + drift), 0, w * (0.9 - drift), h);
  if (kind === 'fluid-ocean') {
    grad.addColorStop(0, '#071B3E');
    grad.addColorStop(0.45, '#0F3E7A');
    grad.addColorStop(1, '#081D40');
  } else if (kind === 'warm-sand') {
    grad.addColorStop(0, '#E8DFD3');
    grad.addColorStop(0.55, '#D7C7B2');
    grad.addColorStop(1, '#C5AF96');
  } else if (kind === 'graphite-studio') {
    grad.addColorStop(0, '#232426');
    grad.addColorStop(0.5, '#17181A');
    grad.addColorStop(1, '#0F1012');
  } else if (kind === 'aurora-mist') {
    grad.addColorStop(0, '#142B30');
    grad.addColorStop(0.5, '#1F4E5F');
    grad.addColorStop(1, '#1A2639');
  } else {
    grad.addColorStop(0, '#3B231E');
    grad.addColorStop(0.5, '#8A462E');
    grad.addColorStop(1, '#291815');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const orb = ctx.createRadialGradient(
    w * (0.28 + drift),
    h * (0.3 + driftY),
    10,
    w * (0.28 + drift),
    h * (0.3 + driftY),
    w * 0.58
  );
  if (kind === 'fluid-ocean') {
    orb.addColorStop(0, 'rgba(42, 138, 255, 0.36)');
    orb.addColorStop(1, 'rgba(7, 27, 62, 0)');
  } else if (kind === 'warm-sand') {
    orb.addColorStop(0, 'rgba(255, 250, 242, 0.55)');
    orb.addColorStop(1, 'rgba(232, 223, 211, 0)');
  } else {
    orb.addColorStop(0, 'rgba(218, 122, 82, 0.24)');
    orb.addColorStop(1, 'rgba(0, 0, 0, 0)');
  }
  ctx.fillStyle = orb;
  ctx.fillRect(0, 0, w, h);
}

function drawDemoDesktopContent(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  sourceTime: number
) {
  const bg = ctx.createLinearGradient(x, y, x + w, y + h);
  bg.addColorStop(0, '#F7F6F2');
  bg.addColorStop(1, '#ECEAE2');
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);

  const sbW = w * 0.22;
  ctx.fillStyle = '#FAFAF8';
  ctx.fillRect(x, y, sbW, h);
  ctx.fillStyle = 'rgba(28,28,27,0.08)';
  ctx.fillRect(x + sbW, y, 1, h);

  const navLabels = ['概览工作台', '自动运镜引擎', '性能调控中心', '硬件编码导出', '本地字幕库'];
  const activeIdx = Math.floor((sourceTime / 4.4) % navLabels.length);
  ctx.font = `500 ${Math.max(11, Math.round(h * 0.024))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
  navLabels.forEach((lbl, i) => {
    const iy = y + h * 0.1 + i * (h * 0.085);
    if (i === activeIdx) {
      drawRoundedRectPath(ctx, x + sbW * 0.08, iy - h * 0.025, sbW * 0.84, h * 0.06, 8);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(196, 99, 63, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = '#C4633F';
    } else {
      ctx.fillStyle = '#585754';
    }
    ctx.fillText(lbl, x + sbW * 0.16, iy + h * 0.012);
  });

  const mx = x + sbW + w * 0.04;
  const mw = w - sbW - w * 0.08;
  ctx.fillStyle = '#1C1C1B';
  ctx.font = `600 ${Math.max(15, Math.round(h * 0.038))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
  ctx.fillText('DogSC Windows 11 实时演示画布', mx, y + h * 0.12);

  ctx.fillStyle = '#6B6A66';
  ctx.font = `400 ${Math.max(11, Math.round(h * 0.022))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
  ctx.fillText(
    'WGC 零拷贝采集 · WASAPI 双轨音频 · 弹簧自动运镜 · NVENC/QSV/AMF 硬件导出',
    mx,
    y + h * 0.175
  );

  const cardW = (mw - w * 0.03) / 3;
  const cardH = h * 0.21;
  const cardY = y + h * 0.23;
  const cards = [
    { k: '采集帧率', v: '60 FPS', sub: 'Windows.Graphics.Capture' },
    { k: '内存占用', v: '142 MB', sub: 'WebView2 + 空闲降频' },
    { k: '编码加速', v: 'NVENC', sub: 'H.264 / HEVC 4K' },
  ];
  cards.forEach((c, idx) => {
    const cx = mx + idx * (cardW + w * 0.015);
    drawRoundedRectPath(ctx, cx, cardY, cardW, cardH, 12);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = 'rgba(28,28,27,0.08)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#706F6B';
    ctx.font = `500 ${Math.max(10, Math.round(h * 0.02))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
    ctx.fillText(c.k, cx + cardW * 0.09, cardY + cardH * 0.28);

    ctx.fillStyle = idx === 1 ? '#C4633F' : '#1C1C1B';
    ctx.font = `600 ${Math.max(16, Math.round(h * 0.042))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
    ctx.fillText(c.v, cx + cardW * 0.09, cardY + cardH * 0.62);

    ctx.fillStyle = '#8A8882';
    ctx.font = `400 ${Math.max(9, Math.round(h * 0.017))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
    ctx.fillText(c.sub, cx + cardW * 0.09, cardY + cardH * 0.85);
  });

  const chartY = cardY + cardH + h * 0.05;
  const chartH = h * 0.42;
  drawRoundedRectPath(ctx, mx, chartY, mw, chartH, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = 'rgba(28,28,27,0.08)';
  ctx.stroke();

  ctx.fillStyle = '#1C1C1B';
  ctx.font = `600 ${Math.max(12, Math.round(h * 0.025))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
  ctx.fillText('实时运镜弹簧包络与性能曲线', mx + mw * 0.035, chartY + chartH * 0.17);

  ctx.beginPath();
  const plotX = mx + mw * 0.04;
  const plotW = mw * 0.92;
  const plotBaseY = chartY + chartH * 0.82;
  const plotAmp = chartH * 0.45;
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const px = plotX + t * plotW;
    const wave =
      0.52 +
      0.26 * Math.sin(t * Math.PI * 3 + sourceTime * 1.4) +
      0.14 * Math.cos(t * Math.PI * 5 - sourceTime * 0.9);
    const py = plotBaseY - wave * plotAmp;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.strokeStyle = '#C4633F';
  ctx.lineWidth = Math.max(2, h * 0.004);
  ctx.stroke();
}

function drawWindowMockupChrome(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  chromeH: number,
  kind: SceneAppearance['mockup'],
  title: string
) {
  if (kind === 'none') return;
  ctx.fillStyle = kind === 'minimal-glass' ? 'rgba(250,250,249,0.82)' : '#F5F5F3';
  ctx.fillRect(x, y, w, chromeH);
  ctx.fillStyle = 'rgba(28,28,27,0.08)';
  ctx.fillRect(x, y + chromeH - 1, w, 1);

  if (kind === 'macos') {
    const colors = ['#FF5F57', '#FEBC2E', '#28C840'];
    colors.forEach((c, i) => {
      ctx.beginPath();
      ctx.arc(x + 18 + i * 18, y + chromeH / 2, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = c;
      ctx.fill();
    });
  } else if (kind === 'windows11') {
    ctx.strokeStyle = '#555450';
    ctx.lineWidth = 1.2;
    const cy = y + chromeH / 2;
    ctx.beginPath();
    ctx.moveTo(x + w - 76, cy);
    ctx.lineTo(x + w - 66, cy);
    ctx.stroke();
    ctx.strokeRect(x + w - 50, cy - 4.5, 9, 9);
    ctx.beginPath();
    ctx.moveTo(x + w - 26, cy - 4.5);
    ctx.lineTo(x + w - 17, cy + 4.5);
    ctx.moveTo(x + w - 17, cy - 4.5);
    ctx.lineTo(x + w - 26, cy + 4.5);
    ctx.stroke();
  }

  ctx.fillStyle = '#5C5B57';
  ctx.font = `500 ${Math.max(10, Math.round(chromeH * 0.42))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, x + w / 2, y + chromeH / 2);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function drawCursorAndRipple(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  scale: number,
  style: SceneAppearance['cursorStyle'],
  rippleProgress: number | null,
  clickFeedback: boolean,
  rotationRadians = 0,
  canvasShortEdge = 1080,
  styleSize = 1.25
) {
  // Exact upstream CursorRenderGeometry.layout canonical referenceHeight (44 / 1080)
  const referenceHeight = Math.max(
    (canvasShortEdge * 44) / 1080 * Math.min(Math.max(styleSize, 0.25), 6),
    1
  );
  if (clickFeedback && rippleProgress !== null) {
    const g = evaluateClickRippleGeometry(rippleProgress, referenceHeight, 0.8, 1.0);
    if (g) {
      ctx.save();
      if (g.primaryOpacity > 0.001 && g.primaryDiameter > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, g.primaryDiameter / 2, 0, Math.PI * 2);
        ctx.shadowColor = `rgba(196, 99, 63, ${(g.primaryOpacity * 0.6).toFixed(3)})`;
        ctx.shadowBlur = g.primaryGlowRadius;
        ctx.strokeStyle = `rgba(196, 99, 63, ${g.primaryOpacity.toFixed(3)})`;
        ctx.lineWidth = g.primaryLineWidth;
        ctx.stroke();
      }
      if (g.secondaryOpacity > 0.001 && g.secondaryDiameter > 0) {
        ctx.beginPath();
        ctx.arc(cx, cy, g.secondaryDiameter / 2, 0, Math.PI * 2);
        ctx.shadowColor = `rgba(196, 99, 63, ${(g.secondaryOpacity * 0.6).toFixed(3)})`;
        ctx.shadowBlur = g.secondaryGlowRadius;
        ctx.fillStyle = `rgba(196, 99, 63, ${g.secondaryOpacity.toFixed(3)})`;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  ctx.save();
  ctx.translate(cx, cy);
  if (Math.abs(rotationRadians) > 0.0001) {
    ctx.rotate(rotationRadians);
  }
  ctx.scale(scale, scale);

  if (style === 'minimal-ring') {
    ctx.beginPath();
    ctx.arc(0, 0, 9, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(196, 99, 63, 0.28)';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, 19);
    ctx.lineTo(5.2, 14.2);
    ctx.lineTo(8.8, 21.5);
    ctx.lineTo(11.6, 20.1);
    ctx.lineTo(8.0, 13.0);
    ctx.lineTo(14.5, 13.0);
    ctx.closePath();

    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1.5;
    ctx.fillStyle = style === 'macos-dark' ? '#141413' : '#FFFFFF';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = style === 'macos-dark' ? '#FFFFFF' : '#141413';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Exact 1:1 upstream `ScreenProjection.project` quad evaluation for Canvas2D.
 */
function computePerspectiveQuad(
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  yawRad: number,
  pitchRad: number,
  perspective: number
) {
  const pitchDeg = (pitchRad * 180) / Math.PI;
  const yawDeg = (yawRad * 180) / Math.PI;
  const q = projectScreenQuad(
    { x: cardX, y: cardY, width: cardW, height: cardH },
    pitchDeg,
    yawDeg,
    0,
    perspective
  );
  return {
    tl: q.topLeft,
    tr: q.topRight,
    br: q.bottomRight,
    bl: q.bottomLeft,
    projectLocal: q.projectLocal,
  };
}

/**
 * Renders the 3D screen card by projecting every vertical strip directly through
 * upstream `ScreenProjection.project` (X -> Y -> Z Euler + exact cameraDistance).
 */
let perspectiveBufferCanvas: HTMLCanvasElement | null = null;
function getPerspectiveBufferCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!perspectiveBufferCanvas) perspectiveBufferCanvas = document.createElement('canvas');
  const cw = Math.max(2, Math.ceil(w));
  const ch = Math.max(2, Math.ceil(h));
  if (perspectiveBufferCanvas.width !== cw || perspectiveBufferCanvas.height !== ch) {
    perspectiveBufferCanvas.width = cw;
    perspectiveBufferCanvas.height = ch;
  }
  return perspectiveBufferCanvas;
}

function drawPerspectiveCard(
  ctx: CanvasRenderingContext2D,
  cardSurface: HTMLCanvasElement,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  yawRad: number,
  pitchRad: number,
  perspective: number
) {
  const slices = 64;
  const srcSliceW = cardSurface.width / slices;
  const q = computePerspectiveQuad(cardX, cardY, cardW, cardH, yawRad, pitchRad, perspective);
  const halfW = cardW / 2;
  const halfH = cardH / 2;

  // Compute exact projected bounding box so strips are assembled at 100% opacity offscreen.
  // This completely eliminates vertical overlap stripes whenever ctx.globalAlpha < 1
  // (e.g. during 轻 3D opening fade-in or velocity motion-blur passes).
  const minX = Math.floor(Math.min(q.tl.x, q.tr.x, q.br.x, q.bl.x)) - 2;
  const minY = Math.floor(Math.min(q.tl.y, q.tr.y, q.br.y, q.bl.y)) - 2;
  const maxX = Math.ceil(Math.max(q.tl.x, q.tr.x, q.br.x, q.bl.x)) + 2;
  const maxY = Math.ceil(Math.max(q.tl.y, q.tr.y, q.br.y, q.bl.y)) + 2;
  const bufW = maxX - minX;
  const bufH = maxY - minY;

  const buf = getPerspectiveBufferCanvas(bufW, bufH);
  const targetCtx = buf?.getContext('2d') ?? ctx;
  const useBuf = Boolean(buf && targetCtx !== ctx);
  const offsetX = useBuf ? -minX : 0;
  const offsetY = useBuf ? -minY : 0;

  if (useBuf && buf) {
    targetCtx.clearRect(0, 0, buf.width, buf.height);
  }

  targetCtx.save();
  targetCtx.globalAlpha = 1;
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = 'high';
  for (let i = 0; i < slices; i++) {
    const u0 = i / slices;
    const u1 = (i + 1) / slices;
    const lx0 = u0 * cardW - halfW;
    const lx1 = u1 * cardW - halfW;
    const pTop0 = q.projectLocal(lx0, -halfH);
    const pTop1 = q.projectLocal(lx1, -halfH);
    const pBot0 = q.projectLocal(lx0, halfH);

    // Exact affine basis mapping [0, srcSliceW] x [0, cardSurface.height] -> projected strip
    const dxX = (pTop1.x - pTop0.x) / srcSliceW;
    const dyX = (pTop1.y - pTop0.y) / srcSliceW;
    const dxY = (pBot0.x - pTop0.x) / cardSurface.height;
    const dyY = (pBot0.y - pTop0.y) / cardSurface.height;

    const overlap = i < slices - 1 ? 0.85 : 0;
    const drawSrcW = Math.min(srcSliceW + overlap, cardSurface.width - i * srcSliceW);

    targetCtx.save();
    targetCtx.transform(dxX, dyX, dxY, dyY, pTop0.x + offsetX, pTop0.y + offsetY);
    targetCtx.drawImage(
      cardSurface,
      i * srcSliceW,
      0,
      drawSrcW,
      cardSurface.height,
      0,
      0,
      drawSrcW,
      cardSurface.height
    );
    targetCtx.restore();
  }
  targetCtx.restore();

  if (useBuf && buf) {
    ctx.drawImage(buf, minX, minY);
  }
}

export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: ProjectState,
  options: CompositorRenderOptions
) {
  const { appearance } = project;
  const { outputTime, allowAnimatedBg, blurRadiusFactor, videoElement } = options;

  ctx.clearRect(0, 0, width, height);
  drawBackground(ctx, width, height, appearance, outputTime, allowAnimatedBg, options.wallpaperVideoElement, options.wallpaperImageElement, blurRadiusFactor);

  const cursorState = evaluateCursorAtOutputTime(
    project.segments,
    project.pointerEvents,
    outputTime,
    appearance.hideIdleCursor
  );

  const camera = evaluateCameraFrame(
    project.zoomClips,
    project.screen3DClips,
    outputTime,
    cursorState.position,
    appearance.openingTransition,
    appearance.openingDuration,
    project.segments,
    project.pointerEvents
  );

  // Sample previous frame (~16ms earlier) to compute real camera motion velocity for motion blur
  const prevCamera = evaluateCameraFrame(
    project.zoomClips,
    project.screen3DClips,
    Math.max(0, outputTime - 0.016),
    cursorState.position,
    appearance.openingTransition,
    appearance.openingDuration,
    project.segments,
    project.pointerEvents
  );
  const scaleVel = Math.abs(camera.zoomScale - prevCamera.zoomScale) * 60;
  const panVelX = (camera.zoomFocus.x - prevCamera.zoomFocus.x) * 60;
  const panVelY = (camera.zoomFocus.y - prevCamera.zoomFocus.y) * 60;
  const yawVel = Math.abs(camera.screen3D.rotationY - prevCamera.screen3D.rotationY) * 60;
  const motionSpeed = Math.hypot(panVelX * 2.4, panVelY * 2.4, scaleVel * 1.4, yawVel * 0.08);

  const mapped = mapOutputTimeToSource(project.segments, outputTime);
  const sourceTime = mapped ? mapped.sourceTime : outputTime;

  const padRatio = appearance.padding / 1080;
  const padPx = Math.min(width, height) * padRatio;
  const chromeH = appearance.mockup === 'none' ? 0 : Math.max(24, Math.round(height * 0.036));
  const availW = Math.max(120, width - padPx * 2);
  const availH = Math.max(120, height - padPx * 2 - chromeH);

  const srcAspect =
    videoElement && videoElement.videoWidth > 0 && videoElement.videoHeight > 0
      ? videoElement.videoWidth / videoElement.videoHeight
      : 16 / 9;

  let contentW = availW;
  let contentH = contentW / srcAspect;
  if (contentH > availH) {
    contentH = availH;
    contentW = contentH * srcAspect;
  }

  const cardW = contentW;
  const cardH = contentH + chromeH;
  const cardX = (width - cardW) / 2;
  const cardY = (height - cardH) / 2;

  const totalScale = camera.zoomScale * camera.screen3D.scale * camera.openingScale;
  const yawDeg = camera.screen3D.rotationY + camera.openingTiltY;
  const pitchDeg = camera.screen3D.rotationX;
  const yawRad = (yawDeg * Math.PI) / 180;
  const pitchRad = (pitchDeg * Math.PI) / 180;
  const rollRad = (camera.screen3D.rotationZ * Math.PI) / 180;
  const useTruePerspective = Math.abs(yawDeg) > 0.6 || Math.abs(pitchDeg) > 0.6;

  const cardCenterX = cardX + cardW / 2;
  const cardCenterY = cardY + cardH / 2;
  const scaledRadius = (appearance.cornerRadius / 1080) * height;

  const renderCardInterior = (
    targetCtx: CanvasRenderingContext2D,
    ox: number,
    oy: number
  ) => {
    targetCtx.save();
    drawRoundedRectPath(targetCtx, ox, oy, cardW, cardH, scaledRadius);
    targetCtx.clip();

    drawWindowMockupChrome(
      targetCtx,
      ox,
      oy,
      cardW,
      chromeH,
      appearance.mockup,
      appearance.mockupTitle
    );

    const contentX = ox;
    const contentY = oy + chromeH;

    const segCrop = mapped?.segment.crop;
    const drawSourceVideo = () => {
      const hasRealSource = !project.isDemoMode && Boolean(project.sourceVideoUrl);
      if (hasRealSource) {
        const videoKey = project.sourceVideoUrl || '';
        const drawMediaFrame = (
          media: HTMLVideoElement | HTMLCanvasElement,
          mw: number,
          mh: number
        ) => {
          if (segCrop && mw > 0 && mh > 0) {
            const sx = Math.max(0, segCrop.x) * mw;
            const sy = Math.max(0, segCrop.y) * mh;
            const sw = Math.max(0.05, Math.min(1 - segCrop.x, segCrop.width)) * mw;
            const sh = Math.max(0.05, Math.min(1 - segCrop.y, segCrop.height)) * mh;
            targetCtx.drawImage(media, sx, sy, sw, sh, contentX, contentY, contentW, contentH);
          } else {
            targetCtx.drawImage(media, contentX, contentY, contentW, contentH);
          }
        };

        if (videoElement && videoElement.readyState >= 2 && videoElement.videoWidth > 0) {
          captureLastGoodVideoFrame(videoElement, videoKey);
          drawMediaFrame(videoElement, videoElement.videoWidth, videoElement.videoHeight);
        } else if (lastGoodVideoCanvas && lastGoodVideoKey === videoKey) {
          // Hold last valid decoded frame seamlessly during seek — zero flicker!
          drawMediaFrame(lastGoodVideoCanvas, lastGoodVideoCanvas.width, lastGoodVideoCanvas.height);
        } else {
          targetCtx.fillStyle = '#0F1012';
          targetCtx.fillRect(contentX, contentY, contentW, contentH);
        }
      } else {
        drawDemoDesktopContent(targetCtx, contentX, contentY, contentW, contentH, sourceTime);
      }
    };
    drawSourceVideo();

    for (const mask of project.masks) {
      if (outputTime < mask.startTime || outputTime > mask.endTime) continue;
      const mx = contentX + mask.x * contentW;
      const my = contentY + mask.y * contentH;
      const mw = mask.width * contentW;
      const mh = mask.height * contentH;

      if (mask.mode === 'blur') {
        targetCtx.save();
        drawRoundedRectPath(targetCtx, mx, my, mw, mh, mask.cornerRadius);
        targetCtx.clip();
        targetCtx.filter = `blur(${Math.max(4, Math.round((mask.strength / 100) * 16 * blurRadiusFactor))}px)`;
        drawSourceVideo();
        targetCtx.filter = 'none';
        targetCtx.fillStyle = 'rgba(255,255,255,0.14)';
        targetCtx.fillRect(mx, my, mw, mh);
        targetCtx.restore();
      } else {
        targetCtx.save();
        targetCtx.fillStyle = `rgba(10, 10, 12, ${((mask.strength / 100) * 0.58).toFixed(3)})`;
        targetCtx.beginPath();
        targetCtx.rect(contentX, contentY, contentW, contentH);
        targetCtx.rect(mx + mw, my, -mw, mh);
        targetCtx.fill('evenodd');
        targetCtx.strokeStyle = 'rgba(255,255,255,0.45)';
        targetCtx.lineWidth = 1.5;
        targetCtx.strokeRect(mx, my, mw, mh);
        targetCtx.restore();
      }
    }

    if (cursorState.visible) {
      const px = contentX + cursorState.position.x * contentW;
      const py = contentY + cursorState.position.y * contentH;
      drawCursorAndRipple(
        targetCtx,
        px,
        py,
        appearance.cursorScale * (height / 720) * (appearance.clickFeedback ? cursorState.pressScale : 1),
        appearance.cursorStyle,
        cursorState.clickRippleProgress,
        appearance.clickFeedback,
        cursorState.rotationRadians,
        Math.min(width, height),
        appearance.cursorScale
      );
    }

    targetCtx.restore();

    drawRoundedRectPath(targetCtx, ox, oy, cardW, cardH, scaledRadius);
    targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    targetCtx.lineWidth = 1;
    targetCtx.stroke();
  };

  // Render card into offscreen buffer when using true 3D perspective projection or velocity motion blur
  const needsOffscreen = useTruePerspective || motionSpeed > 0.32;
  let offscreen: HTMLCanvasElement | null = null;
  if (needsOffscreen) {
    offscreen = getOffscreenCardCanvas(cardW, cardH);
    if (offscreen) {
      const octx = offscreen.getContext('2d');
      if (octx) {
        octx.clearRect(0, 0, offscreen.width, offscreen.height);
        renderCardInterior(octx, 0, 0);
      }
    }
  }

  ctx.save();
  ctx.globalAlpha = camera.openingOpacity;

  ctx.translate(
    width / 2 + camera.openingOffsetX + camera.zoomTranslation.x * contentW,
    height / 2 + camera.zoomTranslation.y * contentH
  );
  ctx.rotate(rollRad);
  ctx.scale(totalScale, totalScale);
  ctx.translate(-cardCenterX, -cardCenterY);

  // Drop shadow behind screen card (perspective-matched trapezoid when 3D tilted; zero black box leak)
  if (appearance.shadowStrength > 0) {
    ctx.save();
    const s = appearance.shadowStrength / 100;
    ctx.shadowColor = `rgba(0, 0, 0, ${(0.46 * s).toFixed(3)})`;
    ctx.shadowBlur = Math.max(8, height * 0.048 * s * blurRadiusFactor);
    ctx.shadowOffsetY = height * 0.016 * s;

    if (useTruePerspective) {
      const q = computePerspectiveQuad(
        cardX,
        cardY,
        cardW,
        cardH,
        yawRad,
        pitchRad,
        camera.screen3D.perspective
      );
      // Inset strictly inside the projected trapezoid so the caster is 100% hidden behind the card
      const insetX = Math.max(5, Math.min(cardW * 0.025, scaledRadius * 0.65));
      const insetY = Math.max(5, Math.min(cardH * 0.025, scaledRadius * 0.65));
      ctx.beginPath();
      ctx.moveTo(q.tl.x + insetX, q.tl.y + insetY);
      ctx.lineTo(q.tr.x - insetX, q.tr.y + insetY);
      ctx.lineTo(q.br.x - insetX, q.br.y - insetY);
      ctx.lineTo(q.bl.x + insetX, q.bl.y - insetY);
      ctx.closePath();
      ctx.fillStyle = 'rgba(18, 18, 18, 0.96)';
      ctx.fill();
    } else {
      drawRoundedRectPath(ctx, cardX + 1, cardY + 1, cardW - 2, cardH - 2, scaledRadius);
      ctx.fillStyle = 'rgba(18, 18, 18, 0.96)';
      ctx.fill();
    }
    ctx.restore();
  }

  // Velocity-driven directional motion blur echo passes during rapid zoom / 3D pans
  if (offscreen && motionSpeed > 0.32 && blurRadiusFactor > 0.2) {
    const blurMag = Math.min(18, motionSpeed * 5.5 * blurRadiusFactor);
    const dx = -panVelX * 14;
    const dy = -panVelY * 14;
    for (let pass = 2; pass >= 1; pass--) {
      const frac = pass * 0.45;
      ctx.save();
      ctx.globalAlpha = camera.openingOpacity * (0.14 / pass);
      ctx.translate(dx * frac, dy * frac);
      if (useTruePerspective) {
        drawPerspectiveCard(
          ctx,
          offscreen,
          cardX - blurMag * 0.25 * frac,
          cardY,
          cardW + blurMag * 0.5 * frac,
          cardH,
          yawRad,
          pitchRad,
          camera.screen3D.perspective
        );
      } else {
        ctx.drawImage(offscreen, cardX, cardY, cardW, cardH);
      }
      ctx.restore();
    }
  }

  // Main sharp card pass
  if (offscreen && useTruePerspective) {
    drawPerspectiveCard(
      ctx,
      offscreen,
      cardX,
      cardY,
      cardW,
      cardH,
      yawRad,
      pitchRad,
      camera.screen3D.perspective
    );
  } else if (offscreen) {
    ctx.drawImage(offscreen, cardX, cardY, cardW, cardH);
  } else {
    renderCardInterior(ctx, cardX, cardY);
  }

  ctx.restore(); // end camera transform

  // Camera PiP overlay (drawn in canvas space)
  if (appearance.cameraEnabled) {
    const camSize = Math.min(width, height) * (appearance.cameraSize / 100);
    const margin = Math.round(height * 0.045);
    const camX =
      appearance.cameraCorner.includes('right') ? width - camSize - margin : margin;
    const camY =
      appearance.cameraCorner.includes('bottom') ? height - camSize - margin : margin;

    ctx.save();
    if (appearance.cameraShape === 'circle') {
      ctx.beginPath();
      ctx.arc(camX + camSize / 2, camY + camSize / 2, camSize / 2, 0, Math.PI * 2);
      ctx.clip();
    } else {
      drawRoundedRectPath(ctx, camX, camY, camSize, camSize, 18);
      ctx.clip();
    }

    if (options.cameraVideoElement && options.cameraVideoElement.readyState >= 2) {
      const cv = options.cameraVideoElement;
      const vw = cv.videoWidth || 640;
      const vh = cv.videoHeight || 640;
      const zoom = Math.max(1.0, Math.min(1.8, appearance.cameraPortraitZoom ?? 1.0));
      const baseSide = Math.min(vw, vh) / zoom;
      const offsetYRatio = ((appearance.cameraPortraitOffsetY ?? 0) / 100) * 0.5;
      const sx = Math.max(0, (vw - baseSide) / 2);
      const sy = Math.max(0, Math.min(vh - baseSide, (vh - baseSide) / 2 + offsetYRatio * vh));

      const drawFramedCam = (target: CanvasRenderingContext2D, dx: number, dy: number, sz: number) => {
        if (appearance.cameraMirror) {
          target.save();
          target.translate(dx + sz, dy);
          target.scale(-1, 1);
          target.drawImage(cv, sx, sy, baseSide, baseSide, 0, 0, sz, sz);
          target.restore();
        } else {
          target.drawImage(cv, sx, sy, baseSide, baseSide, dx, dy, sz, sz);
        }
      };

      if (appearance.cameraBeautyEnabled) {
        const bCanvas = getBeautyCanvas(camSize);
        const bCtx = bCanvas?.getContext('2d');
        if (bCanvas && bCtx) {
          const bright = 100 + (appearance.cameraBrightness ?? 6);
          const warm = Math.max(0, appearance.cameraWarmth ?? 8);
          const cool = Math.max(0, -(appearance.cameraWarmth ?? 8));
          const smooth = Math.max(0, Math.min(100, appearance.cameraSkinSmooth ?? 45));

          bCtx.clearRect(0, 0, bCanvas.width, bCanvas.height);
          bCtx.filter = `brightness(${bright}%) contrast(103%) saturate(${100 + warm * 0.4}%) sepia(${warm * 0.45}%) hue-rotate(${-cool * 0.4}deg)`;
          drawFramedCam(bCtx, 0, 0, bCanvas.width);
          bCtx.filter = 'none';

          // Soft skin-smoothing glow pass preserving crisp eyes/lips detail
          if (smooth > 4) {
            bCtx.save();
            bCtx.globalAlpha = (smooth / 100) * 0.4;
            bCtx.globalCompositeOperation = 'screen';
            bCtx.filter = `blur(${Math.max(2, Math.round((smooth / 100) * 6 * blurRadiusFactor))}px)`;
            drawFramedCam(bCtx, 0, 0, bCanvas.width);
            bCtx.restore();
          }
          ctx.drawImage(bCanvas, camX, camY, camSize, camSize);
        } else {
          drawFramedCam(ctx, camX, camY, camSize);
        }
      } else {
        drawFramedCam(ctx, camX, camY, camSize);
      }
    } else if (!options.includeHtmlMotionsOnCanvas) {
      const camGrad = ctx.createLinearGradient(camX, camY, camX + camSize, camY + camSize);
      camGrad.addColorStop(0, '#2A2A28');
      camGrad.addColorStop(1, '#1A1A18');
      ctx.fillStyle = camGrad;
      ctx.fillRect(camX, camY, camSize, camSize);
      ctx.fillStyle = '#D5D4CE';
      ctx.font = `500 ${Math.max(10, Math.round(camSize * 0.11))}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('未录制摄像头', camX + camSize / 2, camY + camSize / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();
  }

  // Bilingual subtitles
  if (appearance.subtitleVisible) {
    const cue = project.subtitles.find(
      (s) => outputTime >= s.startTime && outputTime <= s.endTime
    );
    if (cue) {
      const scaleFactor = height / 720;
      const primarySize = Math.round(appearance.subtitleFontSize * scaleFactor);
      const secondarySize = Math.round(appearance.subtitleFontSize * 0.72 * scaleFactor);

      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      ctx.font = `600 ${primarySize}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
      const pw = ctx.measureText(cue.primaryText).width;
      let sw = 0;
      if (cue.secondaryText) {
        ctx.font = `500 ${secondarySize}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
        sw = ctx.measureText(cue.secondaryText).width;
      }

      const boxW = Math.min(width * 0.88, Math.max(pw, sw) + 34 * scaleFactor);
      const hasSecond = Boolean(cue.secondaryText);
      const boxH = (hasSecond ? primarySize + secondarySize + 24 : primarySize + 20) * 1.05;
      const boxX = (width - boxW) / 2;
      const boxY = height - boxH - height * 0.055;

      drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, 10 * scaleFactor);
      ctx.fillStyle = 'rgba(18, 18, 17, 0.72)';
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = `600 ${primarySize}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
      ctx.fillText(
        cue.primaryText,
        width / 2,
        hasSecond ? boxY + boxH * 0.36 : boxY + boxH * 0.52
      );

      if (cue.secondaryText) {
        ctx.fillStyle = 'rgba(242, 242, 238, 0.88)';
        ctx.font = `500 ${secondarySize}px "AlibabaPuHuiTi", "Segoe UI", sans-serif`;
        ctx.fillText(cue.secondaryText, width / 2, boxY + boxH * 0.73);
      }
      ctx.restore();
    }
  }

  // Burn HTML motion overlays into canvas during WYSIWYG export
  if (options.includeHtmlMotionsOnCanvas && project.htmlMotions.length > 0) {
    const sf = height / 720;
    for (const m of project.htmlMotions) {
      if (outputTime < m.startTime || outputTime > m.endTime) continue;
      ctx.save();
      const cx = (m.x / 100) * width;
      const cy = (m.y / 100) * height;
      ctx.translate(cx, cy);
      ctx.rotate((m.rotation * Math.PI) / 180);
      const sc = (m.scale / 100) * sf;
      ctx.scale(sc, sc);
      ctx.globalAlpha = Math.max(0, Math.min(1, m.opacity / 100));

      ctx.font = '600 15px "AlibabaPuHuiTi", "Segoe UI", sans-serif';
      const titleW = ctx.measureText(m.titleText || '').width;
      ctx.font = '400 11.5px "AlibabaPuHuiTi", "Segoe UI", sans-serif';
      const subW = m.subtitleText ? ctx.measureText(m.subtitleText).width : 0;
      const cardW = Math.max(140, Math.max(titleW, subW) + 32);
      const cardH = (m.badgeText ? 22 : 0) + 22 + (m.subtitleText ? 18 : 0) + 18;
      const rx = -cardW / 2;
      const ry = -cardH / 2;

      ctx.shadowColor = 'rgba(0, 0, 0, 0.24)';
      ctx.shadowBlur = 20;
      ctx.shadowOffsetY = 8;
      drawRoundedRectPath(ctx, rx, ry, cardW, cardH, 10);
      ctx.fillStyle = m.bgColor || '#FAFAF9';
      ctx.fill();
      ctx.shadowColor = 'transparent';

      let curY = ry + 12;
      if (m.badgeText) {
        ctx.font = '600 11px "AlibabaPuHuiTi", "Segoe UI", sans-serif';
        const bw = ctx.measureText(m.badgeText).width + 12;
        drawRoundedRectPath(ctx, rx + 14, curY, bw, 18, 4);
        ctx.fillStyle = m.accentColor || '#C4633F';
        ctx.fill();
        ctx.fillStyle = '#FFFFFF';
        ctx.textBaseline = 'middle';
        ctx.fillText(m.badgeText, rx + 20, curY + 9);
        curY += 23;
      }

      ctx.fillStyle = m.textColor || '#1C1C1B';
      ctx.font = '600 15px "AlibabaPuHuiTi", "Segoe UI", sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(m.titleText || '', rx + 14, curY);
      curY += 20;

      if (m.subtitleText) {
        ctx.globalAlpha *= 0.78;
        ctx.font = '400 11.5px "AlibabaPuHuiTi", "Segoe UI", sans-serif';
        ctx.fillText(m.subtitleText, rx + 14, curY);
      }
      ctx.restore();
    }
  }
}
