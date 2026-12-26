/**
 * Daymark HD-2D Living World Renderer & Live Pixel Portrait (Stage 4C HiDPI 1920x1080):
 * - Physical 1920x1080 HiDPI Canvas (2x logical 960x540) on pure Vanilla Canvas 2D (0 engines)
 * - 2x calibrated 5-stage hero sprites (~456px tall) with foot_cx & head-width calibration (0% shrinking!)
 * - 2.5D world depth: real 4-season 16-bit mountain/pine Room window with subtle parallax,
 *   living fireplace/campfire radial glow + embers, soft contact shadows, modular back -> hero -> front layers
 * - 4-season Yard oak crossbar foreground occlusion (chest behind bar, fists gripping over top!)
 * - Permanent per-location modular equipment (zero pop-in props, zero fillRect bars/flames, zero ctx.rotate!)
 * - Clean UX: ZERO dashed hover borders (setLineDash removed), ZERO hover tooltips on hero/equipment/floor
 * - Interactive callbacks for Hero RPG popover, clickable equipment/floor, Wall Relic Stand -> Relics tab,
 *   and continuous live pose holding during on-scene Static Timer (Plank / Dead Hang / Wall Sit)
 */

import {
  WORLD_PALETTES,
  getSkyColors,
  sanitizeWeatherForSeason,
} from './weather.js';

const W = 960;
const H = 540;
const DPR_SCALE = 2; // Physical 1920x1080 HiDPI canvas
const ASSET_VER = 'v19';

// Exact 960x540 logical calibrated regions for cabin_room_hd.png
const ROOM_WIN = { x: 307, y: 146, w: 282, h: 182 };
const ROOM_RELIC = { x: 632, y: 194, w: 152, h: 38 };
const ROOM_BENCH = { x: 584, y: 356, w: 162, h: 98 };
const ROOM_DOOR = { x: 786, y: 118, w: 168, h: 332 };
const ROOM_HEARTH = { x: 18, y: 282, w: 222, h: 168 };
const ROOM_FLOOR = { x: 248, y: 432, w: 416, h: 98 };

// Cozy Shop calibrated logical placements (960x540; rendered at 2x HiDPI!)
const PROP_POS = {
  room_rug:     { x: 256, y: 444, w: 398, h: 92 },
  room_grate:   { x: 54,  y: 378, w: 168, h: 78 },
  room_candles: { x: 116, y: 186, w: 48,  h: 60 },
  room_plant:   { x: 326, y: 276, w: 58,  h: 52 },
  room_blanket: { x: 694, y: 338, w: 76,  h: 50 },
  room_cat:     { x: 196, y: 408, w: 94,  h: 72 },
  yard_owl:     { x: 368, y: 266, w: 46,  h: 62 },
  yard_dog:     { x: 276, y: 396, w: 86,  h: 89 },
  hill_dog:     { x: 280, y: 402, w: 84,  h: 87 },
};

// Permanent equipment anchor points (logical 960x540 — zero overlap with Yard bench, pull-up post, or lantern!)
const YARD_BAR = { cx: 492, footY: 472, scale: 0.80 };
const YARD_DIPS = { cx: 622, footY: 506 };
const HILL_BAR = { cx: 214, footY: 474, scale: 0.88 };
const HILL_DIPS = { cx: 760, footY: 488 };
const ROOM_DOOR_BAR = { cx: 870, y: 124 };
const ROOM_WIN_DIPS = { cx: 534, y: 332 };

// Exact pixel-measured wooden bench seat coordinates & 1:1 head-calibrated scale multipliers (logical 960x540)
const BENCH_DECLINE = {
  room: { cx: 689, seatTopY: 376, mult: 1.01, yMultDown: 1.06, yMultUp: 1.01 },
  yard: { cx: 349, seatTopY: 436, mult: 0.74 },
  hill: { cx: 380, seatTopY: 384, mult: 0.76 },
};

// Stage maps to keep 1:1 muscularity parity with idle across all 5 stages:
// - Batch 3 gripper sheets are +1 stage leaner -> map up via GRIP_STAGE_MAP
// - Room wall dips: dip_front_up matches idle 1:1 ([0,1,2,3,4]), dip_front_down is 1 stage leaner on s2/s3 -> [0,1,3,4,4]
const GRIP_STAGE_MAP = [0, 2, 3, 4, 4];
const DIP_FRONT_UP_MAP = [0, 1, 2, 3, 4];
const DIP_FRONT_DOWN_MAP = [0, 1, 3, 4, 4];

function mapSpriteStage(prefix, rawStage) {
  const st = clampStage(rawStage);
  if (prefix.startsWith('grip_ring_') || prefix.startsWith('grip_spring_')) {
    return GRIP_STAGE_MAP[st];
  }
  if (prefix === 'dip_front_up') return DIP_FRONT_UP_MAP[st];
  if (prefix === 'dip_front_down') return DIP_FRONT_DOWN_MAP[st];
  return st;
}

// Base sprite palette reference color in Sea-of-Stars hero sprites (#264e53)
const SRC_SHIRT = [38, 78, 83];

const STATIC_URLS = {
  room: `/assets/cabin_room_hd.png?${ASSET_VER}`,
  yard_summer: `/assets/yard_hd.png?${ASSET_VER}`,
  yard_autumn: `/assets/yard_autumn_hd.png?${ASSET_VER}`,
  yard_spring: `/assets/yard_spring_hd.png?${ASSET_VER}`,
  yard_winter: `/assets/yard_winter_hd.png?${ASSET_VER}`,
  hill_summer: `/assets/hill_hd.png?${ASSET_VER}`,
  hill_autumn: `/assets/hill_autumn_hd.png?${ASSET_VER}`,
  hill_spring: `/assets/hill_spring_hd.png?${ASSET_VER}`,
  hill_winter: `/assets/hill_winter_hd.png?${ASSET_VER}`,
  relicSword: `/assets/relic_sword_wall_hd.png?${ASSET_VER}`,
  // 4-season Yard front crossbar occlusion layers
  yard_bar_front_summer: `/assets/props/yard_bar_front_summer.png?${ASSET_VER}`,
  yard_bar_front_autumn: `/assets/props/yard_bar_front_autumn.png?${ASSET_VER}`,
  yard_bar_front_spring: `/assets/props/yard_bar_front_spring.png?${ASSET_VER}`,
  yard_bar_front_winter: `/assets/props/yard_bar_front_winter.png?${ASSET_VER}`,
  // 4-season 16-bit Room window vistas
  room_win_summer: `/assets/props/room_win_summer.png?${ASSET_VER}`,
  room_win_autumn: `/assets/props/room_win_autumn.png?${ASSET_VER}`,
  room_win_spring: `/assets/props/room_win_spring.png?${ASSET_VER}`,
  room_win_winter: `/assets/props/room_win_winter.png?${ASSET_VER}`,
  // 2x HiDPI Cozy Shop & permanent equipment props
  prop_candles: `/assets/props/prop_candles.png?${ASSET_VER}`,
  prop_plant: `/assets/props/prop_plant.png?${ASSET_VER}`,
  prop_blanket: `/assets/props/prop_blanket.png?${ASSET_VER}`,
  prop_cat: `/assets/props/prop_cat.png?${ASSET_VER}`,
  prop_owl: `/assets/props/prop_owl.png?${ASSET_VER}`,
  prop_dog: `/assets/props/prop_dog.png?${ASSET_VER}`,
  prop_hearth_grate: `/assets/props/prop_hearth_grate.png?${ASSET_VER}`,
  prop_woven_rug: `/assets/props/prop_woven_rug.png?${ASSET_VER}`,
  prop_dip_bars: `/assets/props/prop_dip_bars.png?${ASSET_VER}`,
  prop_dip_bars_back: `/assets/props/prop_dip_bars_back.png?${ASSET_VER}`,
  prop_dip_bars_front: `/assets/props/prop_dip_bars_front.png?${ASSET_VER}`,
};

// Batch 1 modular props & 4-frame campfire flames + firepit front stones
const OPTIONAL_PROP_URLS = {
  hill_campfire_flames: `/assets/props/hill_campfire_flames.png?${ASSET_VER}`,
  hill_firepit_front_summer: `/assets/props/hill_firepit_front_summer.png?${ASSET_VER}`,
  hill_firepit_front_autumn: `/assets/props/hill_firepit_front_autumn.png?${ASSET_VER}`,
  hill_firepit_front_spring: `/assets/props/hill_firepit_front_spring.png?${ASSET_VER}`,
  hill_firepit_front_winter: `/assets/props/hill_firepit_front_winter.png?${ASSET_VER}`,
  room_pullup_bar_back: `/assets/props/room_pullup_bar_back.png?${ASSET_VER}`,
  room_pullup_bar_front: `/assets/props/room_pullup_bar_front.png?${ASSET_VER}`,
  room_wall_dips_back: `/assets/props/room_wall_dips_back.png?${ASSET_VER}`,
  room_wall_dips_front: `/assets/props/room_wall_dips_front.png?${ASSET_VER}`,
  prop_dip_bars_winter: `/assets/props/prop_dip_bars_winter.png?${ASSET_VER}`,
  prop_dip_bars_winter_back: `/assets/props/prop_dip_bars_winter_back.png?${ASSET_VER}`,
  prop_dip_bars_winter_front: `/assets/props/prop_dip_bars_winter_front.png?${ASSET_VER}`,
  hill_pullup_summer: `/assets/props/hill_pullup_summer.png?${ASSET_VER}`,
  hill_pullup_winter: `/assets/props/hill_pullup_winter.png?${ASSET_VER}`,
  hill_pullup_front_summer: `/assets/props/hill_pullup_front_summer.png?${ASSET_VER}`,
  hill_pullup_front_winter: `/assets/props/hill_pullup_front_winter.png?${ASSET_VER}`,
};

const HERO_ANIM_PREFIXES = [
  'idle', 'squat', 'pushup_up', 'pushup_down', 'plank',
  'pullup_down', 'pullup_up', 'crunch_down', 'crunch_up',
  'dip_front_up', 'dip_front_down', 'tea_down', 'tea_up', 'celebrate',
];

const OPTIONAL_HERO_PREFIXES = [
  'decline_pushup_up', 'decline_pushup_down',
  'pullup_back_down', 'pullup_back_up',
  'dip_34_up', 'dip_34_down',
  'dip_34_up_hand', 'dip_34_down_hand',
  'grip_ring_open', 'grip_ring_squeeze',
  'grip_spring_open', 'grip_spring_squeeze',
];

let heroMetaData = null;
let heroMetaPromise = null;
function loadHeroMeta() {
  if (heroMetaPromise) return heroMetaPromise;
  heroMetaPromise = fetch(`/assets/hero/hero_meta.json?${ASSET_VER}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      heroMetaData = data;
      return data;
    })
    .catch(() => null);
  return heroMetaPromise;
}

function getSpriteMeta(prefix, stage) {
  const key = `${prefix}_s${clampStage(stage)}`;
  return (heroMetaData && heroMetaData.sprites && heroMetaData.sprites[key]) || null;
}

function clampStage(stage) {
  const n = Number(stage);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(4, Math.round(n)));
}

function heroSpriteUrl(prefix, stage) {
  return `/assets/hero/${prefix}_s${clampStage(stage)}.png?${ASSET_VER}`;
}

const imagePromiseCache = new Map();
const imageReadyCache = new Map();
const imageMissingCache = new Set();

function loadUrl(url) {
  if (!url || imageMissingCache.has(url)) return Promise.resolve(null);
  if (imagePromiseCache.has(url)) return imagePromiseCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      imageReadyCache.set(url, img);
      resolve(img);
    };
    img.onerror = () => {
      imageMissingCache.add(url);
      resolve(null);
    };
    img.src = url;
  });
  imagePromiseCache.set(url, p);
  return p;
}

function getReadyImage(url) {
  if (!url || imageMissingCache.has(url)) return null;
  const ready = imageReadyCache.get(url);
  if (ready) return ready;
  loadUrl(url);
  return null;
}

function hexToRgb(hex) {
  if (!hex || typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function colorDist(r1, g1, b1, r2, g2, b2) {
  return Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
}

/**
 * Recolors strictly the slate-teal shirt/tunic pixels (#264e53 range) while keeping
 * skin, hair, pants, sneakers, tea mug, and dip bars 100% untouched.
 */
const recolorCache = new Map();
function getRecoloredSprite(img, spriteKey, appearance) {
  if (!img) return null;
  const shirtHex = (appearance && appearance.shirt_color) || '#264e53';
  const cacheKey = `${spriteKey}:${shirtHex}`;
  if (recolorCache.has(cacheKey)) return recolorCache.get(cacheKey);

  const targetShirt = hexToRgb(shirtHex);
  if (!targetShirt || colorDist(...targetShirt, ...SRC_SHIRT) < 18) {
    recolorCache.set(cacheKey, img);
    return img;
  }

  const off = document.createElement('canvas');
  off.width = img.naturalWidth || img.width;
  off.height = img.naturalHeight || img.height;
  const octx = off.getContext('2d');
  octx.imageSmoothingEnabled = false;
  octx.drawImage(img, 0, 0);

  try {
    const idata = octx.getImageData(0, 0, off.width, off.height);
    const d = idata.data;
    const srcLum = (SRC_SHIRT[0] * 0.299 + SRC_SHIRT[1] * 0.587 + SRC_SHIRT[2] * 0.114) || 64;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 20) continue;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      const isTealTunic = g > r + 11 && b > r + 11 && r < 110 && g < 150 && b < 160 && Math.abs(g - b) < 35;
      if (isTealTunic) {
        const lum = r * 0.299 + g * 0.587 + b * 0.114;
        const factor = Math.max(0.45, Math.min(1.55, lum / srcLum));
        d[i] = Math.min(255, Math.round(targetShirt[0] * factor));
        d[i + 1] = Math.min(255, Math.round(targetShirt[1] * factor));
        d[i + 2] = Math.min(255, Math.round(targetShirt[2] * factor));
      }
    }
    octx.putImageData(idata, 0, 0);
  } catch {
    return img;
  }

  if (recolorCache.size > 64) recolorCache.clear();
  recolorCache.set(cacheKey, off);
  return off;
}

/**
 * Renders the default Live Pixel-Art Hero Portrait onto a small square canvas
 * for the Character Card whenever no custom avatar image is uploaded.
 */
export async function renderHeroPixelPortrait(canvas, appearance, stage = 0) {
  if (!canvas) return;
  const st = clampStage(stage);
  const url = heroSpriteUrl('idle', st);
  const rawImg = await loadUrl(url);
  const ctx = canvas.getContext('2d');
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, cw, ch);

  const bg = ctx.createLinearGradient(0, 0, 0, ch);
  bg.addColorStop(0, '#1e273c');
  bg.addColorStop(1, '#111521');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, cw, ch);

  if (!rawImg) return;
  const sprite = getRecoloredSprite(rawImg, `idle_s${st}`, appearance);
  const sw = sprite.width || sprite.naturalWidth;
  const sh = sprite.height || sprite.naturalHeight;
  const cropH = Math.round(sh * 0.44);
  const scale = Math.min((cw * 0.94) / sw, (ch * 0.96) / cropH);
  const dw = Math.round(sw * scale);
  const dh = Math.round(cropH * scale);
  const dx = Math.round((cw - dw) / 2);
  const dy = Math.round(ch - dh + 2);
  ctx.drawImage(sprite, 0, 0, sw, cropH, dx, dy, dw, dh);
}

export class DaymarkScene {
  constructor(canvas, tooltipEl, callbacks = {}) {
    this.canvas = canvas;
    // Upgrade physical backing store to 1920x1080 HiDPI
    if (this.canvas.width !== W * DPR_SCALE || this.canvas.height !== H * DPR_SCALE) {
      this.canvas.width = W * DPR_SCALE;
      this.canvas.height = H * DPR_SCALE;
    }
    this.ctx = canvas.getContext('2d');
    this.tooltipEl = tooltipEl;
    this.callbacks = callbacks;

    this.rafId = null;
    this.destroyed = false;
    this.hotspots = [];
    this.hoveredSpot = null;

    this.state = {
      location: 'room',     // room | yard | hill
      level: 1,
      stage: 0,             // 0..4
      tonus: 80,
      timeOfDay: 'sunset',  // morning | day | sunset | night
      season: 'autumn',     // spring | summer | autumn | winter
      weather: 'clear',     // clear | wind | rain | snow
      palette: 'cozy',      // cozy | dark_fantasy | nostalgia
      appearance: {},
      locationEquipment: {
        room: { bench: true, pullup_bar: false, dip_bars: false },
        yard: { bench: true, pullup_bar: true, dip_bars: true },
        hill: { bench: true, pullup_bar: false, dip_bars: false },
      },
      sickMode: false,
      todaySets: 0,
      ownedShopIds: new Set(),
      wallRelicId: null,
      relicsById: {},
      hasMythicAltar: false,
      animMode: 'idle',     // idle | pushup | decline_pushup | squat | plank | crunch | pullup | hang | dip | grip_ring | grip_spring | celebrate
      animUntil: 0,
      nextAnimMode: null,
      nextAnimDuration: 0,
      activeTimerAnim: null, // 'plank' | 'hang' | 'squat' while live static timer is running
    };

    // Procedural atmospheric particles
    this.particles = Array.from({ length: 75 }, () => ({
      x: Math.random() * W,
      y: Math.random() * H,
      vx: 0.8 + Math.random() * 1.4,
      vy: 1.2 + Math.random() * 2.5,
      size: 2 + Math.floor(Math.random() * 2),
      phase: Math.random() * Math.PI * 2,
    }));
    this.embers = Array.from({ length: 18 }, () => ({
      x: 0,
      y: 0,
      vy: 0.4 + Math.random() * 0.9,
      life: Math.random(),
    }));
    this.stars = Array.from({ length: 42 }, (_, i) => ({
      x: ((i * 97 + 31) % W),
      y: ((i * 53 + 17) % 240),
      phase: i * 0.7,
    }));

    this._onPointerMove = this._handlePointerMove.bind(this);
    this._onPointerLeave = this._handlePointerLeave.bind(this);
    this._onClick = this._handleClick.bind(this);
    this.canvas.addEventListener('pointermove', this._onPointerMove);
    this.canvas.addEventListener('pointerleave', this._onPointerLeave);
    this.canvas.addEventListener('click', this._onClick);

    this._preloadCoreAssets();
    this._loop(0);
  }

  _preloadCoreAssets() {
    loadHeroMeta();
    Object.values(STATIC_URLS).forEach((u) => loadUrl(u));
    // Also probe optional Batch 1 props lazily
    Object.values(OPTIONAL_PROP_URLS).forEach((u) => loadUrl(u));
    this._prefetchHeroStage(this.state.stage);
  }

  _prefetchHeroStage(stage) {
    const st = clampStage(stage);
    HERO_ANIM_PREFIXES.forEach((p) => loadUrl(heroSpriteUrl(p, mapSpriteStage(p, st))));
    OPTIONAL_HERO_PREFIXES.forEach((p) => loadUrl(heroSpriteUrl(p, mapSpriteStage(p, st))));
  }

  updateState(patch) {
    const prevStage = this.state.stage;
    const next = { ...this.state, ...patch };
    next.stage = clampStage(next.stage);
    next.weather = sanitizeWeatherForSeason(next.weather, next.season);
    this.state = next;
    if (next.stage !== prevStage) {
      this._prefetchHeroStage(next.stage);
    }
  }

  setTimerHoldAnim(animType) {
    this.state.activeTimerAnim = animType || null;
  }

  triggerWorkoutAnimation(animType = 'pushup', durationMs = 4200, followUpAnim = null, followUpMs = 2800) {
    const valid = new Set([
      'pushup', 'decline_pushup', 'squat', 'plank', 'crunch',
      'pullup', 'hang', 'dip', 'grip_ring', 'grip_spring', 'celebrate',
    ]);
    const mode = valid.has(animType) ? animType : 'pushup';
    const follow = followUpAnim && valid.has(followUpAnim) ? followUpAnim : null;
    // If requested equipment animation isn't installed on active location, skip straight to follow-up (e.g. celebrate)
    const eq = this._getLocEquip(this.state.location);
    const unavailable =
      ((mode === 'pullup' || mode === 'hang') && !eq.pullup_bar) ||
      (mode === 'dip' && !eq.dip_bars);
    if (unavailable) {
      if (follow) {
        this.state.animMode = follow;
        this.state.animUntil = performance.now() + followUpMs;
      } else {
        this.state.animMode = 'idle';
        this.state.animUntil = 0;
      }
      this.state.nextAnimMode = null;
      this.state.nextAnimDuration = 0;
    } else {
      this.state.animMode = mode;
      this.state.animUntil = performance.now() + durationMs;
      this.state.nextAnimMode = follow;
      this.state.nextAnimDuration = follow ? followUpMs : 0;
    }
    this._prefetchHeroStage(this.state.stage);
  }

  destroy() {
    this.destroyed = true;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerleave', this._onPointerLeave);
    this.canvas.removeEventListener('click', this._onClick);
  }

  _canvasCoords(evt) {
    const rect = this.canvas.getBoundingClientRect();
    const x = ((evt.clientX - rect.left) / Math.max(rect.width, 1)) * W;
    const y = ((evt.clientY - rect.top) / Math.max(rect.height, 1)) * H;
    return { x, y, relX: evt.clientX - rect.left, relY: evt.clientY - rect.top, rect };
  }

  _findSpot(x, y) {
    for (let i = this.hotspots.length - 1; i >= 0; i--) {
      const s = this.hotspots[i];
      if (x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h) {
        return s;
      }
    }
    return null;
  }

  _handlePointerMove(evt) {
    const { x, y } = this._canvasCoords(evt);
    const spot = this._findSpot(x, y);
    this.hoveredSpot = spot;
    this.canvas.style.cursor = spot ? 'pointer' : 'default';
    // STRICT CLEAN UX: suppress hover tooltips on hero, equipment, and floor!
    if (spot && !spot.silentHover && this.tooltipEl) {
      this._showTooltip(spot, evt);
    } else if (this.tooltipEl) {
      this.tooltipEl.classList.add('hidden');
    }
  }

  _handlePointerLeave() {
    this.hoveredSpot = null;
    this.canvas.style.cursor = 'default';
    if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
  }

  _handleClick(evt) {
    const coords = this._canvasCoords(evt);
    const spot = this._findSpot(coords.x, coords.y);
    if (!spot) {
      if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
      if (this.callbacks.onClickEmpty) this.callbacks.onClickEmpty();
      return;
    }
    if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
    if (spot.onClick) {
      spot.onClick({ relX: coords.relX, relY: coords.relY, rect: coords.rect, spot });
    } else if (!spot.silentHover && this.tooltipEl) {
      this._showTooltip(spot, evt);
    }
  }

  _showTooltip(spot, evt) {
    const el = this.tooltipEl;
    if (!el) return;
    el.textContent = '';
    if (spot.badge) {
      const b = document.createElement('div');
      b.className = 'scene-tip-badge';
      if (spot.badgeColor) b.style.color = spot.badgeColor;
      b.textContent = spot.badge;
      el.appendChild(b);
    }
    const t = document.createElement('div');
    t.className = 'scene-tip-title';
    t.textContent = spot.title;
    el.appendChild(t);
    if (spot.desc) {
      const d = document.createElement('div');
      d.className = 'scene-tip-desc';
      d.textContent = spot.desc;
      el.appendChild(d);
    }
    el.classList.remove('hidden');

    const rect = this.canvas.getBoundingClientRect();
    const relX = evt.clientX - rect.left;
    const relY = evt.clientY - rect.top;
    const left = Math.max(10, Math.min(rect.width - 230, relX + 12));
    const top = Math.max(10, Math.min(rect.height - 96, relY - 12));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  _getLocEquip(loc) {
    const all = this.state.locationEquipment || {};
    const defaults = {
      room: { bench: true, pullup_bar: false, dip_bars: false },
      yard: { bench: true, pullup_bar: true, dip_bars: true },
      hill: { bench: true, pullup_bar: false, dip_bars: false },
    };
    return { ...(defaults[loc] || defaults.room), ...(all[loc] || {}) };
  }

  _activeAnimMode() {
    if (this.state.activeTimerAnim) return this.state.activeTimerAnim;
    return this.state.animMode;
  }

  _loop(ts) {
    if (this.destroyed) return;
    if (this.state.animMode !== 'idle' && ts > this.state.animUntil) {
      if (this.state.nextAnimMode) {
        this.state.animMode = this.state.nextAnimMode;
        this.state.animUntil = ts + (this.state.nextAnimDuration || 2800);
        this.state.nextAnimMode = null;
        this.state.nextAnimDuration = 0;
      } else {
        this.state.animMode = 'idle';
      }
    }
    this._render(ts * 0.001);
    this.rafId = requestAnimationFrame((t) => this._loop(t));
  }

  _render(t) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(DPR_SCALE, 0, 0, DPR_SCALE, 0, 0);
    ctx.imageSmoothingEnabled = false;
    this.hotspots = [];

    const { location, timeOfDay, season, weather } = this.state;

    // 1) Dynamic Sky & 4-season 16-bit Window Landscape with subtle 2.5D parallax
    this._drawSkyAndLandscape(ctx, t, location, timeOfDay, season, weather);

    // 2) Seasonal HD Location Foreground, Permanent Modular Equipment (back), & Cozy Shop Props
    if (location === 'room') {
      this._drawRoomForeground(ctx, t);
    } else if (location === 'yard') {
      this._drawYardForeground(ctx, t);
    } else {
      this._drawHillForeground(ctx, t);
    }

    // 3) Hero Character (2x HiDPI calibrated, all 5 stages, layered back -> hero -> front!)
    this._drawHero(ctx, t);

    // 4) Outdoor Seasonal Weather Particles
    if (location !== 'room') {
      this._drawWeatherParticles(ctx, t, 0, 0, W, H, weather, season, timeOfDay);
    }

    // 5) World Palette Atmospheric Grading (NO dashed hover outlines!)
    this._drawPaletteGrading(ctx, timeOfDay);

    ctx.restore();
  }

  _drawSkyAndLandscape(ctx, t, location, timeOfDay, season, weather) {
    const [topC, midC, botC] = getSkyColors(timeOfDay, season);
    const sky = ctx.createLinearGradient(0, 0, 0, location === 'room' ? ROOM_WIN.y + ROOM_WIN.h : H * 0.72);
    sky.addColorStop(0, topC);
    sky.addColorStop(0.55, midC);
    sky.addColorStop(1, botC);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Stars & optional Mythic Aurora at night/sunset
    if (timeOfDay === 'night' || timeOfDay === 'sunset') {
      const alphaBase = timeOfDay === 'night' ? 0.85 : 0.25;
      this.stars.forEach((st) => {
        const a = alphaBase * (0.45 + 0.55 * Math.sin(t * 1.8 + st.phase));
        ctx.fillStyle = `rgba(255, 246, 224, ${a.toFixed(2)})`;
        ctx.fillRect(st.x, st.y, 1.5, 1.5);
      });
      if (this.state.hasMythicAltar && timeOfDay === 'night') {
        const aur = ctx.createLinearGradient(120, 40, 820, 210);
        aur.addColorStop(0, 'rgba(82, 224, 168, 0.0)');
        aur.addColorStop(0.4, `rgba(82, 224, 168, ${(0.18 + 0.08 * Math.sin(t)).toFixed(2)})`);
        aur.addColorStop(0.7, `rgba(184, 124, 255, ${(0.16 + 0.07 * Math.cos(t * 0.8)).toFixed(2)})`);
        aur.addColorStop(1, 'rgba(184, 124, 255, 0.0)');
        ctx.fillStyle = aur;
        ctx.fillRect(0, 20, W, 210);
      }
    }

    // Sun / Moon disc
    if (timeOfDay === 'night') {
      ctx.fillStyle = '#f2e8c9';
      ctx.beginPath();
      ctx.arc(location === 'room' ? 412 : 748, location === 'room' ? 190 : 98, location === 'room' ? 14 : 20, 0, Math.PI * 2);
      ctx.fill();
    } else if (timeOfDay === 'sunset' || timeOfDay === 'morning') {
      ctx.fillStyle = timeOfDay === 'sunset' ? '#f4a261' : '#ffe3a8';
      ctx.beginPath();
      ctx.arc(location === 'room' ? 478 : 668, location === 'room' ? 228 : 148, location === 'room' ? 19 : 26, 0, Math.PI * 2);
      ctx.fill();
    }

    // Real 4-season 16-bit Mountain & Pine vista behind the Room window with subtle 2.5D parallax!
    if (location === 'room') {
      ctx.save();
      ctx.beginPath();
      ctx.rect(ROOM_WIN.x, ROOM_WIN.y, ROOM_WIN.w, ROOM_WIN.h);
      ctx.clip();

      const winKey = `room_win_${season || 'summer'}`;
      const winImg = getReadyImage(STATIC_URLS[winKey] || STATIC_URLS.room_win_summer);
      if (winImg) {
        const parallaxX = Math.sin(t * 0.14) * 5;
        const dstW = 360;
        const dstH = Math.round((winImg.height / winImg.width) * dstW) + 22;
        const dstX = Math.round(ROOM_WIN.x + (ROOM_WIN.w - dstW) / 2 + parallaxX);
        const dstY = ROOM_WIN.y + ROOM_WIN.h - dstH + 4;
        ctx.drawImage(winImg, dstX, dstY, dstW, dstH);

        // Soft atmospheric time-of-day glaze on the distant mountains
        if (timeOfDay === 'night') {
          ctx.fillStyle = 'rgba(12, 20, 44, 0.56)';
          ctx.fillRect(ROOM_WIN.x, ROOM_WIN.y, ROOM_WIN.w, ROOM_WIN.h);
        } else if (timeOfDay === 'sunset') {
          ctx.fillStyle = 'rgba(186, 86, 48, 0.16)';
          ctx.fillRect(ROOM_WIN.x, ROOM_WIN.y, ROOM_WIN.w, ROOM_WIN.h);
        } else if (timeOfDay === 'morning') {
          ctx.fillStyle = 'rgba(255, 224, 178, 0.10)';
          ctx.fillRect(ROOM_WIN.x, ROOM_WIN.y, ROOM_WIN.w, ROOM_WIN.h);
        }
      }

      this._drawWeatherParticles(ctx, t, ROOM_WIN.x, ROOM_WIN.y, ROOM_WIN.w, ROOM_WIN.h, weather, season, timeOfDay);
      ctx.restore();
    }
  }

  _drawWeatherParticles(ctx, t, bx, by, bw, bh, weather, season, timeOfDay) {
    const windSpeed = weather === 'wind' ? 2.6 : 1.0;

    if (weather === 'rain') {
      ctx.strokeStyle = 'rgba(176, 214, 245, 0.52)';
      ctx.lineWidth = 1.2;
      this.particles.forEach((p) => {
        const px = bx + ((p.x + t * 105 * windSpeed) % bw);
        const py = by + ((p.y + t * 330) % bh);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - 3.5, py + 11);
        ctx.stroke();
      });
    } else if (weather === 'snow') {
      ctx.fillStyle = 'rgba(242, 248, 255, 0.84)';
      this.particles.forEach((p) => {
        const px = bx + ((p.x + Math.sin(t * 1.4 + p.phase) * 16 + t * 22) % bw);
        const py = by + ((p.y + t * 48) % bh);
        ctx.fillRect(Math.round(px), Math.round(py), p.size, p.size);
      });
    } else if (weather === 'wind') {
      const leafColor = season === 'autumn'
        ? 'rgba(217, 118, 56, 0.82)'
        : (season === 'spring' ? 'rgba(242, 184, 198, 0.74)' : 'rgba(220, 232, 242, 0.28)');
      ctx.fillStyle = leafColor;
      this.particles.slice(0, 22).forEach((p) => {
        const px = bx + ((p.x + t * 115) % bw);
        const py = by + ((p.y + Math.sin(t * 2.2 + p.phase) * 18 + t * 14) % bh);
        ctx.fillRect(Math.round(px), Math.round(py), 3.5, 2);
      });
    }

    // Fireflies on summer/spring evenings & nights
    const hasFireflies = this.state.ownedShopIds.has('yard_fireflies');
    if ((season === 'summer' || season === 'spring') && (timeOfDay === 'sunset' || timeOfDay === 'night')) {
      const count = hasFireflies ? 24 : 8;
      this.particles.slice(0, count).forEach((p) => {
        const glow = 0.35 + 0.65 * Math.sin(t * 2.8 + p.phase);
        const px = bx + ((p.x + Math.sin(t * 0.7 + p.phase) * 28) % bw);
        const py = by + bh * 0.45 + ((p.y + Math.cos(t * 0.9 + p.phase) * 18) % (bh * 0.5));
        ctx.fillStyle = `rgba(247, 224, 126, ${glow.toFixed(2)})`;
        ctx.fillRect(Math.round(px), Math.round(py), 2.5, 2.5);
      });
    } else if (hasFireflies && (season === 'summer' || season === 'spring') && (timeOfDay === 'morning' || timeOfDay === 'day')) {
      this.particles.slice(0, 7).forEach((p, idx) => {
        const px = bx + ((p.x + t * 22 + Math.sin(t * 1.8 + p.phase) * 24) % bw);
        const py = by + bh * 0.58 + Math.sin(t * 3.6 + idx * 1.7) * 28;
        const wing = Math.sin(t * 16 + idx) > 0 ? 4 : 2;
        ctx.fillStyle = idx % 2 === 0 ? 'rgba(255, 220, 120, 0.9)' : 'rgba(246, 178, 198, 0.9)';
        ctx.fillRect(Math.round(px), Math.round(py), wing, 2.5);
      });
    }
  }

  _drawRoomForeground(ctx, t) {
    const roomImg = getReadyImage(STATIC_URLS.room);
    if (roomImg) {
      ctx.drawImage(roomImg, 0, 0, W, H);
    }

    const owned = this.state.ownedShopIds;
    const eq = this._getLocEquip('room');

    // 1) Woven Floor Rug (Cozy Shop L3: woven_rug)
    if (owned.has('woven_rug')) {
      const rugImg = getReadyImage(STATIC_URLS.prop_woven_rug);
      if (rugImg) {
        const p = PROP_POS.room_rug;
        ctx.drawImage(rugImg, p.x, p.y, p.w, p.h);
      }
    }

    // 2) Live warm hearth glow + subtle embers inside the left stone fireplace
    const firePulse = 0.24 + 0.07 * Math.sin(t * 7.2) + 0.04 * Math.sin(t * 13.1);
    const hearthGlow = ctx.createRadialGradient(136, 392, 10, 136, 392, 148);
    hearthGlow.addColorStop(0, `rgba(255, 206, 118, ${(firePulse + 0.14).toFixed(2)})`);
    hearthGlow.addColorStop(0.5, `rgba(242, 122, 46, ${(firePulse * 0.65).toFixed(2)})`);
    hearthGlow.addColorStop(1, 'rgba(242, 122, 46, 0)');
    ctx.fillStyle = hearthGlow;
    ctx.fillRect(0, 244, 300, 276);

    this.embers.slice(0, 6).forEach((em, idx) => {
      const phase = (em.life + t * 0.55 + idx * 0.19) % 1;
      const ex = 136 + Math.sin(t * 3.8 + idx * 2.1) * (10 + phase * 14);
      const ey = 408 - phase * 62;
      const alpha = Math.max(0, (1 - phase) * 0.85);
      ctx.fillStyle = `rgba(255, 214, 118, ${alpha.toFixed(2)})`;
      ctx.fillRect(Math.round(ex), Math.round(ey), 2, 2);
    });

    // Warm lantern glow on the mantel
    const lr = 34 + Math.sin(t * 5.8) * 3;
    const lg = ctx.createRadialGradient(218, 228, 3, 218, 228, lr);
    lg.addColorStop(0, 'rgba(255, 224, 142, 0.34)');
    lg.addColorStop(1, 'rgba(255, 168, 72, 0)');
    ctx.fillStyle = lg;
    ctx.fillRect(218 - lr, 228 - lr, lr * 2, lr * 2);

    // 3) Forged-iron Fireplace Grate & Tools (Cozy Shop L25: hearth_upgrade)
    if (owned.has('hearth_upgrade')) {
      const grateImg = getReadyImage(STATIC_URLS.prop_hearth_grate);
      if (grateImg) {
        const p = PROP_POS.room_grate;
        ctx.drawImage(grateImg, p.x, p.y, p.w, p.h);
      }
    }

    // 4) Brass Candles on Mantel (Cozy Shop L3: hearth_candles)
    if (owned.has('hearth_candles')) {
      const cImg = getReadyImage(STATIC_URLS.prop_candles);
      const p = PROP_POS.room_candles;
      if (cImg) ctx.drawImage(cImg, p.x, p.y, p.w, p.h);
      const cr = 26 + Math.sin(t * 7.5) * 3;
      const cg = ctx.createRadialGradient(p.x + p.w * 0.45, p.y + 12, 2, p.x + p.w * 0.45, p.y + 12, cr);
      cg.addColorStop(0, 'rgba(255, 226, 140, 0.48)');
      cg.addColorStop(1, 'rgba(255, 168, 64, 0)');
      ctx.fillStyle = cg;
      ctx.fillRect(p.x - 16, p.y - 16, p.w + 32, p.h + 20);
    }

    // 5) Potted Plant on Windowsill (Cozy Shop L3: window_plant)
    if (owned.has('window_plant')) {
      const plImg = getReadyImage(STATIC_URLS.prop_plant);
      const p = PROP_POS.room_plant;
      if (plImg) ctx.drawImage(plImg, p.x, p.y, p.w, p.h);
    }

    // 6) Folded Plaid Blanket on Bench (Cozy Shop L7: bench_blanket)
    if (owned.has('bench_blanket')) {
      const blImg = getReadyImage(STATIC_URLS.prop_blanket);
      const p = PROP_POS.room_blanket;
      if (blImg) ctx.drawImage(blImg, p.x, p.y, p.w, p.h);
    }

    // 7) Sleeping Ginger Cat in Basket near Hearth (Cozy Shop L7: pet_cat)
    if (owned.has('pet_cat')) {
      const catImg = getReadyImage(STATIC_URLS.prop_cat);
      const p = PROP_POS.room_cat;
      ctx.fillStyle = 'rgba(10, 6, 4, 0.34)';
      ctx.beginPath();
      ctx.ellipse(p.x + p.w / 2, p.y + p.h - 3, 42, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      if (catImg) ctx.drawImage(catImg, p.x, p.y, p.w, p.h);
    }

    // 8) Optional Permanent Room Modular Equipment (only rendered from real HD PNG sprites, zero fillRect!)
    let roomPullupSpot = null;
    if (eq.pullup_bar) {
      const barBack = getReadyImage(OPTIONAL_PROP_URLS.room_pullup_bar_back);
      if (barBack) {
        const bw = Math.round((barBack.naturalWidth || barBack.width) / 2);
        const bh = Math.round((barBack.naturalHeight || barBack.height) / 2);
        const bx = Math.round(ROOM_DOOR_BAR.cx - bw / 2);
        const by = Math.round(ROOM_DOOR_BAR.y - bh * 0.48);
        ctx.save();
        ctx.shadowColor = 'rgba(18, 9, 4, 0.55)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 2;
        ctx.drawImage(barBack, bx, by, bw, bh);
        ctx.restore();
        roomPullupSpot = {
          x: bx - 4, y: by - 4, w: bw + 8, h: bh + 16,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('pullup_bar', info),
        };
      }
    }
    if (eq.dip_bars) {
      const dipsBack = getReadyImage(OPTIONAL_PROP_URLS.room_wall_dips_back);
      if (dipsBack) {
        const dw = Math.round((dipsBack.naturalWidth || dipsBack.width) / 2);
        const dh = Math.round((dipsBack.naturalHeight || dipsBack.height) / 2);
        const dx = Math.round(ROOM_WIN_DIPS.cx - dw / 2);
        const dy = Math.round(ROOM_WIN_DIPS.y);
        ctx.save();
        ctx.shadowColor = 'rgba(18, 9, 4, 0.52)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 3;
        ctx.drawImage(dipsBack, dx, dy, dw, dh);
        ctx.restore();
        this.hotspots.push({
          x: dx, y: dy, w: dw, h: dh,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('dip_bars', info),
        });
      }
    }

    // 9) Clickable Floor / Training Rug (silentHover -> click opens floor exercises menu!)
    this.hotspots.push({
      x: ROOM_FLOOR.x,
      y: ROOM_FLOOR.y,
      w: ROOM_FLOOR.w,
      h: ROOM_FLOOR.h,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('floor', info),
    });

    // 10) Clickable Native Wooden Bench (silentHover -> click opens bench exercises!)
    this.hotspots.push({
      x: ROOM_BENCH.x,
      y: ROOM_BENCH.y,
      w: ROOM_BENCH.w,
      h: ROOM_BENCH.h,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('bench', info),
    });

    // 11) Wall Trophy Stand on the two forged iron hooks -> Click opens Relics tab explaining how to unlock!
    const wallId = this.state.wallRelicId;
    const mountedRelic = wallId ? this.state.relicsById[wallId] : null;
    const swordImg = getReadyImage(STATIC_URLS.relicSword);
    if (mountedRelic && mountedRelic.unlocked && swordImg) {
      ctx.drawImage(swordImg, ROOM_RELIC.x, ROOM_RELIC.y, ROOM_RELIC.w, ROOM_RELIC.h);
      if (mountedRelic.rarity === 'epic' || mountedRelic.rarity === 'legendary' || mountedRelic.rarity === 'mythic') {
        const pulse = 0.22 + 0.12 * Math.sin(t * 2.6);
        const glow = ctx.createRadialGradient(
          ROOM_RELIC.x + ROOM_RELIC.w / 2,
          ROOM_RELIC.y + ROOM_RELIC.h / 2,
          8,
          ROOM_RELIC.x + ROOM_RELIC.w / 2,
          ROOM_RELIC.y + ROOM_RELIC.h / 2,
          84
        );
        glow.addColorStop(0, `rgba(184, 124, 255, ${pulse.toFixed(2)})`);
        glow.addColorStop(1, 'rgba(184, 124, 255, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(ROOM_RELIC.x - 16, ROOM_RELIC.y - 26, ROOM_RELIC.w + 32, ROOM_RELIC.h + 52);
      }
      this.hotspots.push({
        x: ROOM_RELIC.x,
        y: ROOM_RELIC.y - 8,
        w: ROOM_RELIC.w,
        h: ROOM_RELIC.h + 16,
        badge: `${mountedRelic.rarity_name} · Стенд трофеев`,
        badgeColor: mountedRelic.rarity_color,
        title: mountedRelic.name,
        desc: 'Нажми, чтобы открыть «Реликвии сцены» и условия получения.',
        onClick: () => this.callbacks.onClickRelicStand && this.callbacks.onClickRelicStand(),
      });
    } else {
      this.hotspots.push({
        x: ROOM_RELIC.x,
        y: ROOM_RELIC.y - 8,
        w: ROOM_RELIC.w,
        h: ROOM_RELIC.h + 16,
        badge: 'Стенд реликвий',
        badgeColor: '#e8a848',
        title: 'Почётный стенд трофеев',
        desc: 'Нажми, чтобы посмотреть реликвии и узнать, как их получить.',
        onClick: () => this.callbacks.onClickRelicStand && this.callbacks.onClickRelicStand(),
      });
    }

    // 12) Real right-side wooden door leading out to the Yard (starts BELOW top lintel when pull-up bar is mounted!)
    if (roomImg) {
      const yardUnlocked = this.state.level >= 5;
      const doorTop = roomPullupSpot ? 150 : ROOM_DOOR.y;
      const doorH = ROOM_DOOR.y + ROOM_DOOR.h - doorTop;
      this.hotspots.push({
        x: ROOM_DOOR.x,
        y: doorTop,
        w: ROOM_DOOR.w,
        h: doorH,
        badge: yardUnlocked ? 'Переход · Локация 2' : 'Закрыто до Ур. 5',
        badgeColor: yardUnlocked ? '#52b788' : '#e8a848',
        title: yardUnlocked ? 'Выйти во двор →' : 'Дверь во двор (Ур. 5)',
        desc: yardUnlocked
          ? 'Нажми, чтобы выйти во двор у домика.'
          : 'Дверь во двор откроется на 5-м уровне стажа.',
        onClick: yardUnlocked && this.callbacks.onSwitchLocation
          ? () => this.callbacks.onSwitchLocation('yard')
          : null,
      });
    }
    // Push Room pull-up bar hotspot AFTER door so clicking the bar ALWAYS opens pull-up actions!
    if (roomPullupSpot) {
      this.hotspots.push(roomPullupSpot);
    }
  }

  _drawYardForeground(ctx, t) {
    const season = this.state.season || 'summer';
    const seasonKey = `yard_${season}`;
    const yardImg = getReadyImage(STATIC_URLS[seasonKey] || STATIC_URLS.yard_summer)
      || getReadyImage(STATIC_URLS.yard_summer);
    if (!yardImg) return;
    ctx.drawImage(yardImg, 0, 0, W, H);

    const eq = this._getLocEquip('yard');
    const mode = this._activeAnimMode();

    // Gentle chimney smoke drifting up from the cabin stone chimney (x=178, y=214)
    for (let i = 0; i < 6; i++) {
      const p = (t * 0.22 + i / 6) % 1;
      const sx = 178 + Math.sin(t * 0.9 + i * 1.4) * (4 + p * 12) + p * 18;
      const sy = 212 - p * 82;
      const r = 4 + p * 10;
      const a = (1 - p) * 0.26;
      ctx.fillStyle = `rgba(224, 226, 232, ${a.toFixed(2)})`;
      ctx.fillRect(Math.round(sx - r / 2), Math.round(sy - r / 2), Math.round(r), Math.round(r * 0.8));
    }

    // Warm evening/night glow from the cabin window & yard lantern post
    const isDark = this.state.timeOfDay === 'night' || this.state.timeOfDay === 'sunset';
    const glowScale = this.state.timeOfDay === 'night' ? 1.0 : (isDark ? 0.65 : 0.25);
    const flicker = 1 + Math.sin(t * 6.4) * 0.06;

    const wg = ctx.createRadialGradient(90, 376, 6, 90, 376, 78 * flicker);
    wg.addColorStop(0, `rgba(255, 214, 120, ${(0.34 * glowScale).toFixed(2)})`);
    wg.addColorStop(1, 'rgba(255, 168, 64, 0)');
    ctx.fillStyle = wg;
    ctx.fillRect(10, 296, 160, 160);

    const lg = ctx.createRadialGradient(720, 370, 5, 720, 370, 88 * flicker);
    lg.addColorStop(0, `rgba(255, 220, 128, ${(0.44 * glowScale).toFixed(2)})`);
    lg.addColorStop(0.5, `rgba(245, 158, 62, ${(0.18 * glowScale).toFixed(2)})`);
    lg.addColorStop(1, 'rgba(245, 158, 62, 0)');
    ctx.fillStyle = lg;
    ctx.fillRect(630, 280, 180, 180);

    // Modular Rustic Wooden Pull-up Bar in Yard (per-post ground contact shadows + snow/grass base, zero bench overlap!)
    if (eq.pullup_bar) {
      const barPropKey = season === 'winter' ? 'hill_pullup_winter.png' : 'hill_pullup_summer.png';
      const barImg = getReadyImage(
        season === 'winter' ? OPTIONAL_PROP_URLS.hill_pullup_winter : OPTIONAL_PROP_URLS.hill_pullup_summer
      );
      if (barImg) {
        const bw = Math.round(((barImg.naturalWidth || barImg.width) / 2) * YARD_BAR.scale);
        const bh = Math.round(((barImg.naturalHeight || barImg.height) / 2) * YARD_BAR.scale);
        const bx = Math.round(YARD_BAR.cx - bw / 2);
        const by = Math.round(YARD_BAR.footY - bh);
        this._drawPropPostShadows(ctx, barPropKey, bx, by, YARD_BAR.scale, 13, 3.5);
        ctx.drawImage(barImg, bx, by, bw, bh);
        this.hotspots.push({
          x: bx, y: by, w: bw, h: bh,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('pullup_bar', info),
        });
      }
    }

    // Permanent 3/4 Rustic Wooden Outdoor Dip Bars in Yard (4 per-post contact shadows + snow/grass mounds, zero floating!)
    if (eq.dip_bars) {
      const isDipMode = mode === 'dip';
      const dipPropKey = season === 'winter' ? 'prop_dip_bars_winter.png' : 'prop_dip_bars.png';
      const dipsUrl = isDipMode
        ? (season === 'winter' ? OPTIONAL_PROP_URLS.prop_dip_bars_winter_back : STATIC_URLS.prop_dip_bars_back)
        : (season === 'winter' ? OPTIONAL_PROP_URLS.prop_dip_bars_winter : STATIC_URLS.prop_dip_bars);
      const dipsImg = getReadyImage(dipsUrl) || getReadyImage(STATIC_URLS.prop_dip_bars);
      if (dipsImg) {
        const scale = 0.85;
        const dw = Math.round(((dipsImg.naturalWidth || dipsImg.width) / 2) * scale);
        const dh = Math.round(((dipsImg.naturalHeight || dipsImg.height) / 2) * scale);
        const dx = Math.round(YARD_DIPS.cx - dw / 2);
        const dy = Math.round(YARD_DIPS.footY - dh);
        this._drawPropPostShadows(ctx, dipPropKey, dx, dy, scale, 9.5, 3);
        ctx.drawImage(dipsImg, dx, dy, dw, dh);
        this.hotspots.push({
          x: dx, y: dy, w: dw, h: dh,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('dip_bars', info),
        });
      }
    }

    const owned = this.state.ownedShopIds;

    // Cozy Owl perched on the oak branch (Cozy Shop L15: pet_owl)
    if (owned.has('pet_owl')) {
      const owlImg = getReadyImage(STATIC_URLS.prop_owl);
      const p = PROP_POS.yard_owl;
      const bob = Math.round(Math.sin(t * 1.9) * 1);
      if (owlImg) ctx.drawImage(owlImg, p.x, p.y + bob, p.w, p.h);
    }

    // Loyal Companion Dog sitting in the yard (Cozy Shop L40: pet_dog)
    if (owned.has('pet_dog')) {
      const dogImg = getReadyImage(STATIC_URLS.prop_dog);
      const p = PROP_POS.yard_dog;
      ctx.fillStyle = 'rgba(8, 10, 18, 0.30)';
      ctx.beginPath();
      ctx.ellipse(p.x + p.w * 0.52, p.y + p.h - 2, 34, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      if (dogImg) ctx.drawImage(dogImg, p.x, p.y, p.w, p.h);
    }

    // Clickable Lawn / Floor (silentHover)
    this.hotspots.push({
      x: 340, y: 454, w: 380, h: 74,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('floor', info),
    });

    // Clickable Yard Bench (silentHover)
    this.hotspots.push({
      x: 298, y: 404, w: 108, h: 68,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('bench', info),
    });

    // Hotspot: Back to Cabin (left)
    this.hotspots.push({
      x: 4, y: 248, w: 262, h: 234,
      badge: 'Переход · Локация 1',
      badgeColor: '#52b788',
      title: '← Вернуться в Дом',
      desc: 'Нажми, чтобы зайти обратно в уютную хижину к камину.',
      onClick: this.callbacks.onSwitchLocation ? () => this.callbacks.onSwitchLocation('room') : null,
    });

    // Hotspot: Stone Trail to Hilltop (right)
    const hillUnlocked = this.state.level >= 10;
    this.hotspots.push({
      x: 742, y: 334, w: 210, h: 144,
      badge: hillUnlocked ? 'Переход · Локация 3' : 'Закрыто до Ур. 10',
      badgeColor: hillUnlocked ? '#52b788' : '#e8a848',
      title: hillUnlocked ? 'Тропа на холм →' : 'Тропа на холм (Ур. 10)',
      desc: hillUnlocked
        ? 'Нажми, чтобы подняться по каменным ступеням на поляну с костром.'
        : 'Тропа на холм откроется на 10-м уровне стажа.',
      onClick: hillUnlocked && this.callbacks.onSwitchLocation
        ? () => this.callbacks.onSwitchLocation('hill')
        : null,
    });
  }

  _drawHillForeground(ctx, t) {
    const season = this.state.season || 'summer';
    const seasonKey = `hill_${season}`;
    const hillImg = getReadyImage(STATIC_URLS[seasonKey] || STATIC_URLS.hill_summer)
      || getReadyImage(STATIC_URLS.hill_summer);
    if (!hillImg) return;
    ctx.drawImage(hillImg, 0, 0, W, H);

    const eq = this._getLocEquip('hill');
    const mode = this._activeAnimMode();

    // Optional Permanent 3/4 Rustic Wooden Dip Bars on Hilltop (4 per-post contact shadows + snow/grass mounds!)
    if (eq.dip_bars) {
      const isDipMode = mode === 'dip';
      const dipPropKey = season === 'winter' ? 'prop_dip_bars_winter.png' : 'prop_dip_bars.png';
      const dipsUrl = isDipMode
        ? (season === 'winter' ? OPTIONAL_PROP_URLS.prop_dip_bars_winter_back : STATIC_URLS.prop_dip_bars_back)
        : (season === 'winter' ? OPTIONAL_PROP_URLS.prop_dip_bars_winter : STATIC_URLS.prop_dip_bars);
      const dipsImg = getReadyImage(dipsUrl) || getReadyImage(STATIC_URLS.prop_dip_bars);
      if (dipsImg) {
        const scale = 0.83;
        const dw = Math.round(((dipsImg.naturalWidth || dipsImg.width) / 2) * scale);
        const dh = Math.round(((dipsImg.naturalHeight || dipsImg.height) / 2) * scale);
        const dx = Math.round(HILL_DIPS.cx - dw / 2);
        const dy = Math.round(HILL_DIPS.footY - dh);
        this._drawPropPostShadows(ctx, dipPropKey, dx, dy, scale, 9.5, 3);
        ctx.drawImage(dipsImg, dx, dy, dw, dh);
        this.hotspots.push({
          x: dx, y: dy, w: dw, h: dh,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('dip_bars', info),
        });
      }
    }

    // Optional Slim Rustic Forest Pull-up Bar on Hilltop (per-post ground contact shadows + snow/grass mounds!)
    if (eq.pullup_bar) {
      const barPropKey = season === 'winter' ? 'hill_pullup_winter.png' : 'hill_pullup_summer.png';
      const barImg = getReadyImage(
        season === 'winter' ? OPTIONAL_PROP_URLS.hill_pullup_winter : OPTIONAL_PROP_URLS.hill_pullup_summer
      );
      if (barImg) {
        const bw = Math.round(((barImg.naturalWidth || barImg.width) / 2) * HILL_BAR.scale);
        const bh = Math.round(((barImg.naturalHeight || barImg.height) / 2) * HILL_BAR.scale);
        const bx = Math.round(HILL_BAR.cx - bw / 2);
        const by = Math.round(HILL_BAR.footY - bh);
        this._drawPropPostShadows(ctx, barPropKey, bx, by, HILL_BAR.scale, 14, 3.5);
        ctx.drawImage(barImg, bx, by, bw, bh);
        this.hotspots.push({
          x: bx, y: by, w: bw, h: bh,
          silentHover: true,
          onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('pullup_bar', info),
        });
      }
    }

    // Loyal Companion Dog on Hilltop (Cozy Shop L40: pet_dog)
    if (this.state.ownedShopIds.has('pet_dog')) {
      const dogImg = getReadyImage(STATIC_URLS.prop_dog);
      const p = PROP_POS.hill_dog;
      ctx.fillStyle = 'rgba(8, 10, 18, 0.30)';
      ctx.beginPath();
      ctx.ellipse(p.x + p.w * 0.52, p.y + p.h - 2, 33, 7, 0, 0, Math.PI * 2);
      ctx.fill();
      if (dogImg) ctx.drawImage(dogImg, p.x, p.y, p.w, p.h);
    }

    // Hilltop Campfire (ZERO fillRect flames! Real 4-frame HD sprite when present + soft glow, embers & gentle daylight smoke)
    const fx = 663;
    const fy = 424;
    const isNight = this.state.timeOfDay === 'night';
    const isSunset = this.state.timeOfDay === 'sunset';
    const isBrightFire = isNight || isSunset;
    const glowIntensity = isNight ? 1.1 : (isSunset ? 0.85 : 0.32);
    const pulse = 58 + Math.sin(t * 7.8) * 5 + Math.cos(t * 12.3) * 3;

    const fireGlow = ctx.createRadialGradient(fx, fy - 12, 5, fx, fy - 12, pulse * 2.0);
    fireGlow.addColorStop(0, `rgba(255, 210, 120, ${(0.52 * glowIntensity).toFixed(2)})`);
    fireGlow.addColorStop(0.45, `rgba(240, 118, 48, ${(0.24 * glowIntensity).toFixed(2)})`);
    fireGlow.addColorStop(1, 'rgba(240, 118, 48, 0)');
    ctx.fillStyle = fireGlow;
    ctx.fillRect(fx - 136, fy - 136, 272, 210);

    // Draw real 4-frame HD pixel-art flame sprite strip seated cleanly INSIDE the stone firepit!
    const flameStrip = getReadyImage(OPTIONAL_PROP_URLS.hill_campfire_flames);
    if (flameStrip && isBrightFire) {
      const fw = Math.floor((flameStrip.naturalWidth || flameStrip.width) / 4);
      const fh = flameStrip.naturalHeight || flameStrip.height;
      const frame = Math.floor(t * 7.5) % 4;
      const drawW = 52;
      const drawH = Math.round((fh / fw) * drawW);
      ctx.drawImage(flameStrip, frame * fw, 0, fw, fh, Math.round(fx - drawW / 2), Math.round(fy - drawH + 2), drawW, drawH);
      // Draw front ring of firepit stones OVER the base of the flame so fire burns inside the pit!
      const pitFront = getReadyImage(
        OPTIONAL_PROP_URLS[`hill_firepit_front_${season}`] || OPTIONAL_PROP_URLS.hill_firepit_front_summer
      );
      if (pitFront) {
        ctx.drawImage(pitFront, 614, 422, 100, 22);
      }
    } else if (!isBrightFire) {
      // Quiet daytime smolder: delicate rising smoke wisps above the logs
      for (let i = 0; i < 5; i++) {
        const p = (t * 0.25 + i * 0.2) % 1;
        const sx = fx + Math.sin(t * 1.1 + i * 1.7) * (4 + p * 10);
        const sy = fy - 14 - p * 54;
        const r = 4 + p * 7;
        ctx.fillStyle = `rgba(218, 222, 232, ${((1 - p) * 0.22).toFixed(2)})`;
        ctx.fillRect(Math.round(sx - r / 2), Math.round(sy - r / 2), Math.round(r), Math.round(r * 0.75));
      }
    }

    // Subtle rising embers (brighter at sunset/night, gentle smolder by day)
    const emberCount = isBrightFire ? 14 : 5;
    this.embers.slice(0, emberCount).forEach((em, idx) => {
      const phase = (em.life + t * 0.42 + idx * 0.13) % 1;
      const ex = fx + Math.sin(t * 3 + idx) * (6 + phase * 16);
      const ey = fy - 14 - phase * (isBrightFire ? 88 : 44);
      const alpha = Math.max(0, (1 - phase) * (isBrightFire ? 0.9 : 0.45));
      ctx.fillStyle = `rgba(255, 204, 96, ${alpha.toFixed(2)})`;
      ctx.fillRect(Math.round(ex), Math.round(ey), 2.5, 2.5);
    });

    // Clickable Hilltop Grass / Bench (silentHover)
    this.hotspots.push({
      x: 340, y: 448, w: 300, h: 78,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('floor', info),
    });
    this.hotspots.push({
      x: 358, y: 400, w: 122, h: 52,
      silentHover: true,
      onClick: (info) => this.callbacks.onClickEquipment && this.callbacks.onClickEquipment('bench', info),
    });

    // Hotspot: Trail back to Yard (left)
    this.hotspots.push({
      x: 8, y: 416, w: 168, h: 92,
      badge: 'Переход · Локация 2',
      badgeColor: '#52b788',
      title: '← Спуститься во Двор',
      desc: 'Тропа ведёт вниз со склона обратно во двор у твоего домика.',
      onClick: this.callbacks.onSwitchLocation ? () => this.callbacks.onSwitchLocation('yard') : null,
    });

    // Hotspot: Distant Cabin Roof in the valley
    this.hotspots.push({
      x: 190, y: 388, w: 58, h: 32,
      badge: 'Горизонт · Память пути',
      badgeColor: '#e8a848',
      title: 'Твой домик в долине',
      desc: 'Внизу среди елей видна черепичная крыша и труба твоей хижины.',
    });
  }

  _drawPropPostShadows(ctx, propKey, bx, by, scale, rx, ry) {
    const pm = heroMetaData && heroMetaData.props && heroMetaData.props[propKey];
    const posts = pm && Array.isArray(pm.posts_2x) ? pm.posts_2x : null;
    ctx.fillStyle = 'rgba(10, 14, 26, 0.30)';
    if (posts && posts.length) {
      posts.forEach(([px2, py2]) => {
        const sx = bx + (px2 / 2) * scale;
        const sy = by + (py2 / 2) * scale;
        ctx.beginPath();
        ctx.ellipse(sx, sy, rx * scale, ry * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  _getHeroSprite(prefix) {
    const st = mapSpriteStage(prefix, this.state.stage);
    const url = heroSpriteUrl(prefix, st);
    const raw = getReadyImage(url);
    if (!raw) return null;
    return getRecoloredSprite(raw, `${prefix}_s${st}`, this.state.appearance);
  }

  _drawHero(ctx, t) {
    const loc = this.state.location;
    const season = this.state.season || 'summer';
    const eq = this._getLocEquip(loc);
    const cx = loc === 'room' ? 430 : (loc === 'yard' ? 462 : 492);
    const footY = loc === 'room' ? 490 : (loc === 'yard' ? 506 : 498);
    // Hero PNGs are sliced at 2x HiDPI (idle_h = 456px = 228 logical px), so divide by 2 for 1:1 HiDPI crispness!
    const locScale = loc === 'room' ? 1.0 : (loc === 'yard' ? 0.85 : 0.83);
    const scaleFactor = locScale * 0.5;
    const mode = this._activeAnimMode();

    const drawCalibrated = (prefix, sprite, xCenter, bottomY, extraDy = 0) => {
      const sw = sprite.width || sprite.naturalWidth;
      const sh = sprite.height || sprite.naturalHeight;
      const dw = sw * scaleFactor;
      const dh = sh * scaleFactor;
      const meta = getSpriteMeta(prefix, mapSpriteStage(prefix, this.state.stage));
      const anchorRatio = meta && typeof meta.foot_cx_ratio === 'number' ? meta.foot_cx_ratio : 0.5;
      const dx = xCenter - dw * anchorRatio;
      const dy = bottomY - dh + extraDy;
      ctx.drawImage(sprite, dx, dy, dw, dh);
      return { x: dx, y: dy, w: dw, h: dh };
    };

    const drawShadow = (rx, ry, shadowCx = cx, shadowY = footY + 2) => {
      ctx.fillStyle = 'rgba(8, 10, 18, 0.34)';
      ctx.beginPath();
      ctx.ellipse(shadowCx, shadowY, Math.round(rx * locScale), Math.round(ry * locScale), 0, 0, Math.PI * 2);
      ctx.fill();
    };

    // --- 1. PUSH-UP & BENCH DECLINE PUSH-UP (ZERO ctx.rotate! ZERO pop-in stool!) ---
    if (mode === 'pushup' || mode === 'decline_pushup') {
      const isDown = Math.floor(t * 2.4) % 2 === 1;
      if (mode === 'decline_pushup') {
        const frontPrefix = isDown ? 'decline_pushup_down' : 'decline_pushup_up';
        const frontSprite = this._getHeroSprite(frontPrefix);
        const downSprite = this._getHeroSprite('decline_pushup_down');
        if (frontSprite && downSprite) {
          // Exact bench-matched scale: toes rest squarely ON TOP of the seat plank & palms plant solidly on floorboards!
          const bCfg = BENCH_DECLINE[loc] || BENCH_DECLINE.room;
          const dScaleX = scaleFactor * (bCfg.mult || 0.76);
          const dScaleYDown = scaleFactor * (bCfg.yMultDown || bCfg.mult || 0.76);
          const dScaleY = scaleFactor * (isDown ? (bCfg.yMultDown || bCfg.mult || 0.76) : (bCfg.yMultUp || bCfg.mult || 0.76));
          const downH = (downSprite.height || downSprite.naturalHeight) * dScaleYDown;
          const benchFootY = Math.round(bCfg.seatTopY + downH);
          const sw = frontSprite.width || frontSprite.naturalWidth;
          const sh = frontSprite.height || frontSprite.naturalHeight;
          const dw = sw * dScaleX;
          const dh = sh * dScaleY;
          // Grounded contact shadows directly under left & right palms on the floorboards!
          drawShadow(14, 3.8, bCfg.cx - dw * 0.31, benchFootY - 1);
          drawShadow(14, 3.8, bCfg.cx + dw * 0.31, benchFootY - 1);
          ctx.drawImage(frontSprite, bCfg.cx - dw / 2, benchFootY - dh, dw, dh);
          return;
        }
      }
      const pPrefix = isDown ? 'pushup_down' : 'pushup_up';
      const sprite = this._getHeroSprite(pPrefix);
      if (sprite) {
        drawShadow(96, 9);
        drawCalibrated(pPrefix, sprite, cx, footY + 2);
        return;
      }
    }

    // --- 2. SQUAT (1:1 head-width calibrated + locked foot_cx — 0% shrinking & 0% foot drift!) ---
    if (mode === 'squat') {
      const isHold = this.state.activeTimerAnim === 'squat';
      const isDown = isHold ? true : (Math.floor(t * 2.2) % 2 === 1);
      const pPrefix = isDown ? 'squat' : 'idle';
      const sprite = this._getHeroSprite(pPrefix);
      if (sprite) {
        drawShadow(isDown ? 46 : 36, 9);
        drawCalibrated(pPrefix, sprite, cx, footY);
        return;
      }
    }

    // --- 3. FOREARM PLANK (calibrated 1.24x + live timer hold — STRICTLY 0px vertical float so elbows & toes stay locked on floor!) ---
    if (mode === 'plank') {
      const sprite = this._getHeroSprite('plank');
      if (sprite) {
        drawShadow(98, 9);
        drawCalibrated('plank', sprite, cx, footY + 2, 0);
        return;
      }
    }

    // --- 4. ABDOMINAL CRUNCHES ---
    if (mode === 'crunch') {
      const isUp = Math.floor(t * 2.4) % 2 === 1;
      const pPrefix = isUp ? 'crunch_up' : 'crunch_down';
      const sprite = this._getHeroSprite(pPrefix);
      if (sprite) {
        drawShadow(88, 9);
        drawCalibrated(pPrefix, sprite, cx, footY + 2);
        return;
      }
    }

    // --- 5. PULL-UPS & DEAD HANG (STRICT: ONLY when pullup_bar enabled! Back-view across ALL 3 locations!) ---
    if ((mode === 'pullup' || mode === 'hang') && eq.pullup_bar) {
      const isUp = mode === 'pullup' && (Math.floor(t * 2.0) % 2 === 1);
      const pPrefix = isUp ? 'pullup_back_up' : 'pullup_back_down';
      const sprite = this._getHeroSprite(pPrefix) || this._getHeroSprite(isUp ? 'pullup_up' : 'pullup_down');

      if (sprite) {
        const sw = sprite.width || sprite.naturalWidth;
        const sh = sprite.height || sprite.naturalHeight;
        const propKey = season === 'winter' ? 'hill_pullup_winter.png' : 'hill_pullup_summer.png';
        const pm = heroMetaData && heroMetaData.props && heroMetaData.props[propKey];
        const barH2x = (pm && pm.h) || 440;
        const barCy2x = (pm && pm.bar_cy) || (season === 'winter' ? 60.5 : 50.5);

        const roomPm = heroMetaData && heroMetaData.props && heroMetaData.props['room_pullup_bar_back.png'];
        const roomBh = Math.round(((roomPm && roomPm.h) || 44) / 2);
        const roomBy = Math.round(ROOM_DOOR_BAR.y - roomBh * 0.48);
        const roomBarCy = ((roomPm && roomPm.bar_cy) || 11.0) / 2;

        let barX = ROOM_DOOR_BAR.cx;
        let barY = roomBy + roomBarCy;
        let pullScale = 1.12 * 0.5;
        let shadowY = 452;

        if (loc === 'yard') {
          barX = YARD_BAR.cx;
          barY = YARD_BAR.footY - (barH2x / 2) * YARD_BAR.scale + (barCy2x / 2) * YARD_BAR.scale;
          pullScale = 0.62 * 0.5;
          shadowY = YARD_BAR.footY;
        } else if (loc === 'hill') {
          barX = HILL_BAR.cx;
          barY = HILL_BAR.footY - (barH2x / 2) * HILL_BAR.scale + (barCy2x / 2) * HILL_BAR.scale;
          pullScale = 0.66 * 0.5;
          shadowY = HILL_BAR.footY;
        }

        const dw = sw * pullScale;
        const dh = sh * pullScale;
        const spMeta = getSpriteMeta(pPrefix, this.state.stage);
        const gripCxRatio = (spMeta && typeof spMeta.grip_cx_ratio === 'number') ? spMeta.grip_cx_ratio : 0.5;
        const handRatio = (spMeta && typeof spMeta.grip_y_ratio === 'number')
          ? spMeta.grip_y_ratio
          : (isUp ? 0.225 : 0.0205);
        const swayX = mode === 'hang' ? Math.sin(t * 2.0) * 1.8 : 0;
        const dx = barX - dw * gripCxRatio + swayX;
        const dy = barY - dh * handRatio;

        drawShadow(24, 6, barX, shadowY);
        // Back-view hero faces away toward the slim bar -> bar stays cleanly behind torso/head, fists grip right onto bar!
        ctx.drawImage(sprite, dx, dy, dw, dh);
        return;
      }
    }

    // --- 6. PARALLEL BAR DIPS (Room: front side-wrapping arches; Yard & Hilltop: 4-layer 2.5D 3/4 rustic wooden dip bars!) ---
    if (mode === 'dip' && eq.dip_bars) {
      const isDown = Math.floor(t * 2.2) % 2 === 1;
      if (loc === 'room') {
        const pPrefix = isDown ? 'dip_front_down' : 'dip_front_up';
        const sprite = this._getHeroSprite(pPrefix);
        if (sprite) {
          const sw = sprite.width || sprite.naturalWidth;
          const sh = sprite.height || sprite.naturalHeight;
          const dw = sw * scaleFactor;
          const dh = sh * scaleFactor;
          const mappedDipSt = mapSpriteStage(pPrefix, this.state.stage);
          const spMeta = getSpriteMeta(pPrefix, mappedDipSt);
          const gripCxRatio = (spMeta && typeof spMeta.grip_cx_ratio === 'number') ? spMeta.grip_cx_ratio : 0.5;
          const gripYRatio = (spMeta && typeof spMeta.grip_y_ratio === 'number')
            ? spMeta.grip_y_ratio
            : (isDown ? 0.3753 : 0.5547);
          const rm = heroMetaData && heroMetaData.props && heroMetaData.props['room_wall_dips_back.png'];
          const poleY = ROOM_WIN_DIPS.y + ((rm && rm.pole_y) ? rm.pole_y * 0.5 : 24.5);
          const dx = ROOM_WIN_DIPS.cx - dw * gripCxRatio;
          const dy = poleY - dh * gripYRatio;

          drawShadow(26, 7, ROOM_WIN_DIPS.cx, Math.max(footY + 2, Math.round(dy + dh + 3)));
          ctx.drawImage(sprite, dx, dy, dw, dh);

          // Circular wooden pole front caps fit snugly inside the open inverted-U arches of both hands!
          const frontTipImg = getReadyImage(OPTIONAL_PROP_URLS.room_wall_dips_front);
          if (frontTipImg) {
            const fw = Math.round((frontTipImg.naturalWidth || frontTipImg.width) / 2);
            const fh = Math.round((frontTipImg.naturalHeight || frontTipImg.height) / 2);
            ctx.drawImage(frontTipImg, Math.round(ROOM_WIN_DIPS.cx - fw / 2), Math.round(ROOM_WIN_DIPS.y), fw, fh);
          }
          return;
        }
      } else {
        const p34 = isDown ? 'dip_34_down' : 'dip_34_up';
        const sprite34 = this._getHeroSprite(p34);
        const handOverlay34 = this._getHeroSprite(`${p34}_hand`);
        if (sprite34) {
          const sw = sprite34.width || sprite34.naturalWidth;
          const sh = sprite34.height || sprite34.naturalHeight;
          const dw = sw * scaleFactor;
          const dh = sh * scaleFactor;
          const spMeta = getSpriteMeta(p34, this.state.stage);
          const leftGripXR = (spMeta && typeof spMeta.left_grip_x_ratio === 'number')
            ? spMeta.left_grip_x_ratio
            : (isDown ? 0.208 : 0.145);
          const leftGripYR = (spMeta && typeof spMeta.left_grip_y_ratio === 'number')
            ? spMeta.left_grip_y_ratio
            : (isDown ? 0.425 : 0.574);

          const dipAnchor = loc === 'yard' ? YARD_DIPS : HILL_DIPS;
          const outKey = season === 'winter' ? 'prop_dip_bars_winter.png' : 'prop_dip_bars.png';
          const om = heroMetaData && heroMetaData.props && heroMetaData.props[outKey];
          const propW = Math.round((((om && om.w) || 286) / 2) * locScale);
          const propH = Math.round((((om && om.h) || 366) / 2) * locScale);
          const propX = Math.round(dipAnchor.cx - propW / 2);
          const propY = Math.round(dipAnchor.footY - propH);
          const frontGripX = propX + (((om && om.front_grip_x) || 66.0) / 2) * locScale;
          const frontGripY = propY + (((om && om.front_grip_y) || (season === 'winter' ? 72.5 : 70.5)) / 2) * locScale;

          const dx = frontGripX - dw * leftGripXR;
          const dy = frontGripY - dh * leftGripYR;

          drawShadow(26, 7, dipAnchor.cx, dipAnchor.footY - 4);
          // Layer 2 (over back_rail): Hero body + back-right C-hand wrapping around back_rail!
          ctx.drawImage(sprite34, dx, dy, dw, dh);
          // Layer 3: Front 3/4 wooden rail passing cleanly in front of hero's hips & legs!
          const frontRailImg = getReadyImage(
            season === 'winter' ? OPTIONAL_PROP_URLS.prop_dip_bars_winter_front : STATIC_URLS.prop_dip_bars_front
          );
          if (frontRailImg) {
            ctx.drawImage(frontRailImg, propX, propY, propW, propH);
          }
          // Layer 4: Hero's front-left palm & 4 outer fingers wrapping OVER the front wooden rail!
          if (handOverlay34) {
            ctx.drawImage(handOverlay34, dx, dy, dw, dh);
          }
          return;
        }
      }
    }

    // --- 7. HAND GRIP EXPANDERS (Ring & Metal Spring — uses dedicated Batch 3 sprites when present!) ---
    if (mode === 'grip_ring' || mode === 'grip_spring') {
      const isSqueeze = Math.floor(t * 2.8) % 2 === 1;
      const prefix = mode === 'grip_ring'
        ? (isSqueeze ? 'grip_ring_squeeze' : 'grip_ring_open')
        : (isSqueeze ? 'grip_spring_squeeze' : 'grip_spring_open');
      const gripSprite = this._getHeroSprite(prefix);
      if (gripSprite) {
        drawShadow(34, 9);
        const box = drawCalibrated(prefix, gripSprite, cx, footY);
        this._pushHeroHotspot(box);
        return;
      }
      // Graceful standing animation fallback while waiting for Batch 3 PNGs
      const idleSp = this._getHeroSprite('idle');
      if (idleSp) {
        drawShadow(34, 9);
        const box = drawCalibrated('idle', idleSp, cx, footY, isSqueeze ? -1 : 0);
        this._pushHeroHotspot(box);
        return;
      }
    }

    // --- 8. LEVEL-UP CELEBRATE ---
    if (mode === 'celebrate') {
      const sprite = this._getHeroSprite('celebrate');
      if (sprite) {
        drawShadow(38, 9);
        const box = drawCalibrated('celebrate', sprite, cx, footY);
        for (let i = 0; i < 10; i++) {
          const p = (t * 0.9 + i * 0.1) % 1;
          const sx = cx + Math.sin(t * 4 + i * 1.9) * 56;
          const sy = box.y + box.h * (1 - p) - 10;
          ctx.fillStyle = `rgba(255, 224, 120, ${(1 - p).toFixed(2)})`;
          ctx.fillRect(Math.round(sx), Math.round(sy), 3, 3);
        }
        return;
      }
    }

    // --- 9. SICK / RECOVERY TEA SIP MODE (2-frame gentle sipping cycle!) ---
    if (this.state.sickMode) {
      const sipCycle = t % 6.2;
      const isSipping = sipCycle > 4.4;
      const pPrefix = isSipping ? 'tea_up' : 'tea_down';
      const sprite = this._getHeroSprite(pPrefix);
      if (sprite) {
        drawShadow(34, 9);
        const box = drawCalibrated(pPrefix, sprite, cx, footY);
        const mugX = cx + Math.round((isSipping ? 8 : 6) * locScale);
        const mugY = footY - Math.round((isSipping ? 172 : 148) * locScale);
        for (let i = 0; i < 4; i++) {
          const p = (t * 0.45 + i * 0.25) % 1;
          const sx = mugX + Math.sin(t * 2.5 + i) * 5;
          const sy = mugY - p * 32;
          ctx.fillStyle = `rgba(244, 238, 224, ${(0.58 * (1 - p)).toFixed(2)})`;
          ctx.fillRect(Math.round(sx), Math.round(sy), 2.5, 2.5);
        }
        this._pushHeroHotspot(box);
        return;
      }
    }

    // --- 10. DEFAULT IDLE (2x HiDPI, STRICTLY LOCKED FEET — only upper 56% breathes!) ---
    const idleSprite = this._getHeroSprite('idle');
    if (!idleSprite) return;

    drawShadow(34, 9);
    const sw = idleSprite.width || idleSprite.naturalWidth;
    const sh = idleSprite.height || idleSprite.naturalHeight;
    const dw = sw * scaleFactor;
    const dh = sh * scaleFactor;
    const meta = getSpriteMeta('idle', this.state.stage);
    const anchorRatio = meta && typeof meta.foot_cx_ratio === 'number' ? meta.foot_cx_ratio : 0.493;
    const x = cx - dw * anchorRatio;
    const y = footY - dh;

    const splitSrcY = Math.round(sh * 0.56);
    const splitDstH = dh * 0.56;
    const overlapSrc = 6;
    const overlapDst = overlapSrc * scaleFactor;
    // Strictly non-negative gentle downward breathing (0..+1.1px) + 6px vertical overlap -> ZERO seam at any locScale!
    const breathDy = (Math.sin(t * 2.1) * 0.5 + 0.5) * 1.1;

    // Locked legs & sneakers (overlapped upward so no subpixel gap can ever show through on snow!)
    ctx.drawImage(
      idleSprite,
      0, splitSrcY - overlapSrc, sw, sh - (splitSrcY - overlapSrc),
      x, y + splitDstH - overlapDst, dw, dh - splitDstH + overlapDst
    );
    // Gently breathing upper torso & head
    ctx.drawImage(
      idleSprite,
      0, 0, sw, splitSrcY,
      x, y + breathDy, dw, splitDstH + 1.2
    );

    this._pushHeroHotspot({ x, y, w: dw, h: dh });
  }

  _pushHeroHotspot(box) {
    this.hotspots.push({
      x: box.x - 6,
      y: box.y - 4,
      w: box.w + 12,
      h: box.h + 8,
      silentHover: true, // STRICT: no hover tooltip on hero, cursor pointer only!
      onClick: (info) => this.callbacks.onClickHero && this.callbacks.onClickHero(info),
    });
  }

  _drawPaletteGrading(ctx, timeOfDay) {
    const pal = WORLD_PALETTES[this.state.palette] || WORLD_PALETTES.cozy;
    ctx.fillStyle = pal.tint;
    ctx.fillRect(0, 0, W, H);
    if (timeOfDay === 'night') {
      ctx.fillStyle = pal.nightTint;
      ctx.fillRect(0, 0, W, H);
    } else if (timeOfDay === 'sunset') {
      ctx.fillStyle = pal.sunsetTint;
      ctx.fillRect(0, 0, W, H);
    }
  }
}
