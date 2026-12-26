/**
 * Daymark SPA — Stage 1 (Auth, Quick Log + Stopwatch + Manual Time,
 * Adaptive 2-mode Heatmap, Active/Library Exercises, Settings & Admin Security).
 * All dynamic text uses textContent / safe DOM nodes (zero XSS surface).
 */

import {
  renderAchievementsTab,
  renderAlmostReadyCard,
  renderCozyShopTab,
  renderWeeklyQuestsCard,
  showAchievementToast,
} from './achievements_ui.js';
import { apiRequest, setCsrfToken } from './api.js';
import { renderExerciseChart, renderRpgRadar } from './charts.js';
import { buildAudioPopoverContent, renderGameDrawer, renderGameShell, updateGameShellInPlace } from './game_hud.js';
import { renderHeatmapCard } from './heatmap.js';
import { DaymarkScene, renderHeroPixelPortrait } from './scene.js';
import { soundEngine } from './sound.js';
import {
  SEASONS,
  TIME_RU,
  WEATHER_RU,
  WORLD_PALETTES,
  detectLocalSeason,
  detectLocalTimeOfDay,
  deterministicWeatherForSlot,
  sanitizeWeatherForSeason,
} from './weather.js';

let activeScene = null;

const appRoot = document.getElementById('app');
const toastRoot = document.getElementById('toastRoot');
const modalRoot = document.getElementById('modalRoot');

const TOD_RU = {
  morning: 'Утро',
  afternoon: 'День',
  evening: 'Вечер',
  night: 'Ночь',
};
const RPE_RU = {
  easy: 'Легко',
  normal: 'Норм',
  hard: 'На пределе',
};

const state = {
  authStatus: null,
  authTab: 'login',
  tab: 'home',              // home | hero | achievements | shop | exercises | settings
  dashboard: null,
  adminOverview: null,
  sandboxStatus: null,
  sandboxPreview: null,

  // Stage 5 Game-First UI state (ui_mode persisted in user_settings on server)
  gameDrawer: null,         // null | journal | hero | achievements | shop | exercises | settings
  journalSubTab: 'log',     // log | calendar | quests
  heroSubTab: 'muscles',    // muscles | charts
  audioMenuOpen: false,

  // Stage 3 Achievements UI state
  achSubTab: 'ladders',     // ladders | wardrobe | relics
  achCategory: 'all',
  expandedLadders: new Set(),
  dayLogsExpanded: false,

  // Stage 4 Living World UI state (overrides null = automatic real-time/seasonal)
  worldSeasonOverride: null,
  worldTimeOverride: null,
  worldWeatherOverride: null,
  pendingWorkoutAnim: null,

  // Hero & Charts UI state
  chartExerciseId: null,
  chartDays: 90,
  chartMetric: 'best_set',  // best_set | daily_total
  chartSeries: null,

  // Quick-log UI state
  selectedExerciseId: null,
  logValue: 20,
  logKg: 40,
  logRepsLeft: 20,
  logRepsRight: 20,
  logRpe: '',
  logNote: '',
  useCustomTime: false,
  customDateTime: '',
  pendingTypoPayload: null,
  isSubmittingLog: false,

  // On-scene RPG Popover & Static Timer state (Stage 4C)
  scenePopover: null,       // { mode: 'hero'|'workout', zone, relX, relY, exId, val, kg, left, right }
  sceneTimer: {
    active: false,
    paused: false,
    countdown: 0,
    elapsed: 0,
    exercise: null,
    prestart: true,
    chimeSec: 30,
    lastChimeAt: 0,
    intervalId: null,
  },
  reminderDismissedToday: false,

  // Built-in Stopwatch state
  swRunning: false,
  swStartMs: 0,
  swElapsedSec: 0,
  swInterval: null,

  // Heatmap UI state
  hmView: 'compact',        // compact | expanded
  hmExpandedMode: 'auto',
  hmYear: null,
  selectedDate: null,
  selectedDateLogs: null,

  // Persistent event-driven character dialogue (stays across tab switches!)
  dialogueSpeaker: 'Daymark · Летопись',
  dialogueText: 'Добро пожаловать в хижину. Каждый записанный подход — честная зарубка в твой путь.',
};

function currentWorldEnv() {
  const season = state.worldSeasonOverride || detectLocalSeason();
  const timeOfDay = state.worldTimeOverride || detectLocalTimeOfDay();
  const rawWeather = state.worldWeatherOverride || deterministicWeatherForSlot(season);
  const weather = sanitizeWeatherForSeason(rawWeather, season);
  return { season, timeOfDay, weather };
}

function makeLivePortraitCanvas(appearance, stage, size = 96) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  c.className = 'hero-avatar-img hero-pixel-portrait';
  c.style.borderColor = stageRingColor(stage);
  renderHeroPixelPortrait(c, appearance, stage);
  return c;
}

function showToast(msg, isError = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function formatUnit(val, unit) {
  if (unit === 'seconds') {
    const total = Math.round(Number(val));
    if (total >= 60) {
      const m = Math.floor(total / 60);
      const s = total % 60;
      return s > 0 ? `${m} мин ${s} сек` : `${m} мин`;
    }
    return `${total} сек`;
  }
  return `${val} раз`;
}

function browserTimezoneInfo() {
  let tz = 'UTC';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    tz = 'UTC';
  }
  // JS getTimezoneOffset() is inverted (UTC - local), so negate for UTC+offset minutes
  const offsetMin = -new Date().getTimezoneOffset();
  return { timezone: tz, tz_offset_minutes: offsetMin };
}

function localDateTimeString(daysAgo = 0, fixedHour = null, fixedMin = 0) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  if (fixedHour !== null) {
    d.setHours(fixedHour, fixedMin, 0, 0);
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function updateDialogueByRealState(eventType = null, eventMeta = null) {
  const d = state.dashboard;
  if (!d) return;
  const h = d.heatmap;
  state.dialogueSpeaker = `${d.user.display_name} · День ${h.tenure_days}`;

  if (eventType === 'logged') {
    if (eventMeta && eventMeta.was_pr) {
      state.dialogueText = `Новый личный рекорд в «${eventMeta.exercise_name}» (${formatUnit(eventMeta.value, eventMeta.unit)})! Вот это честный шаг вперёд.`;
    } else if (h.rhythm.full_cycle) {
      state.dialogueText = 'Полный цикл дня закрыт: утро, день и вечер в строю. Отличная выдержка!';
    } else {
      state.dialogueText = `Зарубка записана: ${eventMeta.exercise_name} — ${formatUnit(eventMeta.value, eventMeta.unit)}. Спокойный ритм делает своё дело.`;
    }
    return;
  }

  if (d.gamification && d.gamification.sick_mode && d.gamification.sick_mode.active) {
    state.dialogueText = 'Режим восстановления с чаем активен. Спокойно набирайся сил — календарь остаётся честным, а серия бережно на паузе.';
    return;
  }

  if (h.rhythm.today_sets === 0) {
    if (h.streak.at_risk) {
      state.dialogueText = `Серия ${h.streak.current} дн. ждёт сегодняшней зарубки. Даже один спокойный подход сохранит ритм.`;
    } else if (h.totals.total_sets === 0) {
      state.dialogueText = 'Твоя хижина готова. Сделай первый подход — и тепловая карта начнёт свою летопись.';
    } else {
      state.dialogueText = 'Новый день открыт. Один короткий подход — и день уже в активе.';
    }
  } else if (h.rhythm.full_cycle) {
    state.dialogueText = `Сегодня закрыт полный цикл (Утро · День · Вечер), всего подходов: ${h.rhythm.today_sets}. Можно спокойно отдыхать.`;
  } else {
    state.dialogueText = `Сегодня уже в зачёте ${h.rhythm.today_sets} подх. (нагрузка ${h.rhythm.today_load}). Текущий стрик: ${h.streak.current} дн.`;
  }
}

async function bootstrap() {
  try {
    const status = await apiRequest('GET', '/api/auth/status');
    state.authStatus = status;
    if (status.authenticated) {
      setCsrfToken(status.csrf_token);
      await loadDashboard(true);
    } else {
      state.authTab = status.has_users ? 'login' : 'register';
      render();
    }
  } catch (err) {
    appRoot.textContent = '';
    const box = document.createElement('div');
    box.className = 'loading-screen';
    const msg = document.createElement('div');
    msg.className = 'alert error';
    msg.textContent = `Не удалось подключиться к серверу Daymark: ${err.message}`;
    box.appendChild(msg);
    appRoot.appendChild(box);
  }
}

async function loadDashboard(initDialogue = false) {
  const qs = new URLSearchParams();
  qs.set('heatmap_mode', state.hmExpandedMode);
  if (state.hmYear) qs.set('year', String(state.hmYear));
  const data = await apiRequest('GET', `/api/dashboard?${qs.toString()}`);
  state.dashboard = data;

  // Ensure an active exercise is selected in the quick-log form
  const activeEx = data.exercises.filter((e) => e.is_active);
  const pool = activeEx.length ? activeEx : data.exercises;
  const stillExists = pool.find((e) => e.id === state.selectedExerciseId);
  if (!stillExists && pool.length) {
    selectExercise(pool[0]);
  }
  if (!state.selectedDate) {
    state.selectedDate = data.heatmap.today;
    state.selectedDateLogs = data.today_logs;
  } else if (state.selectedDate === data.heatmap.today) {
    state.selectedDateLogs = data.today_logs;
  } else {
    const dayRes = await apiRequest('GET', `/api/logs?date=${encodeURIComponent(state.selectedDate)}`);
    state.selectedDateLogs = dayRes.logs;
  }

  if (initDialogue) {
    updateDialogueByRealState();
  }
  if (!state.chartExerciseId && pool.length) {
    state.chartExerciseId = pool[0].id;
  }
  if ((state.tab === 'hero' || (isGameMode() && state.gameDrawer === 'hero')) && state.chartExerciseId) {
    await loadChartSeries();
  }
  if ((state.tab === 'settings' || (isGameMode() && state.gameDrawer === 'settings')) && data.user.is_admin) {
    await loadAdminOverview();
    await loadSandboxData();
  }
  const env = currentWorldEnv();
  soundEngine.setEnabled(Boolean(data.settings && data.settings.sound_enabled), false);
  soundEngine.updateEnvironment({
    ...env,
    location: (data.settings && data.settings.active_location) || 'room',
  });
  render();
}

async function loadChartSeries() {
  if (!state.chartExerciseId) return;
  try {
    state.chartSeries = await apiRequest(
      'GET',
      `/api/stats/exercise?exercise_id=${state.chartExerciseId}&days=${state.chartDays}`
    );
  } catch {
    state.chartSeries = null;
  }
}

async function loadSandboxData() {
  try {
    state.sandboxStatus = await apiRequest('GET', '/api/admin/sandbox/status');
    if (state.sandboxStatus && state.sandboxStatus.test_account) {
      state.sandboxPreview = await apiRequest('GET', '/api/admin/sandbox/preview');
    } else {
      state.sandboxPreview = null;
    }
  } catch {
    state.sandboxStatus = null;
    state.sandboxPreview = null;
  }
}

async function loadAdminOverview() {
  try {
    state.adminOverview = await apiRequest('GET', '/api/admin/overview');
  } catch {
    state.adminOverview = null;
  }
}

function selectExercise(ex) {
  stopStopwatch(false);
  state.selectedExerciseId = ex.id;
  if (ex.category === 'grip') {
    const lm = ex.last_meta || {};
    state.logKg = lm.resistance_kg || (ex.slug === 'gripper_ring' ? 25 : 40);
    state.logRepsLeft = lm.reps_left || (ex.last_value ? Math.round(ex.last_value / 2) : (ex.slug === 'gripper_ring' ? 30 : 15));
    state.logRepsRight = lm.reps_right || state.logRepsLeft;
    state.logValue = state.logRepsLeft + state.logRepsRight;
  } else if (ex.last_value !== null && ex.last_value !== undefined) {
    state.logValue = ex.last_value;
  } else {
    state.logValue = ex.unit === 'seconds' ? 45 : (ex.slug === 'pullups' ? 5 : 15);
  }
  state.pendingTypoPayload = null;
}

function startStopwatch() {
  if (state.swRunning) return;
  state.swRunning = true;
  state.swStartMs = Date.now() - state.swElapsedSec * 1000;
  state.swInterval = setInterval(() => {
    state.swElapsedSec = Math.floor((Date.now() - state.swStartMs) / 1000);
    const el = document.getElementById('swDisplay');
    if (el) el.textContent = formatStopwatch(state.swElapsedSec);
  }, 200);
  refreshDrawerOrPage();
}

function stopStopwatch(applyToInput = true) {
  if (state.swInterval) {
    clearInterval(state.swInterval);
    state.swInterval = null;
  }
  if (state.swRunning) {
    state.swElapsedSec = Math.max(1, Math.floor((Date.now() - state.swStartMs) / 1000));
    state.swRunning = false;
    if (applyToInput && state.swElapsedSec > 0) {
      state.logValue = state.swElapsedSec;
      const inp = document.getElementById('logValueInput');
      if (inp) inp.value = String(state.logValue);
    }
  }
}

function resetStopwatch() {
  stopStopwatch(false);
  state.swElapsedSec = 0;
  refreshDrawerOrPage();
}

function formatStopwatch(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getUiMode() {
  const m = state.dashboard && state.dashboard.settings && state.dashboard.settings.ui_mode;
  return m === 'extended' ? 'extended' : 'game';
}

function isGameMode() {
  return Boolean(state.dashboard) && getUiMode() === 'game';
}

function refreshDrawerOrPage() {
  if (isGameMode() && state.gameDrawer && document.getElementById('gameDrawerRoot')) {
    renderGameDrawerOnly();
  } else {
    render();
  }
}

async function switchUiMode(nextMode, targetSection = null) {
  const mode = nextMode === 'extended' ? 'extended' : 'game';
  if (!state.dashboard) return;
  const d = state.dashboard;
  state.audioMenuOpen = false;
  state.scenePopover = null;

  if (mode === 'extended') {
    const mapToTab = {
      journal: 'home',
      hero: 'hero',
      achievements: 'achievements',
      shop: 'shop',
      exercises: 'exercises',
      settings: 'settings',
    };
    const sec = targetSection || state.gameDrawer;
    if (sec && mapToTab[sec]) state.tab = mapToTab[sec];
    state.gameDrawer = null;
  } else {
    const mapToDrawer = {
      home: null,
      hero: 'hero',
      achievements: 'achievements',
      shop: 'shop',
      exercises: 'exercises',
      settings: 'settings',
    };
    state.gameDrawer = targetSection !== null ? targetSection : (mapToDrawer[state.tab] ?? null);
  }

  d.settings.ui_mode = mode;
  try {
    await apiRequest('PATCH', '/api/settings', { ui_mode: mode });
  } catch (err) {
    showToast(err.message, true);
  }

  if (mode === 'extended' && state.tab === 'hero' && state.chartExerciseId) {
    await loadChartSeries();
  } else if (mode === 'game' && state.gameDrawer === 'hero' && state.chartExerciseId) {
    await loadChartSeries();
  }
  if ((mode === 'extended' && state.tab === 'settings') || (mode === 'game' && state.gameDrawer === 'settings')) {
    if (d.user.is_admin) {
      await loadAdminOverview();
      await loadSandboxData();
    }
  }
  render();
  showToast(mode === 'game' ? '🎮 Включён Игровой режим' : '📊 Включён Расширенный режим');
}

async function navigateToSection(section, opts = {}) {
  const d = state.dashboard;
  if (!d) return;
  if (opts.achSubTab) state.achSubTab = opts.achSubTab;
  if (opts.journalSubTab) state.journalSubTab = opts.journalSubTab;
  if (opts.heroSubTab) state.heroSubTab = opts.heroSubTab;

  if (isGameMode()) {
    state.audioMenuOpen = false;
    closeScenePopover();
    if (section === 'home') {
      state.gameDrawer = opts.openJournal ? 'journal' : null;
      renderGameDrawerOnly();
      return;
    }
    state.gameDrawer = section;
    if (section === 'hero' && state.chartExerciseId) {
      await loadChartSeries();
    } else if (section === 'settings' && d.user.is_admin) {
      await loadAdminOverview();
      await loadSandboxData();
    }
    renderGameDrawerOnly();
    return;
  }

  const mapped = section === 'journal' ? 'home' : section;
  state.tab = mapped;
  if (mapped === 'hero' && state.chartExerciseId) {
    await loadChartSeries();
  } else if (mapped === 'settings' && d.user.is_admin) {
    await loadAdminOverview();
    await loadSandboxData();
  }
  render();
}

function render() {
  const gameActive = Boolean(state.dashboard && isGameMode());
  document.body.classList.toggle('game-mode-active', gameActive);
  if (gameActive && activeScene && !activeScene.destroyed) {
    const existingShell = appRoot.querySelector('.game-shell');
    const existingCanvas = existingShell && existingShell.querySelector('#worldCanvasBox canvas.world-canvas');
    if (existingShell && existingCanvas === activeScene.canvas) {
      syncLivingWorldSceneState();
      updateGameShellInPlace(existingShell, buildGameShellContext());
      renderSceneOverlays();
      return;
    }
  }
  if (activeScene) {
    activeScene.destroy();
    activeScene = null;
  }
  appRoot.textContent = '';
  if (!state.dashboard) {
    renderAuthView();
    return;
  }
  if (gameActive) {
    renderGameModeShell();
  } else {
    renderShell();
  }
}

/* ==================== AUTH VIEW ==================== */
function renderAuthView() {
  const wrap = document.createElement('div');
  wrap.className = 'auth-wrap';

  const card = document.createElement('div');
  card.className = 'auth-card';

  const hdr = document.createElement('div');
  hdr.className = 'auth-header';
  const brand = document.createElement('div');
  brand.className = 'brand-title';
  brand.textContent = 'DAYMARK';
  const sub = document.createElement('div');
  sub.className = 'muted small';
  sub.textContent = state.authStatus && !state.authStatus.has_users
    ? 'Первый запуск: создайте аккаунт администратора'
    : 'Твоя уютная летопись домашних тренировок';
  hdr.append(brand, sub);
  card.appendChild(hdr);

  const tabs = document.createElement('div');
  tabs.className = 'auth-tabs';
  [
    { id: 'login', label: 'Вход' },
    { id: 'register', label: 'Регистрация' },
  ].forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = state.authTab === t.id ? 'active' : '';
    b.textContent = t.label;
    b.addEventListener('click', () => {
      state.authTab = t.id;
      render();
    });
    tabs.appendChild(b);
  });
  card.appendChild(tabs);

  const errBox = document.createElement('div');
  errBox.className = 'alert error hidden';
  card.appendChild(errBox);

  const form = document.createElement('form');
  form.className = 'stack';

  const fUser = makeField('Логин', 'text', 'authUsername', 'например, alex', true);
  const fPass = makeField('Пароль', 'password', 'authPassword', 'минимум 8 символов', true);
  form.append(fUser.wrap, fPass.wrap);

  let fDisplay = null;
  let fInvite = null;
  if (state.authTab === 'register') {
    fDisplay = makeField('Имя героя (опционально)', 'text', 'authDisplay', 'Как к тебе обращаться');
    form.appendChild(fDisplay.wrap);

    const needsInvite = state.authStatus && state.authStatus.has_users && state.authStatus.registration_mode === 'invite';
    if (needsInvite) {
      fInvite = makeField('Инвайт-код', 'text', 'authInvite', 'DM-XXXXXXXXXX', true);
      form.appendChild(fInvite.wrap);
    }
  }

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'primary';
  submitBtn.textContent = state.authTab === 'login' ? 'Войти в хижину' : 'Создать аккаунт';
  form.appendChild(submitBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    submitBtn.disabled = true;
    try {
      if (state.authTab === 'login') {
        const res = await apiRequest('POST', '/api/auth/login', {
          username: fUser.input.value,
          password: fPass.input.value,
        });
        setCsrfToken(res.csrf_token);
      } else {
        const tzInfo = browserTimezoneInfo();
        const res = await apiRequest('POST', '/api/auth/register', {
          username: fUser.input.value,
          password: fPass.input.value,
          display_name: fDisplay ? fDisplay.input.value : '',
          invite_code: fInvite ? fInvite.input.value : '',
          timezone: tzInfo.timezone,
          tz_offset_minutes: tzInfo.tz_offset_minutes,
        });
        setCsrfToken(res.csrf_token);
      }
      await loadDashboard(true);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  });

  card.appendChild(form);
  wrap.appendChild(card);
  appRoot.appendChild(wrap);
}

function makeField(labelText, type, id, placeholder = '', required = false) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const label = document.createElement('label');
  label.htmlFor = id;
  label.textContent = labelText;
  const input = document.createElement('input');
  input.type = type;
  input.id = id;
  input.placeholder = placeholder;
  input.required = required;
  wrap.append(label, input);
  return { wrap, input };
}

/* ==================== MAIN SHELL ==================== */
function renderShell() {
  const d = state.dashboard;
  const shell = document.createElement('div');
  shell.className = 'shell';

  // Top Navigation Bar
  const topbar = document.createElement('header');
  topbar.className = 'topbar';

  const left = document.createElement('div');
  left.className = 'topbar-left';
  const brand = document.createElement('div');
  brand.className = 'brand-title';
  brand.textContent = 'DAYMARK';
  left.appendChild(brand);

  const nav = document.createElement('nav');
  nav.className = 'nav-tabs';
  [
    { id: 'home', label: 'Главная' },
    { id: 'hero', label: 'Герой и Статы' },
    { id: 'achievements', label: 'Достижения' },
    { id: 'shop', label: 'Уютная лавка' },
    { id: 'exercises', label: 'Упражнения' },
    { id: 'settings', label: 'Настройки' },
  ].forEach((t) => {
    const b = document.createElement('button');
    b.className = 'nav-tab' + (state.tab === t.id ? ' active' : '');
    b.textContent = t.label;
    b.addEventListener('click', async () => {
      state.tab = t.id;
      if (t.id === 'hero') {
        await loadChartSeries();
      } else if (t.id === 'settings' && d.user.is_admin) {
        await loadAdminOverview();
        await loadSandboxData();
      }
      render();
    });
    nav.appendChild(b);
  });
  left.appendChild(nav);

  const right = document.createElement('div');
  right.className = 'topbar-right';
  const gameModeBtn = document.createElement('button');
  gameModeBtn.type = 'button';
  gameModeBtn.className = 'chip active';
  gameModeBtn.title = 'Вернуться в полноэкранный Игровой режим Daymark';
  gameModeBtn.textContent = '🎮 Игровой режим';
  gameModeBtn.addEventListener('click', () => switchUiMode('game', null));
  right.appendChild(gameModeBtn);
  if (d.gamification && d.gamification.shop) {
    const coinBtn = document.createElement('button');
    coinBtn.type = 'button';
    coinBtn.className = 'coin-pill mono';
    coinBtn.title = 'Баланс монет для Уютной лавки';
    coinBtn.textContent = `🪙 ${d.gamification.shop.balance}`;
    coinBtn.addEventListener('click', () => {
      state.tab = 'shop';
      render();
    });
    right.appendChild(coinBtn);
  }
  const pill = document.createElement('span');
  pill.className = 'user-pill';
  pill.textContent = d.user.display_name + (d.user.is_admin ? ' · Админ' : '');
  const logoutBtn = document.createElement('button');
  logoutBtn.textContent = 'Выйти';
  logoutBtn.addEventListener('click', async () => {
    await apiRequest('POST', '/api/auth/logout');
    state.dashboard = null;
    setCsrfToken('');
    await bootstrap();
  });
  right.append(pill, logoutBtn);

  topbar.append(left, right);
  shell.appendChild(topbar);

  // Persistent Event-Driven Dialogue Bar (stays visible across all tabs! Hosts calm balance reminder max 1/day)
  const dlg = document.createElement('div');
  dlg.className = 'dialogue-bar';
  const dlgLeft = document.createElement('div');
  const spk = document.createElement('span');
  spk.className = 'dialogue-speaker';
  spk.textContent = state.dialogueSpeaker;
  const txt = document.createElement('div');
  txt.className = 'dialogue-text';

  const rem = d.progression && d.progression.balance_reminder;
  let remDismissed = state.reminderDismissedToday;
  try {
    if (localStorage.getItem('daymark_rem_dismissed_date') === d.heatmap.today) remDismissed = true;
  } catch { /* ignore */ }
  const showRem = Boolean(rem && !remDismissed && !(d.gamification && d.gamification.sick_mode && d.gamification.sick_mode.active));
  txt.textContent = showRem ? rem.message : state.dialogueText;
  dlgLeft.append(spk, txt);

  if (showRem) {
    const remRow = document.createElement('div');
    remRow.className = 'dialogue-reminder-actions';

    const doBtn = document.createElement('button');
    doBtn.type = 'button';
    doBtn.className = 'chip emerald';
    doBtn.textContent = rem.is_timed ? `⏱ Запустить таймер (${rem.suggested_name})` : `💪 Сделать: ${rem.suggested_name}`;
    doBtn.addEventListener('click', () => {
      const targetEx = d.exercises.find((e) => e.slug === rem.suggested_slug) || d.exercises[0];
      if (!targetEx) return;
      selectExercise(targetEx);
      if (rem.is_timed) {
        startSceneTimer(targetEx);
      } else {
        navigateToSection('home', { openJournal: true, journalSubTab: 'log' }).then(() => {
          const inp = document.getElementById('logValueInput');
          if (inp) inp.focus();
        });
      }
    });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'chip';
    muteBtn.textContent = `Скрыть «${rem.muscle_name}»`;
    muteBtn.title = 'Не напоминать об этой группе мышц (можно вернуть в Настройках)';
    muteBtn.addEventListener('click', async () => {
      const cur = (d.settings && d.settings.muted_reminder_muscles) || [];
      const next = Array.from(new Set([...cur, rem.muscle_id]));
      await apiRequest('PATCH', '/api/settings', { muted_reminder_muscles: next });
      await loadDashboard(false);
      showToast(`Напоминания для «${rem.muscle_name}» скрыты.`);
    });

    const laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.className = 'chip';
    laterBtn.textContent = 'Не сегодня';
    laterBtn.addEventListener('click', () => {
      state.reminderDismissedToday = true;
      try { localStorage.setItem('daymark_rem_dismissed_date', d.heatmap.today); } catch { /* ignore */ }
      render();
    });

    remRow.append(doBtn, muteBtn, laterBtn);
    dlgLeft.appendChild(remRow);
  }

  const stageNote = document.createElement('span');
  stageNote.className = 'badge-tag';
  const lvInfo = d.progression ? d.progression.level : null;
  stageNote.textContent = lvInfo
    ? `Ур. ${lvInfo.level} · ${lvInfo.era_title} · ${d.user.timezone}`
    : `${d.user.timezone}`;
  dlg.append(dlgLeft, stageNote);
  shell.appendChild(dlg);

  // Active Tab View (Extended Dashboard Mode)
  if (state.tab === 'home') {
    shell.appendChild(renderHomeTab());
  } else if (state.tab === 'hero') {
    shell.appendChild(renderHeroStatsTab());
  } else if (state.tab === 'achievements') {
    shell.appendChild(renderAchievementsTab(d, state, buildAchievementsHandlers()));
  } else if (state.tab === 'shop') {
    shell.appendChild(renderCozyShopTab(d, buildShopHandlers()));
  } else if (state.tab === 'exercises') {
    shell.appendChild(renderExercisesTab());
  } else {
    shell.appendChild(renderSettingsTab());
  }

  appRoot.appendChild(shell);
}

function buildAchievementsHandlers() {
  return {
    onChangeSubTab: (sub) => { state.achSubTab = sub; refreshDrawerOrPage(); },
    onChangeCategory: (cat) => { state.achCategory = cat; refreshDrawerOrPage(); },
    onToggleLadder: (lid) => {
      if (state.expandedLadders.has(lid)) state.expandedLadders.delete(lid);
      else state.expandedLadders.add(lid);
      refreshDrawerOrPage();
    },
    onTogglePin: async (achId, pin) => {
      try {
        await apiRequest('POST', '/api/achievements/pin', { achievement_id: achId, pin });
        await loadDashboard(false);
        showToast(pin ? 'Достижение закреплено в витрине!' : 'Достижение убрано из витрины.');
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onToggleTrainingView: async (enabled) => {
      try {
        await apiRequest('PATCH', '/api/equipment', { training_view: enabled });
        await loadDashboard(false);
        showToast(enabled ? 'Включён тренировочный вид.' : 'Тренировочный вид выключен.');
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onEquipGear: async (slot, itemId) => {
      try {
        await apiRequest('PATCH', '/api/equipment', { slot, item_id: itemId });
        await loadDashboard(false);
        showToast(itemId ? 'Снаряжение надето!' : 'Снаряжение снято.');
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onMountRelic: async (relicId) => {
      try {
        await apiRequest('PATCH', '/api/equipment', { wall_relic_id: relicId });
        await loadDashboard(false);
        showToast(relicId ? 'Реликвия установлена на почётный стенд!' : 'Стенд трофеев освобождён.');
      } catch (err) {
        showToast(err.message, true);
      }
    },
  };
}

function buildShopHandlers() {
  return {
    onBuyShopItem: async (itemId) => {
      try {
        await apiRequest('POST', '/api/shop/buy', { item_id: itemId });
        soundEngine.playCoin();
        await loadDashboard(false);
        showToast('Покупка добавлена в твой уютный мир!');
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onToggleShopItem: async (itemId, equipped) => {
      try {
        await apiRequest('PATCH', '/api/shop/toggle', { item_id: itemId, equipped });
        await loadDashboard(false);
        showToast(equipped ? 'Предмет установлен.' : 'Предмет убран в сундук.');
      } catch (err) {
        showToast(err.message, true);
      }
    },
  };
}

async function performLogout() {
  await apiRequest('POST', '/api/auth/logout');
  state.dashboard = null;
  state.gameDrawer = null;
  state.audioMenuOpen = false;
  setCsrfToken('');
  await bootstrap();
}

async function toggleSickModeAction() {
  const d = state.dashboard;
  if (!d) return;
  const sickActive = Boolean(d.gamification && d.gamification.sick_mode && d.gamification.sick_mode.active);
  try {
    await apiRequest('POST', '/api/sick-mode', { active: !sickActive });
    await loadDashboard(false);
    updateDialogueByRealState();
    render();
    showToast(!sickActive
      ? 'Включён режим восстановления с чаем. Береги себя!'
      : 'Режим восстановления выключен. С возвращением!');
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderGameDrawerOnly() {
  const root = document.getElementById('gameDrawerRoot');
  if (!root || !state.dashboard) return;
  renderGameDrawer(root, {
    d: state.dashboard,
    state,
    onCloseDrawer: () => {
      state.gameDrawer = null;
      renderGameDrawerOnly();
    },
    onOpenDrawer: (id) => navigateToSection(id),
    onSwitchUiMode: (mode, sec) => switchUiMode(mode, sec),
    onRenderDrawerContent: (id) => renderGameDrawerContent(id),
    onQuickExerciseTap: (ex) => {
      selectExercise(ex);
      navigateToSection('journal', { journalSubTab: 'log' });
    },
    onLogout: performLogout,
  });
}

function renderGameDrawerContent(drawerId) {
  const d = state.dashboard;
  if (!d) return null;
  if (drawerId === 'journal') return renderJournalDrawerContent();
  if (drawerId === 'hero') return renderHeroDrawerContent();
  if (drawerId === 'achievements') return renderAchievementsTab(d, state, buildAchievementsHandlers());
  if (drawerId === 'shop') return renderCozyShopTab(d, buildShopHandlers());
  if (drawerId === 'exercises') return renderExercisesTab();
  if (drawerId === 'settings') return renderSettingsTab();
  return null;
}

function renderJournalDrawerContent() {
  const d = state.dashboard;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  const subTabs = document.createElement('div');
  subTabs.className = 'drawer-subtabs';
  [
    { id: 'log', label: '✍️ Запись и День' },
    { id: 'calendar', label: '📅 Карта и Итоги' },
    { id: 'quests', label: '📜 Квесты' },
  ].forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'drawer-subtab' + (state.journalSubTab === t.id ? ' active' : '');
    b.textContent = t.label;
    b.addEventListener('click', () => {
      state.journalSubTab = t.id;
      renderGameDrawerOnly();
    });
    subTabs.appendChild(b);
  });
  wrap.appendChild(subTabs);

  if (state.journalSubTab === 'log') {
    wrap.appendChild(renderQuickLogCard());
    wrap.appendChild(renderDayLogsCard());
  } else if (state.journalSubTab === 'calendar') {
    wrap.appendChild(renderHeatmapSectionCard());
    wrap.appendChild(renderSummaryRhythmCard());
    wrap.appendChild(renderAllTimeTotalsCard());
  } else {
    if (d.gamification) {
      wrap.appendChild(renderWeeklyQuestsCard(d.gamification));
      wrap.appendChild(
        renderAlmostReadyCard(d.gamification, () => {
          navigateToSection('achievements', { achSubTab: 'ladders' });
        })
      );
    }
    wrap.appendChild(renderSummaryRhythmCard());
  }
  return wrap;
}

function renderHeroDrawerContent() {
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  const subTabs = document.createElement('div');
  subTabs.className = 'drawer-subtabs';
  [
    { id: 'muscles', label: '💪 Форма и Мышцы' },
    { id: 'charts', label: '📈 Графики и Профиль' },
  ].forEach((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'drawer-subtab' + (state.heroSubTab === t.id ? ' active' : '');
    b.textContent = t.label;
    b.addEventListener('click', async () => {
      state.heroSubTab = t.id;
      if (t.id === 'charts' && state.chartExerciseId && !state.chartSeries) {
        await loadChartSeries();
      }
      renderGameDrawerOnly();
    });
    subTabs.appendChild(b);
  });
  wrap.appendChild(subTabs);
  wrap.appendChild(renderHeroStatsTab(state.heroSubTab));
  return wrap;
}

function refreshGameAudioPopoverDom() {
  const pop = document.getElementById('gameAudioPopover');
  const btn = document.querySelector('.game-audio-wrap .game-hud-btn');
  const d = state.dashboard;
  if (!pop || !d) return;
  const sndEnabled = Boolean(d.settings && d.settings.sound_enabled);
  if (btn) {
    btn.textContent = sndEnabled ? '🔊' : '🔇';
    btn.classList.toggle('on', sndEnabled);
    btn.classList.toggle('active', state.audioMenuOpen);
  }
  pop.classList.toggle('hidden', !state.audioMenuOpen);
  buildAudioPopoverContent(pop, {
    sndEnabled,
    audioPrefs: soundEngine.getPrefs(),
    onToggleSound: async () => {
      const next = !sndEnabled;
      soundEngine.setEnabled(next, true);
      if (next) soundEngine.playLog();
      d.settings.sound_enabled = next;
      refreshGameAudioPopoverDom();
      try {
        await apiRequest('PATCH', '/api/settings', { sound_enabled: next });
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onToggleAmbient: async () => {
      const curPrefs = soundEngine.getPrefs();
      const nextAmb = !curPrefs.ambient;
      if (!d.settings.sound_enabled && nextAmb) {
        soundEngine.setEnabled(true, true);
        d.settings.sound_enabled = true;
        await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      }
      soundEngine.setAmbientEnabled(nextAmb, true);
      refreshGameAudioPopoverDom();
    },
    onSetAmbientVolume: (v) => {
      soundEngine.unlockFromGesture();
      soundEngine.setAmbientVolume(v);
    },
    onToggleMusic: async () => {
      const curPrefs = soundEngine.getPrefs();
      const nextMus = !curPrefs.music;
      if (!d.settings.sound_enabled && nextMus) {
        soundEngine.setEnabled(true, true);
        d.settings.sound_enabled = true;
        await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      }
      soundEngine.setMusicEnabled(nextMus, true);
      refreshGameAudioPopoverDom();
    },
    onSetMusicVolume: (v) => {
      soundEngine.unlockFromGesture();
      soundEngine.setMusicVolume(v);
    },
    onNextTrack: () => {
      const tr = soundEngine.nextTrack();
      showToast(`🎵 Композиция: ${tr.name}`);
      refreshGameAudioPopoverDom();
    },
  });
}

function buildGameShellContext() {
  const d = state.dashboard;
  const env = currentWorldEnv();
  return {
    d,
    state,
    env,
    soundEngine,
    makeLivePortraitCanvas,
    stageRingColor,
    mountWorldBox: (box) => mountLivingWorldCanvas(box),
    onSwitchLocation: (locKey) => switchWorldLocation(locKey),
    onSwitchUiMode: (mode, sec) => switchUiMode(mode, sec),
    onToggleSound: async () => {
      const next = !Boolean(d.settings && d.settings.sound_enabled);
      soundEngine.setEnabled(next, true);
      if (next) soundEngine.playLog();
      d.settings.sound_enabled = next;
      refreshGameAudioPopoverDom();
      try {
        await apiRequest('PATCH', '/api/settings', { sound_enabled: next });
      } catch (err) {
        showToast(err.message, true);
      }
    },
    onToggleAmbient: async () => {
      const nextAmb = !soundEngine.getPrefs().ambient;
      if (!d.settings.sound_enabled && nextAmb) {
        soundEngine.setEnabled(true, true);
        d.settings.sound_enabled = true;
        await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      }
      soundEngine.setAmbientEnabled(nextAmb, true);
      refreshGameAudioPopoverDom();
    },
    onSetAmbientVolume: (v) => {
      soundEngine.unlockFromGesture();
      soundEngine.setAmbientVolume(v);
    },
    onToggleMusic: async () => {
      const nextMus = !soundEngine.getPrefs().music;
      if (!d.settings.sound_enabled && nextMus) {
        soundEngine.setEnabled(true, true);
        d.settings.sound_enabled = true;
        await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      }
      soundEngine.setMusicEnabled(nextMus, true);
      refreshGameAudioPopoverDom();
    },
    onSetMusicVolume: (v) => {
      soundEngine.unlockFromGesture();
      soundEngine.setMusicVolume(v);
    },
    onNextTrack: () => {
      const tr = soundEngine.nextTrack();
      showToast(`🎵 Композиция: ${tr.name}`);
      refreshGameAudioPopoverDom();
    },
    onToggleSickMode: toggleSickModeAction,
    onOpenDrawer: (id) => navigateToSection(id),
    onCloseDrawer: () => {
      state.gameDrawer = null;
      renderGameDrawerOnly();
    },
    onToggleAudioMenu: (forceVal) => {
      state.audioMenuOpen = typeof forceVal === 'boolean' ? forceVal : !state.audioMenuOpen;
      refreshGameAudioPopoverDom();
    },
    onReminderDo: (rem) => {
      const targetEx = d.exercises.find((e) => e.slug === rem.suggested_slug) || d.exercises[0];
      if (!targetEx) return;
      selectExercise(targetEx);
      if (rem.is_timed) {
        startSceneTimer(targetEx);
      } else {
        navigateToSection('journal', { journalSubTab: 'log' }).then(() => {
          const inp = document.getElementById('logValueInput');
          if (inp) inp.focus();
        });
      }
    },
    onReminderMute: async (rem) => {
      const cur = (d.settings && d.settings.muted_reminder_muscles) || [];
      const next = Array.from(new Set([...cur, rem.muscle_id]));
      await apiRequest('PATCH', '/api/settings', { muted_reminder_muscles: next });
      await loadDashboard(false);
      showToast(`Напоминания для «${rem.muscle_name}» скрыты.`);
    },
    onReminderLater: () => {
      state.reminderDismissedToday = true;
      try { localStorage.setItem('daymark_rem_dismissed_date', d.heatmap.today); } catch { /* ignore */ }
      render();
    },
    onRenderDrawerContent: (id) => renderGameDrawerContent(id),
    onQuickExerciseTap: (ex) => {
      selectExercise(ex);
      navigateToSection('journal', { journalSubTab: 'log' });
    },
    onLogout: performLogout,
  };
}

function renderGameModeShell() {
  const shell = renderGameShell(buildGameShellContext());
  appRoot.appendChild(shell);
}

/* ==================== TAB 1: HOME ==================== */
function renderSummaryRhythmCard() {
  const d = state.dashboard;
  const h = d.heatmap;
  const summaryCard = document.createElement('section');
  summaryCard.className = 'card';

  const tiles = document.createElement('div');
  tiles.className = 'hero-summary';

  const freezeSub = h.streak.current === 0
    ? 'Начни серию сегодня · щит на 1 пропуск готов'
    : (h.streak.freeze_available
      ? '🛡 Щит на 1 случайный пропуск готов'
      : `🛡 Щит восст.: ещё ${h.streak.days_until_freeze} акт. дн.`);
  const pop = h.totals.most_popular_exercise;
  const popVal = pop ? pop.name : '—';
  const popSub = pop ? `${formatUnit(pop.total, pop.unit)} · ${pop.sets} подх.` : 'Сделай первый подход';
  const cat = h.totals.category_totals || {};
  const globalSubParts = [];
  if (cat.pushups) globalSubParts.push(`Отж.: ${cat.pushups}`);
  if (cat.squats) globalSubParts.push(`Прис.: ${cat.squats}`);
  if (cat.pullups) globalSubParts.push(`Подт.: ${cat.pullups}`);
  if (cat.grip) globalSubParts.push(`Хват: ${cat.grip}`);
  if (h.totals.total_seconds) globalSubParts.push(`Статика: ${formatUnit(h.totals.total_seconds, 'seconds')}`);

  tiles.append(
    makeStatTile('Текущий стрик', `${h.streak.current} дн.`, freezeSub, 'accent'),
    makeStatTile('Всего сделано', `${h.totals.total_reps || 0} повт.`, globalSubParts.join(' · ') || `Подходов: ${h.totals.total_sets}`, 'emerald'),
    makeStatTile('Всего подходов', String(h.totals.total_sets), `Активных дней: ${h.totals.active_days} · Лучший стрик: ${h.streak.best} дн.`),
    makeStatTile('Любимое упражнение', popVal, popSub)
  );
  summaryCard.appendChild(tiles);

  const rhythmRow = document.createElement('div');
  rhythmRow.className = 'rhythm-row';
  const rLabel = document.createElement('span');
  rLabel.className = 'small muted';
  rLabel.textContent = 'Ритм сегодняшнего дня:';
  const rPills = document.createElement('div');
  rPills.className = 'rhythm-pills';
  [
    { key: 'morning', label: '🌅 Утро' },
    { key: 'afternoon', label: '☀️ День' },
    { key: 'evening', label: '🌙 Вечер' },
  ].forEach((slot) => {
    const p = document.createElement('span');
    p.className = 'rhythm-pill' + (h.rhythm[slot.key] ? ' done' : '');
    p.textContent = slot.label + (h.rhythm[slot.key] ? ' ✓' : '');
    rPills.appendChild(p);
  });
  const rhythmRight = document.createElement('div');
  rhythmRight.className = 'inline-row';
  rhythmRight.appendChild(rPills);

  const sickActive = Boolean(d.gamification && d.gamification.sick_mode && d.gamification.sick_mode.active);
  const sickBtn = document.createElement('button');
  sickBtn.type = 'button';
  sickBtn.className = 'chip' + (sickActive ? ' sick-active' : '');
  sickBtn.textContent = sickActive ? '☕ Восстанавливаюсь ✓' : '☕ Приболел / Отдых';
  sickBtn.title = 'Режим восстановления с чаем: календарь остаётся честным, серия бережно на паузе.';
  sickBtn.addEventListener('click', toggleSickModeAction);
  rhythmRight.appendChild(sickBtn);

  rhythmRow.append(rLabel, rhythmRight);
  summaryCard.appendChild(rhythmRow);
  return summaryCard;
}

function renderHeatmapSectionCard() {
  const d = state.dashboard;
  const h = d.heatmap;
  const hmCard = document.createElement('section');
  hmCard.className = 'card';
  const palId = d.settings.heatmap_palette || 'emerald';
  const pal = (d.catalog.heatmap_palettes[palId] || d.catalog.heatmap_palettes.emerald).colors;
  renderHeatmapCard(hmCard, {
    heatmap: h,
    paletteColors: pal,
    viewMode: state.hmView,
    expandedMode: state.hmExpandedMode,
    selectedDate: state.selectedDate,
    onChangeView: (v) => { state.hmView = v; refreshDrawerOrPage(); },
    onChangeSpan: async (sp) => { state.hmExpandedMode = sp; await loadDashboard(); },
    onChangeYear: async (yr) => { state.hmYear = yr; await loadDashboard(); },
    onSelectDate: async (dateStr) => {
      state.selectedDate = dateStr;
      state.dayLogsExpanded = false;
      const res = await apiRequest('GET', `/api/logs?date=${encodeURIComponent(dateStr)}`);
      state.selectedDateLogs = res.logs;
      if (isGameMode() && state.gameDrawer === 'journal') {
        state.journalSubTab = 'log';
        renderGameDrawerOnly();
      } else {
        refreshDrawerOrPage();
      }
    },
  });
  return hmCard;
}

function renderHomeTab() {
  const d = state.dashboard;
  const p = d.progression;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  // RPG Hero Status Strip (Level, XP, Era, Tonus, Locations)
  if (p) {
    wrap.appendChild(renderHeroRpgBanner(p, d.user));
  }

  // Stage 4 Living HD 960x540 World Window + Atmospheric Audio Bar
  wrap.appendChild(renderLivingWorldCard());

  // Hero Summary & Rhythm Card
  wrap.appendChild(renderSummaryRhythmCard());

  // Two-column main grid:
  // Left = Quick Log + Exercise Totals + Almost Ready (never pushed down by right column!)
  // Right = Heatmap + Collapsible Selected Day Logs + Weekly Mini-Quests
  const grid = document.createElement('div');
  grid.className = 'grid-main';

  const leftCol = document.createElement('div');
  leftCol.className = 'stack';
  leftCol.appendChild(renderQuickLogCard());
  leftCol.appendChild(renderAllTimeTotalsCard());
  if (d.gamification) {
    leftCol.appendChild(
      renderAlmostReadyCard(d.gamification, () => {
        navigateToSection('achievements', { achSubTab: 'ladders' });
      })
    );
  }

  const rightCol = document.createElement('div');
  rightCol.className = 'stack';
  rightCol.appendChild(renderHeatmapSectionCard());
  rightCol.appendChild(renderDayLogsCard());
  if (d.gamification) {
    rightCol.appendChild(renderWeeklyQuestsCard(d.gamification));
  }

  grid.append(leftCol, rightCol);
  wrap.appendChild(grid);
  return wrap;
}

function makeStatTile(label, value, sub, valClass = '') {
  const t = document.createElement('div');
  t.className = 'stat-tile';
  const l = document.createElement('span');
  l.className = 'stat-label';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = 'stat-value' + (valClass ? ` ${valClass}` : '');
  v.textContent = value;
  const s = document.createElement('span');
  s.className = 'stat-sub';
  s.textContent = sub;
  t.append(l, v, s);
  return t;
}

function renderQuickLogCard() {
  const d = state.dashboard;
  const card = document.createElement('section');
  card.className = 'card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Записать подход';
  const libBtn = document.createElement('button');
  libBtn.className = 'chip';
  libBtn.textContent = '+ Библиотека / Своё';
  libBtn.addEventListener('click', () => { navigateToSection('exercises'); });
  head.append(title, libBtn);
  card.appendChild(head);

  const activeEx = d.exercises.filter((e) => e.is_active);
  const selectedEx = d.exercises.find((e) => e.id === state.selectedExerciseId) || activeEx[0] || d.exercises[0];

  // Active exercise chips
  const chips = document.createElement('div');
  chips.className = 'exercise-chips';
  activeEx.forEach((ex) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'exercise-chip' + (selectedEx && ex.id === selectedEx.id ? ' active' : '');
    const nm = document.createElement('span');
    nm.textContent = ex.name;
    b.appendChild(nm);
    if (ex.last_value !== null) {
      const lb = document.createElement('span');
      lb.className = 'last-badge';
      lb.textContent = ex.unit === 'seconds' ? `${ex.last_value}с` : `${ex.last_value}`;
      b.appendChild(lb);
    }
    b.addEventListener('click', () => {
      selectExercise(ex);
      refreshDrawerOrPage();
    });
    chips.appendChild(b);
  });
  card.appendChild(chips);

  if (!selectedEx) {
    const empty = document.createElement('div');
    empty.className = 'muted small';
    empty.textContent = 'Активируйте хотя бы одно упражнение во вкладке «Упражнения».';
    card.appendChild(empty);
    return card;
  }

  // Built-in Stopwatch for timed exercises (plank, hang, wall sit)
  if (selectedEx.unit === 'seconds') {
    const sw = document.createElement('div');
    sw.className = 'stopwatch-box';
    const left = document.createElement('div');
    const swLbl = document.createElement('div');
    swLbl.className = 'small muted';
    swLbl.textContent = 'Встроенный секундомер';
    const swTime = document.createElement('div');
    swTime.id = 'swDisplay';
    swTime.className = 'stopwatch-time mono';
    swTime.textContent = formatStopwatch(state.swElapsedSec);
    left.append(swLbl, swTime);

    const swBtns = document.createElement('div');
    swBtns.className = 'inline-row';
    const toggleSw = document.createElement('button');
    toggleSw.type = 'button';
    toggleSw.className = state.swRunning ? 'danger' : 'emerald';
    toggleSw.textContent = state.swRunning ? 'Стоп → в поле' : 'Старт';
    toggleSw.addEventListener('click', () => {
      if (state.swRunning) {
        stopStopwatch(true);
        refreshDrawerOrPage();
      } else {
        startStopwatch();
      }
    });
    const resetSw = document.createElement('button');
    resetSw.type = 'button';
    resetSw.textContent = 'Сброс';
    resetSw.addEventListener('click', resetStopwatch);
    const sceneTimerBtn = document.createElement('button');
    sceneTimerBtn.type = 'button';
    sceneTimerBtn.className = 'primary';
    sceneTimerBtn.textContent = '⏱ На сцене';
    sceneTimerBtn.title = 'Запустить таймер прямо на сцене: герой будет держать позу всё время отсчёта!';
    sceneTimerBtn.addEventListener('click', () => startSceneTimer(selectedEx));
    swBtns.append(toggleSw, resetSw, sceneTimerBtn);
    sw.append(left, swBtns);
    card.appendChild(sw);
  }

  // Grip Expander specialized inputs: resistance (kg) + Left hand + Right hand reps!
  if (selectedEx.category === 'grip') {
    const gGrid = document.createElement('div');
    gGrid.className = 'gripper-inputs-grid';

    const fKg = makeField('Жёсткость (кг)', 'number', 'logGripKg');
    fKg.input.min = '1';
    fKg.input.max = '300';
    fKg.input.step = '1';
    fKg.input.value = String(state.logKg || 40);
    fKg.input.addEventListener('input', () => {
      const n = Number(fKg.input.value);
      if (!Number.isNaN(n) && n > 0) state.logKg = n;
    });

    const fL = makeField('Левая рука (раз)', 'number', 'logGripLeft');
    fL.input.min = '0';
    fL.input.max = '50000';
    fL.input.value = String(state.logRepsLeft);
    const fR = makeField('Правая рука (раз)', 'number', 'logGripRight');
    fR.input.min = '0';
    fR.input.max = '50000';
    fR.input.value = String(state.logRepsRight);

    const syncGripTotal = () => {
      state.logRepsLeft = Math.max(0, Number(fL.input.value) || 0);
      state.logRepsRight = Math.max(0, Number(fR.input.value) || 0);
      state.logValue = state.logRepsLeft + state.logRepsRight;
      const tot = document.getElementById('logValueInput');
      if (tot) tot.value = String(state.logValue);
    };
    fL.input.addEventListener('input', syncGripTotal);
    fR.input.addEventListener('input', syncGripTotal);

    gGrid.append(fKg.wrap, fL.wrap, fR.wrap);
    card.appendChild(gGrid);
  }

  // Value input with -5 / -1 / +1 / +5 buttons
  const valField = document.createElement('div');
  valField.className = 'field';
  const vLabel = document.createElement('label');
  vLabel.htmlFor = 'logValueInput';
  vLabel.textContent = selectedEx.unit === 'seconds'
    ? 'Время (в секундах)'
    : (selectedEx.category === 'grip' ? 'Итого сжатий (обе руки)' : 'Количество повторений');
  const stepper = document.createElement('div');
  stepper.className = 'value-stepper';

  const stepVals = selectedEx.unit === 'seconds' ? [-15, -5, 5, 15] : [-5, -1, 1, 5];
  const valInput = document.createElement('input');
  valInput.type = 'number';
  valInput.id = 'logValueInput';
  valInput.min = '1';
  valInput.step = '1';
  valInput.value = String(state.logValue);
  valInput.addEventListener('input', () => {
    const n = Number(valInput.value);
    if (!Number.isNaN(n)) state.logValue = n;
  });

  function makeStepBtn(delta) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = delta > 0 ? `+${delta}` : String(delta);
    b.addEventListener('click', () => {
      state.logValue = Math.max(1, (Number(valInput.value) || 0) + delta);
      valInput.value = String(state.logValue);
    });
    return b;
  }

  stepper.append(makeStepBtn(stepVals[0]), makeStepBtn(stepVals[1]), valInput, makeStepBtn(stepVals[2]), makeStepBtn(stepVals[3]));
  valField.append(vLabel, stepper);
  card.appendChild(valField);

  // Manual Time & Date override (for logging morning sets later!)
  const timeWrap = document.createElement('div');
  timeWrap.className = 'stack';
  timeWrap.style.gap = '7px';
  const timeRow = document.createElement('div');
  timeRow.className = 'inline-row';

  const timeToggle = document.createElement('button');
  timeToggle.type = 'button';
  timeToggle.className = 'chip' + (state.useCustomTime ? ' active' : '');
  timeToggle.textContent = state.useCustomTime ? '🕒 Другое время: Вкл' : '🕒 Указать другое время / утро';
  timeToggle.addEventListener('click', () => {
    state.useCustomTime = !state.useCustomTime;
    if (state.useCustomTime && !state.customDateTime) {
      state.customDateTime = localDateTimeString(0, 7, 30);
    }
    refreshDrawerOrPage();
  });
  timeRow.appendChild(timeToggle);
  timeWrap.appendChild(timeRow);

  if (state.useCustomTime) {
    const presets = document.createElement('div');
    presets.className = 'inline-row';
    [
      { label: 'Сегодня утром (07:30)', fn: () => localDateTimeString(0, 7, 30) },
      { label: 'Сегодня днём (13:30)', fn: () => localDateTimeString(0, 13, 30) },
      { label: 'Вчера вечером (20:30)', fn: () => localDateTimeString(1, 20, 30) },
    ].forEach((pr) => {
      const pb = document.createElement('button');
      pb.type = 'button';
      pb.className = 'chip';
      pb.textContent = pr.label;
      pb.addEventListener('click', () => {
        state.customDateTime = pr.fn();
        refreshDrawerOrPage();
      });
      presets.appendChild(pb);
    });
    const dtInput = document.createElement('input');
    dtInput.type = 'datetime-local';
    dtInput.value = state.customDateTime || localDateTimeString(0);
    dtInput.addEventListener('change', () => { state.customDateTime = dtInput.value; });
    timeWrap.append(presets, dtInput);
  }
  card.appendChild(timeWrap);

  // Optional RPE & Note
  const rpeRow = document.createElement('div');
  rpeRow.className = 'inline-row';
  const rpeLbl = document.createElement('span');
  rpeLbl.className = 'small muted';
  rpeLbl.textContent = 'Ощущение:';
  rpeRow.appendChild(rpeLbl);
  [
    { id: 'easy', label: '😌 Легко' },
    { id: 'normal', label: '💪 Норм' },
    { id: 'hard', label: '🔥 На пределе' },
  ].forEach((r) => {
    const rb = document.createElement('button');
    rb.type = 'button';
    rb.className = 'chip' + (state.logRpe === r.id ? ' active' : '');
    rb.textContent = r.label;
    rb.addEventListener('click', () => {
      state.logRpe = state.logRpe === r.id ? '' : r.id;
      refreshDrawerOrPage();
    });
    rpeRow.appendChild(rb);
  });
  card.appendChild(rpeRow);

  const noteInput = document.createElement('input');
  noteInput.type = 'text';
  noteInput.maxLength = 280;
  noteInput.placeholder = 'Короткая заметка (необязательно)...';
  noteInput.value = state.logNote;
  noteInput.addEventListener('input', () => { state.logNote = noteInput.value; });
  card.appendChild(noteInput);

  // Typo confirmation banner if triggered
  if (state.pendingTypoPayload) {
    const warn = document.createElement('div');
    warn.className = 'alert warn stack';
    const wText = document.createElement('div');
    wText.textContent = state.pendingTypoPayload.message;
    const wBtns = document.createElement('div');
    wBtns.className = 'inline-row';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'primary';
    confirmBtn.textContent = 'Да, число верное — сохранить';
    confirmBtn.addEventListener('click', () => submitLog(selectedEx, true));
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Исправить';
    cancelBtn.addEventListener('click', () => { state.pendingTypoPayload = null; render(); });
    wBtns.append(confirmBtn, cancelBtn);
    warn.append(wText, wBtns);
    card.appendChild(warn);
  }

  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'primary';
  saveBtn.disabled = Boolean(state.isSubmittingLog);
  saveBtn.textContent = state.isSubmittingLog ? 'Сохранение...' : `Сохранить: ${selectedEx.name}`;
  saveBtn.addEventListener('click', () => submitLog(selectedEx, false));
  card.appendChild(saveBtn);

  return card;
}

async function submitLog(selectedEx, confirmTypo, overridePayload = null) {
  if (state.isSubmittingLog) return;
  state.isSubmittingLog = true;
  stopStopwatch(false);
  soundEngine.unlockFromGesture();
  const env = currentWorldEnv();
  const payload = {
    exercise_id: selectedEx.id,
    value: overridePayload && overridePayload.value !== undefined ? Number(overridePayload.value) : Number(state.logValue),
    rpe: overridePayload ? (overridePayload.rpe || '') : state.logRpe,
    note: overridePayload ? (overridePayload.note || '') : state.logNote.trim(),
    season: env.season,
    weather_code: env.weather,
    location: (state.dashboard && state.dashboard.settings && state.dashboard.settings.active_location) || 'room',
    confirm_typo: confirmTypo,
  };
  if (selectedEx.category === 'grip') {
    const kg = overridePayload && overridePayload.resistance_kg !== undefined ? overridePayload.resistance_kg : state.logKg;
    const rl = overridePayload && overridePayload.reps_left !== undefined ? overridePayload.reps_left : state.logRepsLeft;
    const rr = overridePayload && overridePayload.reps_right !== undefined ? overridePayload.reps_right : state.logRepsRight;
    if (kg) payload.resistance_kg = Number(kg);
    payload.reps_left = Number(rl) || 0;
    payload.reps_right = Number(rr) || 0;
    if (!payload.value) payload.value = payload.reps_left + payload.reps_right;
  }
  if (!overridePayload && state.useCustomTime && state.customDateTime) {
    payload.performed_at = state.customDateTime;
  }

  const prevLevel = (state.dashboard && state.dashboard.progression && state.dashboard.progression.level)
    ? state.dashboard.progression.level.level
    : 1;
  const animKind = selectedEx.anim || 'pushup';

  try {
    const res = await apiRequest('POST', '/api/logs', payload);
    state.pendingTypoPayload = null;
    state.logNote = '';
    state.logRpe = '';
    state.swElapsedSec = 0;
    state.selectedDate = res.log.local_date;
    await loadDashboard(false);
    const newLevel = (state.dashboard && state.dashboard.progression && state.dashboard.progression.level)
      ? state.dashboard.progression.level.level
      : prevLevel;
    const skipAnim = Boolean(overridePayload && overridePayload.skipAnim);
    if (skipAnim) {
      state.pendingWorkoutAnim = newLevel > prevLevel
        ? { mode: 'celebrate', followUp: null }
        : null;
    } else {
      state.pendingWorkoutAnim = newLevel > prevLevel
        ? { mode: animKind, followUp: 'celebrate' }
        : { mode: animKind, followUp: null };
    }
    updateDialogueByRealState('logged', res.log);
    render();
    if (res.newly_unlocked && res.newly_unlocked.length) {
      soundEngine.playAchievement();
    } else if (res.log.was_pr) {
      soundEngine.playPr();
    } else {
      soundEngine.playLog();
    }
    showToast(res.log.was_pr
      ? `Новый рекорд! ${res.log.exercise_name}: ${formatUnit(res.log.value, res.log.unit)}`
      : `Записано: ${res.log.exercise_name} (${formatUnit(res.log.value, res.log.unit)})`);
    (res.newly_unlocked || []).forEach((ach) => showAchievementToast(toastRoot, ach));
    if (res.newly_completed_quests && res.newly_completed_quests.length) {
      showToast(`🎯 Недельный квест выполнен! +${res.newly_completed_quests.length * 60} XP · +${res.newly_completed_quests.length * 45} 🪙`);
    }
  } catch (err) {
    if (err.status === 422 && err.data && err.data.code === 'typo_confirmation_required') {
      state.pendingTypoPayload = { message: err.message };
      refreshDrawerOrPage();
    } else {
      showToast(err.message, true);
    }
  } finally {
    state.isSubmittingLog = false;
  }
}

function renderAllTimeTotalsCard() {
  const totals = state.dashboard.heatmap.totals;
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Счётчики за всё время';
  card.appendChild(title);

  if (!totals.exercises.length) {
    const p = document.createElement('div');
    p.className = 'muted small';
    p.textContent = 'Пока нет записанных подходов — здесь появятся твои суммарные повторения и личные рекорды.';
    card.appendChild(p);
    return card;
  }

  const list = document.createElement('div');
  list.className = 'log-list';
  totals.exercises.forEach((ex) => {
    const row = document.createElement('div');
    row.className = 'log-item';
    const left = document.createElement('div');
    left.className = 'log-main';
    const nm = document.createElement('div');
    nm.className = 'log-title';
    nm.textContent = ex.name;
    const meta = document.createElement('div');
    meta.className = 'log-meta';
    meta.textContent = `Подходов: ${ex.sets} · Лучший подход: ${formatUnit(ex.best_set, ex.unit)}`;
    left.append(nm, meta);

    const val = document.createElement('div');
    val.style.fontWeight = '800';
    val.style.color = 'var(--accent)';
    val.textContent = formatUnit(ex.total, ex.unit);
    row.append(left, val);
    list.appendChild(row);
  });
  card.appendChild(list);
  return card;
}

function renderDayLogsCard() {
  const card = document.createElement('section');
  card.className = 'card';

  const logs = state.selectedDateLogs || [];
  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  const isToday = state.selectedDate === state.dashboard.heatmap.today;
  title.textContent = isToday ? `Записи за сегодня (${state.selectedDate})` : `Записи за ${state.selectedDate}`;
  head.appendChild(title);

  const headActions = document.createElement('div');
  headActions.className = 'inline-row';
  if (logs.length > 0) {
    const countBadge = document.createElement('span');
    countBadge.className = 'chip muted';
    countBadge.style.cursor = 'default';
    countBadge.textContent = `${logs.length} подх.`;
    headActions.appendChild(countBadge);
  }
  if (logs.length > 2) {
    const toggleTopBtn = document.createElement('button');
    toggleTopBtn.type = 'button';
    toggleTopBtn.className = 'chip';
    toggleTopBtn.textContent = state.dayLogsExpanded ? 'Свернуть ▴' : 'Развернуть ▾';
    toggleTopBtn.addEventListener('click', () => {
      state.dayLogsExpanded = !state.dayLogsExpanded;
      render();
    });
    headActions.appendChild(toggleTopBtn);
  }
  if (!isToday) {
    const todayBtn = document.createElement('button');
    todayBtn.type = 'button';
    todayBtn.className = 'chip';
    todayBtn.textContent = 'Сегодня';
    todayBtn.addEventListener('click', () => {
      state.selectedDate = state.dashboard.heatmap.today;
      state.selectedDateLogs = state.dashboard.today_logs;
      state.dayLogsExpanded = false;
      refreshDrawerOrPage();
    });
    headActions.appendChild(todayBtn);
  }
  head.appendChild(headActions);
  card.appendChild(head);

  if (!logs.length) {
    const empty = document.createElement('div');
    empty.className = 'muted small';
    empty.textContent = 'В этот день записей нет.';
    card.appendChild(empty);
    return card;
  }

  const list = document.createElement('div');
  list.className = 'log-list day-logs-list' + (state.dayLogsExpanded ? ' expanded' : ' collapsed');
  logs.forEach((log) => {
    const item = document.createElement('div');
    item.className = 'log-item';

    const main = document.createElement('div');
    main.className = 'log-main';

    const top = document.createElement('div');
    top.className = 'log-title';
    const nameEl = document.createElement('span');
    nameEl.textContent = `${log.exercise_name} — ${formatUnit(log.value, log.unit)}`;
    top.appendChild(nameEl);
    if (log.was_pr) {
      const pr = document.createElement('span');
      pr.className = 'badge-pr';
      pr.textContent = 'PR';
      top.appendChild(pr);
    }
    main.appendChild(top);

    const meta = document.createElement('div');
    meta.className = 'log-meta';
    const parts = [
      `${TOD_RU[log.time_of_day] || log.time_of_day} (${String(log.local_hour).padStart(2, '0')}:xx)`,
      `нагрузка ${log.load}`,
    ];
    if (log.meta && (log.meta.resistance_kg || log.meta.reps_left || log.meta.reps_right)) {
      const mParts = [];
      if (log.meta.resistance_kg) mParts.push(`${log.meta.resistance_kg} кг`);
      if (log.meta.reps_left !== undefined || log.meta.reps_right !== undefined) {
        mParts.push(`Л:${log.meta.reps_left || 0} / П:${log.meta.reps_right || 0}`);
      }
      parts.push(mParts.join(' · '));
    }
    if (log.rpe && RPE_RU[log.rpe]) parts.push(RPE_RU[log.rpe]);
    meta.textContent = parts.join(' · ');
    main.appendChild(meta);

    if (log.note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'log-note';
      noteEl.textContent = log.note;
      main.appendChild(noteEl);
    }

    const actions = document.createElement('div');
    actions.className = 'log-actions';
    const editBtn = document.createElement('button');
    editBtn.className = 'chip';
    editBtn.textContent = 'Изм.';
    editBtn.addEventListener('click', () => openEditLogModal(log));
    const delBtn = document.createElement('button');
    delBtn.className = 'chip danger';
    delBtn.textContent = '×';
    delBtn.title = 'Удалить запись';
    delBtn.addEventListener('click', async () => {
      await apiRequest('DELETE', `/api/logs/${log.id}`);
      await loadDashboard(false);
      updateDialogueByRealState();
      render();
      showToast('Запись удалена, статистика пересчитана.');
    });
    actions.append(editBtn, delBtn);

    item.append(main, actions);
    list.appendChild(item);
  });

  card.appendChild(list);

  if (logs.length > 2) {
    const expandBar = document.createElement('button');
    expandBar.type = 'button';
    expandBar.className = 'btn btn-secondary btn-sm day-logs-toggle';
    expandBar.textContent = state.dayLogsExpanded
      ? 'Свернуть записи ▴'
      : `Развернуть все записи (${logs.length}) ▾`;
    expandBar.addEventListener('click', () => {
      state.dayLogsExpanded = !state.dayLogsExpanded;
      refreshDrawerOrPage();
    });
    card.appendChild(expandBar);
  }
  return card;
}

function openEditLogModal(log) {
  modalRoot.textContent = '';
  const box = document.createElement('div');
  box.className = 'modal-box';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = `Редактировать: ${log.exercise_name}`;
  box.appendChild(title);

  const isGrip = log.exercise_slug === 'gripper_ring'
    || log.exercise_slug === 'gripper_spring'
    || Boolean(log.meta && (log.meta.resistance_kg || log.meta.reps_left !== undefined || log.meta.reps_right !== undefined));

  let gripKgF = null;
  let gripLF = null;
  let gripRF = null;
  const valF = makeField(
    log.unit === 'seconds' ? 'Секунды' : (isGrip ? 'Итого сжатий (обе руки)' : 'Повторения'),
    'number',
    'editLogVal'
  );
  valF.input.value = String(log.value);
  valF.input.min = '1';

  if (isGrip) {
    const lm = log.meta || {};
    const gGrid = document.createElement('div');
    gGrid.className = 'gripper-inputs-grid';
    gripKgF = makeField('Жёсткость (кг)', 'number', 'editLogGripKg');
    gripKgF.input.min = '1';
    gripKgF.input.max = '300';
    gripKgF.input.value = String(lm.resistance_kg || (log.exercise_slug === 'gripper_ring' ? 25 : 40));

    const defHalf = Math.floor(Number(log.value || 0) / 2);
    gripLF = makeField('Левая рука', 'number', 'editLogGripL');
    gripLF.input.min = '0';
    gripLF.input.value = String(lm.reps_left !== undefined ? lm.reps_left : defHalf);

    gripRF = makeField('Правая рука', 'number', 'editLogGripR');
    gripRF.input.min = '0';
    gripRF.input.value = String(lm.reps_right !== undefined ? lm.reps_right : (Number(log.value || 0) - defHalf));

    const syncEditTotal = () => {
      const l = Math.max(0, Number(gripLF.input.value) || 0);
      const r = Math.max(0, Number(gripRF.input.value) || 0);
      if (l + r > 0) valF.input.value = String(l + r);
    };
    gripLF.input.addEventListener('input', syncEditTotal);
    gripRF.input.addEventListener('input', syncEditTotal);

    gGrid.append(gripKgF.wrap, gripLF.wrap, gripRF.wrap);
    box.appendChild(gGrid);
  }

  const noteF = makeField('Заметка', 'text', 'editLogNote');
  noteF.input.value = log.note || '';

  const dtF = makeField('Дата и время (оставьте пустым, чтобы не менять)', 'datetime-local', 'editLogDt');

  const btns = document.createElement('div');
  btns.className = 'inline-row';
  const save = document.createElement('button');
  save.className = 'primary';
  save.textContent = 'Сохранить';
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      const payload = {
        value: Number(valF.input.value),
        note: noteF.input.value.trim(),
      };
      if (isGrip && gripKgF && gripLF && gripRF) {
        payload.resistance_kg = Number(gripKgF.input.value);
        payload.reps_left = Math.max(0, Number(gripLF.input.value) || 0);
        payload.reps_right = Math.max(0, Number(gripRF.input.value) || 0);
      }
      if (dtF.input.value) payload.performed_at = dtF.input.value;
      await apiRequest('PATCH', `/api/logs/${log.id}`, payload);
      closeModal();
      await loadDashboard(false);
      showToast('Запись обновлена, статистика пересчитана.');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      save.disabled = false;
    }
  });
  const cancel = document.createElement('button');
  cancel.textContent = 'Отмена';
  cancel.addEventListener('click', closeModal);
  btns.append(save, cancel);

  box.append(valF.wrap, noteF.wrap, dtF.wrap, btns);
  modalRoot.appendChild(box);
  modalRoot.classList.remove('hidden');
}

function closeModal() {
  modalRoot.classList.add('hidden');
  modalRoot.textContent = '';
}

/* ==================== TAB 2: EXERCISES ==================== */
function renderExercisesTab() {
  const d = state.dashboard;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  const active = d.exercises.filter((e) => e.is_active);
  const library = d.exercises.filter((e) => !e.is_active);

  wrap.appendChild(renderExerciseGroupCard('Мои активные упражнения (на главном экране)', active, true));
  wrap.appendChild(renderExerciseGroupCard('Встроенная библиотека (включаются в 1 клик)', library, false));
  wrap.appendChild(renderCustomExerciseCreator(d.catalog.muscles));
  return wrap;
}

function renderExerciseGroupCard(heading, items, isActiveList) {
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = `${heading} (${items.length})`;
  card.appendChild(title);

  const grid = document.createElement('div');
  grid.className = 'ex-grid';
  items.forEach((ex) => {
    const c = document.createElement('div');
    c.className = 'ex-card';

    const top = document.createElement('div');
    top.className = 'ex-card-top';
    const nm = document.createElement('div');
    nm.className = 'ex-name';
    nm.textContent = ex.name;
    const tag = document.createElement('span');
    tag.className = 'badge-tag';
    tag.textContent = `${ex.unit === 'seconds' ? 'сек' : 'раз'} · ×${ex.difficulty}`;
    top.append(nm, tag);

    const desc = document.createElement('div');
    desc.className = 'small muted';
    desc.textContent = ex.description || 'Пользовательское упражнение';

    const foot = document.createElement('div');
    foot.className = 'inline-row';
    foot.style.justifyContent = 'space-between';
    const stat = document.createElement('span');
    stat.className = 'small muted';
    stat.textContent = ex.sets_count > 0
      ? `Подходов: ${ex.sets_count} · PR: ${formatUnit(ex.best_value, ex.unit)}`
      : 'Ещё не выполнялось';

    const toggle = document.createElement('button');
    toggle.className = isActiveList ? 'chip' : 'chip emerald';
    toggle.textContent = isActiveList ? 'Убрать в библиотеку' : '+ В активные';
    toggle.addEventListener('click', async () => {
      await apiRequest('PATCH', `/api/exercises/${ex.id}`, { is_active: !ex.is_active });
      await loadDashboard(false);
      showToast(ex.is_active ? `«${ex.name}» убрано в библиотеку` : `«${ex.name}» добавлено в активные!`);
    });
    foot.append(stat, toggle);

    c.append(top, desc, foot);
    grid.appendChild(c);
  });
  card.appendChild(grid);
  return card;
}

function renderCustomExerciseCreator(muscles) {
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Создать своё упражнение';
  card.appendChild(title);

  const form = document.createElement('form');
  form.className = 'stack';

  const row1 = document.createElement('div');
  row1.className = 'settings-grid';
  const fName = makeField('Название упражнения', 'text', 'newExName', 'Например: Болгарские выпады', true);
  const fDiff = makeField('Сложность (отжимания = 1.0, подтягивания = 2.4)', 'number', 'newExDiff');
  fDiff.input.value = '1.2';
  fDiff.input.step = '0.05';
  fDiff.input.min = '0.05';
  fDiff.input.max = '10';

  const unitWrap = document.createElement('div');
  unitWrap.className = 'field';
  const uLbl = document.createElement('label');
  uLbl.textContent = 'Единица измерения';
  const uSel = document.createElement('select');
  [['reps', 'Повторения (раз)'], ['seconds', 'Время (секунды)']].forEach(([val, lbl]) => {
    const o = document.createElement('option');
    o.value = val;
    o.textContent = lbl;
    uSel.appendChild(o);
  });
  unitWrap.append(uLbl, uSel);

  row1.append(fName.wrap, unitWrap, fDiff.wrap);
  form.appendChild(row1);

  const selectedMuscles = new Set(['chest']);
  const mRow = document.createElement('div');
  mRow.className = 'inline-row';
  const mLbl = document.createElement('span');
  mLbl.className = 'small muted';
  mLbl.textContent = 'Группы мышц:';
  mRow.appendChild(mLbl);
  muscles.forEach((m) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (selectedMuscles.has(m.id) ? ' active' : '');
    b.textContent = m.name;
    b.addEventListener('click', () => {
      if (selectedMuscles.has(m.id)) selectedMuscles.delete(m.id);
      else selectedMuscles.add(m.id);
      b.classList.toggle('active', selectedMuscles.has(m.id));
    });
    mRow.appendChild(b);
  });
  form.appendChild(mRow);

  const fDesc = makeField('Описание (необязательно)', 'text', 'newExDesc', 'Короткая заметка о технике');
  form.appendChild(fDesc.wrap);

  const btn = document.createElement('button');
  btn.type = 'submit';
  btn.className = 'primary';
  btn.textContent = 'Добавить упражнение';
  form.appendChild(btn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await apiRequest('POST', '/api/exercises', {
        name: fName.input.value,
        unit: uSel.value,
        difficulty: Number(fDiff.input.value),
        muscles: Array.from(selectedMuscles),
        description: fDesc.input.value,
      });
      await loadDashboard(false);
      showToast('Своё упражнение добавлено в активные!');
      (res.newly_unlocked || []).forEach((ach) => showAchievementToast(toastRoot, ach));
    } catch (err) {
      showToast(err.message, true);
    }
  });

  card.appendChild(form);
  return card;
}

/* ==================== TAB 3: SETTINGS & SECURITY ==================== */
function renderSettingsTab() {
  const d = state.dashboard;
  const wrap = document.createElement('div');
  wrap.className = 'settings-grid';

  // Interface Mode Switcher Card (Game-First RPG vs Extended Multi-Tab Dashboard)
  const modeCard = document.createElement('section');
  modeCard.className = 'card';
  const mTitle = document.createElement('div');
  mTitle.className = 'card-title';
  mTitle.textContent = 'Режим интерфейса';
  const mDesc = document.createElement('div');
  mDesc.className = 'small muted';
  mDesc.textContent = 'Игровой режим открывает живую 16-битную сцену на весь экран с выезжающими RPG-панелями. Расширенный режим — классический многовкладочный дашборд.';
  const mRow = document.createElement('div');
  mRow.className = 'inline-row';
  const curMode = getUiMode();
  [
    { id: 'game', label: '🎮 Игровой режим (по умолчанию)' },
    { id: 'extended', label: '📊 Расширенный режим' },
  ].forEach((opt) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (curMode === opt.id ? ' active' : '');
    b.textContent = opt.label;
    b.addEventListener('click', () => {
      if (curMode !== opt.id) switchUiMode(opt.id, 'settings');
    });
    mRow.appendChild(b);
  });
  modeCard.append(mTitle, mDesc, mRow);
  wrap.appendChild(modeCard);

  // Profile & Timezone Card
  const profCard = document.createElement('section');
  profCard.className = 'card';
  const pTitle = document.createElement('div');
  pTitle.className = 'card-title';
  pTitle.textContent = 'Профиль и Часовой пояс';
  profCard.appendChild(pTitle);

  const fName = makeField('Имя героя', 'text', 'setDisplayName');
  fName.input.value = d.user.display_name;

  const fTz = makeField('Часовой пояс (для границ дня и Утро/День/Вечер)', 'text', 'setTz');
  fTz.input.value = d.user.timezone;

  const tzBtns = document.createElement('div');
  tzBtns.className = 'inline-row';
  const autoTz = document.createElement('button');
  autoTz.type = 'button';
  autoTz.className = 'chip';
  autoTz.textContent = 'Определить из браузера';
  autoTz.addEventListener('click', () => {
    const info = browserTimezoneInfo();
    fTz.input.value = info.timezone;
    showToast(`Определено: ${info.timezone}`);
  });
  const saveProf = document.createElement('button');
  saveProf.type = 'button';
  saveProf.className = 'primary';
  saveProf.textContent = 'Сохранить профиль';
  saveProf.addEventListener('click', async () => {
    try {
      const info = browserTimezoneInfo();
      await apiRequest('PATCH', '/api/settings', {
        display_name: fName.input.value,
        timezone: fTz.input.value,
        tz_offset_minutes: info.tz_offset_minutes,
      });
      await loadDashboard(false);
      showToast('Профиль и часовой пояс обновлены.');
    } catch (err) {
      showToast(err.message, true);
    }
  });
  tzBtns.append(saveProf, autoTz);

  // Palette preview switcher
  const palLbl = document.createElement('div');
  palLbl.className = 'small muted';
  palLbl.textContent = 'Палитра тепловой карты:';
  const palRow = document.createElement('div');
  palRow.className = 'inline-row';
  Object.entries(d.catalog.heatmap_palettes).forEach(([pid, pObj]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (d.settings.heatmap_palette === pid ? ' active' : '');
    b.textContent = pObj.name;
    b.addEventListener('click', async () => {
      await apiRequest('PATCH', '/api/settings', { heatmap_palette: pid });
      await loadDashboard(false);
    });
    palRow.appendChild(b);
  });

  profCard.append(fName.wrap, fTz.wrap, tzBtns, renderAvatarSettingsBlock(d), palLbl, palRow);
  wrap.appendChild(profCard);

  // Stage 4: Appearance Editor, World Palette & Seasonal Weather Preview
  wrap.appendChild(renderWorldAppearanceCard(d));

  // Security Card (Password change + Logout all sessions)
  const secCard = document.createElement('section');
  secCard.className = 'card';
  const sTitle = document.createElement('div');
  sTitle.className = 'card-title';
  sTitle.textContent = 'Безопасность аккаунта';
  secCard.appendChild(sTitle);

  const curPw = makeField('Текущий пароль', 'password', 'curPw');
  const newPw = makeField('Новый пароль (от 8 символов)', 'password', 'newPw');
  const pwBtn = document.createElement('button');
  pwBtn.type = 'button';
  pwBtn.className = 'primary';
  pwBtn.textContent = 'Сменить пароль';
  pwBtn.addEventListener('click', async () => {
    try {
      const res = await apiRequest('POST', '/api/auth/change-password', {
        current_password: curPw.input.value,
        new_password: newPw.input.value,
      });
      setCsrfToken(res.csrf_token);
      curPw.input.value = '';
      newPw.input.value = '';
      showToast('Пароль изменён, старые сессии сброшены.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const revokeBtn = document.createElement('button');
  revokeBtn.type = 'button';
  revokeBtn.className = 'danger';
  revokeBtn.textContent = 'Выйти со всех устройств';
  revokeBtn.addEventListener('click', async () => {
    await apiRequest('POST', '/api/auth/logout-all');
    state.dashboard = null;
    setCsrfToken('');
    showToast('Все сессии завершены.');
    await bootstrap();
  });

  secCard.append(curPw.wrap, newPw.wrap, pwBtn, revokeBtn);
  wrap.appendChild(secCard);

  // Admin Card (only for admin)
  if (d.user.is_admin && state.adminOverview) {
    const adm = state.adminOverview;
    const admCard = document.createElement('section');
    admCard.className = 'card';
    const aTitle = document.createElement('div');
    aTitle.className = 'card-title';
    aTitle.textContent = 'Панель администратора';
    admCard.appendChild(aTitle);

    const regRow = document.createElement('div');
    regRow.className = 'inline-row';
    const regLbl = document.createElement('span');
    regLbl.className = 'small muted';
    regLbl.textContent = 'Регистрация:';
    regRow.appendChild(regLbl);
    [
      { id: 'open', label: 'Открытая' },
      { id: 'invite', label: 'Только по инвайтам' },
    ].forEach((m) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (adm.registration_mode === m.id ? ' active' : '');
      b.textContent = m.label;
      b.addEventListener('click', async () => {
        await apiRequest('PATCH', '/api/admin/registration-mode', { mode: m.id });
        await loadAdminOverview();
        render();
        showToast(`Режим регистрации: ${m.label}`);
      });
      regRow.appendChild(b);
    });
    admCard.appendChild(regRow);

    const actionRow = document.createElement('div');
    actionRow.className = 'inline-row';
    const newInv = document.createElement('button');
    newInv.type = 'button';
    newInv.className = 'emerald';
    newInv.textContent = '+ Создать инвайт-код';
    newInv.addEventListener('click', async () => {
      const res = await apiRequest('POST', '/api/admin/invites', { max_uses: 1, expires_days: 7 });
      await loadAdminOverview();
      render();
      showToast(`Создан инвайт: ${res.invite.code}`);
    });
    const snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.textContent = 'Снапшот SQLite';
    snapBtn.addEventListener('click', async () => {
      const res = await apiRequest('POST', '/api/admin/snapshot');
      showToast(`Снапшот сохранён: ${res.filename}`);
    });
    actionRow.append(newInv, snapBtn);
    admCard.appendChild(actionRow);

    if (adm.invites.length) {
      const invList = document.createElement('div');
      invList.className = 'stack';
      invList.style.gap = '6px';
      adm.invites.slice(0, 6).forEach((inv) => {
        const r = document.createElement('div');
        r.className = 'invite-row';
        const code = document.createElement('span');
        code.className = 'mono';
        code.textContent = `${inv.code} (${inv.uses_count}/${inv.max_uses})`;
        const del = document.createElement('button');
        del.className = 'chip danger';
        del.textContent = '×';
        del.addEventListener('click', async () => {
          await apiRequest('DELETE', `/api/admin/invites/${inv.id}`);
          await loadAdminOverview();
          render();
        });
        r.append(code, del);
        invList.appendChild(r);
      });
      admCard.appendChild(invList);
    }

    const usersLbl = document.createElement('div');
    usersLbl.className = 'small muted';
    usersLbl.textContent = `Пользователей на сервере: ${adm.users.length}`;
    admCard.appendChild(usersLbl);

    wrap.appendChild(admCard);
  }

  // JSON Backup & Restore Card (for every user)
  wrap.appendChild(renderBackupCard());

  // Admin Sandbox / Test Account Card (strictly isolated from main account!)
  if (d.user.is_admin) {
    wrap.appendChild(renderSandboxCard());
  }

  return wrap;
}

/* ==================== STAGE 2: HERO RPG BANNER & HERO/STATS TAB ==================== */
function renderHeroRpgBanner(prog, user) {
  const lv = prog.level;
  const tn = prog.tonus;
  const body = prog.overall_body;

  const card = document.createElement('section');
  card.className = 'card hero-rpg-card';

  const top = document.createElement('div');
  top.className = 'hero-rpg-top';

  const left = document.createElement('div');
  left.className = 'level-orb';

  const orb = document.createElement('div');
  orb.className = 'level-badge';
  const remainingXp = Math.max(0, lv.xp_to_next - lv.xp_in_level);
  const lvTooltip = `Уровень ${lv.level} (${lv.era_title}) · Всего ${lv.total_xp} XP · До Ур. ${lv.level + 1}: ещё ${remainingXp} XP. Уровень отражает стаж и дисциплину — никогда не падает.`;
  orb.title = lvTooltip;
  orb.setAttribute('aria-label', lvTooltip);
  const lbl = document.createElement('span');
  lbl.className = 'lv-lbl';
  lbl.textContent = 'LVL';
  const num = document.createElement('span');
  num.className = 'lv-num';
  num.textContent = String(lv.level);
  orb.append(lbl, num);

  const meta = document.createElement('div');
  meta.className = 'hero-meta-col';
  const era = document.createElement('div');
  era.className = 'hero-era';
  const nameSpan = document.createElement('span');
  nameSpan.textContent = `${user.display_name} · ${lv.era_title}`;
  const bodyBadge = document.createElement('span');
  bodyBadge.className = 'badge-tag';
  bodyBadge.textContent = `Форма: ${body.title}`;
  era.append(nameSpan, bodyBadge);

  const locStrip = document.createElement('div');
  locStrip.className = 'locations-strip';
  [
    { key: 'room', label: '🏠 Дом', unlock: 1 },
    { key: 'yard', label: '🌳 Двор', unlock: 5 },
    { key: 'hill', label: '🔥 Поляна', unlock: 10 },
  ].forEach((loc) => {
    const unlocked = lv.unlocks.locations[loc.key];
    const lp = document.createElement('span');
    lp.className = 'loc-pill' + (unlocked ? ' unlocked' : '');
    lp.textContent = unlocked ? `${loc.label} ✓` : `${loc.label} (Ур. ${loc.unlock})`;
    locStrip.appendChild(lp);
  });
  meta.append(era, locStrip);
  left.append(orb, meta);

  top.append(left);
  card.appendChild(top);

  const bars = document.createElement('div');
  bars.className = 'hero-bars-grid';

  // XP Bar
  const xpBlock = document.createElement('div');
  xpBlock.className = 'bar-block';
  const xpHead = document.createElement('div');
  xpHead.className = 'bar-head';
  const xpL = document.createElement('span');
  xpL.textContent = `Опыт до Ур. ${lv.level + 1}`;
  const xpR = document.createElement('span');
  xpR.className = 'mono muted';
  xpR.textContent = `${lv.xp_in_level} / ${lv.xp_to_next} XP (${lv.progress_pct}%)`;
  xpHead.append(xpL, xpR);
  const xpTrack = document.createElement('div');
  xpTrack.className = 'bar-track';
  const xpFill = document.createElement('div');
  xpFill.className = 'bar-fill xp';
  xpFill.style.width = `${Math.max(2, Math.min(100, lv.progress_pct))}%`;
  xpTrack.appendChild(xpFill);
  xpBlock.append(xpHead, xpTrack);

  // Tonus Bar
  const tnBlock = document.createElement('div');
  tnBlock.className = 'bar-block';
  const tnHead = document.createElement('div');
  tnHead.className = 'bar-head';
  const tnL = document.createElement('span');
  tnL.textContent = `Тонус: ${tn.label}`;
  const tnR = document.createElement('span');
  tnR.className = 'mono muted';
  tnR.textContent = `${tn.value}%` + (tn.xp_bonus_pct > 0 ? ` (+${tn.xp_bonus_pct}% XP)` : '');
  tnHead.append(tnL, tnR);
  const tnTrack = document.createElement('div');
  tnTrack.className = 'bar-track';
  const tnFill = document.createElement('div');
  tnFill.className = 'bar-fill tonus';
  tnFill.style.width = `${Math.max(0, Math.min(100, tn.value))}%`;
  tnTrack.appendChild(tnFill);
  tnBlock.append(tnHead, tnTrack);

  bars.append(xpBlock, tnBlock);
  card.appendChild(bars);
  return card;
}

function renderHeroStatsTab(subTab = null) {
  const d = state.dashboard;
  const p = d.progression;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  // Top RPG banner
  if (!subTab || subTab === 'muscles') {
    wrap.appendChild(renderHeroRpgBanner(p, d.user));
  }

  // Radar + Character Card (left col) and 6 Muscle Groups (right col)
  const profGrid = document.createElement('div');
  profGrid.className = 'profile-grid';

  const leftCol = document.createElement('div');
  leftCol.className = 'stack';

  const radarCard = document.createElement('section');
  radarCard.className = 'card radar-wrap';
  const rTitle = document.createElement('div');
  rTitle.className = 'card-title';
  rTitle.textContent = 'RPG-радар 6 групп мышц';
  const rBox = document.createElement('div');
  rBox.style.width = '100%';
  rBox.style.display = 'flex';
  rBox.style.justifyContent = 'center';
  renderRpgRadar(rBox, p.muscles, d.catalog.muscles);

  const rDesc = document.createElement('div');
  rDesc.className = 'small muted';
  rDesc.style.textAlign = 'center';
  rDesc.textContent = 'Золотой контур — текущая физическая форма. Пунктир — прошлый пик (мышечная память 2.5×).';
  const overallBox = document.createElement('div');
  overallBox.className = 'stat-tile';
  overallBox.style.width = '100%';
  overallBox.style.textAlign = 'center';
  const ovL = document.createElement('span');
  ovL.className = 'stat-label';
  ovL.textContent = 'Общая форма тела';
  const ovV = document.createElement('span');
  ovV.style.fontWeight = '700';
  ovV.style.color = 'var(--accent)';
  ovV.textContent = p.overall_body.title;
  const ovS = document.createElement('span');
  ovS.className = 'stat-sub';
  ovS.textContent = `Стадия ${p.overall_body.stage} (${p.overall_body.code}) · Всего XP: ${p.level.total_xp}`;
  overallBox.append(ovL, ovV, ovS);

  radarCard.append(rTitle, rBox, overallBox, rDesc);

  const musclesCard = document.createElement('section');
  musclesCard.className = 'card';
  const mHead = document.createElement('div');
  mHead.className = 'card-head';
  const mTitle = document.createElement('div');
  mTitle.className = 'card-title';
  mTitle.textContent = 'Физиология тела (6 групп × 15 рангов)';
  const rankTableBtn = document.createElement('button');
  rankTableBtn.type = 'button';
  rankTableBtn.className = 'chip';
  rankTableBtn.textContent = 'Таблица рангов';
  rankTableBtn.addEventListener('click', () => openRankTableModal(d));
  mHead.append(mTitle, rankTableBtn);
  musclesCard.appendChild(mHead);

  const mList = document.createElement('div');
  mList.className = 'muscle-list';
  d.catalog.muscles.forEach((mMeta) => {
    const m = p.muscles[mMeta.id];
    const mc = document.createElement('div');
    mc.className = 'muscle-card';

    const top = document.createElement('div');
    top.className = 'muscle-top';

    const leftGrp = document.createElement('div');
    leftGrp.className = 'inline-row';
    const nameChip = document.createElement('span');
    nameChip.className = 'muscle-name-chip';
    const dot = document.createElement('span');
    dot.className = 'muscle-dot';
    dot.style.backgroundColor = m.color;
    const nm = document.createElement('span');
    nm.textContent = m.name;
    nameChip.append(dot, nm);

    const rankTitle = document.createElement('span');
    rankTitle.className = 'muscle-rank-title';
    rankTitle.textContent = m.title;
    leftGrp.append(nameChip, rankTitle);

    const rightGrp = document.createElement('div');
    rightGrp.className = 'inline-row';
    if (m.muscle_memory_active) {
      const mem = document.createElement('span');
      mem.className = 'badge-memory';
      mem.textContent = '⚡ Мышечная память 2.5×';
      rightGrp.appendChild(mem);
    }
    const lt = typeof m.local_tonus === 'number' ? m.local_tonus : 0;
    const tonusPill = document.createElement('span');
    tonusPill.className = 'muscle-tonus-pill ' + (lt >= 70 ? 'high' : (lt >= 35 ? 'mid' : 'low'));
    tonusPill.title = `Локальный тонус группы «${m.name}»: ${m.local_tonus_label || ''}`;
    tonusPill.textContent = `Тонус ${lt}%`;
    rightGrp.appendChild(tonusPill);

    const stagePill = document.createElement('span');
    stagePill.className = 'badge-tag mono';
    stagePill.textContent = `Ст. ${m.stage} · ${m.code}`;
    rightGrp.appendChild(stagePill);

    top.append(leftGrp, rightGrp);

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    fill.style.backgroundColor = m.color;
    fill.style.width = `${Math.max(2, Math.min(100, m.sub_progress_pct))}%`;
    track.appendChild(fill);

    const subRow = document.createElement('div');
    subRow.className = 'bar-head muted';
    const sLeft = document.createElement('span');
    sLeft.textContent = m.next_title ? `Прогресс «${m.next_title}»: ${m.sub_progress_pct}%` : 'Максимальная вершина!';
    const sRight = document.createElement('span');
    sRight.className = 'mono';
    sRight.textContent = `Сила ~${m.working_power} · Нед. объём ~${m.weekly_volume}`;
    subRow.append(sLeft, sRight);

    const hint = document.createElement('div');
    hint.className = 'muscle-hint';
    hint.textContent = m.hint;

    mc.append(top, track, subRow, hint);
    mList.appendChild(mc);
  });
  musclesCard.appendChild(mList);

  // Dedicated Grip & Forearms progress card (for Ring & Metal Spring hand expanders)
  if (p.grip) {
    const gCard = document.createElement('div');
    gCard.className = 'muscle-card';
    gCard.style.marginTop = '8px';
    gCard.style.borderLeft = '3px solid #f2cc8f';
    const gTop = document.createElement('div');
    gTop.className = 'muscle-card-top';
    const gLeft = document.createElement('div');
    gLeft.className = 'inline-row';
    const gName = document.createElement('span');
    gName.className = 'muscle-name-chip';
    gName.textContent = '✊ Хват и кисти (Эспандер)';
    const gRank = document.createElement('span');
    gRank.className = 'muscle-rank-title';
    gRank.textContent = p.grip.title;
    gLeft.append(gName, gRank);

    const gRight = document.createElement('span');
    gRight.className = 'badge-tag mono';
    gRight.textContent = p.grip.max_kg > 0 ? `Макс. ${p.grip.max_kg} кг · Ст. ${p.grip.stage}` : `Ст. ${p.grip.stage}`;
    gTop.append(gLeft, gRight);

    const gMeta = document.createElement('div');
    gMeta.className = 'small muted';
    gMeta.textContent = p.grip.total_sets > 0
      ? `Всего сжатий: ${p.grip.total_reps} (кольцо: ${p.grip.ring_reps}, пружина: ${p.grip.spring_reps}) · Лучший подход на руку: ${p.grip.best_hand_reps}`
      : 'Включи «Эспандер-кольцо» или «Эспандер пружинный» в библиотеке упражнений, чтобы отслеживать силу хвата (кг) и повторения на каждую руку.';
    gCard.append(gTop, gMeta);
    musclesCard.appendChild(gCard);
  }

  if (subTab === 'muscles') {
    wrap.append(radarCard, musclesCard);
    return wrap;
  }
  if (!subTab) {
    leftCol.append(radarCard, renderHeroCharacterCard(d));
    profGrid.append(leftCol, musclesCard);
    wrap.appendChild(profGrid);
  }

  // Period Comparisons (This Week vs Last Week, This Month vs Last Month)
  if (d.comparisons) {
    const compSection = document.createElement('section');
    compSection.className = 'card';
    const cTitle = document.createElement('div');
    cTitle.className = 'card-title';
    cTitle.textContent = 'Сравнение периодов';
    compSection.appendChild(cTitle);

    const compGrid = document.createElement('div');
    compGrid.className = 'comp-grid';
    compGrid.append(
      renderComparisonBlock('Последние 7 дней vs прошлые 7 дней', d.comparisons.week),
      renderComparisonBlock('Последние 30 дней vs прошлые 30 дней', d.comparisons.month)
    );
    compSection.appendChild(compGrid);
    wrap.appendChild(compSection);
  }

  // Exercise Progression Chart
  const chartCard = document.createElement('section');
  chartCard.className = 'card';

  const chHead = document.createElement('div');
  chHead.className = 'card-head';
  const chTitle = document.createElement('div');
  chTitle.className = 'card-title';
  chTitle.textContent = 'График прогресса по упражнению';

  const chControls = document.createElement('div');
  chControls.className = 'inline-row';

  const exSel = document.createElement('select');
  exSel.style.width = 'auto';
  d.exercises.forEach((ex) => {
    const o = document.createElement('option');
    o.value = String(ex.id);
    o.textContent = ex.name;
    if (ex.id === state.chartExerciseId) o.selected = true;
    exSel.appendChild(o);
  });
  exSel.addEventListener('change', async () => {
    state.chartExerciseId = Number(exSel.value);
    await loadChartSeries();
    refreshDrawerOrPage();
  });
  chControls.appendChild(exSel);

  [
    { d: 30, l: '30 дн.' },
    { d: 90, l: '90 дн.' },
    { d: 365, l: 'Год' },
    { d: 0, l: 'Всё время' },
  ].forEach((r) => {
    const b = document.createElement('button');
    b.className = 'chip' + (state.chartDays === r.d ? ' active' : '');
    b.textContent = r.l;
    b.addEventListener('click', async () => {
      state.chartDays = r.d;
      await loadChartSeries();
      refreshDrawerOrPage();
    });
    chControls.appendChild(b);
  });
  chHead.append(chTitle, chControls);
  chartCard.appendChild(chHead);

  const metricRow = document.createElement('div');
  metricRow.className = 'inline-row';
  [
    { id: 'best_set', label: 'Лучший рабочий подход' },
    { id: 'daily_total', label: 'Объём за день' },
  ].forEach((m) => {
    const b = document.createElement('button');
    b.className = 'chip' + (state.chartMetric === m.id ? ' active' : '');
    b.textContent = m.label;
    b.addEventListener('click', () => {
      state.chartMetric = m.id;
      refreshDrawerOrPage();
    });
    metricRow.appendChild(b);
  });
  chartCard.appendChild(metricRow);

  const chartBox = document.createElement('div');
  renderExerciseChart(chartBox, state.chartSeries, state.chartMetric);
  chartCard.appendChild(chartBox);

  if (state.chartSeries && state.chartSeries.summary) {
    const sum = state.chartSeries.summary;
    const foot = document.createElement('div');
    foot.className = 'small muted';
    foot.textContent = `За всё время в этом упражнении: подходов ${sum.total_sets} · суммарно ${formatUnit(sum.total_volume, state.chartSeries.unit)} · лучший подход ${formatUnit(sum.best_set, state.chartSeries.unit)}`;
    chartCard.appendChild(foot);
  }
  wrap.appendChild(chartCard);
  if (subTab === 'charts') {
    wrap.appendChild(renderHeroCharacterCard(d));
  }

  return wrap;
}

function renderHeroCharacterCard(d) {
  const p = d.progression;
  const lv = p.level;
  const body = p.overall_body;
  const tn = p.tonus;
  const h = d.heatmap;
  const unlockedSlots = (lv.unlocks && lv.unlocks.showcase_slots) || 1;

  const card = document.createElement('section');
  card.className = 'card hero-char-card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Карточка персонажа';
  const stageTag = document.createElement('span');
  stageTag.className = 'badge-tag mono';
  stageTag.textContent = `Ст. ${body.stage} · ${body.code}`;
  head.append(title, stageTag);
  card.appendChild(head);

  // Portrait medallion + Identity (Name, Era Title, Body Form)
  const identity = document.createElement('div');
  identity.className = 'hero-char-identity';

  const portraitBtn = document.createElement('button');
  portraitBtn.type = 'button';
  portraitBtn.className = 'hero-portrait-frame hero-portrait-btn';
  portraitBtn.title = d.settings.avatar_url
    ? 'Нажми, чтобы сменить или сбросить аватарку'
    : 'Нажми, чтобы загрузить аватарку персонажа';
  portraitBtn.addEventListener('click', () => openAvatarModal(d));

  if (d.settings.avatar_url) {
    const img = document.createElement('img');
    img.className = 'hero-avatar-img';
    img.src = d.settings.avatar_url;
    img.alt = d.user.display_name;
    img.style.borderColor = stageRingColor(body.stage);
    portraitBtn.appendChild(img);
  } else {
    portraitBtn.appendChild(makeLivePortraitCanvas(d.settings.appearance, body.stage, 96));
  }
  const camBadge = document.createElement('span');
  camBadge.className = 'hero-portrait-overlay';
  camBadge.textContent = '📷';
  portraitBtn.appendChild(camBadge);

  const idText = document.createElement('div');
  idText.className = 'hero-char-info';
  const nameEl = document.createElement('div');
  nameEl.className = 'hero-char-name';
  nameEl.textContent = d.user.display_name;

  const eraEl = document.createElement('div');
  eraEl.className = 'hero-char-era';
  eraEl.textContent = `Звание: ${lv.era_title}`;

  const formEl = document.createElement('div');
  formEl.className = 'hero-char-form';
  formEl.textContent = body.title;

  idText.append(nameEl, eraEl, formEl);
  identity.append(portraitBtn, idText);
  card.appendChild(identity);

  // Compact 2x2 Dossier Metrics
  const dossier = document.createElement('div');
  dossier.className = 'hero-dossier-grid';
  [
    { label: 'Стаж в хижине', value: `${h.tenure_days} дн.` },
    { label: 'Активных дней', value: String(h.totals.active_days) },
    { label: 'Лучший стрик', value: `${h.streak.best} дн.` },
    { label: 'Тонус сейчас', value: `${tn.value}%` },
  ].forEach((item) => {
    const cell = document.createElement('div');
    cell.className = 'hero-dossier-cell';
    const l = document.createElement('span');
    l.className = 'stat-label';
    l.textContent = item.label;
    const v = document.createElement('span');
    v.className = 'hero-dossier-val';
    v.textContent = item.value;
    cell.append(l, v);
    dossier.appendChild(cell);
  });
  card.appendChild(dossier);

  // Showcase Slots (1 -> 2 -> 3 by Level) with LIVE pinned achievements
  const gam = d.gamification;
  const pinnedList = (gam && gam.pinned) || [];
  const showcaseSec = document.createElement('div');
  showcaseSec.className = 'hero-slot-section';
  const scHead = document.createElement('div');
  scHead.className = 'hero-slot-head';
  const scLbl = document.createElement('span');
  scLbl.textContent = 'Витрина достижений';
  const scCount = document.createElement('span');
  scCount.className = 'mono muted';
  scCount.textContent = `${pinnedList.length}/${unlockedSlots}`;
  scHead.append(scLbl, scCount);

  const scGrid = document.createElement('div');
  scGrid.className = 'showcase-slots-grid';
  [
    { idx: 1, reqLv: 1 },
    { idx: 2, reqLv: 5 },
    { idx: 3, reqLv: 10 },
  ].forEach((slot) => {
    const isOpen = unlockedSlots >= slot.idx;
    const pinned = isOpen ? pinnedList[slot.idx - 1] : null;
    const tile = document.createElement(isOpen ? 'button' : 'div');
    if (isOpen) tile.type = 'button';
    tile.className = 'showcase-slot' + (isOpen ? ' unlocked clickable' : ' locked') + (pinned ? ' has-item' : '');
    if (pinned) {
      tile.style.borderColor = pinned.rarity_color;
      tile.title = `${pinned.title} (${pinned.rarity_name}) — получено ${(pinned.unlocked_at || '').slice(0, 10)}`;
    } else {
      tile.title = isOpen
        ? `Слот витрины #${slot.idx} открыт — нажми, чтобы выбрать достижение.`
        : `Откроется на ${slot.reqLv}-м уровне.`;
    }
    const ic = document.createElement('span');
    ic.className = 'slot-icon';
    ic.textContent = pinned ? '🏆' : (isOpen ? '✦' : '🔒');
    if (pinned) ic.style.color = pinned.rarity_color;
    const sub = document.createElement('span');
    sub.className = 'slot-label';
    sub.textContent = pinned ? pinned.title : (isOpen ? 'Закрепить' : `Ур. ${slot.reqLv}`);
    tile.append(ic, sub);
    if (isOpen) {
      tile.addEventListener('click', () => {
        state.tab = 'achievements';
        state.achSubTab = 'ladders';
        render();
      });
    }
    scGrid.appendChild(tile);
  });
  showcaseSec.append(scHead, scGrid);
  card.appendChild(showcaseSec);

  // 4 Honest Gear Slots (LIVE equipped items from Stage 3 wardrobe)
  const activeEq = (gam && gam.equipment && gam.equipment.active) || {};
  const gearSec = document.createElement('div');
  gearSec.className = 'hero-slot-section';
  const gHead = document.createElement('div');
  gHead.className = 'hero-slot-head';
  const gLbl = document.createElement('span');
  gLbl.textContent = 'Снаряжение героя';
  const gNote = document.createElement('span');
  gNote.className = 'muted';
  gNote.textContent = 'за ачивки';
  gHead.append(gLbl, gNote);

  const gGrid = document.createElement('div');
  gGrid.className = 'gear-slots-grid';
  [
    { id: 'weapon', icon: '⚔', name: 'Оружие' },
    { id: 'head', icon: '👑', name: 'Голова' },
    { id: 'cloak', icon: '🧣', name: 'Плащ' },
    { id: 'accessory', icon: '🛡', name: 'Броня' },
  ].forEach((slot) => {
    const eqItem = activeEq[slot.id];
    const g = document.createElement('button');
    g.type = 'button';
    g.className = 'gear-slot-pill clickable' + (eqItem ? ' has-item' : '');
    if (eqItem) g.style.borderColor = eqItem.rarity_color;
    g.title = eqItem
      ? `${slot.name}: ${eqItem.name} (нажми, чтобы открыть гардероб)`
      : `Слот «${slot.name}» пуст — нажми, чтобы открыть гардероб`;
    const ic = document.createElement('span');
    ic.className = 'gear-icon';
    ic.textContent = slot.icon;
    const nm = document.createElement('span');
    nm.className = 'gear-slot-text';
    nm.textContent = eqItem ? eqItem.name : slot.name;
    if (eqItem) nm.style.color = eqItem.rarity_color;
    g.append(ic, nm);
    g.addEventListener('click', () => {
      state.tab = 'achievements';
      state.achSubTab = 'wardrobe';
      render();
    });
    gGrid.appendChild(g);
  });
  gearSec.append(gHead, gGrid);
  card.appendChild(gearSec);

  return card;
}

function stageRingColor(stage) {
  const ringColors = ['#485678', '#52b788', '#60a5fa', '#c084fc', '#e8a848'];
  return ringColors[Math.max(0, Math.min(4, Number(stage) || 0))];
}

function createHeroEmblemSvg(stage) {
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (tag, attrs) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  };
  const svg = mk('svg', {
    viewBox: '0 0 72 72',
    class: 'hero-emblem-svg',
    role: 'img',
    'aria-label': 'Силуэт героя',
  });
  const ring = stageRingColor(stage);
  svg.appendChild(mk('circle', {
    cx: 36,
    cy: 36,
    r: 33,
    fill: '#121622',
    stroke: ring,
    'stroke-width': 2,
  }));
  svg.appendChild(mk('circle', {
    cx: 36,
    cy: 36,
    r: 28,
    fill: 'none',
    stroke: ring,
    'stroke-opacity': 0.25,
    'stroke-width': 1,
    'stroke-dasharray': '3,3',
  }));
  // Clean minimalist silhouette emblem (head + shoulders proportional to stage)
  const shoulderHalf = 14 + Math.min(4, Math.max(0, Number(stage) || 0)) * 1.6;
  svg.appendChild(mk('circle', {
    cx: 36,
    cy: 26,
    r: 8.5,
    fill: '#d8cfb8',
  }));
  svg.appendChild(mk('path', {
    d: `M ${(36 - shoulderHalf).toFixed(1)} 58 C ${(36 - shoulderHalf).toFixed(1)} 44, ${(36 - shoulderHalf * 0.55).toFixed(1)} 38, 36 38 C ${(36 + shoulderHalf * 0.55).toFixed(1)} 38, ${(36 + shoulderHalf).toFixed(1)} 44, ${(36 + shoulderHalf).toFixed(1)} 58 Z`,
    fill: '#d8cfb8',
    'fill-opacity': 0.9,
  }));
  return svg;
}

async function uploadAvatarFile(file) {
  if (!file) return;
  const allowed = ['image/png', 'image/jpeg', 'image/webp'];
  if (!allowed.includes(file.type)) {
    showToast('Поддерживаются только PNG, JPG или WebP.', true);
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    showToast('Размер аватарки не должен превышать 2 МБ.', true);
    return;
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    reader.readAsDataURL(file);
  });
  await apiRequest('POST', '/api/avatar', { data_url: dataUrl });
  await loadDashboard(false);
  showToast('Аватарка персонажа обновлена!');
}

function renderAvatarSettingsBlock(d) {
  const wrap = document.createElement('div');
  wrap.className = 'avatar-settings-row';

  const preview = document.createElement('div');
  preview.className = 'hero-portrait-frame avatar-mini';
  const stage = d.progression ? d.progression.overall_body.stage : 0;
  if (d.settings.avatar_url) {
    const img = document.createElement('img');
    img.className = 'hero-avatar-img';
    img.src = d.settings.avatar_url;
    img.alt = d.user.display_name;
    img.style.borderColor = stageRingColor(stage);
    preview.appendChild(img);
  } else {
    preview.appendChild(makeLivePortraitCanvas(d.settings.appearance, stage, 84));
  }

  const controls = document.createElement('div');
  controls.className = 'stack';
  controls.style.gap = '6px';
  const lbl = document.createElement('div');
  lbl.className = 'small muted';
  lbl.textContent = 'Аватарка персонажа (PNG/JPG/WebP до 2 МБ):';

  const btnRow = document.createElement('div');
  btnRow.className = 'inline-row';
  const fileInp = document.createElement('input');
  fileInp.type = 'file';
  fileInp.accept = 'image/png,image/jpeg,image/webp';
  fileInp.className = 'hidden';
  fileInp.addEventListener('change', async () => {
    const f = fileInp.files && fileInp.files[0];
    if (!f) return;
    try {
      await uploadAvatarFile(f);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      fileInp.value = '';
    }
  });

  const upBtn = document.createElement('button');
  upBtn.type = 'button';
  upBtn.className = 'chip';
  upBtn.textContent = d.settings.avatar_url ? 'Сменить аватарку' : 'Загрузить аватарку';
  upBtn.addEventListener('click', () => fileInp.click());
  btnRow.append(upBtn, fileInp);

  if (d.settings.avatar_url) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'chip danger';
    delBtn.textContent = 'Сбросить';
    delBtn.addEventListener('click', async () => {
      try {
        await apiRequest('DELETE', '/api/avatar');
        await loadDashboard(false);
        showToast('Аватарка сброшена на стандартный портрет.');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    btnRow.appendChild(delBtn);
  }

  controls.append(lbl, btnRow);
  wrap.append(preview, controls);
  return wrap;
}

function openAvatarModal(d) {
  modalRoot.textContent = '';
  const box = document.createElement('div');
  box.className = 'modal-box';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Аватарка персонажа';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'chip';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeModal);
  head.append(title, closeBtn);
  box.appendChild(head);

  const previewRow = document.createElement('div');
  previewRow.className = 'avatar-modal-preview';
  const stage = d.progression ? d.progression.overall_body.stage : 0;
  const frame = document.createElement('div');
  frame.className = 'hero-portrait-frame avatar-lg';
  if (d.settings.avatar_url) {
    const img = document.createElement('img');
    img.className = 'hero-avatar-img';
    img.src = d.settings.avatar_url;
    img.alt = d.user.display_name;
    img.style.borderColor = stageRingColor(stage);
    frame.appendChild(img);
  } else {
    frame.appendChild(makeLivePortraitCanvas(d.settings.appearance, stage, 96));
  }
  const desc = document.createElement('div');
  desc.className = 'small muted';
  desc.textContent = 'Загрузи свою картинку (PNG, JPG или WebP до 2 МБ). Если аватарка не задана, по умолчанию используется портрет героя Daymark.';
  previewRow.append(frame, desc);
  box.appendChild(previewRow);

  const fileInp = document.createElement('input');
  fileInp.type = 'file';
  fileInp.accept = 'image/png,image/jpeg,image/webp';
  fileInp.className = 'hidden';
  fileInp.addEventListener('change', async () => {
    const f = fileInp.files && fileInp.files[0];
    if (!f) return;
    try {
      await uploadAvatarFile(f);
      closeModal();
    } catch (err) {
      showToast(err.message, true);
    } finally {
      fileInp.value = '';
    }
  });

  const btns = document.createElement('div');
  btns.className = 'inline-row';
  const upBtn = document.createElement('button');
  upBtn.type = 'button';
  upBtn.className = 'primary';
  upBtn.textContent = d.settings.avatar_url ? 'Выбрать другую картинку' : 'Загрузить картинку';
  upBtn.addEventListener('click', () => fileInp.click());
  btns.append(upBtn, fileInp);

  if (d.settings.avatar_url) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'danger';
    delBtn.textContent = 'Сбросить';
    delBtn.addEventListener('click', async () => {
      try {
        await apiRequest('DELETE', '/api/avatar');
        await loadDashboard(false);
        closeModal();
        showToast('Аватарка сброшена на стандартный портрет.');
      } catch (err) {
        showToast(err.message, true);
      }
    });
    btns.appendChild(delBtn);
  }

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = 'Закрыть';
  cancelBtn.addEventListener('click', closeModal);
  btns.appendChild(cancelBtn);

  box.appendChild(btns);
  modalRoot.appendChild(box);
  modalRoot.classList.remove('hidden');
}

function formatThresholdVal(muscleId, val) {
  const n = Math.round(Number(val));
  if (muscleId === 'core') {
    const m = Math.floor(n / 60);
    const s = n % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  return String(n);
}

function openRankTableModal(d) {
  modalRoot.textContent = '';
  const box = document.createElement('div');
  box.className = 'modal-box modal-wide';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Таблица рангов физиологии (5 стадий × 3 ступени)';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'chip';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeModal);
  head.append(title, closeBtn);
  box.appendChild(head);

  const intro = document.createElement('div');
  intro.className = 'small muted';
  intro.textContent = 'Каждая из 6 групп мышц проходит 5 стадий по 3 ступени (I → II → III). Стадия честно растёт от подтверждённой силы рабочего подхода и регулярного недельного объёма.';
  box.appendChild(intro);

  // Table 1: 5 Stages x 3 Sub-ranks
  const subranks = (d.catalog && d.catalog.subranks) || [];
  const currentStage = d.progression ? d.progression.overall_body.stage : -1;
  const stagesTableWrap = document.createElement('div');
  stagesTableWrap.className = 'rank-table-scroll';
  const stTable = document.createElement('table');
  stTable.className = 'rank-table';

  const stThead = document.createElement('thead');
  const stHeadRow = document.createElement('tr');
  ['Стадия', 'Ступень I', 'Ступень II', 'Ступень III'].forEach((h) => {
    const th = document.createElement('th');
    th.textContent = h;
    stHeadRow.appendChild(th);
  });
  stThead.appendChild(stHeadRow);
  stTable.appendChild(stThead);

  const stTbody = document.createElement('tbody');
  for (let s = 0; s <= 4; s++) {
    const rowItems = subranks.filter((r) => r.stage === s);
    if (!rowItems.length) continue;
    const tr = document.createElement('tr');
    if (s === currentStage) tr.className = 'is-current-stage';

    const tdStage = document.createElement('td');
    const stDot = document.createElement('span');
    stDot.className = 'muscle-dot';
    stDot.style.backgroundColor = stageRingColor(s);
    stDot.style.marginRight = '6px';
    const stName = document.createElement('span');
    stName.style.fontWeight = '700';
    stName.textContent = `Ст. ${s} · ${rowItems[0].stage_name}`;
    tdStage.append(stDot, stName);
    tr.appendChild(tdStage);

    rowItems.forEach((item) => {
      const td = document.createElement('td');
      const code = document.createElement('span');
      code.className = 'mono muted small';
      code.textContent = `${item.code} `;
      const nm = document.createElement('span');
      nm.textContent = item.title;
      td.append(code, nm);
      tr.appendChild(td);
    });
    stTbody.appendChild(tr);
  }
  stTable.appendChild(stTbody);
  stagesTableWrap.appendChild(stTable);
  box.appendChild(stagesTableWrap);

  // Table 2: Working-set power thresholds for each of the 6 muscles
  const specs = (d.catalog && d.catalog.muscle_specs) || {};
  const muscles = (d.catalog && d.catalog.muscles) || [];
  if (Object.keys(specs).length && muscles.length) {
    const subTitle = document.createElement('div');
    subTitle.className = 'card-title';
    subTitle.style.marginTop = '4px';
    subTitle.textContent = 'Ориентиры силы подхода по 6 мышцам (для входа в стадию)';
    box.appendChild(subTitle);

    const thrWrap = document.createElement('div');
    thrWrap.className = 'rank-table-scroll';
    const tTable = document.createElement('table');
    tTable.className = 'rank-table';

    const tThead = document.createElement('thead');
    const tHeadRow = document.createElement('tr');
    ['Группа мышц', 'Практик (Ст. 1)', 'Спортсмен (Ст. 2)', 'Мастер (Ст. 3)', 'Атлет (Ст. 4)'].forEach((h) => {
      const th = document.createElement('th');
      th.textContent = h;
      tHeadRow.appendChild(th);
    });
    tThead.appendChild(tHeadRow);
    tTable.appendChild(tThead);

    const tTbody = document.createElement('tbody');
    muscles.forEach((m) => {
      const sp = specs[m.id];
      if (!sp || !sp.power_bounds) return;
      const tr = document.createElement('tr');
      const tdName = document.createElement('td');
      const dot = document.createElement('span');
      dot.className = 'muscle-dot';
      dot.style.backgroundColor = m.color;
      dot.style.marginRight = '6px';
      const nm = document.createElement('span');
      nm.style.fontWeight = '600';
      nm.textContent = m.name;
      const hint = document.createElement('div');
      hint.className = 'small muted';
      hint.textContent = sp.unit_hint;
      tdName.append(dot, nm, hint);
      tr.appendChild(tdName);

      [1, 2, 3, 4].forEach((stIdx) => {
        const td = document.createElement('td');
        td.className = 'mono';
        const pVal = formatThresholdVal(m.id, sp.power_bounds[stIdx]);
        const wVal = Math.round(sp.weekly_bounds[stIdx]);
        const pEl = document.createElement('div');
        pEl.textContent = `${pVal}+`;
        const wEl = document.createElement('div');
        wEl.className = 'small muted';
        wEl.textContent = `~${wVal}/нед`;
        td.append(pEl, wEl);
        tr.appendChild(td);
      });
      tTbody.appendChild(tr);
    });
    tTable.appendChild(tTbody);
    thrWrap.appendChild(tTable);
    box.appendChild(thrWrap);
  }

  const closeRow = document.createElement('div');
  closeRow.className = 'inline-row';
  closeRow.style.justifyContent = 'flex-end';
  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.className = 'primary';
  okBtn.textContent = 'Понятно';
  okBtn.addEventListener('click', closeModal);
  closeRow.appendChild(okBtn);
  box.appendChild(closeRow);

  modalRoot.appendChild(box);
  modalRoot.classList.remove('hidden');
}

function renderComparisonBlock(heading, comp) {
  const box = document.createElement('div');
  box.className = 'comp-card';
  const h = document.createElement('div');
  h.style.fontWeight = '700';
  h.style.fontSize = '13px';
  h.textContent = heading;
  box.appendChild(h);

  const metrics = document.createElement('div');
  metrics.className = 'comp-metrics';

  function makeCol(lbl, curVal, deltaVal, suffix = '') {
    const c = document.createElement('div');
    const l = document.createElement('div');
    l.className = 'small muted';
    l.textContent = lbl;
    const v = document.createElement('div');
    v.style.fontSize = '17px';
    v.style.fontWeight = '800';
    v.textContent = String(curVal);
    const dEl = document.createElement('div');
    if (deltaVal === null || deltaVal === undefined) {
      dEl.className = 'delta-flat';
      dEl.textContent = 'новый период';
    } else if (deltaVal > 0) {
      dEl.className = 'delta-pos';
      dEl.textContent = `+${deltaVal}${suffix}`;
    } else if (deltaVal < 0) {
      dEl.className = 'delta-neg';
      dEl.textContent = `${deltaVal}${suffix}`;
    } else {
      dEl.className = 'delta-flat';
      dEl.textContent = `0${suffix}`;
    }
    c.append(l, v, dEl);
    return c;
  }

  metrics.append(
    makeCol('Подходов', comp.current.sets, comp.delta_sets),
    makeCol('Нагрузка', comp.current.load, comp.delta_load_pct, '%'),
    makeCol('Акт. дней', comp.current.active_days, comp.delta_days)
  );
  box.appendChild(metrics);
  return box;
}

/* ==================== STAGE 2: JSON BACKUP & ADMIN SANDBOX ==================== */
function renderBackupCard() {
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Бэкап персонажа (JSON)';
  card.appendChild(title);

  const desc = document.createElement('div');
  desc.className = 'small muted';
  desc.textContent = 'Сохраняет всю историю тренировок, упражнения и настройки в один JSON-файл. Сервер также автоматически создаёт ежедневные резервные снапшоты SQLite (хранится 30 активных дней + бэкапы перед обновлениями).';
  card.appendChild(desc);

  const bk = state.dashboard && state.dashboard.backups;
  if (bk) {
    const bkInfo = document.createElement('div');
    bkInfo.className = 'small';
    bkInfo.style.color = '#7be3a8';
    bkInfo.textContent = bk.total_count > 0
      ? `🛡 Авто-бэкапов SQLite на сервере: ${bk.total_count} (ежедневных: ${bk.daily_count}) · Последний: ${bk.latest_filename}`
      : '🛡 Ежедневный авто-бэкап SQLite создастся автоматически при первой записи тренировки.';
    card.appendChild(bkInfo);
  }

  const btns = document.createElement('div');
  btns.className = 'inline-row';

  const expBtn = document.createElement('button');
  expBtn.type = 'button';
  expBtn.className = 'emerald';
  expBtn.textContent = '⬇ Скачать JSON-бэкап';
  expBtn.addEventListener('click', async () => {
    try {
      const data = await apiRequest('GET', '/api/backup/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `daymark_backup_${state.dashboard.heatmap.today}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('JSON-бэкап скачан!');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'application/json,.json';
  fileInput.className = 'hidden';
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await apiRequest('POST', '/api/backup/import', parsed);
      await loadDashboard(true);
      showToast(`Импортировано записей: ${res.imported_logs} (снапшот: ${res.snapshot_file})`);
    } catch (err) {
      showToast(`Ошибка импорта: ${err.message}`, true);
    } finally {
      fileInput.value = '';
    }
  });

  const impBtn = document.createElement('button');
  impBtn.type = 'button';
  impBtn.textContent = '⬆ Восстановить из JSON';
  impBtn.addEventListener('click', () => fileInput.click());

  btns.append(expBtn, impBtn, fileInput);
  card.appendChild(btns);
  return card;
}

function renderSandboxCard() {
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Тех-аккаунт и Песочница (безопасный полигон)';
  card.appendChild(title);

  const info = document.createElement('div');
  info.className = 'small muted';
  info.textContent = 'Все симуляции и сбросы работают СТРОГО на отдельном тех-аккаунте (sandbox_hero) и никогда не затрагивают твой основной профиль.';
  card.appendChild(info);

  const st = state.sandboxStatus;
  if (!st || !st.test_account) {
    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'primary';
    createBtn.textContent = '+ Создать тех-аккаунт (sandbox_hero)';
    createBtn.addEventListener('click', async () => {
      try {
        const res = await apiRequest('POST', '/api/admin/sandbox/create-test-account');
        state.lastSandboxPassword = res.generated_password || null;
        await loadSandboxData();
        render();
        showToast(
          res.generated_password
            ? `Тех-аккаунт sandbox_hero создан. Пароль (сохрани, показан 1 раз): ${res.generated_password}`
            : 'Тех-аккаунт sandbox_hero готов.'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
    card.appendChild(createBtn);
    return card;
  }

  const acc = st.test_account;
  const accLine = document.createElement('div');
  accLine.className = 'small';
  accLine.textContent = state.lastSandboxPassword
    ? `Тех-аккаунт: ${acc.username} · Одноразовый пароль: ${state.lastSandboxPassword} · Записей: ${acc.sets_count}`
    : `Тех-аккаунт: ${acc.username} · Записей: ${acc.sets_count}`;
  card.appendChild(accLine);

  const scWrap = document.createElement('div');
  scWrap.className = 'stack';
  scWrap.style.gap = '6px';
  Object.entries(st.scenarios || {}).forEach(([scKey, scLabel]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.style.textAlign = 'left';
    b.textContent = `▶ ${scLabel}`;
    b.addEventListener('click', async () => {
      try {
        const res = await apiRequest('POST', '/api/admin/sandbox/simulate', {
          target_user_id: acc.id,
          scenario: scKey,
        });
        await loadSandboxData();
        render();
        showToast(`Сценарий выполнен: добавлено ${res.inserted_sets} подходов.`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
    scWrap.appendChild(b);
  });
  card.appendChild(scWrap);

  const spoilerBtn = document.createElement('button');
  spoilerBtn.type = 'button';
  spoilerBtn.className = 'chip' + (state.dashboard.settings.spoiler_guard ? ' active' : '');
  spoilerBtn.textContent = state.dashboard.settings.spoiler_guard
    ? '🙈 Анти-спойлер закрытых наград: Вкл'
    : '👁 Анти-спойлер закрытых наград: Выкл';
  spoilerBtn.addEventListener('click', async () => {
    await apiRequest('PATCH', '/api/settings', { spoiler_guard: !state.dashboard.settings.spoiler_guard });
    await loadDashboard(false);
    showToast('Настройка анти-спойлера обновлена.');
  });
  card.appendChild(spoilerBtn);

  const btnRow = document.createElement('div');
  btnRow.className = 'row';
  btnRow.style.gap = '8px';
  btnRow.style.flexWrap = 'wrap';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'danger';
  resetBtn.textContent = 'Сбросить тех-аккаунт к нулю';
  resetBtn.addEventListener('click', async () => {
    await apiRequest('POST', '/api/admin/sandbox/reset', { target_user_id: acc.id });
    await loadSandboxData();
    render();
    showToast('Тех-аккаунт сброшен.');
  });
  btnRow.appendChild(resetBtn);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'danger';
  delBtn.textContent = 'Удалить тех-аккаунт';
  delBtn.addEventListener('click', async () => {
    await apiRequest('POST', '/api/admin/sandbox/delete', { target_user_id: acc.id });
    state.lastSandboxPassword = null;
    await loadSandboxData();
    render();
    showToast('Тех-аккаунт удалён.');
  });
  btnRow.appendChild(delBtn);
  card.appendChild(btnRow);

  // Live Sandbox Preview box
  if (state.sandboxPreview && state.sandboxPreview.progression) {
    const sp = state.sandboxPreview.progression;
    const prev = document.createElement('div');
    prev.className = 'sandbox-preview';

    const hdr = document.createElement('div');
    hdr.style.fontWeight = '700';
    hdr.style.fontSize = '13px';
    hdr.style.color = 'var(--accent)';
    hdr.textContent = `Предпросмотр тех-героя: Ур. ${sp.level.level} (${sp.level.era_title}) · Тонус ${sp.tonus.value}% · Форма: ${sp.overall_body.title}`;
    prev.appendChild(hdr);

    Object.values(sp.muscles).forEach((m) => {
      const line = document.createElement('div');
      line.className = 'small';
      line.textContent = `${m.name}: ${m.title} (Ст. ${m.stage}, ${m.code}) · сила ~${m.working_power}, нед. ~${m.weekly_volume}` + (m.muscle_memory_active ? ' ⚡ Память 2.5×' : '');
      prev.appendChild(line);
    });
    card.appendChild(prev);
  }

  return card;
}

/* ==================== STAGE 4C: ON-SCENE RPG POPOVER & LIVE STATIC TIMER ==================== */
function getZoneExercises(zone) {
  const all = (state.dashboard && state.dashboard.exercises) || [];
  const bySlug = (slugs) => slugs.map((s) => all.find((e) => e.slug === s)).filter(Boolean);
  if (zone === 'pullup_bar') return bySlug(['pullups', 'wide_pullups', 'chinups', 'dead_hang', 'hanging_leg_raises']);
  if (zone === 'dip_bars') return bySlug(['dips']);
  if (zone === 'bench') return bySlug(['decline_pushups', 'pushups']);
  if (zone === 'floor') return bySlug(['pushups', 'squats', 'plank', 'crunches', 'lunges', 'wall_sit', 'gripper_ring', 'gripper_spring']);
  // Hero menu -> respect enabled equipment on the active location so unavailable bar/dip animations aren't offered!
  const loc = (state.dashboard && state.dashboard.settings && state.dashboard.settings.active_location) || 'room';
  const locEqAll = (state.dashboard && state.dashboard.settings && state.dashboard.settings.location_equipment) || {};
  const defaults = {
    room: { bench: true, pullup_bar: false, dip_bars: false },
    yard: { bench: true, pullup_bar: true, dip_bars: true },
    hill: { bench: true, pullup_bar: false, dip_bars: false },
  };
  const eq = { ...(defaults[loc] || defaults.room), ...(locEqAll[loc] || {}) };
  const allowed = all.filter((e) => {
    if ((e.anim === 'pullup' || e.anim === 'hang') && !eq.pullup_bar) return false;
    if (e.anim === 'dip' && !eq.dip_bars) return false;
    return true;
  });
  const active = allowed.filter((e) => e.is_active);
  return active.length ? [...active, ...allowed.filter((e) => !e.is_active)] : allowed;
}

function openScenePopover(mode, zone, info) {
  const pool = getZoneExercises(zone);
  const first = pool[0] || (state.dashboard && state.dashboard.exercises[0]) || null;
  const lm = (first && first.last_meta) || {};
  const defLeft = lm.reps_left || (first && first.slug === 'gripper_ring' ? 30 : 15);
  // Capture exact logical bounding box of clicked hero/equipment so floating game items stay anchored to it!
  const spot = info && info.spot ? { x: info.spot.x, y: info.spot.y, w: info.spot.w, h: info.spot.h } : null;
  state.scenePopover = {
    mode,
    originMode: mode,
    zone,
    spot,
    relX: info ? info.relX : 280,
    relY: info ? info.relY : 180,
    exId: first ? first.id : null,
    val: first ? (first.last_value || (first.unit === 'seconds' ? 45 : (first.slug === 'pullups' ? 5 : 15))) : 15,
    kg: lm.resistance_kg || (first && first.slug === 'gripper_ring' ? 25 : 40),
    left: defLeft,
    right: lm.reps_right || defLeft,
  };
  renderSceneOverlays();
}

function closeScenePopover() {
  state.scenePopover = null;
  renderSceneOverlays();
}

function stopSceneTimerInterval() {
  if (state.sceneTimer.intervalId) {
    clearInterval(state.sceneTimer.intervalId);
    state.sceneTimer.intervalId = null;
  }
}

function startSceneTimer(exercise) {
  if (!exercise) return;
  soundEngine.unlockFromGesture();
  stopSceneTimerInterval();
  state.scenePopover = null;
  const t = state.sceneTimer;
  t.active = true;
  t.paused = false;
  t.exercise = exercise;
  t.elapsed = 0;
  t.lastChimeAt = 0;
  t.countdown = t.prestart ? 3 : 0;

  if (isGameMode()) {
    if (state.gameDrawer) {
      state.gameDrawer = null;
      renderGameDrawerOnly();
    }
  } else if (state.tab !== 'home') {
    state.tab = 'home';
    render();
  }
  if (activeScene) {
    activeScene.setTimerHoldAnim(t.countdown > 0 ? null : (exercise.anim || 'plank'));
  }
  if (t.countdown > 0) soundEngine.playTimerTick(false);

  t.intervalId = setInterval(() => {
    if (!t.active || t.paused) return;
    if (t.countdown > 0) {
      t.countdown -= 1;
      if (t.countdown > 0) {
        soundEngine.playTimerTick(false);
      } else {
        soundEngine.playTimerTick(true);
        if (activeScene) activeScene.setTimerHoldAnim(exercise.anim || 'plank');
      }
      updateSceneTimerClockDom();
      return;
    }
    t.elapsed += 1;
    if (t.chimeSec > 0 && t.elapsed > 0 && t.elapsed % t.chimeSec === 0 && t.lastChimeAt !== t.elapsed) {
      t.lastChimeAt = t.elapsed;
      soundEngine.playTimerChime();
    }
    updateSceneTimerClockDom();
  }, 1000);

  renderSceneOverlays();
}

function updateSceneTimerClockDom() {
  const clk = document.getElementById('sceneTimerClock');
  const sub = document.getElementById('sceneTimerSub');
  const t = state.sceneTimer;
  if (clk) {
    if (t.countdown > 0) {
      clk.className = 'scene-timer-clock mono countdown';
      clk.textContent = `-${t.countdown}`;
    } else {
      clk.className = 'scene-timer-clock mono';
      clk.textContent = formatStopwatch(t.elapsed);
    }
  }
  if (sub) {
    sub.textContent = t.paused ? 'На паузе' : (t.countdown > 0 ? 'Приготовься...' : 'Герой держит позу');
  }
}

async function finishSceneTimer() {
  const t = state.sceneTimer;
  const ex = t.exercise;
  const secs = Math.max(1, t.elapsed);
  stopSceneTimerInterval();
  t.active = false;
  t.paused = false;
  t.countdown = 0;
  t.elapsed = 0;
  t.exercise = null;
  if (activeScene) activeScene.setTimerHoldAnim(null);
  renderSceneOverlays();
  if (ex) {
    await submitLog(ex, false, { value: secs, skipAnim: true });
  }
}

function cancelSceneTimer() {
  stopSceneTimerInterval();
  const t = state.sceneTimer;
  t.active = false;
  t.paused = false;
  t.countdown = 0;
  t.elapsed = 0;
  t.exercise = null;
  if (activeScene) activeScene.setTimerHoldAnim(null);
  renderSceneOverlays();
}

function renderSceneOverlays() {
  const popRoot = document.getElementById('scenePopoverRoot');
  const timerRoot = document.getElementById('sceneTimerRoot');
  const boxEl = document.getElementById('worldCanvasBox');

  // 1) Styled On-Scene Static Timer HUD pinned cleanly at top center of canvas
  if (timerRoot) {
    timerRoot.textContent = '';
    const t = state.sceneTimer;
    if (t.active && t.exercise) {
      const hud = document.createElement('div');
      hud.className = 'scene-timer-hud';

      const meta = document.createElement('div');
      const ttl = document.createElement('div');
      ttl.className = 'scene-timer-title';
      ttl.textContent = `⏱ ${t.exercise.name}`;
      const sub = document.createElement('div');
      sub.id = 'sceneTimerSub';
      sub.className = 'small muted';
      sub.textContent = t.paused ? 'На паузе' : (t.countdown > 0 ? 'Приготовься...' : 'Герой держит позу');
      meta.append(ttl, sub);

      const clk = document.createElement('div');
      clk.id = 'sceneTimerClock';
      clk.className = 'scene-timer-clock mono' + (t.countdown > 0 ? ' countdown' : '');
      clk.textContent = t.countdown > 0 ? `-${t.countdown}` : formatStopwatch(t.elapsed);

      const btns = document.createElement('div');
      btns.className = 'scene-timer-btns';

      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.textContent = t.paused ? '▶ Продолжить' : '⏸ Пауза';
      pauseBtn.addEventListener('click', () => {
        t.paused = !t.paused;
        if (activeScene) activeScene.setTimerHoldAnim(t.paused ? null : (t.exercise.anim || 'plank'));
        renderSceneOverlays();
      });

      const chimeBtn = document.createElement('button');
      chimeBtn.type = 'button';
      chimeBtn.className = 'chip';
      chimeBtn.title = 'Мягкий звуковой сигнал каждые 30 или 60 сек';
      chimeBtn.textContent = t.chimeSec ? `🔔 ${t.chimeSec}с` : '🔕 Выкл';
      chimeBtn.addEventListener('click', () => {
        t.chimeSec = t.chimeSec === 30 ? 60 : (t.chimeSec === 60 ? 0 : 30);
        renderSceneOverlays();
      });

      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'primary';
      doneBtn.textContent = '✓ Завершить и записать';
      doneBtn.addEventListener('click', finishSceneTimer);

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'danger';
      cancelBtn.textContent = 'Отмена';
      cancelBtn.addEventListener('click', cancelSceneTimer);

      btns.append(pauseBtn, chimeBtn, doneBtn, cancelBtn);
      hud.append(meta, clk, btns);
      timerRoot.appendChild(hud);
    }
  }

  // 2) Native Diegetic In-Game Floating Action Items anchored beside hero/equipment (ZERO window frame/header/X!)
  if (popRoot) {
    popRoot.textContent = '';
    const pop = state.scenePopover;
    const d = state.dashboard;
    if (!pop || !d) return;

    const bw = boxEl ? boxEl.clientWidth : 800;
    const bh = boxEl ? boxEl.clientHeight : 450;
    const isNarrow = bw < 460;
    const menuW = isNarrow ? (pop.mode === 'hero' ? 142 : 178) : (pop.mode === 'hero' ? 196 : 232);
    const menuH = isNarrow ? (pop.mode === 'hero' ? 116 : 108) : (pop.mode === 'hero' ? 168 : 138);

    // Anchor fixedly beside the hero/equipment bounding box (right side by default, auto-flip left near right edge)
    let anchorLeft = (pop.relX || bw * 0.5) + 14;
    let anchorTop = (pop.relY || bh * 0.35) - 24;
    let side = 'right';
    if (pop.spot) {
      const sx = (pop.spot.x / 960) * bw;
      const sy = (pop.spot.y / 540) * bh;
      const sw = (pop.spot.w / 960) * bw;
      const sh = (pop.spot.h / 540) * bh;
      const spotCenterRatio = (pop.spot.x + pop.spot.w / 2) / 960;
      if (spotCenterRatio > 0.60 || sx + sw + 12 + menuW > bw - 8) {
        side = 'left';
        anchorLeft = sx - menuW - 12;
      } else {
        side = 'right';
        anchorLeft = sx + sw + 12;
      }
      anchorTop = sy + Math.min(28, sh * 0.14);
    } else if (anchorLeft + menuW > bw - 8) {
      side = 'left';
      anchorLeft = (pop.relX || bw * 0.5) - menuW - 14;
    }

    const leftPx = Math.max(8, Math.min(bw - menuW - 8, Math.round(anchorLeft)));
    const topPx = Math.max(8, Math.min(bh - menuH - 8, Math.round(anchorTop)));

    const menu = document.createElement('div');
    menu.className = `scene-diegetic-menu side-${side}`;
    menu.style.left = `${leftPx}px`;
    menu.style.top = `${topPx}px`;
    menu.style.width = `${menuW}px`;

    if (pop.mode === 'hero') {
      const sickActive = Boolean(d.gamification && d.gamification.sick_mode && d.gamification.sick_mode.active);
      const items = [
        {
          icon: '💪',
          label: 'Позаниматься',
          handler: () => {
            pop.mode = 'workout';
            renderSceneOverlays();
          },
        },
        {
          icon: '☕',
          label: sickActive ? 'Выйти из чая' : 'Режим чая',
          handler: async () => {
            closeScenePopover();
            await apiRequest('POST', '/api/sick-mode', { active: !sickActive });
            await loadDashboard(false);
            updateDialogueByRealState();
            render();
            showToast(!sickActive ? 'Включён режим восстановления с чаем.' : 'Режим чая выключен.');
          },
        },
        {
          icon: '🧥',
          label: 'Гардероб',
          handler: () => {
            closeScenePopover();
            navigateToSection('achievements', { achSubTab: 'wardrobe' });
          },
        },
        {
          icon: '📊',
          label: 'Осмотреть статы',
          handler: () => {
            closeScenePopover();
            openHeroInspectModal(d);
          },
        },
      ];

      items.forEach((it, idx) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'scene-diegetic-item';
        b.style.animationDelay = `${idx * 35}ms`;
        const ic = document.createElement('span');
        ic.className = 'scene-diegetic-ico';
        ic.textContent = it.icon;
        const tx = document.createElement('span');
        tx.className = 'scene-diegetic-txt';
        tx.textContent = it.label;
        b.append(ic, tx);
        b.addEventListener('click', it.handler);
        menu.appendChild(b);
      });
    } else {
      // Lightweight diegetic floating workout strips (no heavy modal window!)
      const pool = getZoneExercises(pop.zone);
      const curEx = pool.find((e) => e.id === pop.exId) || pool[0];

      const strip1 = document.createElement('div');
      strip1.className = 'scene-diegetic-strip';
      strip1.style.animationDelay = '0ms';
      const sel = document.createElement('select');
      sel.className = 'scene-diegetic-select';
      pool.forEach((ex) => {
        const o = document.createElement('option');
        o.value = String(ex.id);
        o.textContent = ex.name;
        if (ex.id === pop.exId) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener('change', () => {
        const nextEx = pool.find((e) => e.id === Number(sel.value)) || pool[0];
        if (!nextEx) return;
        pop.exId = nextEx.id;
        const lm = nextEx.last_meta || {};
        pop.val = nextEx.last_value || (nextEx.unit === 'seconds' ? 45 : (nextEx.slug === 'pullups' ? 5 : 15));
        pop.kg = lm.resistance_kg || (nextEx.slug === 'gripper_ring' ? 25 : 40);
        pop.left = lm.reps_left || (nextEx.slug === 'gripper_ring' ? 30 : 15);
        pop.right = lm.reps_right || pop.left;
        renderSceneOverlays();
      });
      strip1.appendChild(sel);
      menu.appendChild(strip1);

      const strip2 = document.createElement('div');
      strip2.className = 'scene-diegetic-strip';
      strip2.style.animationDelay = '35ms';
      if (curEx && curEx.category === 'grip') {
        const row1 = document.createElement('div');
        row1.className = 'scene-diegetic-inputs grip';
        const kgInp = document.createElement('input');
        kgInp.type = 'number'; kgInp.min = '1'; kgInp.max = '300';
        kgInp.placeholder = 'кг'; kgInp.value = String(pop.kg);
        kgInp.title = 'Жёсткость (кг)';
        kgInp.addEventListener('input', () => { pop.kg = Number(kgInp.value) || 40; });
        const lInp = document.createElement('input');
        lInp.type = 'number'; lInp.min = '0'; lInp.value = String(pop.left); lInp.placeholder = 'Л'; lInp.title = 'Левая рука';
        const rInp = document.createElement('input');
        rInp.type = 'number'; rInp.min = '0'; rInp.value = String(pop.right); rInp.placeholder = 'П'; rInp.title = 'Правая рука';
        lInp.addEventListener('input', () => { pop.left = Math.max(0, Number(lInp.value) || 0); });
        rInp.addEventListener('input', () => { pop.right = Math.max(0, Number(rInp.value) || 0); });
        row1.append(kgInp, lInp, rInp);
        strip2.appendChild(row1);
      } else if (curEx) {
        const row1 = document.createElement('div');
        row1.className = 'scene-diegetic-inputs';
        const valInp = document.createElement('input');
        valInp.type = 'number';
        valInp.min = '1';
        valInp.value = String(pop.val);
        valInp.placeholder = curEx.unit === 'seconds' ? 'Сек.' : 'Раз';
        valInp.addEventListener('input', () => { pop.val = Math.max(1, Number(valInp.value) || 1); });
        const unitLbl = document.createElement('span');
        unitLbl.className = 'scene-diegetic-unit';
        unitLbl.textContent = curEx.unit === 'seconds' ? 'сек' : 'раз';
        row1.append(valInp, unitLbl);
        strip2.appendChild(row1);
      }
      menu.appendChild(strip2);

      // Action pills right below (Save / Timer / Back)
      const actRow = document.createElement('div');
      actRow.className = 'scene-diegetic-actrow';
      actRow.style.animationDelay = '70ms';

      if (curEx) {
        const goBtn = document.createElement('button');
        goBtn.type = 'button';
        goBtn.className = 'scene-diegetic-pill accent';
        goBtn.textContent = '✓ Записать';
        goBtn.addEventListener('click', async () => {
          const override = curEx.category === 'grip'
            ? { resistance_kg: pop.kg, reps_left: pop.left, reps_right: pop.right, value: (pop.left || 0) + (pop.right || 0) }
            : { value: pop.val };
          closeScenePopover();
          await submitLog(curEx, false, override);
        });
        actRow.appendChild(goBtn);
      }

      if (curEx && curEx.unit === 'seconds') {
        const tBtn = document.createElement('button');
        tBtn.type = 'button';
        tBtn.className = 'scene-diegetic-pill emerald';
        tBtn.textContent = '⏱ Таймер';
        tBtn.title = state.sceneTimer.prestart ? 'Старт таймера (с 3с предстартом)' : 'Старт таймера сразу';
        tBtn.addEventListener('click', () => startSceneTimer(curEx));
        actRow.appendChild(tBtn);

        const preBtn = document.createElement('button');
        preBtn.type = 'button';
        preBtn.className = 'scene-diegetic-pill' + (state.sceneTimer.prestart ? ' on' : '');
        preBtn.textContent = '3с';
        preBtn.title = state.sceneTimer.prestart ? 'Предстарт 3 сек: Вкл' : 'Предстарт 3 сек: Выкл';
        preBtn.addEventListener('click', () => {
          state.sceneTimer.prestart = !state.sceneTimer.prestart;
          renderSceneOverlays();
        });
        actRow.appendChild(preBtn);
      }

      if (pop.originMode === 'hero') {
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'scene-diegetic-pill';
        backBtn.textContent = '←';
        backBtn.title = 'Назад к действиям героя';
        backBtn.addEventListener('click', () => {
          pop.mode = 'hero';
          renderSceneOverlays();
        });
        actRow.appendChild(backBtn);
      }

      menu.appendChild(actRow);
    }

    popRoot.appendChild(menu);
  }
}

/* ==================== STAGE 4C: LIVING HD-2D 1920x1080 WORLD & APPEARANCE EDITOR ==================== */
function syncLivingWorldSceneState() {
  if (!activeScene || activeScene.destroyed || !state.dashboard) return;
  const d = state.dashboard;
  const p = d.progression;
  const gam = d.gamification;
  const lv = p ? p.level : { level: 1, unlocks: { locations: { room: true, yard: false, hill: false } } };
  const env = currentWorldEnv();
  const activeLoc = d.settings.active_location || 'room';

  const ownedShopIds = new Set(
    ((gam && gam.shop && gam.shop.items) || [])
      .filter((i) => i.owned && i.equipped)
      .map((i) => i.id)
  );
  const relicsById = {};
  ((gam && gam.relics && gam.relics.items) || []).forEach((r) => {
    relicsById[r.id] = r;
  });
  const previewStage = (state.sandboxPreview && typeof state.sandboxPreview.stage === 'number')
    ? state.sandboxPreview.stage
    : (p ? p.overall_body.stage : 0);

  activeScene.updateState({
    location: activeLoc,
    level: lv.level,
    stage: previewStage,
    tonus: p ? p.tonus.value : 0,
    timeOfDay: env.timeOfDay,
    season: env.season,
    weather: env.weather,
    palette: d.settings.world_palette || 'cozy',
    appearance: d.settings.appearance || {},
    locationEquipment: d.settings.location_equipment || {},
    sickMode: Boolean(gam && gam.sick_mode && gam.sick_mode.active),
    todaySets: d.heatmap.rhythm.today_sets,
    ownedShopIds,
    wallRelicId: gam && gam.relics ? gam.relics.wall_relic_id : null,
    relicsById,
    hasMythicAltar: Boolean(relicsById.star_altar && relicsById.star_altar.unlocked),
    activeTimerAnim: state.sceneTimer.active && !state.sceneTimer.paused && state.sceneTimer.countdown === 0 && state.sceneTimer.exercise
      ? (state.sceneTimer.exercise.anim || 'plank')
      : null,
  });

  if (state.pendingWorkoutAnim) {
    const req = typeof state.pendingWorkoutAnim === 'string'
      ? { mode: state.pendingWorkoutAnim, followUp: null }
      : state.pendingWorkoutAnim;
    state.pendingWorkoutAnim = null;
    if (req.followUp) {
      activeScene.triggerWorkoutAnimation(req.mode || 'pushup', 3200, req.followUp, 2800);
    } else {
      activeScene.triggerWorkoutAnimation(req.mode || 'pushup', req.mode === 'celebrate' ? 3200 : 4200);
    }
  }
}

function mountLivingWorldCanvas(box) {
  box.textContent = '';
  const canvas = document.createElement('canvas');
  canvas.width = 1920;
  canvas.height = 1080;
  canvas.className = 'world-canvas';

  const tip = document.createElement('div');
  tip.className = 'scene-tooltip hidden';

  const timerRoot = document.createElement('div');
  timerRoot.id = 'sceneTimerRoot';

  const popRoot = document.createElement('div');
  popRoot.id = 'scenePopoverRoot';

  box.append(canvas, tip, timerRoot, popRoot);

  activeScene = new DaymarkScene(canvas, tip, {
    onSwitchLocation: (locKey) => switchWorldLocation(locKey),
    onClickHero: (info) => openScenePopover('hero', 'hero', info),
    onClickEquipment: (zone, info) => openScenePopover('workout', zone, info),
    onClickRelicStand: () => {
      closeScenePopover();
      navigateToSection('achievements', { achSubTab: 'relics' });
      showToast('Реликвии сцены: здесь видно, как открыть и повесить каждый трофей.');
    },
    onClickEmpty: () => closeScenePopover(),
  });
  syncLivingWorldSceneState();

  // Render active on-scene timer or popover after DOM attaches
  setTimeout(() => renderSceneOverlays(), 0);
}

function renderLivingWorldCard() {
  const d = state.dashboard;
  const p = d.progression;
  const lv = p ? p.level : { level: 1, unlocks: { locations: { room: true, yard: false, hill: false } } };
  const env = currentWorldEnv();
  const activeLoc = d.settings.active_location || 'room';

  const card = document.createElement('section');
  card.className = 'card world-stage-card';

  const box = document.createElement('div');
  box.id = 'worldCanvasBox';
  box.className = 'world-canvas-box';
  mountLivingWorldCanvas(box);
  card.appendChild(box);

  // Compact Location Switcher + Weather Info + Separate Audio Volume Sliders Bar
  const bar = document.createElement('div');
  bar.className = 'world-controls-bar';

  const locRow = document.createElement('div');
  locRow.className = 'inline-row';
  [
    { key: 'room', label: '🏠 Дом', req: 1 },
    { key: 'yard', label: '🌳 Двор', req: 5 },
    { key: 'hill', label: '🔥 Поляна', req: 10 },
  ].forEach((loc) => {
    const unlocked = Boolean(lv.unlocks && lv.unlocks.locations && lv.unlocks.locations[loc.key]);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (activeLoc === loc.key ? ' active' : '');
    b.disabled = !unlocked;
    b.textContent = unlocked ? loc.label : `${loc.label} (Ур. ${loc.req})`;
    b.addEventListener('click', () => switchWorldLocation(loc.key));
    locRow.appendChild(b);
  });

  const rightRow = document.createElement('div');
  rightRow.className = 'audio-control-cluster';

  const envBadge = document.createElement('span');
  envBadge.className = 'badge-tag';
  envBadge.textContent = `${(SEASONS[env.season] || SEASONS.autumn).name} · ${TIME_RU[env.timeOfDay] || env.timeOfDay} · ${WEATHER_RU[env.weather] || env.weather}`;
  rightRow.appendChild(envBadge);

  const audioPrefs = soundEngine.getPrefs();
  const sndEnabled = Boolean(d.settings.sound_enabled);

  const masterSnd = document.createElement('button');
  masterSnd.type = 'button';
  masterSnd.className = 'chip' + (sndEnabled ? ' active' : '');
  masterSnd.textContent = sndEnabled ? '🔊' : '🔇';
  masterSnd.title = sndEnabled ? 'Выключить весь звук' : 'Включить звук';
  masterSnd.addEventListener('click', async () => {
    const next = !sndEnabled;
    soundEngine.setEnabled(next, true);
    if (next) soundEngine.playLog();
    try {
      await apiRequest('PATCH', '/api/settings', { sound_enabled: next });
      await loadDashboard(false);
    } catch (err) {
      showToast(err.message, true);
    }
  });
  rightRow.appendChild(masterSnd);

  // Seamless unified Atmosphere toggle + custom range slider (ZERO nested double borders!)
  const ambOn = sndEnabled && audioPrefs.ambient;
  const ambChan = document.createElement('div');
  ambChan.className = 'audio-channel' + (ambOn ? ' on' : '');
  const ambBtn = document.createElement('button');
  ambBtn.type = 'button';
  ambBtn.className = 'audio-ch-toggle';
  ambBtn.textContent = '🔥 Атм.';
  ambBtn.title = 'Атмосфера локации (очаг, погода, сезонная природа)';
  ambBtn.addEventListener('click', async () => {
    const nextAmb = !audioPrefs.ambient;
    if (!sndEnabled && nextAmb) {
      soundEngine.setEnabled(true, true);
      await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      d.settings.sound_enabled = true;
    }
    soundEngine.setAmbientEnabled(nextAmb, true);
    render();
  });
  const ambVol = document.createElement('input');
  ambVol.type = 'range';
  ambVol.min = '0';
  ambVol.max = '1';
  ambVol.step = '0.02';
  ambVol.value = String(audioPrefs.ambientVolume);
  ambVol.style.setProperty('--pct', `${Math.round(Number(audioPrefs.ambientVolume) * 100)}%`);
  ambVol.className = 'audio-ch-slider';
  ambVol.title = 'Громкость атмосферы';
  ambVol.addEventListener('input', () => {
    ambVol.style.setProperty('--pct', `${Math.round(Number(ambVol.value) * 100)}%`);
    soundEngine.unlockFromGesture();
    soundEngine.setAmbientVolume(ambVol.value);
  });
  ambChan.append(ambBtn, ambVol);
  rightRow.appendChild(ambChan);

  // Seamless unified Ambient Music toggle + custom range slider + seasonal track switcher
  const musOn = sndEnabled && audioPrefs.music;
  const musChan = document.createElement('div');
  musChan.className = 'audio-channel' + (musOn ? ' on' : '');
  const musBtn = document.createElement('button');
  musBtn.type = 'button';
  musBtn.className = 'audio-ch-toggle';
  musBtn.textContent = '🎵 Муз.';
  musBtn.title = audioPrefs.trackName ? `Сезонный эмбиент: ${audioPrefs.trackName}` : 'Спокойная сезонная музыка';
  musBtn.addEventListener('click', async () => {
    const nextMus = !audioPrefs.music;
    if (!sndEnabled && nextMus) {
      soundEngine.setEnabled(true, true);
      await apiRequest('PATCH', '/api/settings', { sound_enabled: true });
      d.settings.sound_enabled = true;
    }
    soundEngine.setMusicEnabled(nextMus, true);
    render();
  });
  const musVol = document.createElement('input');
  musVol.type = 'range';
  musVol.min = '0';
  musVol.max = '1';
  musVol.step = '0.02';
  musVol.value = String(audioPrefs.musicVolume);
  musVol.style.setProperty('--pct', `${Math.round(Number(audioPrefs.musicVolume) * 100)}%`);
  musVol.className = 'audio-ch-slider';
  musVol.title = 'Громкость музыки';
  musVol.addEventListener('input', () => {
    musVol.style.setProperty('--pct', `${Math.round(Number(musVol.value) * 100)}%`);
    soundEngine.unlockFromGesture();
    soundEngine.setMusicVolume(musVol.value);
  });
  musChan.append(musBtn, musVol);
  if (musOn) {
    const nextTrBtn = document.createElement('button');
    nextTrBtn.type = 'button';
    nextTrBtn.className = 'audio-ch-next';
    nextTrBtn.textContent = '⏭';
    nextTrBtn.title = `Следующая композиция (сейчас: ${audioPrefs.trackName})`;
    nextTrBtn.addEventListener('click', () => {
      const tr = soundEngine.nextTrack();
      showToast(`🎵 Композиция: ${tr.name}`);
      render();
    });
    musChan.appendChild(nextTrBtn);
  }
  rightRow.appendChild(musChan);

  bar.append(locRow, rightRow);
  card.appendChild(bar);

  return card;
}

async function switchWorldLocation(locKey) {
  try {
    soundEngine.unlockFromGesture();
    await apiRequest('PATCH', '/api/settings', { active_location: locKey });
    await loadDashboard(false);
    const names = { room: 'Дом (Уютная хижина)', yard: 'Двор у дома', hill: 'Поляна на холме' };
    showToast(`Локация: ${names[locKey] || locKey}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

function openHeroInspectModal(d) {
  const p = d.progression;
  const lv = p.level;
  const body = p.overall_body;
  const tn = p.tonus;
  const activeEq = (d.gamification && d.gamification.equipment && d.gamification.equipment.active) || {};

  modalRoot.textContent = '';
  const box = document.createElement('div');
  box.className = 'modal-box';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = `Осмотр героя · ${d.user.display_name}`;
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'chip';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', closeModal);
  head.append(title, closeBtn);
  box.appendChild(head);

  const row = document.createElement('div');
  row.className = 'avatar-modal-preview';
  const frame = document.createElement('div');
  frame.className = 'hero-portrait-frame avatar-lg';
  if (d.settings.avatar_url) {
    const img = document.createElement('img');
    img.className = 'hero-avatar-img';
    img.src = d.settings.avatar_url;
    img.alt = d.user.display_name;
    img.style.borderColor = stageRingColor(body.stage);
    frame.appendChild(img);
  } else {
    frame.appendChild(makeLivePortraitCanvas(d.settings.appearance, body.stage, 96));
  }
  const info = document.createElement('div');
  info.className = 'stack';
  info.style.gap = '3px';
  const l1 = document.createElement('div');
  l1.style.fontWeight = '700';
  l1.textContent = `Уровень ${lv.level} · ${lv.era_title}`;
  const l2 = document.createElement('div');
  l2.className = 'small';
  l2.style.color = 'var(--accent)';
  l2.textContent = `Общая форма: ${body.title} (Ст. ${body.stage})`;
  const l3 = document.createElement('div');
  l3.className = 'small muted';
  l3.textContent = `Тонус: ${tn.value}% (${tn.label}) · Стрик: ${d.heatmap.streak.current} дн.`;
  info.append(l1, l2, l3);
  row.append(frame, info);
  box.appendChild(row);

  const eqLine = document.createElement('div');
  eqLine.className = 'small muted';
  const worn = Object.values(activeEq).filter(Boolean).map((x) => x.name);
  eqLine.textContent = worn.length ? `Снаряжение: ${worn.join(' · ')}` : 'Снаряжение: налегке (базовая одежда)';
  box.appendChild(eqLine);

  const btns = document.createElement('div');
  btns.className = 'inline-row';
  const goStats = document.createElement('button');
  goStats.type = 'button';
  goStats.className = 'primary';
  goStats.textContent = 'Открыть «Герой и Статы»';
  goStats.addEventListener('click', async () => {
    closeModal();
    await navigateToSection('hero', { heroSubTab: 'muscles' });
  });
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.textContent = 'Закрыть';
  ok.addEventListener('click', closeModal);
  btns.append(goStats, ok);
  box.appendChild(btns);

  modalRoot.appendChild(box);
  modalRoot.classList.remove('hidden');
}

function renderWorldAppearanceCard(d) {
  const card = document.createElement('section');
  card.className = 'card';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Внешность героя, Палитра и Погода мира';
  card.appendChild(title);

  // 1) World Palette
  const wpLbl = document.createElement('div');
  wpLbl.className = 'small muted';
  wpLbl.textContent = 'Настроение / палитра мира:';
  const wpRow = document.createElement('div');
  wpRow.className = 'inline-row';
  Object.values(WORLD_PALETTES).forEach((pal) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + ((d.settings.world_palette || 'cozy') === pal.id ? ' active' : '');
    b.textContent = pal.name;
    b.addEventListener('click', async () => {
      await apiRequest('PATCH', '/api/settings', { world_palette: pal.id });
      await loadDashboard(false);
      showToast(`Палитра мира: ${pal.name}`);
    });
    wpRow.appendChild(b);
  });
  card.append(wpLbl, wpRow);

  // 2) Tunic Color Picker (default teal + any owned colors from Cozy Shop)
  const curShirt = (d.settings.appearance && d.settings.appearance.shirt_color) || '#264e53';
  const ownedColors = ((d.gamification && d.gamification.shop && d.gamification.shop.items) || [])
    .filter((i) => i.category === 'color' && i.owned);
  const shirtChoices = [
    { name: 'Базовая (Бирюза)', swatch: '#264e53' },
    ...ownedColors.map((c) => ({ name: c.name.replace('Туника ', ''), swatch: c.swatch })),
  ];
  const shLbl = document.createElement('div');
  shLbl.className = 'small muted';
  shLbl.textContent = 'Цвет базовой туники (новые открываются в Уютной лавке):';
  const shRow = document.createElement('div');
  shRow.className = 'inline-row';
  shirtChoices.forEach((ch) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (curShirt.toLowerCase() === ch.swatch.toLowerCase() ? ' active' : '');
    const sw = document.createElement('span');
    sw.className = 'shop-color-swatch';
    sw.style.width = '12px';
    sw.style.height = '12px';
    sw.style.marginRight = '6px';
    sw.style.verticalAlign = 'middle';
    sw.style.backgroundColor = ch.swatch;
    const nm = document.createElement('span');
    nm.textContent = ch.name;
    b.append(sw, nm);
    b.addEventListener('click', async () => {
      await apiRequest('PATCH', '/api/settings', { appearance: { shirt_color: ch.swatch } });
      await loadDashboard(false);
      showToast(`Цвет туники обновлён: ${ch.name}`);
    });
    shRow.appendChild(b);
  });
  card.append(shLbl, shRow);

  // 3) Season / Time / Weather preview (auto or manual preview — strictly season-consistent!)
  const env = currentWorldEnv();
  const wLbl = document.createElement('div');
  wLbl.className = 'small muted';
  wLbl.textContent = 'Сезон, время суток и погода (зимой без дождя, летом без снега):';
  card.appendChild(wLbl);

  const sRow = document.createElement('div');
  sRow.className = 'inline-row';
  const autoBtn = document.createElement('button');
  autoBtn.type = 'button';
  autoBtn.className = 'chip' + (!state.worldSeasonOverride && !state.worldTimeOverride && !state.worldWeatherOverride ? ' active' : '');
  autoBtn.textContent = 'Авто (по часам)';
  autoBtn.addEventListener('click', () => {
    state.worldSeasonOverride = null;
    state.worldTimeOverride = null;
    state.worldWeatherOverride = null;
    soundEngine.updateEnvironment(currentWorldEnv());
    render();
  });
  sRow.appendChild(autoBtn);

  Object.values(SEASONS).forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (env.season === s.id && state.worldSeasonOverride ? ' active' : '');
    b.textContent = s.name;
    b.addEventListener('click', () => {
      state.worldSeasonOverride = s.id;
      if (state.worldWeatherOverride) {
        state.worldWeatherOverride = sanitizeWeatherForSeason(state.worldWeatherOverride, s.id);
      }
      soundEngine.updateEnvironment(currentWorldEnv());
      render();
    });
    sRow.appendChild(b);
  });

  const twRow = document.createElement('div');
  twRow.className = 'inline-row';
  Object.entries(TIME_RU).forEach(([k, lbl]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (env.timeOfDay === k && state.worldTimeOverride ? ' active' : '');
    b.textContent = lbl;
    b.addEventListener('click', () => {
      state.worldTimeOverride = k;
      soundEngine.updateEnvironment(currentWorldEnv());
      render();
    });
    twRow.appendChild(b);
  });

  const allowedW = (SEASONS[env.season] || SEASONS.autumn).allowedWeather;
  const wRow = document.createElement('div');
  wRow.className = 'inline-row';
  Object.entries(WEATHER_RU).forEach(([k, lbl]) => {
    const ok = allowedW.includes(k);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (env.weather === k && state.worldWeatherOverride ? ' active' : '');
    b.disabled = !ok;
    b.textContent = lbl;
    b.addEventListener('click', () => {
      state.worldWeatherOverride = k;
      soundEngine.updateEnvironment(currentWorldEnv());
      render();
    });
    wRow.appendChild(b);
  });

  card.append(sRow, twRow, wRow);

  // 4) Modular Permanent Equipment per Location (Room / Yard / Hilltop)
  const eqLbl = document.createElement('div');
  eqLbl.className = 'small muted';
  eqLbl.style.marginTop = '6px';
  eqLbl.textContent = 'Постоянные снаряды на локациях (вписаны в интерьер без появления из воздуха):';
  card.appendChild(eqLbl);

  const curLocEq = d.settings.location_equipment || {};
  [
    {
      loc: 'room',
      name: '🏠 Дом',
      items: [
        { k: 'pullup_bar', label: 'Турник над дверью' },
        { k: 'dip_bars', label: 'Настенные брусья под окном' },
      ],
    },
    {
      loc: 'yard',
      name: '🌳 Двор',
      items: [
        { k: 'pullup_bar', label: 'Турник на дубе' },
        { k: 'dip_bars', label: 'Уличные брусья' },
      ],
    },
    {
      loc: 'hill',
      name: '🔥 Поляна',
      items: [
        { k: 'pullup_bar', label: 'Лесной турник' },
        { k: 'dip_bars', label: 'Брусья на поляне' },
      ],
    },
  ].forEach((group) => {
    const row = document.createElement('div');
    row.className = 'equip-loc-row';
    const lbl = document.createElement('span');
    lbl.className = 'small';
    lbl.style.fontWeight = '700';
    lbl.textContent = group.name;
    const btns = document.createElement('div');
    btns.className = 'inline-row';
    const locState = curLocEq[group.loc] || {};
    group.items.forEach((it) => {
      const on = Boolean(locState[it.k]);
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip' + (on ? ' active' : '');
      b.textContent = on ? `${it.label} ✓` : it.label;
      b.addEventListener('click', async () => {
        await apiRequest('PATCH', '/api/settings', {
          location_equipment: { [group.loc]: { [it.k]: !on } },
        });
        await loadDashboard(false);
        showToast(`${group.name}: ${it.label} ${!on ? 'установлены' : 'убраны'}.`);
      });
      btns.appendChild(b);
    });
    row.append(lbl, btns);
    card.appendChild(row);
  });

  // 5) Muted Balance Reminder groups (1-click restore)
  const mutedList = (d.settings && d.settings.muted_reminder_muscles) || [];
  if (mutedList.length) {
    const mLbl = document.createElement('div');
    mLbl.className = 'small muted';
    mLbl.style.marginTop = '4px';
    mLbl.textContent = 'Скрытые напоминания о балансе мышц (нажми, чтобы вернуть):';
    const mRow = document.createElement('div');
    mRow.className = 'inline-row';
    const musclesById = Object.fromEntries(((d.catalog && d.catalog.muscles) || []).map((m) => [m.id, m.name]));
    mutedList.forEach((mid) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = `↺ ${musclesById[mid] || mid}`;
      b.addEventListener('click', async () => {
        const next = mutedList.filter((x) => x !== mid);
        await apiRequest('PATCH', '/api/settings', { muted_reminder_muscles: next });
        await loadDashboard(false);
        showToast('Напоминания для группы восстановлены.');
      });
      mRow.appendChild(b);
    });
    card.append(mLbl, mRow);
  }

  return card;
}

modalRoot.addEventListener('click', (e) => {
  if (e.target === modalRoot) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (state.scenePopover) closeScenePopover();
    else if (!modalRoot.classList.contains('hidden')) closeModal();
    else if (state.audioMenuOpen) {
      state.audioMenuOpen = false;
      const pop = document.getElementById('gameAudioPopover');
      if (pop) pop.classList.add('hidden');
      const btn = document.querySelector('.game-audio-wrap .game-hud-btn');
      if (btn) btn.classList.remove('active');
    } else if (isGameMode() && state.gameDrawer) {
      state.gameDrawer = null;
      renderGameDrawerOnly();
    }
  }
});

bootstrap();
