interface ActiveVoice {
  id: number;
  midi: number;
  osc1: OscillatorNode;
  osc2: OscillatorNode;
  osc3: OscillatorNode;
  filter: BiquadFilterNode;
  envGain: GainNode;
  keyDown: boolean;
  released: boolean;
  startedAt: number;
  stopTimer: number | null;
}

const MAX_POLYPHONY = 32;

export class PianoAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private enabled = true;
  private sustainDown = false;
  private voices = new Map<number, ActiveVoice[]>();
  private nextVoiceId = 1;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.allNotesOff();
    } else {
      this.ensureContext();
    }
  }

  public unlock(): void {
    this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -16;
      this.compressor.knee.value = 12;
      this.compressor.ratio.value = 4;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.15;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.55;

      this.compressor.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private midiToFreq(midi: number): number {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  public noteOn(midi: number, velocity = 0.75): void {
    if (!this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor) return;

    const vel = Math.max(0.05, Math.min(1, velocity));
    const now = ctx.currentTime;

    // Enforce polyphony cap
    let totalVoices = 0;
    for (const arr of this.voices.values()) totalVoices += arr.length;
    if (totalVoices >= MAX_POLYPHONY) {
      this.stealOldestVoice();
    }

    const freq = this.midiToFreq(midi);
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();

    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, now);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(freq * 2, now);

    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(freq * 3, now);

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();
    g1.gain.value = 0.72;
    g2.gain.value = 0.22;
    g3.gain.value = 0.08 * vel;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const peakCutoff = Math.min(14000, 900 + vel * 4600 + (midi - 21) * 35);
    const sustainCutoff = Math.min(8000, 500 + vel * 1500 + (midi - 21) * 18);
    filter.frequency.setValueAtTime(peakCutoff, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(250, sustainCutoff), now + 0.35);

    const envGain = ctx.createGain();
    const peakGain = 0.32 * vel * (midi < 48 ? 1.05 : 0.92);
    const decayTime = Math.max(1.2, 4.2 - (midi - 21) * 0.032);

    envGain.gain.setValueAtTime(0.0001, now);
    envGain.gain.linearRampToValueAtTime(peakGain, now + 0.006);
    envGain.gain.exponentialRampToValueAtTime(Math.max(0.0008, peakGain * 0.32), now + 0.22);
    envGain.gain.exponentialRampToValueAtTime(0.0001, now + decayTime);

    osc1.connect(g1);
    osc2.connect(g2);
    osc3.connect(g3);
    g1.connect(filter);
    g2.connect(filter);
    g3.connect(filter);
    filter.connect(envGain);
    envGain.connect(this.compressor);

    osc1.start(now);
    osc2.start(now);
    osc3.start(now);

    const voice: ActiveVoice = {
      id: this.nextVoiceId++,
      midi,
      osc1,
      osc2,
      osc3,
      filter,
      envGain,
      keyDown: true,
      released: false,
      startedAt: now,
      stopTimer: null
    };

    const list = this.voices.get(midi) ?? [];
    list.push(voice);
    this.voices.set(midi, list);

    // Auto cleanup when natural decay completes
    voice.stopTimer = window.setTimeout(() => {
      this.cleanupVoice(voice);
    }, (decayTime + 0.15) * 1000);
  }

  public noteOff(midi: number): void {
    const list = this.voices.get(midi);
    if (!list || list.length === 0) return;

    for (const voice of list) {
      if (voice.keyDown) {
        voice.keyDown = false;
        if (!this.sustainDown && !voice.released) {
          this.dampVoice(voice, 0.14);
        }
      }
    }
  }

  public setSustain(down: boolean): void {
    const wasDown = this.sustainDown;
    this.sustainDown = down;
    if (wasDown && !down) {
      for (const list of this.voices.values()) {
        for (const voice of list) {
          if (!voice.keyDown && !voice.released) {
            this.dampVoice(voice, 0.16);
          }
        }
      }
    }
  }

  public allNotesOff(): void {
    this.sustainDown = false;
    for (const list of this.voices.values()) {
      for (const voice of list) {
        this.dampVoice(voice, 0.04);
      }
    }
  }

  private dampVoice(voice: ActiveVoice, releaseSeconds: number): void {
    if (voice.released || !this.ctx) return;
    voice.released = true;
    const now = this.ctx.currentTime;
    try {
      voice.envGain.gain.cancelScheduledValues(now);
      const currentVal = Math.max(0.0001, voice.envGain.gain.value);
      voice.envGain.gain.setValueAtTime(currentVal, now);
      voice.envGain.gain.exponentialRampToValueAtTime(0.0001, now + releaseSeconds);
    } catch {
      // Ignore Web Audio scheduling errors on torn-down nodes
    }
    if (voice.stopTimer !== null) {
      window.clearTimeout(voice.stopTimer);
    }
    voice.stopTimer = window.setTimeout(() => {
      this.cleanupVoice(voice);
    }, (releaseSeconds + 0.05) * 1000);
  }

  private stealOldestVoice(): void {
    let oldest: ActiveVoice | null = null;
    for (const list of this.voices.values()) {
      for (const v of list) {
        if (!oldest || v.startedAt < oldest.startedAt) {
          oldest = v;
        }
      }
    }
    if (oldest) {
      this.dampVoice(oldest, 0.03);
    }
  }

  private cleanupVoice(voice: ActiveVoice): void {
    if (voice.stopTimer !== null) {
      window.clearTimeout(voice.stopTimer);
      voice.stopTimer = null;
    }
    try {
      voice.osc1.stop();
      voice.osc2.stop();
      voice.osc3.stop();
      voice.osc1.disconnect();
      voice.osc2.disconnect();
      voice.osc3.disconnect();
      voice.filter.disconnect();
      voice.envGain.disconnect();
    } catch {
      // Nodes may already be stopped
    }
    const list = this.voices.get(voice.midi);
    if (list) {
      const idx = list.indexOf(voice);
      if (idx !== -1) list.splice(idx, 1);
      if (list.length === 0) this.voices.delete(voice.midi);
    }
  }
}
