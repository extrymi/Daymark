/**
 * Daymark Procedural Audio Engine v2 (Stage 4C — 100% Web Audio API, zero external files):
 * 1) Separate independent volume buses & sliders for Music (Эмбиент) & Atmosphere (Атмосфера)
 * 2) 12 calm, slow, contemplative seasonal tracks (3 per season: Winter/Spring/Summer/Autumn)
 *    preserving the deep resonant felt-piano + bowed-cello melancholic DNA (never upbeat/rushed!)
 * 3) Calm-first location-, season-, and weather-aware Atmosphere:
 *    - Room: hearth crackle primary, outdoor weather muffled, zero loud wind
 *    - Yard: calm clear air (0 wind), rare soft seasonal birds/crickets (ZERO insects/leaves in winter!)
 *    - Hilltop: altitude stillness + campfire crackle, breeze ONLY when windy
 * 4) Cozy 16-bit RPG SFX + soft static-timer chimes (30s/60s milestones & 3-2-1 pre-start ticks)
 */

const LS_KEY = 'daymark_audio_prefs_v2';

const P = {
  E1: 41.20, F1: 43.65, G1: 49.00, A1: 55.00, Bb1: 58.27, B1: 61.74, C2: 65.41, D2: 73.42, E2: 82.41, F2: 87.31,
  G2: 98.00, Ab2: 103.83, A2: 110.00, Bb2: 116.54, B2: 123.47, C3: 130.81, D3: 146.83, Eb3: 155.56, E3: 164.81, F3: 174.61,
  Fs3: 185.00, G3: 196.00, Ab3: 207.65, A3: 220.00, Bb3: 233.08, B3: 246.94, C4: 261.63, Cs4: 277.18, D4: 293.66, Eb4: 311.13, E4: 329.63, F4: 349.23,
  Fs4: 369.99, G4: 392.00, Ab4: 415.30, A4: 440.00, Bb4: 466.16, B4: 493.88, C5: 523.25, D5: 587.33, Eb5: 622.25, E5: 659.25, F5: 698.46,
};

// Shared beloved D-minor Firelink/C418 melancholic progression
const BARS_DM = [
  { cello: P.D2,  chord: [P.D3, P.A3, P.F4],        high: P.A4,  s1: P.A4,  s3: [[0.15, P.A4, 3.2], [1.25, P.Bb4, 2.2]], s4: P.F4 },
  { cello: P.Bb1, chord: [P.Bb2, P.F3, P.D4],       high: P.F4,  s1: P.F4,  s3: [[0.15, P.A4, 2.8], [1.30, P.F4, 2.6]],  s4: P.D4 },
  { cello: P.G1,  chord: [P.G2, P.D3, P.Bb3, P.A4], high: P.D4,  s1: P.D4,  s3: [[0.20, P.G4, 3.1], [1.35, P.F4, 2.2]],  s4: P.Bb3 },
  { cello: P.A1,  chord: [P.A2, P.E3, P.C4],        high: P.E4,  s1: P.E4,  s3: [[0.20, P.E4, 3.8]],                     s4: P.A3 },
  { cello: P.D2,  chord: [P.D3, P.A3, P.E4, P.F4],  high: P.D5,  s1: P.F4,  s3: [[0.15, P.D5, 3.2], [1.25, P.C5, 2.3]],  s4: P.E4 },
  { cello: P.C2,  chord: [P.C3, P.G3, P.E4],        high: P.C5,  s1: P.E4,  s3: [[0.15, P.A4, 2.9], [1.30, P.G4, 2.4]],  s4: P.C4 },
  { cello: P.Bb1, chord: [P.Bb2, P.F3, P.A3, P.D4], high: P.A4,  s1: P.D4,  s3: [[0.20, P.F4, 3.0], [1.35, P.D4, 2.5]],  s4: P.D4 },
  { cello: P.A1,  chord: [P.A2, P.E3, P.D4],        high: P.E4,  s1: P.A3,  s3: [[0.25, P.E4, 4.2]],                     s4: P.A3 },
];

// Gentle A-minor contemplative progression
const BARS_AM = [
  { cello: P.A1, chord: [P.A2, P.E3, P.C4],       high: P.E4, s1: P.E4, s3: [[0.20, P.E4, 3.0], [1.30, P.G4, 2.3]], s4: P.C4 },
  { cello: P.F1, chord: [P.F2, P.C3, P.A3],       high: P.C4, s1: P.C4, s3: [[0.20, P.E4, 2.8], [1.35, P.C4, 2.4]], s4: P.A3 },
  { cello: P.C2, chord: [P.C3, P.G3, P.E4],       high: P.G4, s1: P.G4, s3: [[0.15, P.G4, 3.2], [1.25, P.E4, 2.2]], s4: P.E4 },
  { cello: P.G1, chord: [P.G2, P.D3, P.B3],       high: P.D4, s1: P.D4, s3: [[0.25, P.D4, 3.9]],                    s4: P.B3 },
  { cello: P.A1, chord: [P.A2, P.E3, P.B3, P.C4], high: P.A4, s1: P.E4, s3: [[0.15, P.A4, 3.0], [1.30, P.G4, 2.4]], s4: P.E4 },
  { cello: P.F1, chord: [P.F2, P.C3, P.A3, P.E4], high: P.G4, s1: P.C4, s3: [[0.20, P.E4, 2.9], [1.35, P.D4, 2.3]], s4: P.C4 },
  { cello: P.D2, chord: [P.D3, P.A3, P.F4],       high: P.E4, s1: P.D4, s3: [[0.20, P.F4, 3.0], [1.35, P.E4, 2.5]], s4: P.D4 },
  { cello: P.E1, chord: [P.E2, P.B2, P.G3, P.D4], high: P.B3, s1: P.B3, s3: [[0.25, P.E4, 4.1]],                    s4: P.A3 },
];

// Soft E-minor twilight progression
const BARS_EM = [
  { cello: P.E1, chord: [P.E2, P.B2, P.G3, P.D4], high: P.B4, s1: P.B4, s3: [[0.20, P.B4, 3.1], [1.30, P.A4, 2.3]], s4: P.G4 },
  { cello: P.C2, chord: [P.C3, P.G3, P.E4],       high: P.G4, s1: P.G4, s3: [[0.20, P.G4, 2.9], [1.35, P.E4, 2.4]], s4: P.E4 },
  { cello: P.G1, chord: [P.G2, P.D3, P.B3],       high: P.D4, s1: P.D4, s3: [[0.15, P.Fs4, 3.0], [1.25, P.D4, 2.3]], s4: P.D4 },
  { cello: P.D2, chord: [P.D3, P.A3, P.Fs4],      high: P.A4, s1: P.Fs4, s3: [[0.25, P.Fs4, 3.8]],                   s4: P.D4 },
  { cello: P.E1, chord: [P.E2, P.B2, P.Fs3, P.G3],high: P.E5, s1: P.B4, s3: [[0.15, P.B4, 3.1], [1.25, P.C5, 2.2]], s4: P.G4 },
  { cello: P.C2, chord: [P.C3, P.G3, P.D4, P.E4], high: P.B4, s1: P.G4, s3: [[0.20, P.A4, 2.9], [1.30, P.G4, 2.4]], s4: P.E4 },
  { cello: P.A1, chord: [P.A2, P.E3, P.C4],       high: P.G4, s1: P.E4, s3: [[0.20, P.G4, 3.0], [1.35, P.Fs4, 2.5]], s4: P.E4 },
  { cello: P.B1, chord: [P.B2, P.Fs3, P.D4],      high: P.Fs4, s1: P.D4, s3: [[0.25, P.E4, 4.2]],                  s4: P.B3 },
];

// Deep C-minor hearth night progression
const BARS_CM = [
  { cello: P.C2,  chord: [P.C3, P.G3, P.Eb4],       high: P.G4,  s1: P.G4,  s3: [[0.20, P.G4, 3.1], [1.30, P.Ab4, 2.2]], s4: P.Eb4 },
  { cello: P.Ab2 / 2, chord: [P.Ab2, P.Eb3, P.C4],  high: P.Eb4, s1: P.Eb4, s3: [[0.20, P.G4, 2.8], [1.35, P.Eb4, 2.5]], s4: P.C4 },
  { cello: P.F1,  chord: [P.F2, P.C3, P.Ab3, P.G4], high: P.C4,  s1: P.C4,  s3: [[0.15, P.F4, 3.0], [1.30, P.Eb4, 2.3]], s4: P.Ab3 },
  { cello: P.G1,  chord: [P.G2, P.D3, P.Bb3],       high: P.D4,  s1: P.D4,  s3: [[0.25, P.D4, 3.9]],                     s4: P.G3 },
  { cello: P.C2,  chord: [P.C3, P.G3, P.D4, P.Eb4], high: P.C5,  s1: P.Eb4, s3: [[0.15, P.C5, 3.2], [1.25, P.Bb4, 2.3]], s4: P.D4 },
  { cello: P.Bb1, chord: [P.Bb2, P.F3, P.D4],       high: P.Bb4, s1: P.D4,  s3: [[0.20, P.G4, 2.9], [1.30, P.F4, 2.4]],  s4: P.Bb3 },
  { cello: P.Ab2 / 2, chord: [P.Ab2, P.Eb3, P.G3, P.C4], high: P.G4, s1: P.C4, s3: [[0.20, P.Eb4, 3.0], [1.35, P.C4, 2.5]], s4: P.C4 },
  { cello: P.G1,  chord: [P.G2, P.D3, P.C4],        high: P.D4,  s1: P.G3,  s3: [[0.25, P.D4, 4.2]],                     s4: P.G3 },
];

// 12 calm seasonal tracks (3 per season), all slow 2.25s..2.55s unhurried breaths!
const SEASON_TRACKS = {
  winter: [
    { id: 'win_1', name: 'Хрустальный очаг', tempoMs: 2400, cutoff: 1080, bars: BARS_DM },
    { id: 'win_2', name: 'Снежная тишина',   tempoMs: 2550, cutoff: 1240, bars: BARS_AM },
    { id: 'win_3', name: 'Долгая ночь',      tempoMs: 2480, cutoff: 960,  bars: BARS_CM },
  ],
  autumn: [
    { id: 'aut_1', name: 'Тёплые угли',      tempoMs: 2350, cutoff: 1120, bars: BARS_DM },
    { id: 'aut_2', name: 'Дождь за окном',   tempoMs: 2450, cutoff: 1020, bars: BARS_EM },
    { id: 'aut_3', name: 'Осенний привал',   tempoMs: 2380, cutoff: 1060, bars: BARS_CM },
  ],
  spring: [
    { id: 'spr_1', name: 'Утренний туман',   tempoMs: 2300, cutoff: 1220, bars: BARS_AM },
    { id: 'spr_2', name: 'Талая вода',       tempoMs: 2360, cutoff: 1260, bars: BARS_EM },
    { id: 'spr_3', name: 'Тихая тропа',      tempoMs: 2400, cutoff: 1160, bars: BARS_DM },
  ],
  summer: [
    { id: 'sum_1', name: 'Тихий закат',      tempoMs: 2350, cutoff: 1180, bars: BARS_EM },
    { id: 'sum_2', name: 'Звёзды на холме',  tempoMs: 2480, cutoff: 1220, bars: BARS_AM },
    { id: 'sum_3', name: 'Летние сумерки',   tempoMs: 2400, cutoff: 1100, bars: BARS_DM },
  ],
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) {
      return { ambient: true, music: false, ambientVolume: 0.42, musicVolume: 0.48, sfxVolume: 0.55 };
    }
    const p = JSON.parse(raw);
    const clamp = (v, def) => (typeof v === 'number' && !Number.isNaN(v) ? Math.max(0.0, Math.min(1.0, v)) : def);
    return {
      ambient: p.ambient !== false,
      music: Boolean(p.music),
      ambientVolume: clamp(p.ambientVolume, 0.42),
      musicVolume: clamp(p.musicVolume, 0.48),
      sfxVolume: clamp(p.sfxVolume, 0.55),
    };
  } catch {
    return { ambient: true, music: false, ambientVolume: 0.42, musicVolume: 0.48, sfxVolume: 0.55 };
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.ambientBus = null;
    this.musicMasterGain = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.noiseBuffer = null;

    this.enabled = false;
    this.prefs = loadPrefs();
    this.env = { weather: 'clear', season: 'autumn', location: 'room', timeOfDay: 'sunset' };

    this.rainGain = null;
    this.rainFilter = null;
    this.windGain = null;
    this.windFilter = null;
    this.fireGain = null;

    this.natureTimer = null;
    this.musicTimer = null;
    this.musicStep = 0;
    this.trackIndex = 0;
    this.customAudioEl = null;
  }

  getPrefs() {
    const track = this._currentTrack();
    return {
      ...this.prefs,
      enabled: this.enabled,
      trackName: track ? track.name : '',
    };
  }

  _currentTrack() {
    const list = SEASON_TRACKS[this.env.season] || SEASON_TRACKS.autumn;
    return list[this.trackIndex % list.length];
  }

  nextTrack() {
    const list = SEASON_TRACKS[this.env.season] || SEASON_TRACKS.autumn;
    this.trackIndex = (this.trackIndex + 1) % list.length;
    this.musicStep = 0;
    if (this.musicTimer) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
      this._syncLoops();
    }
    return this._currentTrack();
  }

  setEnabled(flag, fromUserGesture = false) {
    this.enabled = Boolean(flag);
    if (this.enabled && fromUserGesture) this._ensureContext();
    this._applyGains();
    this._syncLoops();
  }

  setAmbientEnabled(flag, fromUserGesture = false) {
    this.prefs.ambient = Boolean(flag);
    savePrefs(this.prefs);
    if (this.enabled && fromUserGesture) this._ensureContext();
    this._applyGains();
    this._syncLoops();
  }

  setMusicEnabled(flag, fromUserGesture = false) {
    this.prefs.music = Boolean(flag);
    savePrefs(this.prefs);
    if (this.enabled && fromUserGesture) this._ensureContext();
    if (!this.prefs.music) this.musicStep = 0;
    this._applyGains();
    this._syncLoops();
  }

  setAmbientVolume(v) {
    this.prefs.ambientVolume = Math.max(0, Math.min(1, Number(v)));
    savePrefs(this.prefs);
    this._applyGains();
  }

  setMusicVolume(v) {
    this.prefs.musicVolume = Math.max(0, Math.min(1, Number(v)));
    savePrefs(this.prefs);
    this._applyGains();
  }

  // Optional custom .ogg/.mp3 background audio hook
  setCustomAudioTrack(url) {
    if (this.customAudioEl) {
      this.customAudioEl.pause();
      this.customAudioEl = null;
    }
    if (!url || typeof Audio === 'undefined') return;
    const el = new Audio(url);
    el.loop = true;
    el.volume = this.enabled && this.prefs.music ? this.prefs.musicVolume : 0;
    this.customAudioEl = el;
    if (this.enabled && this.prefs.music) {
      el.play().catch(() => {});
    }
  }

  unlockFromGesture() {
    if (this.enabled) {
      this._ensureContext();
      this._applyGains();
      this._syncLoops();
    }
  }

  updateEnvironment(env) {
    const prevSeason = this.env.season;
    this.env = { ...this.env, ...env };
    if (prevSeason !== this.env.season) {
      this.trackIndex = 0;
      this.musicStep = 0;
      if (this.musicTimer) {
        clearInterval(this.musicTimer);
        this.musicTimer = null;
        this._syncLoops();
      }
    }
    this._applyGains();
  }

  _ensureContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.enabled ? 1.0 : 0.0;
      this.masterGain.connect(this.ctx.destination);

      // Dedicated separate buses: Atmosphere / Music / SFX
      this.ambientBus = this.ctx.createGain();
      this.ambientBus.gain.value = this.prefs.ambientVolume;
      this.ambientBus.connect(this.masterGain);

      this.musicMasterGain = this.ctx.createGain();
      this.musicMasterGain.gain.value = this.prefs.musicVolume;
      this.musicMasterGain.connect(this.masterGain);

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.value = this.prefs.sfxVolume;
      this.sfxBus.connect(this.masterGain);

      // Deep dark hall echo on Music bus
      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.value = 1.0;
      this.musicBus.connect(this.musicMasterGain);

      const d1 = this.ctx.createDelay(1.2);
      d1.delayTime.value = 0.52;
      const d2 = this.ctx.createDelay(1.2);
      d2.delayTime.value = 0.79;
      const flt = this.ctx.createBiquadFilter();
      flt.type = 'lowpass';
      flt.frequency.value = 1080;
      const fb = this.ctx.createGain();
      fb.gain.value = 0.36;
      const wet = this.ctx.createGain();
      wet.gain.value = 0.34;

      this.musicBus.connect(d1);
      d1.connect(flt);
      flt.connect(d2);
      d2.connect(fb);
      fb.connect(d1);
      flt.connect(wet);
      d2.connect(wet);
      wet.connect(this.musicMasterGain);

      // Soft pink/brown noise buffer
      const sr = this.ctx.sampleRate;
      const len = sr * 3;
      const buf = this.ctx.createBuffer(1, len, sr);
      const out = buf.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.025;
        b1 = 0.985 * b1 + white * 0.028;
        b2 = 0.950 * b2 + white * 0.036;
        out[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2) * 1.9));
      }
      this.noiseBuffer = buf;
      this._setupAtmosphereNodes();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _makeLoopNoise() {
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;
    src.start();
    return src;
  }

  _setupAtmosphereNodes() {
    const rainSrc = this._makeLoopNoise();
    this.rainFilter = this.ctx.createBiquadFilter();
    this.rainFilter.type = 'lowpass';
    this.rainFilter.frequency.value = 520;
    this.rainGain = this.ctx.createGain();
    this.rainGain.gain.value = 0.0;
    rainSrc.connect(this.rainFilter);
    this.rainFilter.connect(this.rainGain);
    this.rainGain.connect(this.ambientBus);

    const windSrc = this._makeLoopNoise();
    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 220;
    this.windFilter.Q.value = 1.4;
    const windSmooth = this.ctx.createBiquadFilter();
    windSmooth.type = 'lowpass';
    windSmooth.frequency.value = 340;
    const windLfo = this.ctx.createOscillator();
    windLfo.type = 'sine';
    windLfo.frequency.value = 0.06; // Very slow natural breathing gusts
    const windLfoGain = this.ctx.createGain();
    windLfoGain.gain.value = 48;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(this.windFilter.frequency);
    windLfo.start();
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.0;
    windSrc.connect(this.windFilter);
    this.windFilter.connect(windSmooth);
    windSmooth.connect(this.windGain);
    this.windGain.connect(this.ambientBus);

    const fireSrc = this._makeLoopNoise();
    const fireFilter = this.ctx.createBiquadFilter();
    fireFilter.type = 'lowpass';
    fireFilter.frequency.value = 115;
    this.fireGain = this.ctx.createGain();
    this.fireGain.gain.value = 0.0;
    fireSrc.connect(fireFilter);
    fireFilter.connect(this.fireGain);
    this.fireGain.connect(this.ambientBus);
  }

  _isFireLit() {
    const { location, timeOfDay, season } = this.env;
    if (location === 'hill') {
      return timeOfDay === 'sunset' || timeOfDay === 'night' || season === 'winter' || season === 'autumn';
    }
    if (location === 'room') {
      return true; // Cozy hearth always has warm embers/fire in the cabin
    }
    return false;
  }

  _applyGains() {
    if (this.customAudioEl) {
      this.customAudioEl.volume = this.enabled && this.prefs.music ? this.prefs.musicVolume : 0;
    }
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.enabled ? 1.0 : 0.0, now, 0.16);
    if (this.ambientBus) {
      this.ambientBus.gain.setTargetAtTime(this.prefs.ambientVolume, now, 0.12);
    }
    if (this.musicMasterGain) {
      this.musicMasterGain.gain.setTargetAtTime(this.prefs.musicVolume, now, 0.12);
    }

    const ambOn = this.enabled && this.prefs.ambient;
    const { weather, location } = this.env;
    const indoors = location === 'room';

    // Calm-first Rain: muffled inside Room, gentle outdoors
    const rainTarget = ambOn && weather === 'rain' ? (indoors ? 0.06 : 0.11) : 0.0;
    if (this.rainFilter) {
      this.rainFilter.frequency.setTargetAtTime(indoors ? 420 : 980, now, 0.3);
    }
    if (this.rainGain) {
      this.rainGain.gain.setTargetAtTime(rainTarget, now, 0.4);
    }

    // Calm-first Wind: ZERO intrusive wind roar! Clear weather = calm stillness!
    let windTarget = 0.0;
    if (ambOn) {
      if (weather === 'wind') {
        windTarget = indoors ? 0.008 : (location === 'hill' ? 0.024 : 0.018);
      } else if (weather === 'snow') {
        windTarget = indoors ? 0.005 : 0.012;
      } else if (location === 'hill') {
        windTarget = 0.004; // Whisper-quiet altitude stillness, never loud!
      }
    }
    if (this.windGain) {
      this.windGain.gain.setTargetAtTime(windTarget, now, 0.5);
    }

    // Warm Hearth / Campfire rumble (primary in Room!)
    const fireTarget = ambOn && this._isFireLit() ? (location === 'room' ? 0.09 : 0.075) : 0.0;
    if (this.fireGain) {
      this.fireGain.gain.setTargetAtTime(fireTarget, now, 0.4);
    }
  }

  _syncLoops() {
    if (this.customAudioEl) {
      if (this.enabled && this.prefs.music) this.customAudioEl.play().catch(() => {});
      else this.customAudioEl.pause();
    }

    if (this.enabled && this.prefs.ambient && !this.natureTimer) {
      this.natureTimer = setInterval(() => {
        if (!this.enabled || !this.prefs.ambient || !this.ctx || this.ctx.state !== 'running') return;
        const { location, season, timeOfDay, weather } = this.env;
        // 1) Fireplace / Campfire soft ember crackle
        if (this._isFireLit() && Math.random() < (location === 'room' ? 0.52 : 0.42)) {
          this._playEmberCrackle();
        }
        // 2) Seasonal outdoor life (NEVER birds/insects/leaves in winter, NEVER loud!)
        if (location !== 'room' && season !== 'winter' && weather !== 'rain') {
          if ((season === 'spring' || season === 'summer') && (timeOfDay === 'morning' || timeOfDay === 'day')) {
            if (Math.random() < 0.14) this._playDistantBird();
          } else if ((season === 'summer' || season === 'spring') && (timeOfDay === 'sunset' || timeOfDay === 'night')) {
            if (Math.random() < 0.22) this._playSoftCricket();
          } else if (season === 'autumn' && weather === 'wind') {
            if (Math.random() < 0.18) this._playAutumnRustle();
          }
        }
      }, 950);
    } else if ((!this.enabled || !this.prefs.ambient) && this.natureTimer) {
      clearInterval(this.natureTimer);
      this.natureTimer = null;
    }

    const useProceduralMusic = this.enabled && this.prefs.music && !this.customAudioEl;
    if (useProceduralMusic && !this.musicTimer) {
      const tr = this._currentTrack();
      this._stepMelancholicArc();
      this.musicTimer = setInterval(() => {
        if (!this.enabled || !this.prefs.music || !this.ctx || this.ctx.state !== 'running') return;
        this._stepMelancholicArc();
      }, tr.tempoMs || 2350);
    } else if (!useProceduralMusic && this.musicTimer) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  _playEmberCrackle() {
    if (!this.ctx || !this.noiseBuffer || !this.ambientBus) return;
    const now = this.ctx.currentTime + Math.random() * 0.25;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1800 + Math.random() * 1700;
    flt.Q.value = 3.2;
    const g = this.ctx.createGain();
    const peak = 0.022 + Math.random() * 0.028;
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.032 + Math.random() * 0.025);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.ambientBus);
    src.start(now, Math.random() * 2.0, 0.08);
  }

  _playDistantBird() {
    if (!this.ctx || !this.ambientBus) return;
    const t = this.ctx.currentTime + Math.random() * 0.4;
    const base = 1850 + Math.random() * 650;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.exponentialRampToValueAtTime(base * 1.24, t + 0.07);
    osc.frequency.exponentialRampToValueAtTime(base * 0.94, t + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.012, t + 0.025);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.19);
    osc.connect(g);
    g.connect(this.ambientBus);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  _playSoftCricket() {
    if (!this.ctx || !this.ambientBus) return;
    const t = this.ctx.currentTime + Math.random() * 0.3;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = 3750 + Math.random() * 250;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    for (let i = 0; i < 3; i++) {
      const p = t + i * 0.055;
      g.gain.linearRampToValueAtTime(0.0055, p + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, p + 0.048);
    }
    osc.connect(g);
    g.connect(this.ambientBus);
    osc.start(t);
    osc.stop(t + 0.22);
  }

  _playAutumnRustle() {
    if (!this.ctx || !this.noiseBuffer || !this.ambientBus) return;
    const t = this.ctx.currentTime + Math.random() * 0.3;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = 1400 + Math.random() * 600;
    flt.Q.value = 1.8;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.012, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.ambientBus);
    src.start(t, Math.random() * 1.5, 0.5);
  }

  /* ==================== DEEP RESONANT FELT-PIANO & CELLO VOICES ==================== */
  _playFeltPiano(freq, delaySec, dur, peak = 0.068, cutoff = 1150) {
    if (!this.ctx || !this.musicBus || !freq) return;
    const t = this.ctx.currentTime + delaySec;

    const o1 = this.ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.value = freq;

    const o2 = this.ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq;
    o2.detune.value = 3.5;

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(cutoff, t);
    flt.frequency.exponentialRampToValueAtTime(Math.max(320, cutoff * 0.42), t + dur);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.055);
    g.gain.exponentialRampToValueAtTime(peak * 0.42, t + Math.min(1.0, dur * 0.35));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    o1.connect(flt);
    o2.connect(flt);
    flt.connect(g);
    g.connect(this.musicBus);
    o1.start(t);
    o2.start(t);
    o1.stop(t + dur + 0.12);
    o2.stop(t + dur + 0.12);
  }

  _playCelloSwell(freq, dur, peak = 0.062) {
    if (!this.ctx || !this.musicBus || !freq) return;
    const t = this.ctx.currentTime;

    const oSaw = this.ctx.createOscillator();
    oSaw.type = 'sawtooth';
    oSaw.frequency.value = freq;

    const oSub = this.ctx.createOscillator();
    oSub.type = 'sine';
    oSub.frequency.value = freq;

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 305;
    flt.Q.value = 0.9;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.85);
    g.gain.exponentialRampToValueAtTime(peak * 0.65, t + dur * 0.65);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    oSaw.connect(flt);
    oSub.connect(flt);
    flt.connect(g);
    g.connect(this.musicBus);
    oSaw.start(t);
    oSub.start(t);
    oSaw.stop(t + dur + 0.15);
    oSub.stop(t + dur + 0.15);
  }

  _stepMelancholicArc() {
    const tr = this._currentTrack();
    const idx = this.musicStep % 32;
    this.musicStep += 1;

    // Gently advance to next seasonal track after finishing full 32-step contemplative arc (~75s)
    if (this.musicStep > 0 && this.musicStep % 32 === 0) {
      const list = SEASON_TRACKS[this.env.season] || SEASON_TRACKS.autumn;
      this.trackIndex = (this.trackIndex + 1) % list.length;
    }

    const mov = Math.floor(idx / 8); // 0=Stillness, 1=Cello Depth, 2=Melancholic Theme, 3=Fading Embers
    const step = idx % 8;
    const bar = tr.bars[step];
    const baseCut = tr.cutoff || 1120;

    const chordPeak = mov === 2 ? 0.056 : (mov === 3 ? 0.044 : 0.050);
    const chordDur = mov === 3 && step === 7 ? 4.8 : 3.6;
    const notesToPlay = mov === 0 ? bar.chord.slice(0, 2) : bar.chord;
    notesToPlay.forEach((f, i) => {
      this._playFeltPiano(f, i * 0.16, chordDur, chordPeak, mov === 2 ? baseCut + 120 : baseCut - 100);
    });

    if (mov >= 1) {
      const celloPeak = mov === 2 ? 0.068 : (mov === 1 ? 0.056 : 0.036);
      this._playCelloSwell(bar.cello, 3.8, celloPeak);
    }

    if (mov === 0) {
      this._playFeltPiano(bar.s1, 0.3, 3.1, 0.058, baseCut + 40);
    } else if (mov === 1) {
      this._playFeltPiano(bar.high, 0.65, 3.2, 0.054, baseCut + 80);
    } else if (mov === 2) {
      this._playCelloSwell(bar.chord[1], 3.9, 0.022);
      (bar.s3 || []).forEach(([off, freq, dur]) => {
        this._playFeltPiano(freq, off, dur, 0.072, baseCut + 220);
      });
    } else {
      this._playFeltPiano(bar.s4, 0.4, 3.6, 0.050, baseCut - 80);
    }
  }

  /* ==================== 16-BIT COZY SFX & TIMER CHIMES ==================== */
  _tone(freq, startOffset, duration, type = 'triangle', peak = 0.14, endFreq = null) {
    if (!this.enabled) return;
    const ctx = this._ensureContext();
    if (!ctx) return;
    const t = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t + duration);

    const flt = this.ctx.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 2200;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);

    osc.connect(flt);
    flt.connect(g);
    g.connect(this.sfxBus || this.masterGain);
    osc.start(t);
    osc.stop(t + duration + 0.02);
  }

  playLog() {
    this._tone(440, 0.0, 0.09, 'triangle', 0.13);
    this._tone(587.33, 0.07, 0.15, 'triangle', 0.14);
  }

  playPr() {
    this._tone(523.25, 0.0, 0.1, 'triangle', 0.15);
    this._tone(659.25, 0.08, 0.12, 'triangle', 0.15);
    this._tone(783.99, 0.16, 0.25, 'triangle', 0.17);
  }

  playAchievement() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, i) => this._tone(n, i * 0.085, i === 3 ? 0.42 : 0.13, 'triangle', 0.16));
  }

  playCoin() {
    this._tone(987.77, 0.0, 0.07, 'sine', 0.13);
    this._tone(1318.51, 0.06, 0.18, 'sine', 0.14);
  }

  playTimerTick(isGo = false) {
    this._tone(isGo ? 659.25 : 440, 0.0, isGo ? 0.18 : 0.08, 'sine', 0.11);
  }

  playTimerChime() {
    this._tone(587.33, 0.0, 0.14, 'sine', 0.12);
    this._tone(880.0, 0.09, 0.26, 'sine', 0.11);
  }
}

export const soundEngine = new SoundEngine();
