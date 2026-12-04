import './styles.css';
import { PianoAudio } from './audio';
import { DEMO_SONGS } from './demoSongs';
import { PianoEngine } from './engine';
import { MidiInputManager } from './midiInput';
import { parseMidiBuffer } from './midiParser';
import { PianoRenderer } from './renderer';
import type { AppSettings, MidiStatus } from './types';
import { PianoUI } from './ui';
import { registerHeadlessScanner } from './videoScanner';
import { YoutubePlayerController } from './youtubePlayer';

function bootstrap(): void {
  registerHeadlessScanner();
  const canvas = document.getElementById('piano-canvas') as HTMLCanvasElement | null;
  const uiRoot = document.getElementById('ui-root');
  const youtubeStage = document.getElementById('youtube-stage');
  if (!canvas || !uiRoot || !youtubeStage) {
    throw new Error('Conteneurs DOM introuvables.');
  }

  const initialSettings: AppSettings = {
    playMode: 'wait',
    playbackSpeed: 1.0,
    fallSpeed: 1.0,
    handSelection: 'both',
    splitPoint: 60,
    forceSplitPoint: false,
    autoZoom: true,
    noteLabels: 'off',
    colorTheme: 'coral-unified',
    chordToleranceMs: 80,
    soundEnabled: true,
    soundManualOverride: false,
    showFps: false
  };

  const audio = new PianoAudio();
  const renderer = new PianoRenderer(canvas);

  let ui: PianoUI | null = null;
  let autoMutedExternalOnce = false;

  const engine = new PianoEngine(renderer, audio, initialSettings, {
    onSnapshot: (snap) => {
      ui?.updateSnapshot(snap);
    },
    onSongEnded: () => {
      ui?.showToast('Morceau terminé — appuyez sur Recommencer pour rejouer', 'success');
    }
  });

  const midiInput = new MidiInputManager({
    onNoteOn: (midi, velocity, source) => {
      engine.handleUserNoteOn(midi, velocity, source);
    },
    onNoteOff: (midi, source) => {
      engine.handleUserNoteOff(midi, source);
    },
    onSustainChange: (down, source) => {
      engine.handleUserSustain(down, source);
    },
    onStatusChange: (status: MidiStatus) => {
      ui?.updateMidiStatus(status);
      const externalConnected = status.usbConnected || status.bleConnected;
      const curSettings = engine.getSettings();
      if (externalConnected && !autoMutedExternalOnce && !curSettings.soundManualOverride && curSettings.soundEnabled) {
        autoMutedExternalOnce = true;
        engine.updateSettings({ soundEnabled: false });
        ui?.syncSettingsToUi(engine.getSettings());
        ui?.showToast(
          'Clavier externe détecté : synthé interne coupé (réactivable via Son : ON)',
          'info'
        );
      }
    },
    onNotification: (msg, kind) => {
      ui?.showToast(msg, kind);
    },
    onTogglePlayPause: () => {
      engine.togglePlayPause();
    }
  });

  ui = new PianoUI(uiRoot, engine, midiInput);

  const ytController = new YoutubePlayerController(youtubeStage, {
    onStateChange: (playing) => {
      engine.syncYoutubeExternalState(playing);
    },
    onError: (msg) => {
      ui?.showToast(msg, 'error');
    }
  });
  engine.attachYoutubePlayer(ytController);

  // Load default demo song
  const defaultDemo = DEMO_SONGS[0];
  const parsedDemo = parseMidiBuffer(
    defaultDemo.buildMidiBytes(),
    defaultDemo.id,
    defaultDemo.title,
    initialSettings.splitPoint,
    initialSettings.forceSplitPoint,
    defaultDemo.subtitle
  );
  engine.loadSong(parsedDemo);
  void ui.loadSavedLibrary();

  // Attach input listeners
  midiInput.attachCanvasPointerEvents(canvas, renderer);
  midiInput.attachKeyboardEvents();
  void midiInput.initWebMidi();

  // Keep canvas crisp on resize / orientation / fullscreen change
  const onResize = (): void => renderer.resize();
  window.addEventListener('resize', onResize);
  document.addEventListener('fullscreenchange', onResize);

  // Start 60-144 FPS render & simulation loop
  engine.startLoop();

  // Register Service Worker for offline PWA support
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('./sw.js')
        .then((reg) => reg.update().catch(() => undefined))
        .catch(() => {
          // Ignore registration issues on insecure or non-SW contexts
        });
    });
  }
}

bootstrap();
