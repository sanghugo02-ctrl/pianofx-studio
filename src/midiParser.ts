import { Midi } from '@tonejs/midi';
import type { Hand, ParsedSong, PedalEvent, SongNote } from './types';

const ENGLISH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SOLFEGE_NAMES = ['Do', 'Do#', 'Ré', 'Ré#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];

export function midiToNoteName(midi: number, mode: 'english' | 'solfege' = 'english'): string {
  const clamped = Math.max(21, Math.min(108, Math.round(midi)));
  const pc = clamped % 12;
  const oct = Math.floor(clamped / 12) - 1;
  const name = mode === 'solfege' ? SOLFEGE_NAMES[pc] : ENGLISH_NAMES[pc];
  return `${name}${oct}`;
}

export function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

function inferTrackHandByName(name: string): Hand | null {
  const lower = name.toLowerCase();
  if (/(left|\blh\b|gauche|bass|accomp)/.test(lower)) return 'left';
  if (/(right|\brh\b|droite|treble|melod|solo)/.test(lower)) return 'right';
  return null;
}

export function parseMidiBuffer(
  buffer: ArrayBuffer | Uint8Array,
  id: string,
  fallbackTitle: string,
  splitPoint: number,
  forceSplit: boolean,
  subtitle?: string
): ParsedSong {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const midi = new Midi(bytes);

  const noteTracks = midi.tracks
    .map((track, originalIndex) => ({ track, originalIndex }))
    .filter(({ track }) => track.channel !== 9 && track.notes.length > 0);

  const hasMultipleTracks = noteTracks.length >= 2;
  const trackAvgPitch = new Map<number, number>();
  const trackExplicitHand = new Map<number, Hand>();

  if (hasMultipleTracks) {
    const avgs: Array<{ idx: number; avg: number }> = [];
    for (const { track, originalIndex } of noteTracks) {
      let sum = 0;
      for (const note of track.notes) sum += note.midi;
      const avg = sum / track.notes.length;
      trackAvgPitch.set(originalIndex, avg);
      avgs.push({ idx: originalIndex, avg });
      const named = inferTrackHandByName(track.name || '');
      if (named) {
        trackExplicitHand.set(originalIndex, named);
      }
    }
    if (trackExplicitHand.size < noteTracks.length) {
      avgs.sort((a, b) => a.avg - b.avg);
      const medianSplit = Math.floor(avgs.length / 2);
      avgs.forEach((item, order) => {
        if (!trackExplicitHand.has(item.idx)) {
          trackExplicitHand.set(item.idx, order < medianSplit ? 'left' : 'right');
        }
      });
    }
  }

  const notes: SongNote[] = [];
  const pedalEvents: PedalEvent[] = [];
  let minMidi = 108;
  let maxMidi = 21;
  let maxEnd = 0;
  let nextId = 1;

  for (const { track, originalIndex } of noteTracks) {
    const trackHand = trackExplicitHand.get(originalIndex);
    for (const rawNote of track.notes) {
      const pitch = Math.max(21, Math.min(108, Math.round(rawNote.midi)));
      const startTime = Math.max(0, rawNote.time);
      const duration = Math.max(0.05, rawNote.duration);
      const endTime = startTime + duration;
      const velocity = Math.max(0.08, Math.min(1, rawNote.velocity || 0.7));

      const hand: Hand =
        !forceSplit && hasMultipleTracks && trackHand
          ? trackHand
          : pitch >= splitPoint
            ? 'right'
            : 'left';

      notes.push({
        id: nextId++,
        midi: pitch,
        name: midiToNoteName(pitch, 'english'),
        startTime,
        duration,
        endTime,
        velocity,
        trackIndex: originalIndex,
        hand
      });

      if (pitch < minMidi) minMidi = pitch;
      if (pitch > maxMidi) maxMidi = pitch;
      if (endTime > maxEnd) maxEnd = endTime;
    }

    const sustainCC = track.controlChanges[64];
    if (Array.isArray(sustainCC)) {
      for (const cc of sustainCC) {
        pedalEvents.push({
          time: Math.max(0, cc.time),
          down: cc.value >= 0.5
        });
      }
    }
  }

  notes.sort((a, b) => a.startTime - b.startTime || a.midi - b.midi);
  pedalEvents.sort((a, b) => a.time - b.time);

  if (notes.length === 0) {
    minMidi = 48;
    maxMidi = 84;
  }

  const headerName = (midi.name || '').trim();
  const title = headerName.length > 0 ? headerName : fallbackTitle;
  const bpm = Math.round(midi.header.tempos[0]?.bpm ?? 120);

  return {
    id,
    title,
    subtitle,
    duration: Math.max(maxEnd + 0.5, midi.duration || 0),
    bpm,
    notes,
    pedalEvents,
    minMidi,
    maxMidi,
    trackCount: noteTracks.length,
    hasExplicitHands: hasMultipleTracks
  };
}

export function recomputeSongHands(song: ParsedSong, splitPoint: number, forceSplit: boolean): void {
  if (!forceSplit && song.hasExplicitHands) {
    // Re-evaluate based on track averages
    const trackSums = new Map<number, { sum: number; count: number }>();
    for (const note of song.notes) {
      const entry = trackSums.get(note.trackIndex) ?? { sum: 0, count: 0 };
      entry.sum += note.midi;
      entry.count += 1;
      trackSums.set(note.trackIndex, entry);
    }
    const avgs = Array.from(trackSums.entries()).map(([idx, s]) => ({
      idx,
      avg: s.sum / Math.max(1, s.count)
    }));
    avgs.sort((a, b) => a.avg - b.avg);
    const medianSplit = Math.floor(avgs.length / 2);
    const trackHand = new Map<number, Hand>();
    avgs.forEach((item, order) => {
      trackHand.set(item.idx, order < medianSplit ? 'left' : 'right');
    });
    for (const note of song.notes) {
      note.hand = trackHand.get(note.trackIndex) ?? (note.midi >= splitPoint ? 'right' : 'left');
    }
    return;
  }

  for (const note of song.notes) {
    note.hand = note.midi >= splitPoint ? 'right' : 'left';
  }
}
