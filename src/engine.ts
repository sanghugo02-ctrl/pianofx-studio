import { PianoAudio } from './audio';
import { recomputeSongHands } from './midiParser';
import { PianoRenderer } from './renderer';
import type {
  AppSettings,
  ChordGroup,
  EngineSnapshot,
  MidiSource,
  ParsedSong,
  SongNote,
  YoutubeAlignment,
  YoutubeVideoItem
} from './types';
import type { YoutubePlayerController } from './youtubePlayer';

export interface EngineCallbacks {
  onSnapshot: (snapshot: EngineSnapshot) => void;
  onSongEnded?: () => void;
}

export class PianoEngine {
  private renderer: PianoRenderer;
  private audio: PianoAudio;
  private callbacks: EngineCallbacks;

  private song: ParsedSong | null = null;
  private settings: AppSettings;

  private songTime = 0;
  private isPlaying = false;
  private isWaiting = false;
  private loopA: number | null = null;
  private loopB: number | null = null;

  private chordGroups: ChordGroup[] = [];
  private activeGroupIndex = 0;
  private waitingPitches = new Set<number>();

  // Keys currently held down by the user (USB, BLE, Touch, or PC Keyboard)
  private userHeldKeys = new Map<number, { velocity: number; startedAtMs: number }>();

  // Notes automatically sounding from playback (demo mode or unselected-hand accompaniment)
  private autoSoundingNotes = new Map<number, SongNote>(); // note.id -> note
  private autoTriggeredUpToTime = -1;
  private lastPedalIdx = 0;

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private fps = 60;
  private lastUiEmitMs = 0;

  private youtubePlayer: YoutubePlayerController | null = null;
  private activeYoutubeItem: YoutubeVideoItem | null = null;
  private youtubeDuration = 0;

  constructor(
    renderer: PianoRenderer,
    audio: PianoAudio,
    initialSettings: AppSettings,
    callbacks: EngineCallbacks
  ) {
    this.renderer = renderer;
    this.audio = audio;
    this.settings = { ...initialSettings };
    this.callbacks = callbacks;
  }

  public getSettings(): AppSettings {
    return { ...this.settings };
  }

  public updateSettings(partial: Partial<AppSettings>): void {
    const prevHand = this.settings.handSelection;
    const prevTolerance = this.settings.chordToleranceMs;
    const prevSplit = this.settings.splitPoint;
    const prevForceSplit = this.settings.forceSplitPoint;
    const prevMode = this.settings.playMode;

    this.settings = { ...this.settings, ...partial };
    this.audio.setEnabled(this.settings.soundEnabled);

    if (partial.playbackSpeed !== undefined && this.activeYoutubeItem && this.youtubePlayer) {
      this.youtubePlayer.setPlaybackRate(this.settings.playbackSpeed);
    }

    if (
      this.song &&
      (prevSplit !== this.settings.splitPoint || prevForceSplit !== this.settings.forceSplitPoint)
    ) {
      recomputeSongHands(this.song, this.settings.splitPoint, this.settings.forceSplitPoint);
      this.rebuildChordGroups(this.songTime);
    } else if (
      this.song &&
      (prevHand !== this.settings.handSelection || prevTolerance !== this.settings.chordToleranceMs)
    ) {
      this.rebuildChordGroups(this.songTime);
    }

    if (prevMode !== this.settings.playMode) {
      this.stopAutoSoundingNotes();
      this.isWaiting = false;
      this.waitingPitches.clear();
      if (this.settings.playMode === 'free') {
        this.isPlaying = false;
      } else if (this.song) {
        this.rebuildChordGroups(this.songTime);
      }
      this.emitSnapshot(true);
    }
  }

  public attachYoutubePlayer(controller: YoutubePlayerController): void {
    this.youtubePlayer = controller;
  }

  public isYoutubeActive(): boolean {
    return this.activeYoutubeItem !== null;
  }

  public getActiveYoutubeItem(): YoutubeVideoItem | null {
    return this.activeYoutubeItem;
  }

  public updateYoutubeAlignment(alignment: YoutubeAlignment): void {
    if (!this.activeYoutubeItem || !this.youtubePlayer) return;
    this.activeYoutubeItem.alignment = { ...alignment };
    this.youtubePlayer.setAlignment(alignment);
  }

  public async loadYoutubeVideo(item: YoutubeVideoItem): Promise<void> {
    if (!this.youtubePlayer) return;
    this.activeYoutubeItem = item;
    this.youtubeDuration = 0;
    this.songTime = 0;
    this.loopA = null;
    this.loopB = null;
    this.isPlaying = false;
    this.isWaiting = false;
    this.waitingPitches.clear();
    this.stopAutoSoundingNotes();
    this.audio.allNotesOff();
    this.renderer.clearTransientEffects();
    this.renderer.setVideoBackdropActive(true);
    this.youtubePlayer.setKeyboardTopPx(this.renderer.getKeyboardTopPx());
    this.youtubePlayer.setPlaybackRate(this.settings.playbackSpeed);
    await this.youtubePlayer.loadVideo(item.videoId, item.alignment);
    this.emitSnapshot(true);
  }

  public exitYoutubeMode(): void {
    if (!this.activeYoutubeItem) return;
    this.activeYoutubeItem = null;
    this.youtubeDuration = 0;
    this.youtubePlayer?.unload();
    this.renderer.setVideoBackdropActive(false);
    this.emitSnapshot(true);
  }

  public loadSong(song: ParsedSong): void {
    this.exitYoutubeMode();
    this.song = song;
    this.loopA = null;
    this.loopB = null;
    this.isPlaying = false;
    this.isWaiting = false;
    this.waitingPitches.clear();
    this.stopAutoSoundingNotes();
    this.renderer.clearTransientEffects();

    recomputeSongHands(this.song, this.settings.splitPoint, this.settings.forceSplitPoint);
    this.songTime = 0;
    this.autoTriggeredUpToTime = -0.001;
    this.lastPedalIdx = 0;
    this.rebuildChordGroups(0);
    this.emitSnapshot(true);
  }

  public getSong(): ParsedSong | null {
    return this.song;
  }

  public startLoop(): void {
    if (this.rafId !== null) return;
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number): void => {
      const dt = Math.min(0.05, Math.max(0.0005, (nowMs - this.lastFrameMs) / 1000));
      this.lastFrameMs = nowMs;

      const instantFps = 1 / dt;
      this.fps = this.fps * 0.92 + instantFps * 0.08;

      this.stepSimulation(dt, nowMs);
      this.renderFrame(dt, nowMs);

      if (nowMs - this.lastUiEmitMs >= 65) {
        this.lastUiEmitMs = nowMs;
        this.emitSnapshot(false);
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public play(): void {
    if (this.activeYoutubeItem && this.youtubePlayer) {
      this.audio.unlock();
      this.youtubePlayer.setPlaybackRate(this.settings.playbackSpeed);
      this.youtubePlayer.play();
      this.isPlaying = true;
      this.emitSnapshot(true);
      return;
    }
    if (!this.song || this.settings.playMode === 'free') return;
    this.audio.unlock();
    if (this.songTime >= this.song.duration - 0.05) {
      this.seek(this.loopA ?? 0);
    }
    this.isPlaying = true;
    this.emitSnapshot(true);
  }

  public pause(): void {
    if (this.activeYoutubeItem && this.youtubePlayer) {
      this.youtubePlayer.pause();
      this.isPlaying = false;
      this.emitSnapshot(true);
      return;
    }
    this.isPlaying = false;
    this.stopAutoSoundingNotes();
    this.audio.allNotesOff();
    this.emitSnapshot(true);
  }

  public togglePlayPause(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.play();
    }
  }

  public restart(): void {
    const target = this.loopA ?? 0;
    this.seek(target);
    this.play();
  }

  public seek(timeSec: number): void {
    if (this.activeYoutubeItem && this.youtubePlayer) {
      const dur = this.youtubePlayer.getDuration() || this.youtubeDuration;
      const clamped = Math.max(0, dur > 0 ? Math.min(dur, timeSec) : timeSec);
      this.songTime = clamped;
      this.youtubePlayer.seekTo(clamped);
      this.emitSnapshot(true);
      return;
    }
    if (!this.song) return;
    const clamped = Math.max(0, Math.min(this.song.duration, timeSec));
    this.songTime = clamped;
    this.isWaiting = false;
    this.waitingPitches.clear();
    this.stopAutoSoundingNotes();
    this.audio.allNotesOff();
    this.renderer.clearTransientEffects();

    this.autoTriggeredUpToTime = clamped - 0.001;
    this.lastPedalIdx = this.findPedalIndexAt(clamped);

    this.resetChordGroupsFrom(clamped);
    this.emitSnapshot(true);
  }

  public syncYoutubeExternalState(playing: boolean): void {
    if (!this.activeYoutubeItem) return;
    if (this.isPlaying !== playing) {
      this.isPlaying = playing;
      this.emitSnapshot(true);
    }
  }

  private getCurrentDuration(): number {
    if (this.activeYoutubeItem) {
      return this.youtubeDuration || this.youtubePlayer?.getDuration() || 0;
    }
    return this.song?.duration ?? 0;
  }

  public setLoopA(): number | null {
    const dur = this.getCurrentDuration();
    if (dur <= 0.2) return null;
    this.loopA = Math.max(0, Math.min(dur - 0.2, this.songTime));
    if (this.loopB !== null && this.loopB <= this.loopA + 0.2) {
      this.loopB = null;
    }
    this.emitSnapshot(true);
    return this.loopA;
  }

  public setLoopB(): number | null {
    const dur = this.getCurrentDuration();
    if (dur <= 0.2) return null;
    const candidate = Math.max(0.2, Math.min(dur, this.songTime));
    if (this.loopA === null) {
      this.loopA = 0;
    }
    if (candidate <= this.loopA + 0.2) {
      return null;
    }
    this.loopB = candidate;
    this.emitSnapshot(true);
    return this.loopB;
  }

  public clearLoop(): void {
    this.loopA = null;
    this.loopB = null;
    this.emitSnapshot(true);
  }

  public handleUserNoteOn(midi: number, velocity: number, _source: MidiSource): void {
    this.audio.unlock();
    const nowMs = performance.now();
    this.userHeldKeys.set(midi, { velocity, startedAtMs: nowMs });

    const hand = midi >= this.settings.splitPoint ? 'right' : 'left';
    this.renderer.triggerStrike(midi, velocity, hand, this.settings.colorTheme);
    if (this.settings.soundEnabled) {
      this.audio.noteOn(midi, velocity);
    }

    if (!this.song || this.settings.playMode !== 'wait') {
      return;
    }

    const group = this.chordGroups[this.activeGroupIndex];
    if (!group || group.validated) return;

    // Early lookahead tolerance (~95ms scaled with playback speed) so fluent playing never hitches
    const lookahead = 0.095 * this.settings.playbackSpeed;
    const withinWindow = this.isWaiting || (this.isPlaying && group.triggerTime - this.songTime <= lookahead);
    if (!withinWindow) return;

    if (group.requiredPitches.has(midi)) {
      group.satisfiedPitches.add(midi);
      this.waitingPitches.delete(midi);

      if (group.satisfiedPitches.size >= group.requiredPitches.size) {
        group.validated = true;
        this.isWaiting = false;
        this.waitingPitches.clear();
        this.advanceActiveGroupIndex();
        if (this.isPlaying) {
          this.emitSnapshot(true);
        }
      } else if (this.isWaiting) {
        this.emitSnapshot(true);
      }
    } else if (this.isWaiting) {
      // Wrong key pressed while frozen in Wait Mode
      this.renderer.triggerWrongKey(midi);
    }
  }

  public handleUserNoteOff(midi: number, _source: MidiSource): void {
    this.userHeldKeys.delete(midi);
    if (this.settings.soundEnabled) {
      this.audio.noteOff(midi);
    }
  }

  public handleUserSustain(down: boolean, _source: MidiSource): void {
    if (this.settings.soundEnabled) {
      this.audio.setSustain(down);
    }
  }

  private rebuildChordGroups(fromTime: number): void {
    this.chordGroups = [];
    this.activeGroupIndex = 0;
    if (!this.song) return;

    const tolSec = Math.max(0.03, Math.min(0.15, this.settings.chordToleranceMs / 1000));
    const targetNotes = this.song.notes.filter((note) => {
      if (this.settings.handSelection === 'both') return true;
      return note.hand === this.settings.handSelection;
    });

    let currentGroup: ChordGroup | null = null;
    for (const note of targetNotes) {
      if (!currentGroup || note.startTime - currentGroup.triggerTime > tolSec) {
        currentGroup = {
          index: this.chordGroups.length,
          triggerTime: note.startTime,
          notes: [note],
          requiredPitches: new Set([note.midi]),
          satisfiedPitches: new Set(),
          validated: false
        };
        this.chordGroups.push(currentGroup);
      } else {
        currentGroup.notes.push(note);
        currentGroup.requiredPitches.add(note.midi);
      }
    }

    this.resetChordGroupsFrom(fromTime);
  }

  private resetChordGroupsFrom(timeSec: number): void {
    this.activeGroupIndex = this.chordGroups.length;
    for (let i = 0; i < this.chordGroups.length; i++) {
      const g = this.chordGroups[i];
      g.satisfiedPitches.clear();
      if (g.triggerTime < timeSec - 0.001) {
        g.validated = true;
      } else {
        g.validated = false;
        if (this.activeGroupIndex === this.chordGroups.length) {
          this.activeGroupIndex = i;
        }
      }
    }
  }

  private advanceActiveGroupIndex(): void {
    while (
      this.activeGroupIndex < this.chordGroups.length &&
      this.chordGroups[this.activeGroupIndex].validated
    ) {
      this.activeGroupIndex++;
    }
  }

  private stepSimulation(dt: number, _nowMs: number): void {
    if (this.activeYoutubeItem && this.youtubePlayer) {
      this.youtubePlayer.setKeyboardTopPx(this.renderer.getKeyboardTopPx());
      this.songTime = this.youtubePlayer.getCurrentTime();
      const d = this.youtubePlayer.getDuration();
      if (d > 0) this.youtubeDuration = d;
      this.isPlaying = this.youtubePlayer.isPlaying();
      if (this.loopA !== null && this.loopB !== null && this.songTime >= this.loopB) {
        this.youtubePlayer.seekTo(this.loopA);
        this.songTime = this.loopA;
      }
      return;
    }

    if (!this.song || !this.isPlaying || this.settings.playMode === 'free') {
      return;
    }

    const prevTime = this.songTime;
    const step = dt * this.settings.playbackSpeed;
    let nextTime = prevTime + step;

    if (this.settings.playMode === 'wait') {
      this.advanceActiveGroupIndex();
      const group = this.chordGroups[this.activeGroupIndex];

      if (group && !group.validated && nextTime >= group.triggerTime) {
        if (group.satisfiedPitches.size >= group.requiredPitches.size) {
          group.validated = true;
          this.isWaiting = false;
          this.waitingPitches.clear();
          this.advanceActiveGroupIndex();
        } else {
          // Freeze right at the impact line until all missing pitches are newly pressed
          nextTime = group.triggerTime;
          if (!this.isWaiting) {
            this.isWaiting = true;
            this.waitingPitches.clear();
            for (const p of group.requiredPitches) {
              if (!group.satisfiedPitches.has(p)) {
                this.waitingPitches.add(p);
              }
            }
            this.emitSnapshot(true);
          }
        }
      } else {
        if (this.isWaiting) {
          this.isWaiting = false;
          this.waitingPitches.clear();
        }
      }
    }

    this.songTime = nextTime;

    // Trigger auto-playback notes (Demo mode plays all; Wait mode plays unselected accompaniment hand)
    if (!this.isWaiting || this.songTime > prevTime) {
      this.updateAutoPlaybackNotes(this.songTime);
    }

    // Release finished auto-playback notes
    for (const [id, note] of this.autoSoundingNotes.entries()) {
      if (this.songTime >= note.endTime) {
        this.autoSoundingNotes.delete(id);
        if (this.settings.soundEnabled && !this.userHeldKeys.has(note.midi)) {
          this.audio.noteOff(note.midi);
        }
      }
    }

    // Handle A-B loop wrap
    if (this.loopA !== null && this.loopB !== null && this.songTime >= this.loopB) {
      this.seek(this.loopA);
      this.isPlaying = true;
      return;
    }

    // Handle end of song
    if (this.songTime >= this.song.duration) {
      this.songTime = this.song.duration;
      this.isPlaying = false;
      this.isWaiting = false;
      this.waitingPitches.clear();
      this.stopAutoSoundingNotes();
      this.audio.allNotesOff();
      this.emitSnapshot(true);
      this.callbacks.onSongEnded?.();
    }
  }

  private updateAutoPlaybackNotes(currentTime: number): void {
    if (!this.song) return;

    // Pedal events in Demo mode or single-hand accompaniment
    if (this.settings.playMode === 'demo' && this.settings.soundEnabled) {
      const pedals = this.song.pedalEvents;
      while (this.lastPedalIdx < pedals.length && pedals[this.lastPedalIdx].time <= currentTime) {
        this.audio.setSustain(pedals[this.lastPedalIdx].down);
        this.lastPedalIdx++;
      }
    }

    const fromTime = this.autoTriggeredUpToTime;
    this.autoTriggeredUpToTime = currentTime;

    for (const note of this.song.notes) {
      if (note.startTime <= fromTime) continue;
      if (note.startTime > currentTime) break;

      const isUserControlledInWait =
        this.settings.playMode === 'wait' &&
        (this.settings.handSelection === 'both' || this.settings.handSelection === note.hand);

      if (!isUserControlledInWait) {
        this.autoSoundingNotes.set(note.id, note);
        if (this.settings.soundEnabled) {
          const velScale = this.settings.playMode === 'wait' ? 0.78 : 1;
          this.audio.noteOn(note.midi, note.velocity * velScale);
        }
      }
    }
  }

  private stopAutoSoundingNotes(): void {
    if (this.settings.soundEnabled) {
      for (const note of this.autoSoundingNotes.values()) {
        if (!this.userHeldKeys.has(note.midi)) {
          this.audio.noteOff(note.midi);
        }
      }
    }
    this.autoSoundingNotes.clear();
  }

  private findPedalIndexAt(timeSec: number): number {
    if (!this.song) return 0;
    const pedals = this.song.pedalEvents;
    let idx = 0;
    while (idx < pedals.length && pedals[idx].time <= timeSec) {
      idx++;
    }
    return idx;
  }

  private renderFrame(dt: number, nowMs: number): void {
    // Collect active notes at songTime for Demo mode / Wait accompaniment glow
    const songActiveNotes: SongNote[] = [];
    if (!this.activeYoutubeItem && this.song && this.settings.playMode !== 'free') {
      const t = this.songTime;
      for (const note of this.song.notes) {
        if (note.startTime > t) break;
        if (note.endTime >= t) {
          if (this.settings.playMode === 'demo') {
            songActiveNotes.push(note);
          } else if (
            this.settings.handSelection !== 'both' &&
            note.hand !== this.settings.handSelection
          ) {
            songActiveNotes.push(note);
          } else if (!this.isWaiting) {
            // In Wait Mode while playing, show glow for bars currently crossing impact if user holds or validated
            const isAlreadyHeld = this.userHeldKeys.has(note.midi);
            if (isAlreadyHeld) {
              songActiveNotes.push(note);
            }
          }
        }
      }
    }

    this.renderer.render({
      song: this.song,
      songTime: this.songTime,
      settings: this.settings,
      isWaiting: this.isWaiting,
      waitingPitches: this.waitingPitches,
      userHeldKeys: this.userHeldKeys,
      songActiveNotes,
      loopA: this.loopA,
      loopB: this.loopB,
      fps: this.fps,
      nowMs,
      dt
    });
  }

  public getSnapshot(): EngineSnapshot {
    const duration = this.getCurrentDuration();
    return {
      songTime: this.songTime,
      duration,
      isPlaying: this.isPlaying,
      isWaiting: this.isWaiting,
      waitingPitches: Array.from(this.waitingPitches),
      loopA: this.loopA,
      loopB: this.loopB,
      fps: this.fps,
      progressRatio: duration > 0 ? Math.max(0, Math.min(1, this.songTime / duration)) : 0,
      youtubeActive: this.activeYoutubeItem !== null
    };
  }

  private emitSnapshot(force: boolean): void {
    if (force) {
      this.lastUiEmitMs = performance.now();
    }
    this.callbacks.onSnapshot(this.getSnapshot());
  }
}
