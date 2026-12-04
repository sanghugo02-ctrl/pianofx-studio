import { Midi } from '@tonejs/midi';
import { isBlackKey } from './midiParser';
import type { VideoScanOptions } from './types';

export interface KeySampleZone {
  midi: number;
  isBlack: boolean;
  normStart: number; // 0..1 across keyboard width
  normEnd: number;
}

interface RawDetectedNote {
  midi: number;
  startTime: number;
  endTime: number;
  velocity: number;
  hueSum: number;
  satSum: number;
  coloredSamples: number;
}

const STRIP_W = 1040;
const STRIP_H = 9;
const SAMPLE_ROWS = [1, 4, 7];

function getKeyRange(keyCount: 88 | 76 | 61): { minMidi: number; maxMidi: number } {
  if (keyCount === 76) return { minMidi: 28, maxMidi: 103 };
  if (keyCount === 61) return { minMidi: 36, maxMidi: 96 };
  return { minMidi: 21, maxMidi: 108 };
}

export function buildKeySampleZones(keyCount: 88 | 76 | 61): KeySampleZone[] {
  const { minMidi, maxMidi } = getKeyRange(keyCount);

  let whiteCount = 0;
  for (let m = minMidi; m <= maxMidi; m++) {
    if (!isBlackKey(m)) whiteCount++;
  }

  const zones: KeySampleZone[] = [];
  let whiteIdx = 0;

  for (let m = minMidi; m <= maxMidi; m++) {
    const black = isBlackKey(m);
    if (!black) {
      const hasLeftBlack = m - 1 >= minMidi && isBlackKey(m - 1);
      const hasRightBlack = m + 1 <= maxMidi && isBlackKey(m + 1);
      const leftEdge = whiteIdx + (hasLeftBlack ? 0.36 : 0.14);
      const rightEdge = whiteIdx + (hasRightBlack ? 0.64 : 0.86);
      zones.push({
        midi: m,
        isBlack: false,
        normStart: leftEdge / whiteCount,
        normEnd: rightEdge / whiteCount
      });
      whiteIdx++;
    } else {
      const pc = m % 12;
      let offset = 0;
      if (pc === 1) offset = -0.05;
      else if (pc === 3) offset = 0.05;
      else if (pc === 6) offset = -0.06;
      else if (pc === 10) offset = 0.06;
      const center = whiteIdx + offset;
      zones.push({
        midi: m,
        isBlack: true,
        normStart: Math.max(0, (center - 0.16) / whiteCount),
        normEnd: Math.min(1, (center + 0.16) / whiteCount)
      });
    }
  }

  return zones;
}

function rgbToHs(r: number, g: number, b: number): { hue: number; sat: number; val: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const val = max;
  const sat = max === 0 ? 0 : d / max;
  if (d === 0) return { hue: 0, sat: 0, val };

  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { hue: h, sat, val };
}

function circularHueDistance(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export interface SampledKeyState {
  active: boolean;
  brightness: number;
  hue: number;
  sat: number;
}

export function sampleStripKeys(
  stripData: Uint8ClampedArray,
  stripW: number,
  zones: KeySampleZone[],
  brightnessThreshold: number
): SampledKeyState[] {
  const results: SampledKeyState[] = new Array(zones.length);

  for (let zi = 0; zi < zones.length; zi++) {
    const z = zones[zi];
    const xStart = Math.max(0, Math.floor(z.normStart * stripW));
    const xEnd = Math.min(stripW - 1, Math.max(xStart, Math.floor(z.normEnd * stripW)));

    let allRowsHit = true;
    let totalVal = 0;
    let totalSat = 0;
    let sinHue = 0;
    let cosHue = 0;
    let count = 0;

    for (const row of SAMPLE_ROWS) {
      let rowValSum = 0;
      let rowCols = 0;
      for (let x = xStart; x <= xEnd; x++) {
        const idx = (row * stripW + x) * 4;
        const r = stripData[idx];
        const g = stripData[idx + 1];
        const b = stripData[idx + 2];
        const { hue, sat, val } = rgbToHs(r, g, b);

        rowValSum += val;
        rowCols++;
        totalVal += val;
        totalSat += sat;
        if (sat > 0.18) {
          const rad = (hue * Math.PI) / 180;
          sinHue += Math.sin(rad) * sat;
          cosHue += Math.cos(rad) * sat;
        }
        count++;
      }
      const rowAvgVal = rowCols > 0 ? rowValSum / rowCols : 0;
      if (rowAvgVal < brightnessThreshold) {
        allRowsHit = false;
      }
    }

    const avgVal = count > 0 ? totalVal / count : 0;
    const avgSat = count > 0 ? totalSat / count : 0;
    let avgHue = (Math.atan2(sinHue, cosHue) * 180) / Math.PI;
    if (avgHue < 0) avgHue += 360;

    results[zi] = {
      active: allRowsHit && avgVal >= brightnessThreshold,
      brightness: avgVal,
      hue: avgHue,
      sat: avgSat
    };
  }

  return results;
}

export function renderCalibrationPreview(
  previewCanvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  options: VideoScanOptions
): void {
  const ctx = previewCanvas.getContext('2d');
  if (!ctx || !video.videoWidth || !video.videoHeight) return;

  const w = previewCanvas.width;
  const h = previewCanvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(video, 0, 0, w, h);

  // Sample strip from current video frame to highlight detected keys live
  const stripCanvas = document.createElement('canvas');
  stripCanvas.width = STRIP_W;
  stripCanvas.height = STRIP_H;
  const sctx = stripCanvas.getContext('2d');
  const zones = buildKeySampleZones(options.keyCount);

  const sx = Math.max(0, options.leftXRatio * video.videoWidth);
  const sw = Math.max(10, (options.rightXRatio - options.leftXRatio) * video.videoWidth);
  const sy = Math.max(0, Math.min(video.videoHeight - STRIP_H, options.scanYRatio * video.videoHeight - 4));

  let states: SampledKeyState[] = [];
  if (sctx) {
    sctx.drawImage(video, sx, sy, sw, STRIP_H, 0, 0, STRIP_W, STRIP_H);
    const img = sctx.getImageData(0, 0, STRIP_W, STRIP_H);
    states = sampleStripKeys(img.data, STRIP_W, zones, options.brightnessThreshold);
  }

  const leftPx = options.leftXRatio * w;
  const rightPx = options.rightXRatio * w;
  const spanPx = Math.max(10, rightPx - leftPx);
  const scanY = options.scanYRatio * h;

  // Dim outside keyboard bounds
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(0, 0, leftPx, h);
  ctx.fillRect(rightPx, 0, w - rightPx, h);

  // Scan line
  ctx.strokeStyle = '#ff2a4b';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(leftPx, scanY);
  ctx.lineTo(rightPx, scanY);
  ctx.stroke();

  // Left/Right crop guides
  ctx.strokeStyle = 'rgba(255, 190, 90, 0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(leftPx, 0);
  ctx.lineTo(leftPx, h);
  ctx.moveTo(rightPx, 0);
  ctx.lineTo(rightPx, h);
  ctx.stroke();

  // Key zone markers & live active detection indicator
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const kx = leftPx + z.normStart * spanPx;
    const kw = Math.max(1.5, (z.normEnd - z.normStart) * spanPx);
    const active = states[i]?.active;

    if (active) {
      ctx.fillStyle = 'rgba(46, 229, 157, 0.9)';
      ctx.fillRect(kx, scanY - 12, kw, 24);
    } else {
      ctx.fillStyle = z.isBlack ? 'rgba(130, 170, 255, 0.4)' : 'rgba(255, 255, 255, 0.25)';
      ctx.fillRect(kx, scanY - 4, kw, 8);
    }
  }
}

export function buildMidiFromDetectedNotes(
  notes: RawDetectedNote[],
  splitPoint: number
): Uint8Array {
  const midi = new Midi();
  midi.header.setTempo(120);
  const rh = midi.addTrack();
  rh.name = 'Right Hand';
  const lh = midi.addTrack();
  lh.name = 'Left Hand';

  // Filter spurious flashes < 75ms
  const valid = notes.filter((n) => n.endTime - n.startTime >= 0.075);

  // Detect if two distinct color hues exist (e.g. Synthesia blue vs green/orange)
  const colored = valid.filter((n) => n.coloredSamples > 0 && n.satSum / n.coloredSamples >= 0.24);
  let useHueClusters = false;
  let hueA = 0;
  let hueB = 0;
  let leftIsA = true;

  if (colored.length >= 6) {
    const hist = new Array<number>(36).fill(0);
    for (const n of colored) {
      const h = (n.hueSum / n.coloredSamples + 360) % 360;
      const bin = Math.floor(h / 10) % 36;
      hist[bin]++;
    }
    let peak1 = 0;
    for (let b = 1; b < 36; b++) {
      if (hist[b] > hist[peak1]) peak1 = b;
    }
    hueA = peak1 * 10 + 5;

    let peak2 = -1;
    let peak2Score = 0;
    for (let b = 0; b < 36; b++) {
      const h = b * 10 + 5;
      if (circularHueDistance(h, hueA) >= 28 && hist[b] > peak2Score) {
        peak2Score = hist[b];
        peak2 = b;
      }
    }

    if (peak2 !== -1 && peak2Score >= colored.length * 0.12) {
      hueB = peak2 * 10 + 5;
      let sumPitchA = 0;
      let cntA = 0;
      let sumPitchB = 0;
      let cntB = 0;
      for (const n of colored) {
        const h = (n.hueSum / n.coloredSamples + 360) % 360;
        if (circularHueDistance(h, hueA) <= circularHueDistance(h, hueB)) {
          sumPitchA += n.midi;
          cntA++;
        } else {
          sumPitchB += n.midi;
          cntB++;
        }
      }
      if (cntA > 0 && cntB > 0) {
        useHueClusters = true;
        leftIsA = sumPitchA / cntA < sumPitchB / cntB;
      }
    }
  }

  for (const n of valid) {
    let isLeft = n.midi < splitPoint;
    if (useHueClusters && n.coloredSamples > 0 && n.satSum / n.coloredSamples >= 0.2) {
      const h = (n.hueSum / n.coloredSamples + 360) % 360;
      const closerToA = circularHueDistance(h, hueA) <= circularHueDistance(h, hueB);
      isLeft = leftIsA ? closerToA : !closerToA;
    }

    const track = isLeft ? lh : rh;
    track.addNote({
      midi: n.midi,
      time: n.startTime,
      duration: Math.max(0.08, n.endTime - n.startTime),
      velocity: Math.max(0.35, Math.min(0.95, n.velocity))
    });
  }

  return midi.toArray();
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (Math.abs(video.currentTime - timeSec) < 0.004 && video.readyState >= 2) {
      resolve();
      return;
    }
    const onSeeked = (): void => {
      cleanup();
      resolve();
    };
    const onError = (): void => {
      cleanup();
      reject(new Error('Erreur de lecture vidéo pendant le scan'));
    };
    const cleanup = (): void => {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = timeSec;
  });
}

export async function scanFallingKeysVideo(
  video: HTMLVideoElement,
  options: VideoScanOptions,
  onProgress?: (ratio: number, detectedNotes: number) => void,
  abortSignal?: AbortSignal
): Promise<{ midiBytes: Uint8Array; noteCount: number }> {
  if (!video.duration || !Number.isFinite(video.duration) || video.videoWidth === 0) {
    throw new Error('Vidéo invalide ou métadonnées non chargées.');
  }

  const stripCanvas = document.createElement('canvas');
  stripCanvas.width = STRIP_W;
  stripCanvas.height = STRIP_H;
  const sctx = stripCanvas.getContext('2d', { willReadFrequently: true });
  if (!sctx) {
    throw new Error('Contexte Canvas 2D indisponible pour le scan vidéo.');
  }

  const zones = buildKeySampleZones(options.keyCount);
  const sx = Math.max(0, options.leftXRatio * video.videoWidth);
  const sw = Math.max(10, (options.rightXRatio - options.leftXRatio) * video.videoWidth);
  const sy = Math.max(0, Math.min(video.videoHeight - STRIP_H, options.scanYRatio * video.videoHeight - 4));

  const stepSec = 0.04; // 25 Hz sampling
  const duration = video.duration;
  const openNotes = new Array<RawDetectedNote | null>(zones.length).fill(null);
  const prevBrightness = new Float32Array(zones.length);
  const peakBrightness = new Float32Array(zones.length);
  const finishedNotes: RawDetectedNote[] = [];

  for (let t = 0; t <= duration; t += stepSec) {
    if (abortSignal?.aborted) {
      throw new Error('Extraction annulée.');
    }

    await seekVideo(video, Math.min(duration, t));
    sctx.drawImage(video, sx, sy, sw, STRIP_H, 0, 0, STRIP_W, STRIP_H);
    const img = sctx.getImageData(0, 0, STRIP_W, STRIP_H);
    const states = sampleStripKeys(img.data, STRIP_W, zones, options.brightnessThreshold);

    for (let i = 0; i < zones.length; i++) {
      const st = states[i];
      const open = openNotes[i];

      if (st.active) {
        if (!open) {
          openNotes[i] = {
            midi: zones[i].midi,
            startTime: t,
            endTime: t + stepSec,
            velocity: Math.min(0.95, 0.45 + (st.brightness / 255) * 0.5),
            hueSum: st.sat > 0.18 ? st.hue : 0,
            satSum: st.sat > 0.18 ? st.sat : 0,
            coloredSamples: st.sat > 0.18 ? 1 : 0
          };
          peakBrightness[i] = st.brightness;
        } else {
          // Detect re-attack on the same key if brightness dipped significantly then jumped back
          const dipped = prevBrightness[i] < peakBrightness[i] * 0.6;
          const jumped = st.brightness > prevBrightness[i] * 1.28;
          if (dipped && jumped && t - open.startTime >= 0.08) {
            open.endTime = Math.max(open.startTime + 0.08, t - stepSec * 0.5);
            finishedNotes.push(open);
            openNotes[i] = {
              midi: zones[i].midi,
              startTime: t,
              endTime: t + stepSec,
              velocity: Math.min(0.95, 0.45 + (st.brightness / 255) * 0.5),
              hueSum: st.sat > 0.18 ? st.hue : 0,
              satSum: st.sat > 0.18 ? st.sat : 0,
              coloredSamples: st.sat > 0.18 ? 1 : 0
            };
            peakBrightness[i] = st.brightness;
          } else {
            open.endTime = t + stepSec;
            if (st.brightness > peakBrightness[i]) peakBrightness[i] = st.brightness;
            if (st.sat > 0.18) {
              open.hueSum += st.hue;
              open.satSum += st.sat;
              open.coloredSamples++;
            }
          }
        }
      } else if (open) {
        open.endTime = t;
        finishedNotes.push(open);
        openNotes[i] = null;
        peakBrightness[i] = 0;
      }

      prevBrightness[i] = st.brightness;
    }

    onProgress?.(Math.min(1, t / duration), finishedNotes.length);
  }

  for (let i = 0; i < openNotes.length; i++) {
    const open = openNotes[i];
    if (open) {
      open.endTime = Math.min(duration, open.endTime);
      finishedNotes.push(open);
    }
  }

  finishedNotes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  const validCount = finishedNotes.filter((n) => n.endTime - n.startTime >= 0.075).length;
  const midiBytes = buildMidiFromDetectedNotes(finishedNotes, options.splitPoint);
  return { midiBytes, noteCount: validCount };
}

export function registerHeadlessScanner(): void {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  if (params.get('headlessScan') !== '1') return;

  (window as unknown as Record<string, unknown>).__runHeadlessVideoScan = async (
    videoUrl: string,
    opts: Partial<VideoScanOptions> = {}
  ): Promise<{ base64Midi: string; noteCount: number }> => {
    const video = document.createElement('video');
    video.crossOrigin = 'anonymous';
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = videoUrl;

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error(`Impossible de charger ${videoUrl}`));
    });

    const scanOpts: VideoScanOptions = {
      scanYRatio: opts.scanYRatio ?? 0.68,
      leftXRatio: opts.leftXRatio ?? 0.0,
      rightXRatio: opts.rightXRatio ?? 1.0,
      brightnessThreshold: opts.brightnessThreshold ?? 115,
      keyCount: opts.keyCount ?? 88,
      splitPoint: opts.splitPoint ?? 60
    };

    const result = await scanFallingKeysVideo(video, scanOpts);
    let binary = '';
    for (let i = 0; i < result.midiBytes.length; i++) {
      binary += String.fromCharCode(result.midiBytes[i]);
    }
    return {
      base64Midi: btoa(binary),
      noteCount: result.noteCount
    };
  };
}
