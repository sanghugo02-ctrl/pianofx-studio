import { isBlackKey, midiToNoteName } from './midiParser';
import type {
  AppSettings,
  Hand,
  ParsedSong,
  SongNote
} from './types';

interface KeyLayout {
  midi: number;
  isBlack: boolean;
  // Normalized coordinates in full 88-key white-key units (52 white keys: 0..52)
  unitX: number;
  unitWidth: number;
  // Screen pixel coordinates computed each frame from current zoom camera
  px: number;
  py: number;
  pw: number;
  ph: number;
  visible: boolean;
}

export interface ActiveVisualKey {
  midi: number;
  velocity: number;
  hand: Hand;
  startedAtMs: number;
  isSongNote: boolean;
}

interface WrongKeyFlash {
  midi: number;
  startedAtMs: number;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  phase: number;
  freq1: number;
  freq2: number;
  turbulence: number;
  spriteIndex: number; // 0 = white, 1 = silver, 2 = coral, 3 = amber
}

export interface RenderFrameState {
  song: ParsedSong | null;
  songTime: number;
  settings: AppSettings;
  isWaiting: boolean;
  waitingPitches: ReadonlySet<number>;
  userHeldKeys: ReadonlyMap<number, { velocity: number; startedAtMs: number }>;
  songActiveNotes: readonly SongNote[];
  loopA: number | null;
  loopB: number | null;
  fps: number;
  nowMs: number;
  dt: number;
}

const MAX_PARTICLES = 1200;
const WHITE_KEYS_COUNT = 52;
const MIN_MIDI = 21;
const MAX_MIDI = 108;

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rTop: number,
  rBottom: number
): void {
  const rt = Math.min(rTop, w * 0.5, h * 0.5);
  const rb = Math.min(rBottom, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rt, y);
  ctx.lineTo(x + w - rt, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rt);
  ctx.lineTo(x + w, y + h - rb);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rb, y + h);
  ctx.lineTo(x + rb, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rb);
  ctx.lineTo(x, y + rt);
  ctx.quadraticCurveTo(x, y, x + rt, y);
  ctx.closePath();
}

export class PianoRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 1280;
  private height = 720;
  private dpr = 1;

  private keys: KeyLayout[] = [];
  private keyByMidi = new Map<number, KeyLayout>();

  // Camera zoom in white-key unit coordinates (0..52)
  private camStartUnit = 0;
  private camEndUnit = WHITE_KEYS_COUNT;
  private targetStartUnit = 0;
  private targetEndUnit = WHITE_KEYS_COUNT;

  // Offscreen pre-rendered glow & spark sprites (zero shadowBlur in render loop)
  private bloomCoralSprite: HTMLCanvasElement;
  private bloomAmberSprite: HTMLCanvasElement;
  private bloomWhiteCoreSprite: HTMLCanvasElement;
  private sparkSprites: HTMLCanvasElement[] = [];

  // Object pool for ascending sparks
  private particles: Particle[] = [];
  private particleCursor = 0;

  // Track recent note strike times for initial bloom burst & wrong key flashes
  private strikeBoostMs = new Map<number, number>();
  private wrongKeyFlashes: WrongKeyFlash[] = [];
  private prevActiveSongNoteIds = new Set<number>();
  private videoBackdropActive = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    // IMPORTANT: Do NOT pass desynchronized: true so Chrome Android keeps DOM toolbar layered cleanly above Canvas
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      throw new Error('Impossible d’initialiser le contexte Canvas 2D.');
    }
    this.ctx = ctx;

    this.initKeyLayouts();
    this.bloomCoralSprite = this.createRadialSprite(128, [
      [0, 'rgba(255, 245, 248, 0.95)'],
      [0.2, 'rgba(255, 110, 140, 0.78)'],
      [0.48, 'rgba(255, 42, 75, 0.36)'],
      [1, 'rgba(255, 42, 75, 0)']
    ]);
    this.bloomAmberSprite = this.createRadialSprite(128, [
      [0, 'rgba(255, 248, 236, 0.92)'],
      [0.2, 'rgba(255, 175, 92, 0.72)'],
      [0.5, 'rgba(255, 136, 38, 0.32)'],
      [1, 'rgba(255, 136, 38, 0)']
    ]);
    this.bloomWhiteCoreSprite = this.createRadialSprite(96, [
      [0, 'rgba(255, 255, 255, 1)'],
      [0.3, 'rgba(255, 225, 232, 0.65)'],
      [1, 'rgba(255, 42, 75, 0)']
    ]);

    this.sparkSprites = [
      // 0: pure incandescent white
      this.createRadialSprite(32, [
        [0, 'rgba(255, 255, 255, 1)'],
        [0.35, 'rgba(245, 248, 255, 0.7)'],
        [1, 'rgba(255, 255, 255, 0)']
      ]),
      // 1: silver-pearl
      this.createRadialSprite(32, [
        [0, 'rgba(245, 248, 255, 0.95)'],
        [0.4, 'rgba(205, 214, 230, 0.58)'],
        [1, 'rgba(180, 195, 220, 0)']
      ]),
      // 2: coral-pink tint
      this.createRadialSprite(32, [
        [0, 'rgba(255, 240, 244, 0.95)'],
        [0.35, 'rgba(255, 115, 145, 0.62)'],
        [1, 'rgba(255, 42, 75, 0)']
      ]),
      // 3: amber tint
      this.createRadialSprite(32, [
        [0, 'rgba(255, 245, 230, 0.95)'],
        [0.35, 'rgba(255, 160, 75, 0.58)'],
        [1, 'rgba(255, 136, 38, 0)']
      ])
    ];

    this.initParticlePool();
    this.resize();
  }

  private initKeyLayouts(): void {
    let whiteIdx = 0;
    const blackWidthUnits = 0.62;
    for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
      const black = isBlackKey(midi);
      let unitX = 0;
      let unitWidth = 1;
      if (!black) {
        unitX = whiteIdx;
        unitWidth = 1;
        whiteIdx++;
      } else {
        // Subtle authentic piano black-key offsets relative to adjacent white keys
        const pc = midi % 12;
        let offset = 0;
        if (pc === 1) offset = -0.05; // C#
        else if (pc === 3) offset = 0.05; // D#
        else if (pc === 6) offset = -0.06; // F#
        else if (pc === 8) offset = 0.0; // G#
        else if (pc === 10) offset = 0.06; // A#
        unitX = whiteIdx - blackWidthUnits * 0.5 + offset;
        unitWidth = blackWidthUnits;
      }
      const layout: KeyLayout = {
        midi,
        isBlack: black,
        unitX,
        unitWidth,
        px: 0,
        py: 0,
        pw: 0,
        ph: 0,
        visible: false
      };
      this.keys.push(layout);
      this.keyByMidi.set(midi, layout);
    }
  }

  private createRadialSprite(
    size: number,
    stops: Array<[number, string]>
  ): HTMLCanvasElement {
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    if (octx) {
      const half = size * 0.5;
      const grad = octx.createRadialGradient(half, half, 0, half, half, half);
      for (const [offset, color] of stops) {
        grad.addColorStop(offset, color);
      }
      octx.fillStyle = grad;
      octx.fillRect(0, 0, size, size);
    }
    return off;
  }

  private initParticlePool(): void {
    this.particles = new Array<Particle>(MAX_PARTICLES);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles[i] = {
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0,
        maxLife: 1,
        size: 4,
        phase: 0,
        freq1: 0.03,
        freq2: 0.05,
        turbulence: 18,
        spriteIndex: 0
      };
    }
  }

  public resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(320, rect.width || window.innerWidth);
    const cssH = Math.max(240, rect.height || window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.width = cssW;
    this.height = cssH;
    this.canvas.width = Math.round(cssW * this.dpr);
    this.canvas.height = Math.round(cssH * this.dpr);
  }

  public triggerStrike(midi: number, velocity: number, hand: Hand = 'right', colorTheme: AppSettings['colorTheme'] = 'coral-unified'): void {
    const now = performance.now();
    this.strikeBoostMs.set(midi, now);

    const key = this.keyByMidi.get(midi);
    if (!key || !key.visible) return;

    const keyboardTop = this.getKeyboardTopY();
    const centerX = key.px + key.pw * 0.5;
    const burstCount = Math.round(10 + velocity * 18);
    const useAmber = colorTheme === 'hands-split' && hand === 'left';

    for (let i = 0; i < burstCount; i++) {
      this.spawnParticle(
        centerX + (Math.random() - 0.5) * key.pw * 0.9,
        keyboardTop - 2 - Math.random() * 6,
        velocity,
        true,
        useAmber
      );
    }
  }

  public triggerWrongKey(midi: number): void {
    this.wrongKeyFlashes.push({
      midi,
      startedAtMs: performance.now()
    });
  }

  public clearTransientEffects(): void {
    this.strikeBoostMs.clear();
    this.wrongKeyFlashes.length = 0;
    this.prevActiveSongNoteIds.clear();
  }

  private spawnParticle(
    x: number,
    y: number,
    velocity: number,
    isBurst: boolean,
    useAmber: boolean
  ): void {
    const p = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

    const speedScale = 0.7 + velocity * 0.7;
    p.active = true;
    p.x = x;
    p.y = y;
    p.vx = (Math.random() - 0.5) * (isBurst ? 65 : 28);
    p.vy = -(isBurst ? 95 + Math.random() * 145 : 65 + Math.random() * 95) * speedScale;
    p.life = 0;
    p.maxLife = isBurst ? 0.8 + Math.random() * 0.9 : 1.0 + Math.random() * 1.15;
    p.size = (isBurst ? 5 : 3.5) + Math.random() * (4.5 + velocity * 4);
    p.phase = Math.random() * Math.PI * 2;
    p.freq1 = 0.016 + Math.random() * 0.016;
    p.freq2 = 0.025 + Math.random() * 0.02;
    p.turbulence = 18 + Math.random() * 34;

    const roll = Math.random();
    if (roll < 0.45) p.spriteIndex = 0; // pure white
    else if (roll < 0.8) p.spriteIndex = 1; // silver
    else p.spriteIndex = useAmber ? 3 : 2; // subtle coral/amber
  }

  public getKeyboardTopPx(): number {
    return this.getKeyboardTopY();
  }

  public setVideoBackdropActive(active: boolean): void {
    this.videoBackdropActive = active;
  }

  private getKeyboardHeight(): number {
    return Math.max(106, Math.min(180, Math.round(this.height * 0.185)));
  }

  private getKeyboardTopY(): number {
    return this.height - this.getKeyboardHeight();
  }

  private updateCameraTargets(song: ParsedSong | null, settings: AppSettings): void {
    if (
      this.videoBackdropActive ||
      !song ||
      !settings.autoZoom ||
      settings.playMode === 'free' ||
      song.notes.length === 0
    ) {
      this.targetStartUnit = 0;
      this.targetEndUnit = WHITE_KEYS_COUNT;
      return;
    }

    const lowMidi = Math.max(MIN_MIDI, song.minMidi - 2);
    const highMidi = Math.min(MAX_MIDI, song.maxMidi + 2);

    const lowKey = this.keyByMidi.get(lowMidi);
    const highKey = this.keyByMidi.get(highMidi);
    if (!lowKey || !highKey) {
      this.targetStartUnit = 0;
      this.targetEndUnit = WHITE_KEYS_COUNT;
      return;
    }

    let startUnit = Math.floor(lowKey.unitX);
    let endUnit = Math.ceil(highKey.unitX + highKey.unitWidth);

    // Ensure a comfortable minimum span (20 white keys) so keys aren't overly huge
    const minSpan = 20;
    if (endUnit - startUnit < minSpan) {
      const mid = (startUnit + endUnit) * 0.5;
      startUnit = Math.round(mid - minSpan * 0.5);
      endUnit = startUnit + minSpan;
    }

    if (startUnit < 0) {
      endUnit = Math.min(WHITE_KEYS_COUNT, endUnit - startUnit);
      startUnit = 0;
    }
    if (endUnit > WHITE_KEYS_COUNT) {
      startUnit = Math.max(0, startUnit - (endUnit - WHITE_KEYS_COUNT));
      endUnit = WHITE_KEYS_COUNT;
    }

    this.targetStartUnit = startUnit;
    this.targetEndUnit = endUnit;
  }

  private computeKeyPixelGeometries(dt: number): void {
    const lerpFactor = 1 - Math.exp(-8.5 * Math.min(dt, 0.05));
    this.camStartUnit += (this.targetStartUnit - this.camStartUnit) * lerpFactor;
    this.camEndUnit += (this.targetEndUnit - this.camEndUnit) * lerpFactor;

    const visibleUnits = Math.max(10, this.camEndUnit - this.camStartUnit);
    const whiteWidthPx = this.width / visibleUnits;
    const kbTop = this.getKeyboardTopY();
    const kbHeight = this.getKeyboardHeight();
    const blackHeight = kbHeight * 0.61;

    for (const key of this.keys) {
      const px = (key.unitX - this.camStartUnit) * whiteWidthPx;
      const pw = key.unitWidth * whiteWidthPx;
      key.px = px;
      key.py = kbTop;
      key.pw = pw;
      key.ph = key.isBlack ? blackHeight : kbHeight;
      key.visible = px + pw >= -4 && px <= this.width + 4;
    }
  }

  public getKeyAtPoint(clientX: number, clientY: number): { midi: number; velocity: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const kbTop = this.getKeyboardTopY();

    if (y < kbTop || y > this.height || x < 0 || x > this.width) {
      return null;
    }

    // Check black keys first since they sit on top of white keys
    for (const key of this.keys) {
      if (!key.visible || !key.isBlack) continue;
      if (x >= key.px && x <= key.px + key.pw && y >= key.py && y <= key.py + key.ph) {
        const relY = Math.max(0, Math.min(1, (y - key.py) / key.ph));
        const velocity = 0.58 + relY * 0.34;
        return { midi: key.midi, velocity };
      }
    }

    // Then check white keys
    for (const key of this.keys) {
      if (!key.visible || key.isBlack) continue;
      if (x >= key.px && x <= key.px + key.pw && y >= key.py && y <= key.py + key.ph) {
        const relY = Math.max(0, Math.min(1, (y - key.py) / key.ph));
        const velocity = 0.56 + relY * 0.36;
        return { midi: key.midi, velocity };
      }
    }

    return null;
  }

  public render(state: RenderFrameState): void {
    const { ctx, width, height, dpr } = this;
    const {
      song,
      songTime,
      settings,
      isWaiting,
      waitingPitches,
      userHeldKeys,
      songActiveNotes,
      loopA,
      loopB,
      fps,
      nowMs,
      dt
    } = state;

    this.updateCameraTargets(song, settings);
    this.computeKeyPixelGeometries(dt);

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const kbTop = this.getKeyboardTopY();
    const kbHeight = this.getKeyboardHeight();

    // 1. Background: transparent above keyboard when YouTube backdrop is active, else pure black
    if (this.videoBackdropActive) {
      ctx.clearRect(0, 0, width, height);
    } else {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
      // 2. Subtle vertical octave / reference grid lines (C and F)
      this.renderReferenceGrid(ctx, kbTop);
    }

    // Track newly impacting song notes for initial burst & bloom
    const currentSongNoteIds = new Set<number>();
    for (const note of songActiveNotes) {
      currentSongNoteIds.add(note.id);
      if (!this.prevActiveSongNoteIds.has(note.id)) {
        this.triggerStrike(note.midi, note.velocity, note.hand, settings.colorTheme);
      }
    }
    this.prevActiveSongNoteIds = currentSongNoteIds;

    // Build unified map of active glowing keys (user input + active song notes in demo/validated)
    const activeGlowByMidi = new Map<number, ActiveVisualKey>();
    for (const note of songActiveNotes) {
      const existing = activeGlowByMidi.get(note.midi);
      if (!existing || note.velocity > existing.velocity) {
        activeGlowByMidi.set(note.midi, {
          midi: note.midi,
          velocity: note.velocity,
          hand: note.hand,
          startedAtMs: this.strikeBoostMs.get(note.midi) ?? nowMs,
          isSongNote: true
        });
      }
    }
    for (const [midi, held] of userHeldKeys.entries()) {
      const hand: Hand = midi >= settings.splitPoint ? 'right' : 'left';
      activeGlowByMidi.set(midi, {
        midi,
        velocity: held.velocity,
        hand,
        startedAtMs: held.startedAtMs,
        isSongNote: false
      });
    }

    // 3. Falling neon note bars (when not in Free Play or YouTube video mode)
    const pixelsPerSecond = 260 * settings.fallSpeed;
    if (song && !this.videoBackdropActive && settings.playMode !== 'free') {
      this.renderLoopMarkers(ctx, kbTop, songTime, pixelsPerSecond, loopA, loopB);
      this.renderFallingBars(ctx, song, songTime, kbTop, pixelsPerSecond, settings, nowMs);
    }

    // 4. Particles (ascending sparks from active keys)
    this.updateAndRenderParticles(ctx, kbTop, activeGlowByMidi, settings, dt, nowMs);

    // 5. Impact horizon line + additive incandescent bloom
    this.renderImpactLineAndBloom(ctx, kbTop, activeGlowByMidi, settings, nowMs);

    // 6. Virtual 88-key keyboard
    this.renderKeyboard(ctx, kbTop, kbHeight, activeGlowByMidi, waitingPitches, isWaiting, settings, nowMs);

    // 7. Optional subtle FPS indicator
    if (settings.showFps) {
      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${Math.round(fps)} FPS`, 12, kbTop - 10);
    }

    ctx.restore();
  }

  private renderReferenceGrid(ctx: CanvasRenderingContext2D, kbTop: number): void {
    ctx.lineWidth = 1;
    for (const key of this.keys) {
      if (!key.visible || key.isBlack) continue;
      const pc = key.midi % 12;
      if (pc === 0 || pc === 5) {
        ctx.strokeStyle = pc === 0 ? 'rgba(255, 255, 255, 0.06)' : 'rgba(255, 255, 255, 0.028)';
        const x = Math.round(key.px) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, kbTop);
        ctx.stroke();
      }
    }
  }

  private renderLoopMarkers(
    ctx: CanvasRenderingContext2D,
    kbTop: number,
    songTime: number,
    pixelsPerSecond: number,
    loopA: number | null,
    loopB: number | null
  ): void {
    const drawMarker = (time: number, label: string, color: string): void => {
      const y = kbTop - (time - songTime) * pixelsPerSecond;
      if (y < -20 || y > kbTop + 5) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(this.width, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(label, 12, y - 4);
      ctx.restore();
    };

    if (loopA !== null) drawMarker(loopA, 'BOUCLE A', 'rgba(255, 190, 90, 0.72)');
    if (loopB !== null) drawMarker(loopB, 'BOUCLE B', 'rgba(255, 70, 105, 0.8)');
  }

  private renderFallingBars(
    ctx: CanvasRenderingContext2D,
    song: ParsedSong,
    songTime: number,
    kbTop: number,
    pixelsPerSecond: number,
    settings: AppSettings,
    nowMs: number
  ): void {
    const visibleTimeWindow = kbTop / pixelsPerSecond + 0.25;
    const minVisibleTime = songTime - 0.12;
    const maxVisibleTime = songTime + visibleTimeWindow;

    const showLabels = settings.noteLabels !== 'off';
    const labelMode = settings.noteLabels === 'solfege' ? 'solfege' : 'english';

    // Binary search for first note whose endTime >= minVisibleTime
    const notes = song.notes;
    let lo = 0;
    let hi = notes.length - 1;
    let startIdx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].startTime < minVisibleTime - 6) {
        startIdx = mid + 1;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    for (let i = startIdx; i < notes.length; i++) {
      const note = notes[i];
      if (note.startTime > maxVisibleTime) break;
      if (note.endTime < minVisibleTime) continue;

      const key = this.keyByMidi.get(note.midi);
      if (!key || !key.visible) continue;

      const isSelectedHand =
        settings.handSelection === 'both' || settings.handSelection === note.hand;

      const yBottom = kbTop - (note.startTime - songTime) * pixelsPerSecond;
      const yTop = kbTop - (note.endTime - songTime) * pixelsPerSecond;

      const clampedBottom = Math.min(kbTop, yBottom);
      const clampedTop = Math.max(-16, yTop);
      const barHeight = Math.max(4, clampedBottom - clampedTop);
      if (clampedTop >= kbTop || clampedBottom <= 0) continue;

      const pad = key.isBlack ? Math.max(1, key.pw * 0.06) : Math.max(1.5, key.pw * 0.08);
      const bx = key.px + pad;
      const bw = Math.max(4, key.pw - pad * 2);
      const radius = Math.min(6, bw * 0.35, barHeight * 0.4);

      const useAmber = settings.colorTheme === 'hands-split' && note.hand === 'left';
      const isImpacting = note.startTime <= songTime && note.endTime >= songTime;

      ctx.save();
      if (!isSelectedHand) {
        ctx.globalAlpha = 0.22;
      }

      // Soft outer neon halo using additive pass for selected active/falling notes
      if (isSelectedHand) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = useAmber
          ? isImpacting
            ? 'rgba(255, 145, 45, 0.32)'
            : 'rgba(255, 136, 38, 0.16)'
          : isImpacting
            ? 'rgba(255, 42, 75, 0.38)'
            : 'rgba(255, 42, 75, 0.18)';
        drawRoundedRectPath(ctx, bx - 3, clampedTop - 3, bw + 6, barHeight + 6, radius + 2, radius + 2);
        ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      }

      // Main neon body gradient
      const bodyGrad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      if (useAmber) {
        bodyGrad.addColorStop(0, key.isBlack ? '#D96614' : '#FF7718');
        bodyGrad.addColorStop(0.5, isImpacting ? '#FFD9B3' : '#FFA657');
        bodyGrad.addColorStop(1, key.isBlack ? '#D96614' : '#FF7718');
      } else {
        bodyGrad.addColorStop(0, key.isBlack ? '#D81B3A' : '#FF2246');
        bodyGrad.addColorStop(0.5, isImpacting ? '#FFE8EE' : '#FF7A92');
        bodyGrad.addColorStop(1, key.isBlack ? '#D81B3A' : '#FF2246');
      }

      ctx.fillStyle = bodyGrad;
      drawRoundedRectPath(ctx, bx, clampedTop, bw, barHeight, radius, radius);
      ctx.fill();

      // Inner luminous pinkish-white core filament
      if (bw >= 8 && barHeight >= 10) {
        const coreW = Math.max(2, bw * 0.34);
        const coreX = bx + (bw - coreW) * 0.5;
        const pulse = isImpacting ? 0.92 + 0.08 * Math.sin(nowMs * 0.025) : 0.72;
        ctx.fillStyle = useAmber
          ? `rgba(255, 245, 232, ${pulse * 0.78})`
          : `rgba(255, 238, 243, ${pulse * 0.85})`;
        drawRoundedRectPath(
          ctx,
          coreX,
          clampedTop + 2,
          coreW,
          Math.max(2, barHeight - 4),
          Math.min(3, coreW * 0.5),
          Math.min(3, coreW * 0.5)
        );
        ctx.fill();
      }

      // Crisp specular top/side border
      ctx.strokeStyle = useAmber ? 'rgba(255, 210, 165, 0.55)' : 'rgba(255, 195, 208, 0.6)';
      ctx.lineWidth = 1;
      drawRoundedRectPath(ctx, bx + 0.5, clampedTop + 0.5, bw - 1, barHeight - 1, radius, radius);
      ctx.stroke();

      // Optional note name label near bottom of bar
      if (showLabels && isSelectedHand && barHeight >= 22 && bw >= 16) {
        const label = midiToNoteName(note.midi, labelMode);
        const fontSize = Math.max(9, Math.min(12, Math.floor(bw * 0.42)));
        ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(20, 4, 8, 0.88)';
        ctx.fillText(label, bx + bw * 0.5, clampedBottom - 4);
      }

      ctx.restore();
    }
  }

  private updateAndRenderParticles(
    ctx: CanvasRenderingContext2D,
    kbTop: number,
    activeGlowByMidi: Map<number, ActiveVisualKey>,
    settings: AppSettings,
    dt: number,
    nowMs: number
  ): void {
    // Emit continuous rising sparks from held / active keys
    const emitChance = Math.min(1, dt * 110);
    for (const active of activeGlowByMidi.values()) {
      const key = this.keyByMidi.get(active.midi);
      if (!key || !key.visible) continue;
      const useAmber = settings.colorTheme === 'hands-split' && active.hand === 'left';
      const count = active.velocity > 0.72 ? 2 : 1;
      for (let c = 0; c < count; c++) {
        if (Math.random() <= emitChance * (0.55 + active.velocity * 0.75)) {
          this.spawnParticle(
            key.px + Math.random() * key.pw,
            kbTop - 1 - Math.random() * 4,
            active.velocity,
            false,
            useAmber
          );
        }
      }
    }

    const timeSec = nowMs * 0.001;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.life += dt;
      if (p.life >= p.maxLife || p.y < -30) {
        p.active = false;
        continue;
      }

      const progress = p.life / p.maxLife;
      // Organic upward swirl turbulence (multi-frequency sinusoidal noise)
      const swirl =
        Math.sin(p.y * p.freq1 + p.phase + timeSec * 3.1) * p.turbulence +
        Math.cos(p.y * p.freq2 - p.phase + timeSec * 1.9) * (p.turbulence * 0.55);

      p.x += (p.vx + swirl) * dt;
      p.y += p.vy * dt;
      p.vx *= Math.pow(0.28, dt);
      p.vy *= Math.pow(0.75, dt);

      // Fade in quickly, shimmer, and smoothly fade out
      const fadeIn = Math.min(1, progress * 8);
      const fadeOut = Math.pow(1 - progress, 1.45);
      const shimmer = 0.72 + 0.28 * Math.sin(timeSec * 18 + p.phase);
      const alpha = fadeIn * fadeOut * shimmer;
      if (alpha <= 0.01) continue;

      const drawSize = p.size * (1 - progress * 0.35);
      const sprite = this.sparkSprites[p.spriteIndex];
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.drawImage(sprite, p.x - drawSize, p.y - drawSize, drawSize * 2, drawSize * 2);
    }

    ctx.restore();
  }

  private renderImpactLineAndBloom(
    ctx: CanvasRenderingContext2D,
    kbTop: number,
    activeGlowByMidi: Map<number, ActiveVisualKey>,
    settings: AppSettings,
    nowMs: number
  ): void {
    // Base glowing horizon line just above the keyboard
    ctx.save();
    const lineGrad = ctx.createLinearGradient(0, kbTop - 5, 0, kbTop + 2);
    lineGrad.addColorStop(0, 'rgba(255, 42, 75, 0)');
    lineGrad.addColorStop(0.5, 'rgba(255, 42, 75, 0.65)');
    lineGrad.addColorStop(1, 'rgba(255, 210, 220, 0.9)');
    ctx.fillStyle = lineGrad;
    ctx.fillRect(0, kbTop - 4, this.width, 5);

    ctx.fillStyle = 'rgba(255, 228, 235, 0.85)';
    ctx.fillRect(0, kbTop - 1.5, this.width, 1.5);

    // Additive velocity-reactive incandescent bloom at each active key
    ctx.globalCompositeOperation = 'lighter';
    for (const active of activeGlowByMidi.values()) {
      const key = this.keyByMidi.get(active.midi);
      if (!key || !key.visible) continue;

      const cx = key.px + key.pw * 0.5;
      const cy = kbTop;
      const strikeTime = this.strikeBoostMs.get(active.midi) ?? active.startedAtMs;
      const ageMs = Math.max(0, nowMs - strikeTime);
      const attackBoost = ageMs < 160 ? Math.pow(1 - ageMs / 160, 1.5) * 0.55 : 0;

      const intensity = Math.min(1.25, 0.38 + active.velocity * 0.72 + attackBoost);
      const radius = key.pw * (2.2 + active.velocity * 2.2 + attackBoost * 1.4);
      const useAmber = settings.colorTheme === 'hands-split' && active.hand === 'left';
      const bloomSprite = useAmber ? this.bloomAmberSprite : this.bloomCoralSprite;

      // Wide outer bloom
      ctx.globalAlpha = Math.min(1, intensity * 0.82);
      ctx.drawImage(bloomSprite, cx - radius, cy - radius * 0.92, radius * 2, radius * 1.84);

      // Tight incandescent white-hot core
      const coreR = radius * 0.52;
      ctx.globalAlpha = Math.min(1, intensity * 0.92);
      ctx.drawImage(
        this.bloomWhiteCoreSprite,
        cx - coreR,
        cy - coreR * 0.75,
        coreR * 2,
        coreR * 1.5
      );
    }

    ctx.restore();
  }

  private renderKeyboard(
    ctx: CanvasRenderingContext2D,
    kbTop: number,
    kbHeight: number,
    activeGlowByMidi: Map<number, ActiveVisualKey>,
    waitingPitches: ReadonlySet<number>,
    isWaiting: boolean,
    settings: AppSettings,
    nowMs: number
  ): void {
    // Prune expired wrong-key flashes (> 360 ms)
    const wrongIntensityByMidi = new Map<number, number>();
    for (let i = this.wrongKeyFlashes.length - 1; i >= 0; i--) {
      const wf = this.wrongKeyFlashes[i];
      const elapsed = nowMs - wf.startedAtMs;
      if (elapsed > 360) {
        this.wrongKeyFlashes.splice(i, 1);
      } else {
        const val = 1 - elapsed / 360;
        const prev = wrongIntensityByMidi.get(wf.midi) ?? 0;
        if (val > prev) wrongIntensityByMidi.set(wf.midi, val);
      }
    }

    // Dark keyboard bed
    ctx.fillStyle = '#070709';
    ctx.fillRect(0, kbTop, this.width, kbHeight);

    const pulseWave = 0.55 + 0.45 * Math.sin(nowMs * 0.009);

    // 1. White keys
    for (const key of this.keys) {
      if (!key.visible || key.isBlack) continue;
      const x = key.px + 0.75;
      const y = key.py + 2;
      const w = Math.max(2, key.pw - 1.5);
      const h = key.ph - 3;

      const active = activeGlowByMidi.get(key.midi);
      const isExpected = isWaiting && waitingPitches.has(key.midi);
      const wrongAmt = wrongIntensityByMidi.get(key.midi) ?? 0;
      const useAmber = active && settings.colorTheme === 'hands-split' && active.hand === 'left';

      if (active) {
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        if (useAmber) {
          grad.addColorStop(0, '#FFF2E2');
          grad.addColorStop(0.28, '#FF993B');
          grad.addColorStop(1, '#CC5408');
        } else {
          grad.addColorStop(0, '#FFF0F4');
          grad.addColorStop(0.26, '#FF3E5E');
          grad.addColorStop(1, '#B80C2B');
        }
        ctx.fillStyle = grad;
      } else {
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        grad.addColorStop(0, '#DCDCE2');
        grad.addColorStop(0.08, '#F4F4F7');
        grad.addColorStop(0.88, '#E6E6EC');
        grad.addColorStop(1, '#C9C9D2');
        ctx.fillStyle = grad;
      }

      drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(5, w * 0.2));
      ctx.fill();

      // Waiting key pulsing guide overlay
      if (!active && isExpected) {
        ctx.fillStyle = `rgba(255, 42, 75, ${0.22 + pulseWave * 0.45})`;
        drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(5, w * 0.2));
        ctx.fill();

        // Small glowing indicator dot at bottom of expected key
        const dotR = Math.max(2.5, Math.min(5, w * 0.16));
        ctx.fillStyle = `rgba(255, 225, 232, ${0.55 + pulseWave * 0.45})`;
        ctx.beginPath();
        ctx.arc(x + w * 0.5, y + h - dotR * 2.5, dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle cool steel-blue wrong-key flash
      if (wrongAmt > 0) {
        ctx.fillStyle = `rgba(79, 163, 255, ${wrongAmt * 0.52})`;
        drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(5, w * 0.2));
        ctx.fill();
      }

      // Subtle C octave labels on white keys (C1..C8)
      if (key.midi % 12 === 0 && w >= 14) {
        const oct = Math.floor(key.midi / 12) - 1;
        ctx.fillStyle = active ? 'rgba(255, 245, 248, 0.9)' : 'rgba(60, 60, 72, 0.65)';
        ctx.font = `600 ${Math.max(9, Math.min(11, Math.floor(w * 0.36)))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText(`C${oct}`, x + w * 0.5, y + h - 4);
      }
    }

    // 2. Black keys
    for (const key of this.keys) {
      if (!key.visible || !key.isBlack) continue;
      const x = key.px;
      const y = key.py + 2;
      const w = Math.max(2, key.pw);
      const h = key.ph;

      const active = activeGlowByMidi.get(key.midi);
      const isExpected = isWaiting && waitingPitches.has(key.midi);
      const wrongAmt = wrongIntensityByMidi.get(key.midi) ?? 0;
      const useAmber = active && settings.colorTheme === 'hands-split' && active.hand === 'left';

      // Key drop shadow onto white keys
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      drawRoundedRectPath(ctx, x - 1, y, w + 2, h + 3, 0, 4);
      ctx.fill();

      if (active) {
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        if (useAmber) {
          grad.addColorStop(0, '#FFE4C7');
          grad.addColorStop(0.35, '#FF8826');
          grad.addColorStop(1, '#9E3E05');
        } else {
          grad.addColorStop(0, '#FFDDE5');
          grad.addColorStop(0.35, '#FF2A4B');
          grad.addColorStop(1, '#8F0A22');
        }
        ctx.fillStyle = grad;
      } else {
        const grad = ctx.createLinearGradient(0, y, 0, y + h);
        grad.addColorStop(0, '#26262E');
        grad.addColorStop(0.82, '#111116');
        grad.addColorStop(1, '#09090D');
        ctx.fillStyle = grad;
      }

      drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(4, w * 0.25));
      ctx.fill();

      // Specular bevel highlight on unpressed black keys
      if (!active) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(x + 2, y + 4, Math.max(1, w - 4), Math.max(4, h - 14));
      }

      if (!active && isExpected) {
        ctx.fillStyle = `rgba(255, 42, 75, ${0.32 + pulseWave * 0.52})`;
        drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(4, w * 0.25));
        ctx.fill();

        const dotR = Math.max(2, Math.min(4, w * 0.22));
        ctx.fillStyle = `rgba(255, 232, 238, ${0.6 + pulseWave * 0.4})`;
        ctx.beginPath();
        ctx.arc(x + w * 0.5, y + h - dotR * 2.5, dotR, 0, Math.PI * 2);
        ctx.fill();
      }

      if (wrongAmt > 0) {
        ctx.fillStyle = `rgba(79, 163, 255, ${wrongAmt * 0.65})`;
        drawRoundedRectPath(ctx, x, y, w, h, 0, Math.min(4, w * 0.25));
        ctx.fill();
      }
    }

    // 3. Dark crimson piano felt strip along top edge of keyboard
    ctx.fillStyle = '#4A0712';
    ctx.fillRect(0, kbTop, this.width, 3);
  }
}
