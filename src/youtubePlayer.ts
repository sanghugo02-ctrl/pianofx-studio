import type { YoutubeAlignment } from './types';

interface YTPlayerInstance {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setPlaybackRate(rate: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  loadVideoById(videoId: string, startSeconds?: number): void;
  cueVideoById(videoId: string, startSeconds?: number): void;
  destroy(): void;
}

interface YTGlobal {
  Player: new (
    elementId: string | HTMLElement,
    options: {
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (ev: { data: number }) => void;
        onError?: (ev: { data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: -1;
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
    BUFFERING: 3;
    CUED: 5;
  };
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTGlobal> | null = null;

function loadYoutubeIframeApi(): Promise<YTGlobal> {
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<YTGlobal>((resolve, reject) => {
    const existing = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (existing) existing();
      if (window.YT && window.YT.Player) {
        resolve(window.YT);
      } else {
        reject(new Error('YouTube IFrame API introuvable'));
      }
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error("Impossible de charger l'API YouTube"));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

export function extractYoutubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProto);
    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0];
      return seg && /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : null;
    }
    if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    // Fallback regex
  }
  const match = /(?:v=|youtu\.be\/|shorts\/|embed\/)([a-zA-Z0-9_-]{11})/.exec(trimmed);
  return match ? match[1] : null;
}

export interface YoutubeControllerCallbacks {
  onStateChange?: (playing: boolean) => void;
  onError?: (message: string) => void;
}

export class YoutubePlayerController {
  private stageEl: HTMLElement;
  private mountEl: HTMLElement;
  private player: YTPlayerInstance | null = null;
  private ready = false;
  private playing = false;
  private active = false;
  private currentVideoId: string | null = null;
  private pendingRate = 1;
  private alignment: YoutubeAlignment = { scale: 1, offsetX: 0, cropBottom: 18 };
  private callbacks: YoutubeControllerCallbacks;

  constructor(stageEl: HTMLElement, callbacks: YoutubeControllerCallbacks = {}) {
    this.stageEl = stageEl;
    this.callbacks = callbacks;

    this.mountEl = document.createElement('div');
    this.mountEl.id = 'yt-player-frame';
    this.stageEl.appendChild(this.mountEl);
  }

  public isActive(): boolean {
    return this.active;
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public setKeyboardTopPx(kbTopPx: number): void {
    // Keep YouTube stage strictly above the virtual keyboard so touches on keys always reach Canvas
    const h = Math.max(120, Math.round(kbTopPx));
    this.stageEl.style.height = `${h}px`;
  }

  public setAlignment(alignment: YoutubeAlignment): void {
    this.alignment = { ...alignment };
    this.applyAlignmentStyles();
  }

  private applyAlignmentStyles(): void {
    const { scale, offsetX, cropBottom } = this.alignment;
    this.mountEl.style.transform = `translate(${offsetX}%, ${cropBottom}%) scale(${scale})`;
    this.mountEl.style.transformOrigin = 'center bottom';
  }

  private updatePointerLayer(playerState: number): void {
    // Before playback starts (-1 unstarted / 5 cued), allow tapping directly on the YouTube player
    // if Android Chrome requires a direct iframe tap; once playing, let Canvas particles/bloom sit above it
    const needsInitialTap = playerState === -1 || playerState === 5;
    this.stageEl.classList.toggle('needs-tap', needsInitialTap);
  }

  public async loadVideo(videoId: string, alignment: YoutubeAlignment): Promise<void> {
    this.active = true;
    this.currentVideoId = videoId;
    this.playing = false;
    this.alignment = { ...alignment };
    this.stageEl.hidden = false;
    this.applyAlignmentStyles();
    this.updatePointerLayer(-1);

    try {
      const YT = await loadYoutubeIframeApi();
      if (!this.active) return;

      if (this.player && this.ready) {
        this.player.cueVideoById(videoId, 0);
        this.player.setPlaybackRate(this.pendingRate);
        return;
      }

      if (this.player) {
        this.player.destroy();
        this.player = null;
      }

      this.stageEl.innerHTML = '';
      this.mountEl = document.createElement('div');
      this.mountEl.id = 'yt-player-frame';
      this.stageEl.appendChild(this.mountEl);
      this.applyAlignmentStyles();

      this.ready = false;
      this.player = new YT.Player(this.mountEl, {
        videoId,
        playerVars: {
          controls: 0,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          fs: 0,
          disablekb: 1,
          iv_load_policy: 3,
          origin: window.location.origin
        },
        events: {
          onReady: () => {
            this.ready = true;
            if (this.currentVideoId === videoId && this.player) {
              this.player.setPlaybackRate(this.pendingRate);
            }
          },
          onStateChange: (ev) => {
            const state = ev.data;
            this.playing = state === 1 || state === 3;
            this.updatePointerLayer(state);
            this.callbacks.onStateChange?.(state === 1);
          },
          onError: (ev) => {
            this.playing = false;
            const code = ev.data;
            const msg =
              code === 101 || code === 150
                ? "L'auteur de cette vidéo bloque la lecture intégrée : convertis-la en .mid avec npm run import-youtube."
                : `Erreur lecteur YouTube (code ${code}).`;
            this.callbacks.onError?.(msg);
          }
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur chargement YouTube';
      this.callbacks.onError?.(msg);
    }
  }

  public unload(): void {
    this.active = false;
    this.playing = false;
    this.currentVideoId = null;
    this.stageEl.hidden = true;
    this.stageEl.classList.remove('needs-tap');
    if (this.player && this.ready) {
      try {
        this.player.pauseVideo();
      } catch {
        // Ignore
      }
    }
  }

  public play(): void {
    if (!this.active || !this.player || !this.ready) return;
    this.player.playVideo();
  }

  public pause(): void {
    if (!this.active || !this.player || !this.ready) return;
    this.player.pauseVideo();
    this.playing = false;
  }

  public seekTo(seconds: number): void {
    if (!this.active || !this.player || !this.ready) return;
    this.player.seekTo(Math.max(0, seconds), true);
  }

  public setPlaybackRate(rate: number): void {
    this.pendingRate = Math.max(0.25, Math.min(2, rate));
    if (this.active && this.player && this.ready) {
      try {
        this.player.setPlaybackRate(this.pendingRate);
      } catch {
        // Ignore unsupported rate
      }
    }
  }

  public getCurrentTime(): number {
    if (!this.active || !this.player || !this.ready) return 0;
    try {
      return this.player.getCurrentTime() || 0;
    } catch {
      return 0;
    }
  }

  public getDuration(): number {
    if (!this.active || !this.player || !this.ready) return 0;
    try {
      return this.player.getDuration() || 0;
    } catch {
      return 0;
    }
  }
}
