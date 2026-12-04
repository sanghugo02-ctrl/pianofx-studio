import { DEMO_SONGS } from './demoSongs';
import { PianoEngine } from './engine';
import { MidiInputManager } from './midiInput';
import { midiToNoteName, parseMidiBuffer } from './midiParser';
import type {
  AppSettings,
  ColorTheme,
  EngineSnapshot,
  HandSelection,
  MidiStatus,
  NoteLabelMode,
  ParsedSong,
  PlayMode
} from './types';

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: string, listener: () => void): void;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export class PianoUI {
  private root: HTMLElement;
  private engine: PianoEngine;
  private midiInput: MidiInputManager;
  private wakeLock: WakeLockSentinelLike | null = null;
  private toolbarCollapsed = false;
  private settingsOpen = false;
  private isScrubbing = false;
  private customSongs: ParsedSong[] = [];

  // DOM references updated smoothly
  private toolbarWrap!: HTMLElement;
  private floatingExpand!: HTMLButtonElement;
  private settingsPanel!: HTMLElement;
  private songSelect!: HTMLSelectElement;
  private fileInput!: HTMLInputElement;
  private playBtn!: HTMLButtonElement;
  private progressTrack!: HTMLElement;
  private progressFill!: HTMLElement;
  private progressThumb!: HTMLElement;
  private progressLoopRange!: HTMLElement;
  private timeLabel!: HTMLElement;
  private loopABtn!: HTMLButtonElement;
  private loopBBtn!: HTMLButtonElement;
  private loopClearBtn!: HTMLButtonElement;
  private modeButtons = new Map<PlayMode, HTMLButtonElement>();
  private midiPill!: HTMLElement;
  private midiLabel!: HTMLElement;
  private bleBtn!: HTMLButtonElement;
  private soundBtn!: HTMLButtonElement;
  private installBtn!: HTMLButtonElement;
  private fullscreenBtn!: HTMLButtonElement;
  private deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
  private toastContainer!: HTMLElement;
  private dropOverlay!: HTMLElement;

  // Settings controls
  private speedSlider!: HTMLInputElement;
  private speedValueLabel!: HTMLElement;
  private fallSlider!: HTMLInputElement;
  private fallValueLabel!: HTMLElement;
  private splitSlider!: HTMLInputElement;
  private splitValueLabel!: HTMLElement;
  private forceSplitChk!: HTMLInputElement;
  private toleranceSlider!: HTMLInputElement;
  private toleranceValueLabel!: HTMLElement;
  private autoZoomChk!: HTMLInputElement;
  private showFpsChk!: HTMLInputElement;

  constructor(root: HTMLElement, engine: PianoEngine, midiInput: MidiInputManager) {
    this.root = root;
    this.engine = engine;
    this.midiInput = midiInput;

    this.buildDom();
    this.bindEvents();
    this.setupWakeLock();
    this.syncSettingsToUi(this.engine.getSettings());
    this.updateMidiStatus(this.midiInput.getStatus());
  }

  private buildDom(): void {
    this.root.innerHTML = `
      <div class="toolbar-wrap" id="toolbar-wrap">
        <div class="toolbar">
          <div class="tb-group">
            <select class="select-song" id="song-select" title="Choisir un morceau"></select>
            <button class="btn" id="import-mid-btn" title="Importer un fichier .mid">📂 .mid</button>
            <input type="file" id="mid-file-input" accept=".mid,.midi,audio/midi,audio/x-midi" hidden />
          </div>

          <div class="tb-divider"></div>

          <div class="tb-group">
            <button class="btn icon-only" id="restart-btn" title="Recommencer">⏮</button>
            <button class="btn primary" id="play-btn" title="Lecture / Pause (Espace)">▶ Lire</button>
          </div>

          <div class="progress-group">
            <div class="progress-track" id="progress-track" title="Cliquer ou glisser pour naviguer">
              <div class="progress-rail">
                <div class="progress-loop-range" id="progress-loop-range"></div>
                <div class="progress-fill" id="progress-fill"></div>
              </div>
              <div class="progress-thumb" id="progress-thumb"></div>
            </div>
            <span class="time-label" id="time-label">0:00 / 0:00</span>
          </div>

          <div class="tb-group" title="Boucle A–B pour répéter un passage">
            <button class="btn" id="loop-a-btn">A</button>
            <button class="btn" id="loop-b-btn">B</button>
            <button class="btn icon-only" id="loop-clear-btn" title="Effacer la boucle A-B">✕</button>
          </div>

          <div class="tb-divider"></div>

          <div class="segmented" id="mode-segmented" role="group" aria-label="Mode de jeu">
            <button type="button" data-mode="wait" class="active">Attente</button>
            <button type="button" data-mode="demo">Démo</button>
            <button type="button" data-mode="free">Libre</button>
          </div>

          <div class="tb-divider"></div>

          <div class="tb-group">
            <div class="midi-pill" id="midi-pill" title="État du clavier MIDI">
              <span class="midi-dot"></span>
              <span id="midi-label">Aucun MIDI</span>
            </div>
            <button class="btn" id="ble-btn" title="Connecter Roland FP-10 en Bluetooth MIDI">ᛒ BLE MIDI</button>
            <button class="btn sound-on" id="sound-btn" title="Activer/désactiver le synthétiseur interne">🔊 Son : ON</button>
          </div>

          <div class="tb-group" style="margin-left:auto">
            <button class="btn primary" id="install-btn" hidden title="Installer l'application sur l'écran d'accueil">📲 Installer</button>
            <button class="btn icon-only" id="settings-btn" title="Réglages">⚙</button>
            <button class="btn icon-only" id="fullscreen-btn" title="Plein écran">⛶</button>
            <button class="btn icon-only" id="collapse-btn" title="Masquer la barre">▲</button>
          </div>
        </div>

        <div class="settings-panel" id="settings-panel">
          <div class="setting-row">
            <div class="setting-header"><span>Mains à pratiquer</span></div>
            <div class="quick-chips" id="hand-chips">
              <button type="button" class="chip-btn active" data-hand="both">Deux mains</button>
              <button type="button" class="chip-btn" data-hand="right">Main droite</button>
              <button type="button" class="chip-btn" data-hand="left">Main gauche</button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-header">
              <span>Point de séparation M.G. / M.D.</span>
              <span class="setting-value" id="split-val">C4 (60)</span>
            </div>
            <input type="range" class="range-input" id="split-slider" min="48" max="72" step="1" value="60" />
            <label class="toggle-line">
              <span>Forcer séparation par note (ignorer pistes MIDI)</span>
              <input type="checkbox" id="force-split-chk" />
            </label>
          </div>

          <div class="setting-row">
            <div class="setting-header">
              <span>Vitesse de lecture</span>
              <span class="setting-value" id="speed-val">100 %</span>
            </div>
            <input type="range" class="range-input" id="speed-slider" min="25" max="150" step="5" value="100" />
            <div class="quick-chips" id="speed-chips">
              <button type="button" class="chip-btn" data-speed="50">50%</button>
              <button type="button" class="chip-btn" data-speed="75">75%</button>
              <button type="button" class="chip-btn active" data-speed="100">100%</button>
              <button type="button" class="chip-btn" data-speed="125">125%</button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-header">
              <span>Vitesse de chute visuelle (zoom temps)</span>
              <span class="setting-value" id="fall-val">1.0×</span>
            </div>
            <input type="range" class="range-input" id="fall-slider" min="60" max="220" step="10" value="100" />
          </div>

          <div class="setting-row">
            <div class="setting-header">
              <span>Tolérance d'accord (Mode Attente)</span>
              <span class="setting-value" id="tol-val">80 ms</span>
            </div>
            <input type="range" class="range-input" id="tol-slider" min="60" max="120" step="5" value="80" />
          </div>

          <div class="setting-row">
            <div class="setting-header"><span>Affichage des notes sur les barres</span></div>
            <div class="quick-chips" id="label-chips">
              <button type="button" class="chip-btn active" data-label="off">Aucun</button>
              <button type="button" class="chip-btn" data-label="solfege">Do Ré Mi</button>
              <button type="button" class="chip-btn" data-label="english">C D E</button>
            </div>
          </div>

          <div class="setting-row">
            <div class="setting-header"><span>Couleur des barres</span></div>
            <div class="quick-chips" id="theme-chips">
              <button type="button" class="chip-btn active" data-theme="coral-unified">Rouge-Corail unifié</button>
              <button type="button" class="chip-btn" data-theme="hands-split">Main D (Corail) / Main G (Ambre)</button>
            </div>
          </div>

          <label class="toggle-line">
            <span>Zoom auto sur les octaves du morceau</span>
            <input type="checkbox" id="auto-zoom-chk" checked />
          </label>

          <label class="toggle-line">
            <span>Afficher le compteur FPS</span>
            <input type="checkbox" id="show-fps-chk" />
          </label>

          <div class="pc-hint">
            <strong>Test clavier PC :</strong> rangée basse <code>Z–M</code> (Do4–Do5) & rangée haute <code>Q–P</code> (Do5–Mi6), <code>Shift</code> = pédale Sustain, <code>[</code>/<code>]</code> = octave, <code>Espace</code> = Lire/Pause. Sur tablette : multi-touch direct sur les touches !
          </div>
        </div>
      </div>

      <button class="floating-expand" id="floating-expand" title="Afficher la barre d'outils">▼ Barre</button>
      <div class="toast-container" id="toast-container"></div>
      <div class="drop-overlay" id="drop-overlay">Déposez votre fichier .mid ici</div>
    `;

    this.toolbarWrap = this.q('#toolbar-wrap');
    this.floatingExpand = this.q('#floating-expand');
    this.settingsPanel = this.q('#settings-panel');
    this.songSelect = this.q('#song-select');
    this.fileInput = this.q('#mid-file-input');
    this.playBtn = this.q('#play-btn');
    this.progressTrack = this.q('#progress-track');
    this.progressFill = this.q('#progress-fill');
    this.progressThumb = this.q('#progress-thumb');
    this.progressLoopRange = this.q('#progress-loop-range');
    this.timeLabel = this.q('#time-label');
    this.loopABtn = this.q('#loop-a-btn');
    this.loopBBtn = this.q('#loop-b-btn');
    this.loopClearBtn = this.q('#loop-clear-btn');
    this.midiPill = this.q('#midi-pill');
    this.midiLabel = this.q('#midi-label');
    this.bleBtn = this.q('#ble-btn');
    this.soundBtn = this.q('#sound-btn');
    this.installBtn = this.q('#install-btn');
    this.fullscreenBtn = this.q('#fullscreen-btn');
    this.toastContainer = this.q('#toast-container');
    this.dropOverlay = this.q('#drop-overlay');

    this.speedSlider = this.q('#speed-slider');
    this.speedValueLabel = this.q('#speed-val');
    this.fallSlider = this.q('#fall-slider');
    this.fallValueLabel = this.q('#fall-val');
    this.splitSlider = this.q('#split-slider');
    this.splitValueLabel = this.q('#split-val');
    this.forceSplitChk = this.q('#force-split-chk');
    this.toleranceSlider = this.q('#tol-slider');
    this.toleranceValueLabel = this.q('#tol-val');
    this.autoZoomChk = this.q('#auto-zoom-chk');
    this.showFpsChk = this.q('#show-fps-chk');

    this.root.querySelectorAll<HTMLButtonElement>('#mode-segmented button').forEach((btn) => {
      const m = btn.dataset.mode as PlayMode;
      if (m) this.modeButtons.set(m, btn);
    });

    this.populateSongSelect('demo-romance');
  }

  private q<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`Élément UI manquant : ${selector}`);
    return el;
  }

  private populateSongSelect(selectedId?: string): void {
    this.songSelect.innerHTML = '';
    for (const demo of DEMO_SONGS) {
      const opt = document.createElement('option');
      opt.value = demo.id;
      opt.textContent = `★ ${demo.title}`;
      this.songSelect.appendChild(opt);
    }
    for (const custom of this.customSongs) {
      const opt = document.createElement('option');
      opt.value = custom.id;
      opt.textContent = `♪ ${custom.title}`;
      this.songSelect.appendChild(opt);
    }
    if (selectedId) {
      this.songSelect.value = selectedId;
    }
  }

  private bindEvents(): void {
    this.q('#import-mid-btn').addEventListener('click', () => {
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      await this.importMidiFile(file);
      this.fileInput.value = '';
    });

    this.songSelect.addEventListener('change', () => {
      const id = this.songSelect.value;
      const custom = this.customSongs.find((s) => s.id === id);
      if (custom) {
        this.engine.loadSong(custom);
        this.showToast(`Morceau chargé : ${custom.title}`, 'info');
        return;
      }
      const demo = DEMO_SONGS.find((d) => d.id === id);
      if (demo) {
        const s = this.engine.getSettings();
        const parsed = parseMidiBuffer(
          demo.buildMidiBytes(),
          demo.id,
          demo.title,
          s.splitPoint,
          s.forceSplitPoint,
          demo.subtitle
        );
        this.engine.loadSong(parsed);
        this.showToast(`Démo chargée : ${parsed.title}`, 'info');
      }
    });

    this.q('#restart-btn').addEventListener('click', () => {
      void this.ensureWakeLock();
      this.engine.restart();
    });

    this.playBtn.addEventListener('click', () => {
      void this.ensureWakeLock();
      this.engine.togglePlayPause();
    });

    // Interactive progress scrub bar
    const scrubToClientX = (clientX: number): void => {
      const rect = this.progressTrack.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const song = this.engine.getSong();
      if (song) {
        this.engine.seek(ratio * song.duration);
      }
    };

    this.progressTrack.addEventListener('pointerdown', (e: PointerEvent) => {
      e.preventDefault();
      this.isScrubbing = true;
      try {
        this.progressTrack.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      scrubToClientX(e.clientX);
    });

    this.progressTrack.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.isScrubbing) return;
      scrubToClientX(e.clientX);
    });

    const endScrub = (): void => {
      this.isScrubbing = false;
    };
    this.progressTrack.addEventListener('pointerup', endScrub);
    this.progressTrack.addEventListener('pointercancel', endScrub);

    // Loop A-B
    this.loopABtn.addEventListener('click', () => {
      const a = this.engine.setLoopA();
      if (a !== null) this.showToast(`Point A fixé à ${formatTime(a)}`, 'info');
    });
    this.loopBBtn.addEventListener('click', () => {
      const b = this.engine.setLoopB();
      if (b !== null) {
        this.showToast(`Boucle A–B active jusqu'à ${formatTime(b)}`, 'success');
      } else {
        this.showToast('Placez B après le point A.', 'warning');
      }
    });
    this.loopClearBtn.addEventListener('click', () => {
      this.engine.clearLoop();
      this.showToast('Boucle A–B désactivée', 'info');
    });

    // Mode switch
    this.modeButtons.forEach((btn, mode) => {
      btn.addEventListener('click', () => {
        this.engine.updateSettings({ playMode: mode });
        this.syncSettingsToUi(this.engine.getSettings());
        if (mode === 'free') {
          this.showToast('Mode Jeu Libre : jouez sur votre piano', 'info');
        } else if (mode === 'wait') {
          this.showToast('Mode Attente actif', 'info');
        } else {
          this.showToast('Mode Démo automatique', 'info');
        }
      });
    });

    // Bluetooth MIDI
    this.bleBtn.addEventListener('click', () => {
      void this.midiInput.toggleBluetooth();
    });

    // Sound toggle
    this.soundBtn.addEventListener('click', () => {
      const cur = this.engine.getSettings();
      const nextSound = !cur.soundEnabled;
      this.engine.updateSettings({
        soundEnabled: nextSound,
        soundManualOverride: true
      });
      this.syncSettingsToUi(this.engine.getSettings());
    });

    // Settings drawer toggle
    this.q('#settings-btn').addEventListener('click', () => {
      this.settingsOpen = !this.settingsOpen;
      this.settingsPanel.classList.toggle('open', this.settingsOpen);
    });

    // Fullscreen toggle
    this.fullscreenBtn.addEventListener('click', () => {
      void this.toggleFullscreen();
    });

    // Collapse / Expand toolbar
    this.q('#collapse-btn').addEventListener('click', () => {
      this.setToolbarCollapsed(true);
    });
    this.floatingExpand.addEventListener('click', () => {
      this.setToolbarCollapsed(false);
    });

    // Settings drawer inputs
    this.root.querySelectorAll<HTMLButtonElement>('#hand-chips button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hand = btn.dataset.hand as HandSelection;
        this.engine.updateSettings({ handSelection: hand });
        this.syncSettingsToUi(this.engine.getSettings());
      });
    });

    this.splitSlider.addEventListener('input', () => {
      const val = parseInt(this.splitSlider.value, 10);
      this.engine.updateSettings({ splitPoint: val });
      this.syncSettingsToUi(this.engine.getSettings());
    });

    this.forceSplitChk.addEventListener('change', () => {
      this.engine.updateSettings({ forceSplitPoint: this.forceSplitChk.checked });
    });

    this.speedSlider.addEventListener('input', () => {
      const pct = parseInt(this.speedSlider.value, 10);
      this.engine.updateSettings({ playbackSpeed: pct / 100 });
      this.syncSettingsToUi(this.engine.getSettings());
    });

    this.root.querySelectorAll<HTMLButtonElement>('#speed-chips button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pct = parseInt(btn.dataset.speed || '100', 10);
        this.engine.updateSettings({ playbackSpeed: pct / 100 });
        this.syncSettingsToUi(this.engine.getSettings());
      });
    });

    this.fallSlider.addEventListener('input', () => {
      const val = parseInt(this.fallSlider.value, 10) / 100;
      this.engine.updateSettings({ fallSpeed: val });
      this.syncSettingsToUi(this.engine.getSettings());
    });

    this.toleranceSlider.addEventListener('input', () => {
      const ms = parseInt(this.toleranceSlider.value, 10);
      this.engine.updateSettings({ chordToleranceMs: ms });
      this.syncSettingsToUi(this.engine.getSettings());
    });

    this.root.querySelectorAll<HTMLButtonElement>('#label-chips button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.label as NoteLabelMode;
        this.engine.updateSettings({ noteLabels: mode });
        this.syncSettingsToUi(this.engine.getSettings());
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('#theme-chips button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const theme = btn.dataset.theme as ColorTheme;
        this.engine.updateSettings({ colorTheme: theme });
        this.syncSettingsToUi(this.engine.getSettings());
      });
    });

    this.autoZoomChk.addEventListener('change', () => {
      this.engine.updateSettings({ autoZoom: this.autoZoomChk.checked });
    });

    this.showFpsChk.addEventListener('change', () => {
      this.engine.updateSettings({ showFps: this.showFpsChk.checked });
    });

    // PWA native install prompt
    const isStandalone =
      window.matchMedia('(display-mode: fullscreen)').matches ||
      window.matchMedia('(display-mode: standalone)').matches;
    if (!isStandalone) {
      window.addEventListener('beforeinstallprompt', (e: Event) => {
        e.preventDefault();
        this.deferredInstallPrompt = e as BeforeInstallPromptEvent;
        this.installBtn.hidden = false;
      });
    }

    this.installBtn.addEventListener('click', async () => {
      const promptEv = this.deferredInstallPrompt;
      if (!promptEv) return;
      this.deferredInstallPrompt = null;
      this.installBtn.hidden = true;
      try {
        await promptEv.prompt();
        const choice = await promptEv.userChoice;
        if (choice.outcome === 'accepted') {
          this.showToast('Installation de PianoFX Studio lancée !', 'success');
        }
      } catch {
        this.showToast("Impossible d'ouvrir la boîte d'installation.", 'warning');
      }
    });

    window.addEventListener('appinstalled', () => {
      this.deferredInstallPrompt = null;
      this.installBtn.hidden = true;
      this.showToast('PianoFX Studio installé avec succès !', 'success');
    });

    // Drag-and-drop .mid files
    window.addEventListener('dragover', (e: DragEvent) => {
      e.preventDefault();
      this.dropOverlay.classList.add('visible');
    });
    window.addEventListener('dragleave', (e: DragEvent) => {
      if (e.relatedTarget === null) {
        this.dropOverlay.classList.remove('visible');
      }
    });
    window.addEventListener('drop', (e: DragEvent) => {
      e.preventDefault();
      this.dropOverlay.classList.remove('visible');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.importMidiFile(file);
      }
    });
  }

  private async importMidiFile(file: File): Promise<void> {
    try {
      const buffer = await file.arrayBuffer();
      const s = this.engine.getSettings();
      const id = `custom-${Date.now()}`;
      const baseTitle = file.name.replace(/\.(mid|midi)$/i, '');
      const parsed = parseMidiBuffer(buffer, id, baseTitle, s.splitPoint, s.forceSplitPoint);
      if (parsed.notes.length === 0) {
        this.showToast('Aucune note jouable détectée dans ce fichier MIDI.', 'warning');
        return;
      }
      this.customSongs.push(parsed);
      this.populateSongSelect(parsed.id);
      this.engine.loadSong(parsed);
      this.showToast(
        `Importé : ${parsed.title} (${parsed.notes.length} notes)`,
        'success'
      );
    } catch {
      this.showToast('Impossible de lire ce fichier .mid.', 'error');
    }
  }

  public setToolbarCollapsed(collapsed: boolean): void {
    this.toolbarCollapsed = collapsed;
    if (collapsed && this.settingsOpen) {
      this.settingsOpen = false;
      this.settingsPanel.classList.remove('open');
    }
    this.toolbarWrap.classList.toggle('collapsed', this.toolbarCollapsed);
    this.floatingExpand.classList.toggle('visible', this.toolbarCollapsed);
  }

  public syncSettingsToUi(settings: AppSettings): void {
    this.modeButtons.forEach((btn, mode) => {
      btn.classList.toggle('active', mode === settings.playMode);
    });

    this.soundBtn.textContent = settings.soundEnabled ? '🔊 Son : ON' : '🔇 Son : OFF';
    this.soundBtn.classList.toggle('sound-on', settings.soundEnabled);
    this.soundBtn.classList.toggle('sound-off', !settings.soundEnabled);

    const speedPct = Math.round(settings.playbackSpeed * 100);
    this.speedSlider.value = String(speedPct);
    this.speedValueLabel.textContent = `${speedPct} %`;
    this.root.querySelectorAll<HTMLButtonElement>('#speed-chips button').forEach((btn) => {
      btn.classList.toggle('active', parseInt(btn.dataset.speed || '0', 10) === speedPct);
    });

    const fallPct = Math.round(settings.fallSpeed * 100);
    this.fallSlider.value = String(fallPct);
    this.fallValueLabel.textContent = `${settings.fallSpeed.toFixed(1)}×`;

    this.splitSlider.value = String(settings.splitPoint);
    this.splitValueLabel.textContent = `${midiToNoteName(settings.splitPoint, 'english')} (${settings.splitPoint})`;
    this.forceSplitChk.checked = settings.forceSplitPoint;

    this.toleranceSlider.value = String(settings.chordToleranceMs);
    this.toleranceValueLabel.textContent = `${settings.chordToleranceMs} ms`;

    this.root.querySelectorAll<HTMLButtonElement>('#hand-chips button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.hand === settings.handSelection);
    });

    this.root.querySelectorAll<HTMLButtonElement>('#label-chips button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.label === settings.noteLabels);
    });

    this.root.querySelectorAll<HTMLButtonElement>('#theme-chips button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.theme === settings.colorTheme);
    });

    this.autoZoomChk.checked = settings.autoZoom;
    this.showFpsChk.checked = settings.showFps;
  }

  public updateSnapshot(snap: EngineSnapshot): void {
    const pct = (snap.progressRatio * 100).toFixed(2);
    this.progressFill.style.width = `${pct}%`;
    this.progressThumb.style.left = `${pct}%`;
    this.timeLabel.textContent = `${formatTime(snap.songTime)} / ${formatTime(snap.duration)}`;

    this.playBtn.textContent = snap.isPlaying ? '⏸ Pause' : '▶ Lire';

    this.loopABtn.classList.toggle('active', snap.loopA !== null);
    this.loopBBtn.classList.toggle('active', snap.loopB !== null);

    if (snap.loopA !== null && snap.loopB !== null && snap.duration > 0) {
      const leftPct = (snap.loopA / snap.duration) * 100;
      const widthPct = ((snap.loopB - snap.loopA) / snap.duration) * 100;
      this.progressLoopRange.style.left = `${leftPct}%`;
      this.progressLoopRange.style.width = `${Math.max(0, widthPct)}%`;
    } else {
      this.progressLoopRange.style.left = '0%';
      this.progressLoopRange.style.width = '0%';
    }
  }

  public updateMidiStatus(status: MidiStatus): void {
    const connected = status.usbConnected || status.bleConnected;
    this.midiPill.classList.toggle('connected', connected);

    const names: string[] = [];
    if (status.usbConnected && status.usbDeviceName) names.push(status.usbDeviceName);
    if (status.bleConnected && status.bleDeviceName) names.push(status.bleDeviceName);

    this.midiLabel.textContent = names.length > 0 ? names.join(' + ') : 'Aucun MIDI';
    this.bleBtn.classList.toggle('active', status.bleConnected);
    this.bleBtn.textContent = status.bleConnected ? 'ᛒ BLE Connecté' : 'ᛒ BLE MIDI';
  }

  public showToast(
    message: string,
    kind: 'info' | 'success' | 'warning' | 'error' = 'info'
  ): void {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = message;
    this.toastContainer.appendChild(el);
    while (this.toastContainer.children.length > 3) {
      this.toastContainer.firstChild?.remove();
    }
    window.setTimeout(() => {
      el.remove();
    }, 3600);
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        const screenOrient = screen.orientation as unknown as {
          lock?: (orientation: string) => Promise<void>;
        };
        if (screenOrient && typeof screenOrient.lock === 'function') {
          await screenOrient.lock('landscape').catch(() => undefined);
        }
      } else {
        await document.exitFullscreen();
      }
    } catch {
      this.showToast('Plein écran refusé par le navigateur.', 'warning');
    }
  }

  private setupWakeLock(): void {
    const acquireOnce = (): void => {
      void this.ensureWakeLock();
    };
    window.addEventListener('pointerdown', acquireOnce, { once: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.wakeLock) {
        void this.ensureWakeLock();
      }
    });
  }

  private async ensureWakeLock(): Promise<void> {
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> };
    };
    if (!nav.wakeLock || this.wakeLock) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      this.wakeLock = sentinel;
      sentinel.addEventListener('release', () => {
        this.wakeLock = null;
      });
    } catch {
      // Wake Lock can be denied on low battery or non-visible tab
    }
  }
}
