import type { MidiSource, MidiStatus } from './types';

// Standard BLE MIDI UUIDs (lowercase required by Chrome Android Web Bluetooth)
export const BLE_MIDI_SERVICE_UUID = '03b80e5a-ede8-4b33-a751-6ce34ec4c700';
export const BLE_MIDI_CHARACTERISTIC_UUID = '7772e5db-3868-4112-a1a9-f2669d106bf3';

export type DecodedMidiEvent =
  | { type: 'noteOn'; midi: number; velocity: number }
  | { type: 'noteOff'; midi: number }
  | { type: 'sustain'; down: boolean; value: number }
  | { type: 'allNotesOff' };

interface BluetoothGattCharLike extends EventTarget {
  value?: DataView | null;
  startNotifications(): Promise<BluetoothGattCharLike>;
}

interface BluetoothDeviceLike extends EventTarget {
  name?: string;
  gatt?: {
    connected: boolean;
    connect(): Promise<{
      getPrimaryService(uuid: string): Promise<{
        getCharacteristic(uuid: string): Promise<BluetoothGattCharLike>;
      }>;
    }>;
    disconnect(): void;
  };
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice(options: {
      filters: Array<{ services: string[] }>;
    }): Promise<BluetoothDeviceLike>;
  };
}

function getExpectedDataBytes(status: number): number {
  const high = status & 0xf0;
  if (high === 0xc0 || high === 0xd0) return 1;
  if (high >= 0x80 && high <= 0xe0) return 2;
  if (status === 0xf1 || status === 0xf3) return 1;
  if (status === 0xf2) return 2;
  return 0;
}

/**
 * Pure decoder for MMA BLE-MIDI 1.0 packets (compatible with Roland FP-10).
 * Handles header byte, timestamp bytes, running status, timestamped running status,
 * Note On (0x90, vel 0 -> Note Off), Note Off (0x80), CC 64 (Sustain), and Real-Time (0xF8..0xFF).
 */
export function decodeBleMidiPacket(data: DataView): DecodedMidiEvent[] {
  const events: DecodedMidiEvent[] = [];
  const len = data.byteLength;
  if (len < 3) return events;

  const header = data.getUint8(0);
  if ((header & 0x80) === 0) return events;

  let runningStatus = 0;
  let i = 1;

  while (i < len) {
    const b0 = data.getUint8(i);

    if ((b0 & 0x80) !== 0) {
      // b0 is a timestamp byte (unless we are at the very end)
      if (i + 1 >= len) break;
      const b1 = data.getUint8(i + 1);

      if ((b1 & 0x80) !== 0) {
        // Timestamp byte (b0) followed by a MIDI Status byte (b1)
        if (b1 >= 0xf8) {
          // System Real-Time (e.g. 0xFE Active Sensing sent by Roland FP-10) — does not reset running status
          i += 2;
          continue;
        }
        if (b1 === 0xf0) {
          // SysEx start: skip until 0xF7 or end of packet
          runningStatus = 0;
          i += 2;
          while (i < len && data.getUint8(i) !== 0xf7) {
            i++;
          }
          if (i < len && data.getUint8(i) === 0xf7) i++;
          continue;
        }
        if (b1 === 0xf7) {
          runningStatus = 0;
          i += 2;
          continue;
        }

        if (b1 < 0xf0) {
          runningStatus = b1;
        } else {
          runningStatus = 0;
        }

        const expected = getExpectedDataBytes(b1);
        i += 2;
        if (expected === 0) continue;
        if (i + expected > len) break;

        const d1 = data.getUint8(i);
        const d2 = expected === 2 ? data.getUint8(i + 1) : 0;
        i += expected;
        pushDecodedMessage(events, b1, d1, d2);
      } else {
        // Timestamp byte (b0) followed by a data byte (b1): Timestamped Running Status
        i += 1;
        if (runningStatus === 0) {
          i += 1;
          continue;
        }
        const expected = getExpectedDataBytes(runningStatus);
        if (expected === 0 || i + expected > len) break;
        const d1 = data.getUint8(i);
        const d2 = expected === 2 ? data.getUint8(i + 1) : 0;
        i += expected;
        pushDecodedMessage(events, runningStatus, d1, d2);
      }
    } else {
      // Data byte without preceding timestamp: direct Running Status
      if (runningStatus === 0) {
        i += 1;
        continue;
      }
      const expected = getExpectedDataBytes(runningStatus);
      if (expected === 0 || i + expected > len) break;
      const d1 = data.getUint8(i);
      const d2 = expected === 2 ? data.getUint8(i + 1) : 0;
      i += expected;
      pushDecodedMessage(events, runningStatus, d1, d2);
    }
  }

  return events;
}

function pushDecodedMessage(
  events: DecodedMidiEvent[],
  status: number,
  d1: number,
  d2: number
): void {
  const cmd = status & 0xf0;
  if (cmd === 0x90) {
    if (d2 > 0) {
      events.push({ type: 'noteOn', midi: d1, velocity: d2 / 127 });
    } else {
      events.push({ type: 'noteOff', midi: d1 });
    }
  } else if (cmd === 0x80) {
    events.push({ type: 'noteOff', midi: d1 });
  } else if (cmd === 0xb0) {
    if (d1 === 64) {
      events.push({ type: 'sustain', down: d2 >= 64, value: d2 });
    } else if (d1 === 120 || d1 === 123) {
      events.push({ type: 'allNotesOff' });
    }
  }
}

export interface MidiInputCallbacks {
  onNoteOn: (midi: number, velocity: number, source: MidiSource) => void;
  onNoteOff: (midi: number, source: MidiSource) => void;
  onSustainChange: (down: boolean, source: MidiSource) => void;
  onStatusChange: (status: MidiStatus) => void;
  onNotification: (message: string, kind?: 'info' | 'success' | 'warning' | 'error') => void;
  onTogglePlayPause?: () => void;
}

// Physical KeyboardEvent.code mapping (AZERTY & QWERTY safe, 2+ octaves)
const PC_KEY_MAP: Record<string, number> = {
  // Lower row: C4 (60) -> C5 (72)
  KeyZ: 60,
  KeyS: 61,
  KeyX: 62,
  KeyD: 63,
  KeyC: 64,
  KeyV: 65,
  KeyG: 66,
  KeyB: 67,
  KeyH: 68,
  KeyN: 69,
  KeyJ: 70,
  KeyM: 71,
  Comma: 72,
  // Upper row: C5 (72) -> E6 (88)
  KeyQ: 72,
  Digit2: 73,
  KeyW: 74,
  Digit3: 75,
  KeyE: 76,
  KeyR: 77,
  Digit5: 78,
  KeyT: 79,
  Digit6: 80,
  KeyY: 81,
  Digit7: 82,
  KeyU: 83,
  KeyI: 84,
  Digit9: 85,
  KeyO: 86,
  Digit0: 87,
  KeyP: 88
};

export interface KeyHitTestProvider {
  getKeyAtPoint(clientX: number, clientY: number): { midi: number; velocity: number } | null;
}

export class MidiInputManager {
  private callbacks: MidiInputCallbacks;
  private midiAccess: MIDIAccess | null = null;
  private boundInputs = new Map<string, MIDIInput>();
  private bleDevice: BluetoothDeviceLike | null = null;
  private bleChar: BluetoothGattCharLike | null = null;

  private activeTouchPointers = new Map<number, number>();
  private activeKeyboardCodes = new Map<string, number>();
  private pcOctaveShift = 0;

  private status: MidiStatus = {
    usbConnected: false,
    usbDeviceName: null,
    bleConnected: false,
    bleDeviceName: null
  };

  constructor(callbacks: MidiInputCallbacks) {
    this.callbacks = callbacks;
  }

  public getStatus(): MidiStatus {
    return { ...this.status };
  }

  public async initWebMidi(): Promise<void> {
    if (!('requestMIDIAccess' in navigator)) {
      return;
    }
    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      this.refreshUsbInputs(false);
      this.midiAccess.onstatechange = () => {
        this.refreshUsbInputs(true);
      };
    } catch {
      // Permission denied or unsupported browser context
    }
  }

  private refreshUsbInputs(notifyOnChange: boolean): void {
    if (!this.midiAccess) return;
    const prevName = this.status.usbDeviceName;
    const prevConnected = this.status.usbConnected;

    const currentIds = new Set<string>();
    const connectedNames: string[] = [];

    this.midiAccess.inputs.forEach((input, id) => {
      currentIds.add(id);
      if (input.state === 'connected') {
        const name = (input.name || 'Périphérique MIDI USB').trim();
        connectedNames.push(name);
        if (!this.boundInputs.has(id)) {
          input.onmidimessage = (ev: MIDIMessageEvent) => this.handleRawUsbMessage(ev);
          this.boundInputs.set(id, input);
        }
      }
    });

    for (const [id, oldInput] of this.boundInputs.entries()) {
      if (!currentIds.has(id) || oldInput.state !== 'connected') {
        oldInput.onmidimessage = null;
        this.boundInputs.delete(id);
      }
    }

    // Prioritize Roland FP-10 if multiple MIDI inputs exist
    const preferredName =
      connectedNames.find((n) => /fp-?10|roland/i.test(n)) ?? connectedNames[0] ?? null;

    this.status.usbConnected = connectedNames.length > 0;
    this.status.usbDeviceName = preferredName;
    this.emitStatus();

    if (notifyOnChange) {
      if (!prevConnected && this.status.usbConnected) {
        this.callbacks.onNotification(
          `Clavier USB détecté : ${preferredName}`,
          'success'
        );
      } else if (prevConnected && !this.status.usbConnected && prevName) {
        this.callbacks.onNotification(`Périphérique débranché : ${prevName}`, 'warning');
      }
    }
  }

  private handleRawUsbMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length === 0) return;
    const status = data[0];
    // Ignore System Real-Time (0xF8..0xFF, including Roland 0xFE Active Sensing)
    if (status >= 0xf8) return;
    if (data.length < 2) return;

    const d1 = data[1];
    const d2 = data.length >= 3 ? data[2] : 0;
    const decoded: DecodedMidiEvent[] = [];
    pushDecodedMessage(decoded, status, d1, d2);
    this.dispatchEvents(decoded, 'usb');
  }

  public isBluetoothSupported(): boolean {
    const nav = navigator as NavigatorWithBluetooth;
    return typeof nav.bluetooth !== 'undefined';
  }

  public async toggleBluetooth(): Promise<void> {
    if (this.status.bleConnected && this.bleDevice?.gatt?.connected) {
      this.bleDevice.gatt.disconnect();
      return;
    }
    await this.connectBluetooth();
  }

  public async connectBluetooth(): Promise<void> {
    if (!window.isSecureContext) {
      this.callbacks.onNotification(
        'Le Bluetooth MIDI nécessite HTTPS (ou localhost). Déployez sur GitHub Pages pour l’utiliser sur tablette.',
        'warning'
      );
      return;
    }

    const nav = navigator as NavigatorWithBluetooth;
    if (!nav.bluetooth) {
      this.callbacks.onNotification(
        'Web Bluetooth non disponible sur ce navigateur (utilisez Google Chrome).',
        'warning'
      );
      return;
    }

    try {
      const device = await nav.bluetooth.requestDevice({
        filters: [{ services: [BLE_MIDI_SERVICE_UUID] }]
      });

      this.bleDevice = device;
      device.addEventListener('gattserverdisconnected', this.onBleDisconnected);

      const server = await device.gatt?.connect();
      if (!server) {
        throw new Error('Serveur GATT indisponible');
      }

      const service = await server.getPrimaryService(BLE_MIDI_SERVICE_UUID);
      const characteristic = await service.getCharacteristic(BLE_MIDI_CHARACTERISTIC_UUID);
      this.bleChar = characteristic;

      characteristic.addEventListener('characteristicvaluechanged', this.onBleCharacteristicChanged);
      await characteristic.startNotifications();

      const devName = (device.name || 'Roland FP-10 BLE').trim();
      this.status.bleConnected = true;
      this.status.bleDeviceName = devName;
      this.emitStatus();
      this.callbacks.onNotification(`Bluetooth MIDI connecté : ${devName}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/cancel/i.test(msg) || /User cancelled/i.test(msg)) {
        return;
      }
      this.callbacks.onNotification(`Connexion Bluetooth échouée : ${msg}`, 'error');
    }
  }

  private onBleDisconnected = (): void => {
    const oldName = this.status.bleDeviceName;
    if (this.bleChar) {
      this.bleChar.removeEventListener('characteristicvaluechanged', this.onBleCharacteristicChanged);
      this.bleChar = null;
    }
    if (this.bleDevice) {
      this.bleDevice.removeEventListener('gattserverdisconnected', this.onBleDisconnected);
      this.bleDevice = null;
    }
    this.status.bleConnected = false;
    this.status.bleDeviceName = null;
    this.emitStatus();
    if (oldName) {
      this.callbacks.onNotification(`Bluetooth déconnecté : ${oldName}`, 'warning');
    }
  };

  private onBleCharacteristicChanged = (event: Event): void => {
    const target = event.target as BluetoothGattCharLike | null;
    const value = target?.value;
    if (!value) return;
    const decoded = decodeBleMidiPacket(value);
    this.dispatchEvents(decoded, 'ble');
  };

  private dispatchEvents(events: DecodedMidiEvent[], source: MidiSource): void {
    for (const ev of events) {
      if (ev.type === 'noteOn') {
        if (ev.midi >= 21 && ev.midi <= 108) {
          this.callbacks.onNoteOn(ev.midi, ev.velocity, source);
        }
      } else if (ev.type === 'noteOff') {
        if (ev.midi >= 21 && ev.midi <= 108) {
          this.callbacks.onNoteOff(ev.midi, source);
        }
      } else if (ev.type === 'sustain') {
        this.callbacks.onSustainChange(ev.down, source);
      } else if (ev.type === 'allNotesOff') {
        for (let m = 21; m <= 108; m++) {
          this.callbacks.onNoteOff(m, source);
        }
      }
    }
  }

  private emitStatus(): void {
    this.callbacks.onStatusChange(this.getStatus());
  }

  public attachCanvasPointerEvents(
    canvas: HTMLCanvasElement,
    hitTest: KeyHitTestProvider
  ): () => void {
    const onPointerDown = (e: PointerEvent): void => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const hit = hitTest.getKeyAtPoint(e.clientX, e.clientY);
      if (!hit) return;
      e.preventDefault();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
      this.activeTouchPointers.set(e.pointerId, hit.midi);
      this.callbacks.onNoteOn(hit.midi, hit.velocity, 'touch');
    };

    const onPointerMove = (e: PointerEvent): void => {
      const prevMidi = this.activeTouchPointers.get(e.pointerId);
      if (prevMidi === undefined) return;
      const hit = hitTest.getKeyAtPoint(e.clientX, e.clientY);
      if (!hit) {
        this.activeTouchPointers.delete(e.pointerId);
        this.callbacks.onNoteOff(prevMidi, 'touch');
        return;
      }
      if (hit.midi !== prevMidi) {
        this.callbacks.onNoteOff(prevMidi, 'touch');
        this.activeTouchPointers.set(e.pointerId, hit.midi);
        this.callbacks.onNoteOn(hit.midi, hit.velocity, 'touch');
      }
    };

    const onPointerUpOrCancel = (e: PointerEvent): void => {
      const prevMidi = this.activeTouchPointers.get(e.pointerId);
      if (prevMidi === undefined) return;
      this.activeTouchPointers.delete(e.pointerId);
      this.callbacks.onNoteOff(prevMidi, 'touch');
    };

    canvas.addEventListener('pointerdown', onPointerDown, { passive: false });
    canvas.addEventListener('pointermove', onPointerMove, { passive: true });
    canvas.addEventListener('pointerup', onPointerUpOrCancel);
    canvas.addEventListener('pointercancel', onPointerUpOrCancel);

    return () => {
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUpOrCancel);
      canvas.removeEventListener('pointercancel', onPointerUpOrCancel);
    };
  }

  public attachKeyboardEvents(): () => void {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        this.callbacks.onTogglePlayPause?.();
        return;
      }

      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.callbacks.onSustainChange(true, 'keyboard');
        return;
      }

      if (e.code === 'BracketLeft') {
        this.pcOctaveShift = Math.max(-2, this.pcOctaveShift - 1);
        this.callbacks.onNotification(`Clavier PC : octave ${this.pcOctaveShift >= 0 ? '+' : ''}${this.pcOctaveShift}`, 'info');
        return;
      }
      if (e.code === 'BracketRight') {
        this.pcOctaveShift = Math.min(2, this.pcOctaveShift + 1);
        this.callbacks.onNotification(`Clavier PC : octave ${this.pcOctaveShift >= 0 ? '+' : ''}${this.pcOctaveShift}`, 'info');
        return;
      }

      const baseMidi = PC_KEY_MAP[e.code];
      if (baseMidi === undefined) return;
      const midi = Math.max(21, Math.min(108, baseMidi + this.pcOctaveShift * 12));
      if (!this.activeKeyboardCodes.has(e.code)) {
        this.activeKeyboardCodes.set(e.code, midi);
        this.callbacks.onNoteOn(midi, 0.78, 'keyboard');
      }
    };

    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.callbacks.onSustainChange(false, 'keyboard');
        return;
      }
      const midi = this.activeKeyboardCodes.get(e.code);
      if (midi !== undefined) {
        this.activeKeyboardCodes.delete(e.code);
        this.callbacks.onNoteOff(midi, 'keyboard');
      }
    };

    const onBlur = (): void => {
      for (const midi of this.activeKeyboardCodes.values()) {
        this.callbacks.onNoteOff(midi, 'keyboard');
      }
      this.activeKeyboardCodes.clear();
      this.callbacks.onSustainChange(false, 'keyboard');
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }
}
