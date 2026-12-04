import { Midi } from '@tonejs/midi';

export interface DemoSongMeta {
  id: string;
  title: string;
  subtitle: string;
  buildMidiBytes: () => Uint8Array;
}

const NOTE_INDEX: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11
};

function n(name: string): number {
  const match = /^([A-G][#b]?)(-?\d)$/.exec(name);
  if (!match) {
    throw new Error(`Invalid note name: ${name}`);
  }
  const semitone = NOTE_INDEX[match[1]];
  const octave = parseInt(match[2], 10);
  return (octave + 1) * 12 + semitone;
}

function buildRomanceGMinor(): Uint8Array {
  const midi = new Midi();
  midi.header.setTempo(84);
  const rh = midi.addTrack();
  rh.name = 'Right Hand (Melody)';
  const lh = midi.addTrack();
  lh.name = 'Left Hand (Arpeggios)';

  const beat = 60 / 84;
  const barDur = beat * 4;

  // Classic romantic progression in G minor inspired by modern neoclassical piano
  const progression: Array<{
    bass: string[];
    melody: Array<[number, string[], number, number]>; // [beatOffset, notes, durBeats, vel]
  }> = [
    {
      bass: ['G2', 'D3', 'G3', 'Bb3', 'D4', 'Bb3', 'G3', 'D3'],
      melody: [
        [0, ['D5', 'Bb5'], 1.5, 0.82],
        [1.5, ['C5', 'A5'], 0.5, 0.74],
        [2, ['Bb4', 'G5'], 1.0, 0.78],
        [3, ['A4', 'F5'], 1.0, 0.72]
      ]
    },
    {
      bass: ['C3', 'G3', 'C4', 'Eb4', 'G4', 'Eb4', 'C4', 'G3'],
      melody: [
        [0, ['G4', 'Eb5'], 1.5, 0.8],
        [1.5, ['A4', 'F5'], 0.5, 0.76],
        [2, ['Bb4', 'G5'], 1.5, 0.84],
        [3.5, ['G4', 'Eb5'], 0.5, 0.7]
      ]
    },
    {
      bass: ['F2', 'C3', 'F3', 'A3', 'C4', 'A3', 'F3', 'C3'],
      melody: [
        [0, ['A4', 'F5'], 1.5, 0.8],
        [1.5, ['G4', 'Eb5'], 0.5, 0.73],
        [2, ['F4', 'D5'], 1.0, 0.75],
        [3, ['E4', 'C5'], 1.0, 0.7]
      ]
    },
    {
      bass: ['Bb2', 'F3', 'Bb3', 'D4', 'F4', 'D4', 'Bb3', 'F3'],
      melody: [
        [0, ['D4', 'Bb4'], 2.0, 0.76],
        [2, ['F4', 'D5'], 1.0, 0.8],
        [3, ['G4', 'Eb5'], 1.0, 0.82]
      ]
    },
    {
      bass: ['Eb2', 'Bb2', 'Eb3', 'G3', 'Bb3', 'G3', 'Eb3', 'Bb2'],
      melody: [
        [0, ['G4', 'Eb5'], 1.5, 0.84],
        [1.5, ['A4', 'F5'], 0.5, 0.78],
        [2, ['Bb4', 'G5'], 1.0, 0.86],
        [3, ['C5', 'A5'], 1.0, 0.84]
      ]
    },
    {
      bass: ['C3', 'G3', 'C4', 'Eb4', 'G4', 'Eb4', 'C4', 'G3'],
      melody: [
        [0, ['D5', 'Bb5'], 1.5, 0.9],
        [1.5, ['C5', 'A5'], 0.5, 0.82],
        [2, ['Bb4', 'G5'], 1.0, 0.8],
        [3, ['G4', 'Eb5'], 1.0, 0.75]
      ]
    },
    {
      bass: ['D2', 'A2', 'D3', 'F#3', 'A3', 'C4', 'A3', 'F#3'],
      melody: [
        [0, ['A4', 'F#5'], 1.5, 0.84],
        [1.5, ['G4', 'E5'], 0.5, 0.74],
        [2, ['F#4', 'D5'], 1.0, 0.78],
        [3, ['A4', 'F#5'], 1.0, 0.82]
      ]
    },
    {
      bass: ['G2', 'D3', 'G3', 'Bb3', 'D4', 'Bb3', 'G3', 'D3'],
      melody: [
        [0, ['Bb4', 'G5'], 2.5, 0.86],
        [2.5, ['D5', 'Bb5'], 0.5, 0.72],
        [3, ['C5', 'A5'], 0.5, 0.7],
        [3.5, ['Bb4', 'G5'], 0.5, 0.68]
      ]
    }
  ];

  // Repeat 2 cycles (16 bars ~ 46s) with expressive second pass an octave higher on bar 9-12
  for (let cycle = 0; cycle < 2; cycle++) {
    progression.forEach((bar, barIdx) => {
      const barStart = (cycle * progression.length + barIdx) * barDur + 0.6;

      // Sustain pedal per bar
      lh.addCC({ number: 64, value: 1, time: barStart + 0.02 });
      lh.addCC({ number: 64, value: 0, time: barStart + barDur - 0.08 });

      bar.bass.forEach((noteName, i) => {
        const t = barStart + i * (beat * 0.5);
        const accent = i === 0 ? 0.74 : i === 4 ? 0.64 : 0.54;
        lh.addNote({
          midi: n(noteName),
          time: t,
          duration: beat * 0.46,
          velocity: accent
        });
      });

      bar.melody.forEach(([offset, notes, durBeats, vel]) => {
        const t = barStart + offset * beat;
        const octaveShift = cycle === 1 && barIdx < 4 ? 12 : 0;
        notes.forEach((noteName, idx) => {
          rh.addNote({
            midi: Math.min(108, n(noteName) + octaveShift),
            time: t,
            duration: durBeats * beat * 0.92,
            velocity: Math.min(1, vel + (idx === notes.length - 1 ? 0.05 : -0.05))
          });
        });
      });
    });
  }

  // Final resolving G minor chord
  const endT = 16 * barDur + 0.6;
  lh.addCC({ number: 64, value: 1, time: endT });
  ['G2', 'D3', 'Bb3'].forEach((noteName) => {
    lh.addNote({ midi: n(noteName), time: endT, duration: beat * 3.5, velocity: 0.68 });
  });
  ['G4', 'Bb4', 'D5', 'G5'].forEach((noteName) => {
    rh.addNote({ midi: n(noteName), time: endT, duration: beat * 3.5, velocity: 0.78 });
  });
  lh.addCC({ number: 64, value: 0, time: endT + beat * 3.8 });

  return midi.toArray();
}

function buildBachPreludeC(): Uint8Array {
  const midi = new Midi();
  midi.header.setTempo(76);
  const rh = midi.addTrack();
  rh.name = 'Right Hand';
  const lh = midi.addTrack();
  lh.name = 'Left Hand';

  // First 12 measures of J.S. Bach Prelude in C Major (BWV 846) - Public Domain
  const measures: Array<[string, string, string, string, string]> = [
    ['C4', 'E4', 'G4', 'C5', 'E5'],
    ['C4', 'D4', 'A4', 'D5', 'F5'],
    ['B3', 'D4', 'G4', 'D5', 'F5'],
    ['C4', 'E4', 'G4', 'C5', 'E5'],
    ['C4', 'E4', 'A4', 'E5', 'A5'],
    ['C4', 'D4', 'F#4', 'A4', 'D5'],
    ['B3', 'D4', 'G4', 'D5', 'G5'],
    ['B3', 'C4', 'E4', 'G4', 'C5'],
    ['A3', 'C4', 'E4', 'G4', 'C5'],
    ['D3', 'A3', 'D4', 'F#4', 'C5'],
    ['G3', 'B3', 'D4', 'G4', 'B4'],
    ['G3', 'Bb3', 'E4', 'G4', 'C#5']
  ];

  const step = 60 / 76 / 4; // 16th note

  measures.forEach((chord, mIdx) => {
    const mStart = 0.6 + mIdx * (16 * step);
    const [b1, b2, t1, t2, t3] = chord;

    lh.addCC({ number: 64, value: 1, time: mStart + 0.01 });
    lh.addCC({ number: 64, value: 0, time: mStart + 15.6 * step });

    for (let half = 0; half < 2; half++) {
      const hStart = mStart + half * 8 * step;
      lh.addNote({ midi: n(b1), time: hStart, duration: step * 7.2, velocity: 0.65 });
      lh.addNote({ midi: n(b2), time: hStart + step, duration: step * 6.2, velocity: 0.6 });
      const upper = [t1, t2, t3, t1, t2, t3];
      upper.forEach((noteName, idx) => {
        rh.addNote({
          midi: n(noteName),
          time: hStart + (idx + 2) * step,
          duration: step * 0.92,
          velocity: 0.68 + (idx === 2 || idx === 5 ? 0.08 : 0)
        });
      });
    }
  });

  // Resolving C Major cadence
  const endT = 0.6 + measures.length * (16 * step);
  lh.addCC({ number: 64, value: 1, time: endT });
  lh.addNote({ midi: n('F3'), time: endT, duration: step * 8, velocity: 0.68 });
  lh.addNote({ midi: n('A3'), time: endT + step, duration: step * 7, velocity: 0.62 });
  [n('D4'), n('F4'), n('A4')].forEach((m, i) => {
    rh.addNote({ midi: m, time: endT + (i + 2) * step, duration: step * 2, velocity: 0.72 });
  });
  const finT = endT + step * 8;
  lh.addNote({ midi: n('C3'), time: finT, duration: step * 14, velocity: 0.72 });
  lh.addNote({ midi: n('G3'), time: finT, duration: step * 14, velocity: 0.65 });
  [n('C4'), n('E4'), n('G4'), n('C5')].forEach((m) => {
    rh.addNote({ midi: m, time: finT, duration: step * 14, velocity: 0.76 });
  });
  lh.addCC({ number: 64, value: 0, time: finT + step * 14.5 });

  return midi.toArray();
}

function buildSatieGymnopedie1(): Uint8Array {
  const midi = new Midi();
  midi.header.setTempo(72);
  const rh = midi.addTrack();
  rh.name = 'Right Hand';
  const lh = midi.addTrack();
  lh.name = 'Left Hand';

  // Erik Satie - Gymnopédie No. 1 opening (Public Domain) in 3/4
  const beat = 60 / 72;
  const barDur = beat * 3;

  const bars: Array<{
    bass: string;
    chord: string[];
    melody: Array<[number, string, number]>;
  }> = [
    { bass: 'G2', chord: ['B3', 'D4', 'F#4'], melody: [] },
    { bass: 'D2', chord: ['A3', 'C#4', 'F#4'], melody: [] },
    { bass: 'G2', chord: ['B3', 'D4', 'F#4'], melody: [] },
    { bass: 'D2', chord: ['A3', 'C#4', 'F#4'], melody: [] },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [
        [1, 'F#5', 1],
        [2, 'A5', 1]
      ]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [
        [0, 'G5', 1],
        [1, 'F#5', 1],
        [2, 'C#5', 1]
      ]
    },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [
        [0, 'B4', 1],
        [1, 'C#5', 1],
        [2, 'D5', 1]
      ]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [[0, 'A4', 3]]
    },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [[0, 'F#4', 3]]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [
        [1, 'F#5', 1],
        [2, 'A5', 1]
      ]
    },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [
        [0, 'G5', 1],
        [1, 'F#5', 1],
        [2, 'C#5', 1]
      ]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [
        [0, 'B4', 1],
        [1, 'C#5', 1],
        [2, 'D5', 1]
      ]
    },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [[0, 'A4', 3]]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [[0, 'C#5', 3]]
    },
    {
      bass: 'G2',
      chord: ['B3', 'D4', 'F#4'],
      melody: [[0, 'F#5', 3]]
    },
    {
      bass: 'D2',
      chord: ['A3', 'C#4', 'F#4'],
      melody: [[0, 'D5', 3]]
    }
  ];

  bars.forEach((bar, idx) => {
    const start = 0.6 + idx * barDur;
    lh.addCC({ number: 64, value: 1, time: start + 0.02 });
    lh.addCC({ number: 64, value: 0, time: start + barDur - 0.08 });

    lh.addNote({
      midi: n(bar.bass),
      time: start,
      duration: barDur * 0.9,
      velocity: 0.62
    });
    bar.chord.forEach((noteName) => {
      lh.addNote({
        midi: n(noteName),
        time: start + beat,
        duration: beat * 1.85,
        velocity: 0.52
      });
    });

    bar.melody.forEach(([bOff, noteName, durBeats]) => {
      rh.addNote({
        midi: n(noteName),
        time: start + bOff * beat,
        duration: durBeats * beat * 0.92,
        velocity: 0.78
      });
    });
  });

  return midi.toArray();
}

export const DEMO_SONGS: DemoSongMeta[] = [
  {
    id: 'demo-romance',
    title: "Romance d'Amour (Arpèges Sol m)",
    subtitle: 'Style PianoFX — 16 mesures',
    buildMidiBytes: buildRomanceGMinor
  },
  {
    id: 'demo-bach-bwv846',
    title: 'J.S. Bach — Prélude en Do (BWV 846)',
    subtitle: 'Domaine public — Arpèges Mode Attente',
    buildMidiBytes: buildBachPreludeC
  },
  {
    id: 'demo-satie-gym1',
    title: 'Erik Satie — Gymnopédie n°1',
    subtitle: 'Domaine public — Accords & mélodie',
    buildMidiBytes: buildSatieGymnopedie1
  }
];
