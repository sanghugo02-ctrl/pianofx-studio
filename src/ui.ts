import { DEMO_SONGS } from './demoSongs';
import { PianoEngine } from './engine';
import { MidiInputManager } from './midiInput';
import { midiToNoteName, parseMidiBuffer } from './midiParser';
import {
  deleteMidiSong,
  fetchCatalogSongs,
  loadAllMidiSongs,
  loadYoutubeItems,
  saveMidiSong,
  saveYoutubeItems
} from './songStorage';
import type {
  AppSettings,
  ColorTheme,
  EngineSnapshot,
  HandSelection,
  MidiStatus,
  NoteLabelMode,
  ParsedSong,
  PlayMode,
  VideoScanOptions,
  YoutubeAlignment,
  YoutubeVideoItem
} from './types';
import { renderCalibrationPreview, scanFallingKeysVideo } from './videoScanner';
import { extractYoutubeVideoId } from './youtubePlayer';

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
  private ytCalibOpen = false;
  private isScrubbing = false;
  private catalogSongs: ParsedSong[] = [];
  private customSongs: ParsedSong[] = [];
  private youtubeItems: YoutubeVideoItem[] = [];
  private scanVideoEl: HTMLVideoElement | null = null;
  private scanObjectUrl: string | null = null;
  private scanAbortCtrl: AbortController | null = null;
  private lastExtractedMidi: { title: string; bytes: Uint8Array } | null = null;
  private scanOptions: VideoScanOptions = {
    scanYRatio: 0.68,
    leftXRatio: 0.0,
    rightXRatio: 1.0,
    brightnessThreshold: 115,
    keyCount: 88,
    splitPoint: 60
  };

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
  private deleteSongBtn!: HTMLButtonElement;
  private ytCalibBtn!: HTMLButtonElement;
  private ytCalibPanel!: HTMLElement;
  private ytScaleSlider!: HTMLInputElement;
  private ytScaleVal!: HTMLElement;
  private ytOffsetXSlider!: HTMLInputElement;
  private ytOffsetXVal!: HTMLElement;
  private ytCropBottomSlider!: HTMLInputElement;
  private ytCropBottomVal!: HTMLElement;
  private videoModalBackdrop!: HTMLElement;
  private ytUrlInput!: HTMLInputElement;
  private ytTitleInput!: HTMLInputElement;
  private ytSavedList!: HTMLElement;
  private scanFileInput!: HTMLInputElement;
  private scanTitleInput!: HTMLInputElement;
  private scanPreviewCanvas!: HTMLCanvasElement;
  private scanTimeSlider!: HTMLInputElement;
  private scanYSlider!: HTMLInputElement;
  private scanLeftSlider!: HTMLInputElement;
  private scanRightSlider!: HTMLInputElement;
  private scanThreshSlider!: HTMLInputElement;
  private scanKeyCountSelect!: HTMLSelectElement;
  private scanStartBtn!: HTMLButtonElement;
  private scanDownloadBtn!: HTMLButtonElement;
  private scanProgressFill!: HTMLElement;
  private scanStatusLabel!: HTMLElement;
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
            <button class="btn icon-only" id="delete-song-btn" hidden title="Supprimer ce morceau / vidéo">🗑</button>
            <button class="btn" id="import-mid-btn" title="Importer un fichier .mid">📂 .mid</button>
            <button class="btn" id="yt-modal-btn" title="Ajouter une vidéo YouTube ou convertir une vidéo .mp4">🎬 YouTube / Vidéo</button>
            <button class="btn" id="yt-calib-btn" hidden title="Aligner la vidéo YouTube sur le clavier">📐 Calibrer</button>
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

        <div class="yt-calib-panel" id="yt-calib-panel">
          <div class="setting-header">
            <span>Alignement vidéo sur le clavier</span>
            <button type="button" class="btn" id="yt-exit-btn">Quitter YouTube</button>
          </div>
          <div class="setting-row">
            <div class="setting-header">
              <span>Zoom largeur vidéo</span>
              <span class="setting-value" id="yt-scale-val">100 %</span>
            </div>
            <input type="range" class="range-input" id="yt-scale-slider" min="70" max="150" step="2" value="100" />
          </div>
          <div class="setting-row">
            <div class="setting-header">
              <span>Décalage horizontal X</span>
              <span class="setting-value" id="yt-offsetx-val">0 %</span>
            </div>
            <input type="range" class="range-input" id="yt-offsetx-slider" min="-25" max="25" step="1" value="0" />
          </div>
          <div class="setting-row">
            <div class="setting-header">
              <span>Masquer clavier vidéo en bas</span>
              <span class="setting-value" id="yt-cropb-val">18 %</span>
            </div>
            <input type="range" class="range-input" id="yt-cropb-slider" min="-10" max="45" step="1" value="18" />
          </div>
        </div>
      </div>

      <div class="modal-backdrop" id="video-modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="Vidéo YouTube et extraction MIDI">
          <div class="modal-header">
            <span class="modal-title">🎬 Ajouter une vidéo de piano (YouTube / MP4)</span>
            <button type="button" class="btn icon-only" id="video-modal-close">✕</button>
          </div>

          <div class="modal-tabs">
            <button type="button" class="tab-btn active" data-tab="yt-link">🔗 Lien YouTube (Lecteur direct)</button>
            <button type="button" class="tab-btn" data-tab="video-scan">✨ Convertir Vidéo → Mode Attente</button>
          </div>

          <div class="tab-pane active" id="tab-yt-link">
            <div class="pc-hint">
              Colle une URL YouTube (ex. <em>Mariage d'Amour — Toms Mucenieks</em>) : la vidéo joue au-dessus du clavier 88 touches avec particules et boucle A–B.
            </div>
            <div class="input-row">
              <input type="url" class="text-input" id="yt-url-input" placeholder="https://www.youtube.com/watch?v=..." />
              <input type="text" class="text-input" id="yt-title-input" placeholder="Titre (optionnel)" style="max-width:210px" />
              <button type="button" class="btn primary" id="yt-add-btn">Ajouter & Ouvrir</button>
            </div>
            <div class="saved-list" id="yt-saved-list"></div>
          </div>

          <div class="tab-pane" id="tab-video-scan">
            <div class="pc-hint">
              Importe une vidéo <code>.mp4</code> / <code>.webm</code> de touches qui défilent pour extraire les notes vers une vraie partition <strong>Mode Attente</strong>.<br />
              <em>Astuce PC pour un lien YouTube :</em> lance <code>npm run import-youtube -- "URL_YOUTUBE" --push</code> dans le dossier du projet.
            </div>
            <div class="input-row">
              <button type="button" class="btn" id="scan-pick-btn">📁 Choisir une vidéo (.mp4 / .webm)</button>
              <input type="file" id="scan-file-input" accept="video/mp4,video/webm,video/*" hidden />
              <input type="text" class="text-input" id="scan-title-input" placeholder="Nom du morceau extrait" />
            </div>
            <div class="calib-canvas-wrap">
              <canvas id="scan-preview-canvas" width="640" height="360"></canvas>
            </div>
            <div class="setting-row">
              <div class="setting-header"><span>Position dans la vidéo (aperçu)</span></div>
              <input type="range" class="range-input" id="scan-time-slider" min="0" max="100" step="0.2" value="5" disabled />
            </div>
            <div class="calib-grid">
              <div class="setting-row">
                <div class="setting-header"><span>Ligne de scan (Y)</span><span class="setting-value" id="scan-y-val">68 %</span></div>
                <input type="range" class="range-input" id="scan-y-slider" min="15" max="90" step="1" value="68" />
              </div>
              <div class="setting-row">
                <div class="setting-header"><span>Bord gauche (X)</span><span class="setting-value" id="scan-left-val">0 %</span></div>
                <input type="range" class="range-input" id="scan-left-slider" min="0" max="35" step="1" value="0" />
              </div>
              <div class="setting-row">
                <div class="setting-header"><span>Bord droit (X)</span><span class="setting-value" id="scan-right-val">100 %</span></div>
                <input type="range" class="range-input" id="scan-right-slider" min="65" max="100" step="1" value="100" />
              </div>
              <div class="setting-row">
                <div class="setting-header"><span>Seuil luminosité</span><span class="setting-value" id="scan-thresh-val">115</span></div>
                <input type="range" class="range-input" id="scan-thresh-slider" min="45" max="220" step="5" value="115" />
              </div>
            </div>
            <div class="input-row" style="align-items:center">
              <select class="select-song" id="scan-keycount-select">
                <option value="88" selected>Clavier vidéo : 88 touches</option>
                <option value="76">Clavier vidéo : 76 touches</option>
                <option value="61">Clavier vidéo : 61 touches</option>
              </select>
              <button type="button" class="btn primary" id="scan-start-btn" disabled>✨ Lancer l'extraction MIDI</button>
              <button type="button" class="btn" id="scan-download-btn" hidden>⬇ Télécharger .mid</button>
            </div>
            <div class="scan-progress-bar"><div class="scan-progress-fill" id="scan-progress-fill"></div></div>
            <div class="setting-header"><span id="scan-status-label" style="color:var(--text-dim)">Aucune vidéo sélectionnée.</span></div>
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
    this.deleteSongBtn = this.q('#delete-song-btn');
    this.ytCalibBtn = this.q('#yt-calib-btn');
    this.ytCalibPanel = this.q('#yt-calib-panel');
    this.ytScaleSlider = this.q('#yt-scale-slider');
    this.ytScaleVal = this.q('#yt-scale-val');
    this.ytOffsetXSlider = this.q('#yt-offsetx-slider');
    this.ytOffsetXVal = this.q('#yt-offsetx-val');
    this.ytCropBottomSlider = this.q('#yt-cropb-slider');
    this.ytCropBottomVal = this.q('#yt-cropb-val');
    this.videoModalBackdrop = this.q('#video-modal-backdrop');
    this.ytUrlInput = this.q('#yt-url-input');
    this.ytTitleInput = this.q('#yt-title-input');
    this.ytSavedList = this.q('#yt-saved-list');
    this.scanFileInput = this.q('#scan-file-input');
    this.scanTitleInput = this.q('#scan-title-input');
    this.scanPreviewCanvas = this.q('#scan-preview-canvas');
    this.scanTimeSlider = this.q('#scan-time-slider');
    this.scanYSlider = this.q('#scan-y-slider');
    this.scanLeftSlider = this.q('#scan-left-slider');
    this.scanRightSlider = this.q('#scan-right-slider');
    this.scanThreshSlider = this.q('#scan-thresh-slider');
    this.scanKeyCountSelect = this.q('#scan-keycount-select');
    this.scanStartBtn = this.q('#scan-start-btn');
    this.scanDownloadBtn = this.q('#scan-download-btn');
    this.scanProgressFill = this.q('#scan-progress-fill');
    this.scanStatusLabel = this.q('#scan-status-label');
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
    const prev = selectedId ?? this.songSelect.value;
    this.songSelect.innerHTML = '';

    for (const demo of DEMO_SONGS) {
      const opt = document.createElement('option');
      opt.value = demo.id;
      opt.textContent = `★ ${demo.title}`;
      this.songSelect.appendChild(opt);
    }
    for (const cat of this.catalogSongs) {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = `♫ ${cat.title}`;
      this.songSelect.appendChild(opt);
    }
    for (const custom of this.customSongs) {
      const opt = document.createElement('option');
      opt.value = custom.id;
      opt.textContent = `♪ ${custom.title}`;
      this.songSelect.appendChild(opt);
    }
    for (const yt of this.youtubeItems) {
      const opt = document.createElement('option');
      opt.value = yt.id;
      opt.textContent = `▶ YT: ${yt.title}`;
      this.songSelect.appendChild(opt);
    }

    if (prev && Array.from(this.songSelect.options).some((o) => o.value === prev)) {
      this.songSelect.value = prev;
    }
    this.updateDeleteSongButton();
  }

  private updateDeleteSongButton(): void {
    const id = this.songSelect.value;
    const isDeletable =
      this.customSongs.some((s) => s.id === id) ||
      this.youtubeItems.some((y) => y.id === id);
    this.deleteSongBtn.hidden = !isDeletable;
  }

  public async loadSavedLibrary(): Promise<void> {
    const s = this.engine.getSettings();
    const [catalog, storedMidi] = await Promise.all([
      fetchCatalogSongs(s.splitPoint, s.forceSplitPoint),
      loadAllMidiSongs(s.splitPoint, s.forceSplitPoint)
    ]);
    this.catalogSongs = catalog;
    this.customSongs = storedMidi;
    this.youtubeItems = loadYoutubeItems();
    this.populateSongSelect(this.songSelect.value);
    this.renderYoutubeSavedList();
  }

  private bindEvents(): void {
    this.q('#import-mid-btn').addEventListener('click', () => {
      this.fileInput.click();
    });

    this.q('#yt-modal-btn').addEventListener('click', () => {
      this.openVideoModal();
    });

    this.deleteSongBtn.addEventListener('click', () => {
      void this.deleteCurrentlySelectedItem();
    });

    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files?.[0];
      if (!file) return;
      await this.importMidiFile(file);
      this.fileInput.value = '';
    });

    this.songSelect.addEventListener('change', () => {
      const id = this.songSelect.value;
      this.updateDeleteSongButton();

      const yt = this.youtubeItems.find((y) => y.id === id);
      if (yt) {
        this.activateYoutubeItem(yt);
        return;
      }

      const custom =
        this.customSongs.find((s) => s.id === id) ??
        this.catalogSongs.find((s) => s.id === id);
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
      const dur = this.engine.getSnapshot().duration;
      if (dur > 0) {
        this.engine.seek(ratio * dur);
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
        if (file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name)) {
          this.openVideoModal('video-scan');
          void this.loadVideoFileForScan(file);
        } else {
          void this.importMidiFile(file);
        }
      }
    });

    this.bindVideoAndYoutubeEvents();
  }

  private bindVideoAndYoutubeEvents(): void {
    // Modal open / close & tabs
    this.q('#video-modal-close').addEventListener('click', () => {
      this.closeVideoModal();
    });
    this.videoModalBackdrop.addEventListener('click', (e: MouseEvent) => {
      if (e.target === this.videoModalBackdrop) {
        this.closeVideoModal();
      }
    });

    this.root.querySelectorAll<HTMLButtonElement>('.modal-tabs .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as 'yt-link' | 'video-scan';
        this.switchModalTab(tab);
      });
    });

    // Tab 1: Add YouTube URL
    this.q('#yt-add-btn').addEventListener('click', () => {
      this.handleAddYoutubeUrl();
    });

    // YouTube calibration panel
    this.ytCalibBtn.addEventListener('click', () => {
      this.ytCalibOpen = !this.ytCalibOpen;
      this.ytCalibPanel.classList.toggle('open', this.ytCalibOpen);
      if (this.ytCalibOpen && this.settingsOpen) {
        this.settingsOpen = false;
        this.settingsPanel.classList.remove('open');
      }
    });

    this.q('#yt-exit-btn').addEventListener('click', () => {
      this.exitYoutubeToCurrentSong();
    });

    const onAlignInput = (): void => {
      const alignment: YoutubeAlignment = {
        scale: parseInt(this.ytScaleSlider.value, 10) / 100,
        offsetX: parseInt(this.ytOffsetXSlider.value, 10),
        cropBottom: parseInt(this.ytCropBottomSlider.value, 10)
      };
      this.ytScaleVal.textContent = `${this.ytScaleSlider.value} %`;
      this.ytOffsetXVal.textContent = `${alignment.offsetX} %`;
      this.ytCropBottomVal.textContent = `${alignment.cropBottom} %`;
      this.engine.updateYoutubeAlignment(alignment);
      saveYoutubeItems(this.youtubeItems);
    };
    this.ytScaleSlider.addEventListener('input', onAlignInput);
    this.ytOffsetXSlider.addEventListener('input', onAlignInput);
    this.ytCropBottomSlider.addEventListener('input', onAlignInput);

    // Tab 2: Video-to-MIDI Scanner
    this.q('#scan-pick-btn').addEventListener('click', () => {
      this.scanFileInput.click();
    });
    this.scanFileInput.addEventListener('change', () => {
      const file = this.scanFileInput.files?.[0];
      if (file) {
        void this.loadVideoFileForScan(file);
      }
      this.scanFileInput.value = '';
    });

    this.scanTimeSlider.addEventListener('input', () => {
      if (!this.scanVideoEl) return;
      this.scanVideoEl.currentTime = parseFloat(this.scanTimeSlider.value);
    });

    const updateScanOpt = (): void => {
      const yPct = parseInt(this.scanYSlider.value, 10);
      const lPct = parseInt(this.scanLeftSlider.value, 10);
      const rPct = Math.max(lPct + 15, parseInt(this.scanRightSlider.value, 10));
      const thresh = parseInt(this.scanThreshSlider.value, 10);
      const keyCount = parseInt(this.scanKeyCountSelect.value, 10) as 88 | 76 | 61;

      this.scanOptions = {
        scanYRatio: yPct / 100,
        leftXRatio: lPct / 100,
        rightXRatio: rPct / 100,
        brightnessThreshold: thresh,
        keyCount,
        splitPoint: this.engine.getSettings().splitPoint
      };
      this.q('#scan-y-val').textContent = `${yPct} %`;
      this.q('#scan-left-val').textContent = `${lPct} %`;
      this.q('#scan-right-val').textContent = `${rPct} %`;
      this.q('#scan-thresh-val').textContent = `${thresh}`;

      if (this.scanVideoEl) {
        renderCalibrationPreview(this.scanPreviewCanvas, this.scanVideoEl, this.scanOptions);
      }
    };

    this.scanYSlider.addEventListener('input', updateScanOpt);
    this.scanLeftSlider.addEventListener('input', updateScanOpt);
    this.scanRightSlider.addEventListener('input', updateScanOpt);
    this.scanThreshSlider.addEventListener('input', updateScanOpt);
    this.scanKeyCountSelect.addEventListener('change', updateScanOpt);

    this.scanStartBtn.addEventListener('click', () => {
      void this.runVideoMidiExtraction();
    });

    this.scanDownloadBtn.addEventListener('click', () => {
      if (!this.lastExtractedMidi) return;
      const copy = new Uint8Array(this.lastExtractedMidi.bytes);
      const blob = new Blob([copy], { type: 'audio/midi' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.lastExtractedMidi.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.mid`;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  private openVideoModal(tab?: 'yt-link' | 'video-scan'): void {
    if (tab) this.switchModalTab(tab);
    this.renderYoutubeSavedList();
    this.videoModalBackdrop.classList.add('open');
  }

  private closeVideoModal(): void {
    if (this.scanAbortCtrl) {
      this.scanAbortCtrl.abort();
      this.scanAbortCtrl = null;
    }
    this.videoModalBackdrop.classList.remove('open');
  }

  private switchModalTab(tab: 'yt-link' | 'video-scan'): void {
    this.root.querySelectorAll<HTMLButtonElement>('.modal-tabs .tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this.q('#tab-yt-link').classList.toggle('active', tab === 'yt-link');
    this.q('#tab-video-scan').classList.toggle('active', tab === 'video-scan');
  }

  private handleAddYoutubeUrl(): void {
    const rawUrl = this.ytUrlInput.value.trim();
    const videoId = extractYoutubeVideoId(rawUrl);
    if (!videoId) {
      this.showToast('URL ou ID YouTube invalide.', 'warning');
      return;
    }
    const title = this.ytTitleInput.value.trim() || `YouTube (${videoId})`;
    const item: YoutubeVideoItem = {
      id: `yt-${Date.now()}`,
      videoId,
      title,
      url: rawUrl,
      alignment: { scale: 1, offsetX: 0, cropBottom: 18 }
    };
    this.youtubeItems.push(item);
    saveYoutubeItems(this.youtubeItems);
    this.ytUrlInput.value = '';
    this.ytTitleInput.value = '';
    this.populateSongSelect(item.id);
    this.renderYoutubeSavedList();
    this.closeVideoModal();
    this.activateYoutubeItem(item);
  }

  private activateYoutubeItem(item: YoutubeVideoItem): void {
    void this.ensureWakeLock();
    this.ytScaleSlider.value = String(Math.round(item.alignment.scale * 100));
    this.ytScaleVal.textContent = `${this.ytScaleSlider.value} %`;
    this.ytOffsetXSlider.value = String(item.alignment.offsetX);
    this.ytOffsetXVal.textContent = `${item.alignment.offsetX} %`;
    this.ytCropBottomSlider.value = String(item.alignment.cropBottom);
    this.ytCropBottomVal.textContent = `${item.alignment.cropBottom} %`;
    void this.engine.loadYoutubeVideo(item);
    this.showToast(`YouTube prêt : ${item.title} (appuie sur Lire ou sur la vidéo)`, 'info');
  }

  private exitYoutubeToCurrentSong(): void {
    this.ytCalibOpen = false;
    this.ytCalibPanel.classList.remove('open');
    const song = this.engine.getSong();
    if (song) {
      this.engine.loadSong(song);
      this.populateSongSelect(song.id);
    } else {
      this.engine.exitYoutubeMode();
      this.populateSongSelect('demo-romance');
    }
  }

  private renderYoutubeSavedList(): void {
    this.ytSavedList.innerHTML = '';
    if (this.youtubeItems.length === 0) {
      const empty = document.createElement('div');
      empty.style.color = 'var(--text-dim)';
      empty.style.fontSize = '12px';
      empty.textContent = 'Aucune vidéo YouTube enregistrée pour le moment.';
      this.ytSavedList.appendChild(empty);
      return;
    }
    for (const item of this.youtubeItems) {
      const row = document.createElement('div');
      row.className = 'saved-item';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'saved-item-title';
      titleSpan.textContent = `▶ ${item.title}`;

      const actions = document.createElement('div');
      actions.className = 'tb-group';
      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn primary';
      playBtn.textContent = 'Ouvrir';
      playBtn.addEventListener('click', () => {
        this.populateSongSelect(item.id);
        this.closeVideoModal();
        this.activateYoutubeItem(item);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn icon-only';
      delBtn.textContent = '🗑';
      delBtn.addEventListener('click', () => {
        this.youtubeItems = this.youtubeItems.filter((x) => x.id !== item.id);
        saveYoutubeItems(this.youtubeItems);
        if (this.engine.getActiveYoutubeItem()?.id === item.id) {
          this.exitYoutubeToCurrentSong();
        } else {
          this.populateSongSelect();
        }
        this.renderYoutubeSavedList();
      });

      actions.append(playBtn, delBtn);
      row.append(titleSpan, actions);
      this.ytSavedList.appendChild(row);
    }
  }

  private async deleteCurrentlySelectedItem(): Promise<void> {
    const id = this.songSelect.value;
    const ytIdx = this.youtubeItems.findIndex((y) => y.id === id);
    if (ytIdx !== -1) {
      const removed = this.youtubeItems[ytIdx];
      this.youtubeItems.splice(ytIdx, 1);
      saveYoutubeItems(this.youtubeItems);
      this.exitYoutubeToCurrentSong();
      this.renderYoutubeSavedList();
      this.showToast(`Vidéo supprimée : ${removed.title}`, 'info');
      return;
    }

    const customIdx = this.customSongs.findIndex((s) => s.id === id);
    if (customIdx !== -1) {
      const removed = this.customSongs[customIdx];
      this.customSongs.splice(customIdx, 1);
      await deleteMidiSong(removed.id);
      const demo = DEMO_SONGS[0];
      const s = this.engine.getSettings();
      const fallback = parseMidiBuffer(
        demo.buildMidiBytes(),
        demo.id,
        demo.title,
        s.splitPoint,
        s.forceSplitPoint,
        demo.subtitle
      );
      this.populateSongSelect(fallback.id);
      this.engine.loadSong(fallback);
      this.showToast(`Morceau supprimé : ${removed.title}`, 'info');
    }
  }

  private async loadVideoFileForScan(file: File): Promise<void> {
    if (this.scanObjectUrl) {
      URL.revokeObjectURL(this.scanObjectUrl);
      this.scanObjectUrl = null;
    }
    const url = URL.createObjectURL(file);
    this.scanObjectUrl = url;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = url;
    this.scanVideoEl = video;

    this.scanTitleInput.value = file.name.replace(/\.(mp4|webm|mov|m4v)$/i, '');
    this.scanDownloadBtn.hidden = true;
    this.lastExtractedMidi = null;
    this.scanProgressFill.style.width = '0%';
    this.scanStatusLabel.textContent = 'Chargement de la vidéo...';

    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('Format vidéo non supporté par ce navigateur.'));
      });

      this.scanTimeSlider.disabled = false;
      this.scanTimeSlider.max = String(Math.max(1, video.duration));
      const initialPreviewTime = Math.min(video.duration * 0.2, 8);
      this.scanTimeSlider.value = String(initialPreviewTime);

      video.onseeked = () => {
        renderCalibrationPreview(this.scanPreviewCanvas, video, this.scanOptions);
      };
      video.currentTime = initialPreviewTime;

      this.scanStartBtn.disabled = false;
      this.scanStatusLabel.textContent = `Prêt (${Math.round(video.duration)}s, ${video.videoWidth}×${video.videoHeight}) — place la ligne rouge juste au-dessus du clavier de la vidéo.`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur vidéo';
      this.scanStatusLabel.textContent = msg;
      this.scanStartBtn.disabled = true;
    }
  }

  private async runVideoMidiExtraction(): Promise<void> {
    if (!this.scanVideoEl) return;
    this.scanStartBtn.disabled = true;
    this.scanDownloadBtn.hidden = true;
    this.scanAbortCtrl = new AbortController();

    try {
      const res = await scanFallingKeysVideo(
        this.scanVideoEl,
        this.scanOptions,
        (ratio, count) => {
          this.scanProgressFill.style.width = `${Math.round(ratio * 100)}%`;
          this.scanStatusLabel.textContent = `Analyse optique : ${Math.round(ratio * 100)} % (${count} notes détectées)...`;
        },
        this.scanAbortCtrl.signal
      );

      this.scanAbortCtrl = null;
      if (res.noteCount === 0) {
        this.scanStatusLabel.textContent = 'Aucune note détectée. Baisse le seuil de luminosité ou ajuste la ligne de scan (Y).';
        this.scanStartBtn.disabled = false;
        return;
      }

      const title = this.scanTitleInput.value.trim() || `Extraction vidéo ${new Date().toLocaleTimeString()}`;
      const id = `scan-${Date.now()}`;
      const s = this.engine.getSettings();
      const parsed = parseMidiBuffer(
        res.midiBytes,
        id,
        title,
        s.splitPoint,
        s.forceSplitPoint,
        'Extrait depuis vidéo'
      );

      this.lastExtractedMidi = { title, bytes: res.midiBytes };
      this.scanDownloadBtn.hidden = false;
      this.scanProgressFill.style.width = '100%';
      this.scanStatusLabel.textContent = `Extraction terminée : ${parsed.notes.length} notes ! Chargé dans Mode Attente.`;

      await saveMidiSong({
        id,
        title: parsed.title,
        subtitle: 'Extrait depuis vidéo',
        midiBytes: res.midiBytes,
        createdAt: Date.now()
      }).catch(() => undefined);

      this.customSongs.push(parsed);
      this.populateSongSelect(parsed.id);
      this.engine.loadSong(parsed);
      this.engine.updateSettings({ playMode: 'wait' });
      this.syncSettingsToUi(this.engine.getSettings());
      this.showToast(`Partition extraite (${parsed.notes.length} notes) — Mode Attente prêt !`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Échec de l'extraction.";
      this.scanStatusLabel.textContent = msg;
    } finally {
      this.scanStartBtn.disabled = false;
    }
  }

  private async importMidiFile(file: File): Promise<void> {
    try {
      const buffer = await file.arrayBuffer();
      const s = this.engine.getSettings();
      const id = `custom-${Date.now()}`;
      const baseTitle = file.name.replace(/\.(mid|midi)$/i, '');
      const bytes = new Uint8Array(buffer);
      const parsed = parseMidiBuffer(bytes, id, baseTitle, s.splitPoint, s.forceSplitPoint);
      if (parsed.notes.length === 0) {
        this.showToast('Aucune note jouable détectée dans ce fichier MIDI.', 'warning');
        return;
      }
      await saveMidiSong({
        id,
        title: parsed.title,
        midiBytes: bytes,
        createdAt: Date.now()
      }).catch(() => undefined);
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
    if (collapsed && this.ytCalibOpen) {
      this.ytCalibOpen = false;
      this.ytCalibPanel.classList.remove('open');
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
    this.ytCalibBtn.hidden = !snap.youtubeActive;
    if (!snap.youtubeActive && this.ytCalibOpen) {
      this.ytCalibOpen = false;
      this.ytCalibPanel.classList.remove('open');
    }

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
