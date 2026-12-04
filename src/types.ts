export type Hand = 'left' | 'right';
export type HandSelection = 'both' | 'right' | 'left';
export type PlayMode = 'wait' | 'demo' | 'free';
export type NoteLabelMode = 'off' | 'solfege' | 'english';
export type ColorTheme = 'coral-unified' | 'hands-split';
export type MidiSource = 'usb' | 'ble' | 'touch' | 'keyboard';

export interface SongNote {
  id: number;
  midi: number;
  name: string;
  startTime: number;
  duration: number;
  endTime: number;
  velocity: number;
  trackIndex: number;
  hand: Hand;
  validated?: boolean;
}

export interface PedalEvent {
  time: number;
  down: boolean;
}

export interface ParsedSong {
  id: string;
  title: string;
  subtitle?: string;
  duration: number;
  bpm: number;
  notes: SongNote[];
  pedalEvents: PedalEvent[];
  minMidi: number;
  maxMidi: number;
  trackCount: number;
  hasExplicitHands: boolean;
}

export interface ChordGroup {
  index: number;
  triggerTime: number;
  notes: SongNote[];
  requiredPitches: Set<number>;
  satisfiedPitches: Set<number>;
  validated: boolean;
}

export interface MidiStatus {
  usbConnected: boolean;
  usbDeviceName: string | null;
  bleConnected: boolean;
  bleDeviceName: string | null;
}

export interface AppSettings {
  playMode: PlayMode;
  playbackSpeed: number;
  fallSpeed: number;
  handSelection: HandSelection;
  splitPoint: number;
  forceSplitPoint: boolean;
  autoZoom: boolean;
  noteLabels: NoteLabelMode;
  colorTheme: ColorTheme;
  chordToleranceMs: number;
  soundEnabled: boolean;
  soundManualOverride: boolean;
  showFps: boolean;
}

export interface YoutubeAlignment {
  scale: number;
  offsetX: number;
  cropBottom: number;
}

export interface YoutubeVideoItem {
  id: string;
  videoId: string;
  title: string;
  url: string;
  alignment: YoutubeAlignment;
}

export interface VideoScanOptions {
  scanYRatio: number;
  leftXRatio: number;
  rightXRatio: number;
  brightnessThreshold: number;
  keyCount: 88 | 76 | 61;
  splitPoint: number;
}

export interface CatalogSongEntry {
  id: string;
  title: string;
  subtitle?: string;
  file: string;
}

export interface EngineSnapshot {
  songTime: number;
  duration: number;
  isPlaying: boolean;
  isWaiting: boolean;
  waitingPitches: number[];
  loopA: number | null;
  loopB: number | null;
  fps: number;
  progressRatio: number;
  youtubeActive?: boolean;
}
