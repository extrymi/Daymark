/**
 * Daymark Stage 5 — Game-First Indie-RPG Shell & Native Slide-Out Drawers.
 * Renders the full-viewport 16:9 HD-2D living world with minimal corner RPG HUD,
 * bottom dialogue + dock bar, compact audio popover, and non-destructive slide-out
 * RPG drawers (right-hand on desktop, bottom-sheet on mobile) hosting 100% of
 * Daymark features without duplicating backend or state logic.
 * All dynamic text uses textContent / safe DOM nodes (zero XSS surface).
 */

import { SEASONS, TIME_RU, WEATHER_RU } from './weather.js';

const DRAWER_META = {
  journal: { icon: '📖', title: 'Летопись и Запись' },
  hero: { icon: '⚔️', title: 'Герой и Статы' },
  achievements: { icon: '🏆', title: 'Трофеи и Гардероб' },
  shop: { icon: '🕯', title: 'Уютная лавка' },
  exercises: { icon: '💪', title: 'Упражнения' },
  settings: { icon: '⚙️', title: 'Мир и Настройки' },
};

const LOCATION_ITEMS = [
  { key: 'room', icon: '🏠', label: 'Дом', req: 1 },
  { key: 'yard', icon: '🌳', label: 'Двор', req: 5 },
  { key: 'hill', icon: '🔥', label: 'Поляна', req: 10 },
];

function extractHudVars(d) {
  const p = d.progression;
  const h = d.heatmap;
  const gam = d.gamification;
  const lv = p ? p.level : { level: 1, era_title: 'Новичок', progress_pct: 0, xp_in_level: 0, xp_to_next: 120, unlocks: { locations: { room: true, yard: false, hill: false } } };
  const tn = p ? p.tonus : { value: 0, label: 'Отдых', xp_bonus_pct: 0 };
  const body = p ? p.overall_body : { stage: 0, title: 'Новичок' };
  const activeLoc = (d.settings && d.settings.active_location) || 'room';
  const sickActive = Boolean(gam && gam.sick_mode && gam.sick_mode.active);
  return { p, h, gam, lv, tn, body, activeLoc, sickActive };
}

function buildGameTopHud(ctx) {
  const {
    d,
    state,
    env,
    soundEngine,
    makeLivePortraitCanvas,
    stageRingColor,
    onSwitchLocation,
    onSwitchUiMode,
    onToggleSound,
    onToggleAmbient,
    onSetAmbientVolume,
    onToggleMusic,
    onSetMusicVolume,
    onNextTrack,
    onOpenDrawer,
    onToggleAudioMenu,
  } = ctx;
  const { h, gam, lv, tn, body, activeLoc } = extractHudVars(d);

  const hudTop = document.createElement('header');
  hudTop.className = 'game-hud-top';

  // Left: Compact Hero RPG Plate (click opens Hero & Stats drawer)
  const heroPlate = document.createElement('button');
  heroPlate.type = 'button';
  heroPlate.className = 'game-hero-hud' + (state.gameDrawer === 'hero' ? ' active' : '');
  heroPlate.title = `Ур. ${lv.level} (${lv.era_title}) · Открыть «Герой и Статы»`;
  heroPlate.addEventListener('click', () => onOpenDrawer('hero'));

  const avWrap = document.createElement('div');
  avWrap.className = 'game-hero-avatar';
  if (d.settings && d.settings.avatar_url) {
    const img = document.createElement('img');
    img.className = 'hero-avatar-img';
    img.src = d.settings.avatar_url;
    img.alt = d.user.display_name;
    img.style.borderColor = stageRingColor(body.stage);
    avWrap.appendChild(img);
  } else {
    avWrap.appendChild(makeLivePortraitCanvas(d.settings.appearance, body.stage, 64));
  }
  const lvPill = document.createElement('span');
  lvPill.className = 'game-lv-pill mono';
  lvPill.textContent = String(lv.level);
  avWrap.appendChild(lvPill);

  const heroInfo = document.createElement('div');
  heroInfo.className = 'game-hero-info';

  const heroRow1 = document.createElement('div');
  heroRow1.className = 'game-hero-row1';
  const nameEl = document.createElement('span');
  nameEl.className = 'game-hero-name';
  nameEl.textContent = d.user.display_name;
  const eraEl = document.createElement('span');
  eraEl.className = 'game-hero-era';
  eraEl.textContent = lv.era_title;
  const streakEl = document.createElement('span');
  streakEl.className = 'game-streak-pill mono';
  streakEl.title = `Серия: ${h.streak.current} дн. · Сегодня подходов: ${h.rhythm.today_sets}`;
  streakEl.textContent = `🔥 ${h.streak.current}д`;
  heroRow1.append(nameEl, eraEl, streakEl);

  const barsWrap = document.createElement('div');
  barsWrap.className = 'game-mini-bars';

  const xpLine = document.createElement('div');
  xpLine.className = 'game-mini-bar-row';
  const xpLbl = document.createElement('span');
  xpLbl.className = 'game-bar-lbl mono';
  xpLbl.textContent = `XP ${lv.progress_pct}%`;
  const xpTrack = document.createElement('div');
  xpTrack.className = 'game-bar-track';
  const xpFill = document.createElement('div');
  xpFill.className = 'game-bar-fill xp';
  xpFill.style.width = `${Math.max(3, Math.min(100, lv.progress_pct))}%`;
  xpTrack.appendChild(xpFill);
  xpLine.append(xpTrack, xpLbl);

  const tnLine = document.createElement('div');
  tnLine.className = 'game-mini-bar-row';
  const tnLbl = document.createElement('span');
  tnLbl.className = 'game-bar-lbl mono';
  tnLbl.textContent = `Тон ${tn.value}%`;
  const tnTrack = document.createElement('div');
  tnTrack.className = 'game-bar-track';
  const tnFill = document.createElement('div');
  tnFill.className = 'game-bar-fill tonus';
  tnFill.style.width = `${Math.max(0, Math.min(100, tn.value))}%`;
  tnTrack.appendChild(tnFill);
  tnLine.append(tnTrack, tnLbl);

  barsWrap.append(xpLine, tnLine);
  heroInfo.append(heroRow1, barsWrap);
  heroPlate.append(avWrap, heroInfo);
  hudTop.appendChild(heroPlate);

  // Right: Locations (desktop), Coins, Audio Popover, Extended Mode Switch
  const topRight = document.createElement('div');
  topRight.className = 'game-top-right';

  const locGroup = document.createElement('div');
  locGroup.className = 'game-loc-group desktop-only';
  LOCATION_ITEMS.forEach((loc) => {
    const unlocked = Boolean(lv.unlocks && lv.unlocks.locations && lv.unlocks.locations[loc.key]);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'game-hud-btn' + (activeLoc === loc.key ? ' active' : '');
    b.disabled = !unlocked;
    b.textContent = unlocked ? `${loc.icon} ${loc.label}` : `${loc.icon} Ур.${loc.req}`;
    b.title = unlocked ? `Перейти: ${loc.label}` : `Откроется на ${loc.req}-м уровне`;
    b.addEventListener('click', () => onSwitchLocation(loc.key));
    locGroup.appendChild(b);
  });
  const envChip = document.createElement('span');
  envChip.className = 'game-env-chip';
  envChip.textContent = `${(SEASONS[env.season] || SEASONS.autumn).name} · ${TIME_RU[env.timeOfDay] || env.timeOfDay} · ${WEATHER_RU[env.weather] || env.weather}`;
  locGroup.appendChild(envChip);
  topRight.appendChild(locGroup);

  const actionsCluster = document.createElement('div');
  actionsCluster.className = 'game-top-actions';

  if (gam && gam.shop) {
    const coinBtn = document.createElement('button');
    coinBtn.type = 'button';
    coinBtn.className = 'game-hud-btn coin mono' + (state.gameDrawer === 'shop' ? ' active' : '');
    coinBtn.title = 'Монеты · Открыть Уютную лавку';
    coinBtn.textContent = `🪙 ${gam.shop.balance}`;
    coinBtn.addEventListener('click', () => onOpenDrawer('shop'));
    actionsCluster.appendChild(coinBtn);
  }

  // Compact Audio Popover Button
  const audioWrap = document.createElement('div');
  audioWrap.className = 'game-audio-wrap';
  const sndEnabled = Boolean(d.settings && d.settings.sound_enabled);
  const audioPrefs = soundEngine.getPrefs();
  const audioBtn = document.createElement('button');
  audioBtn.type = 'button';
  audioBtn.className = 'game-hud-btn icon-only' + (sndEnabled ? ' on' : '') + (state.audioMenuOpen ? ' active' : '');
  audioBtn.title = 'Звук, атмосфера и сезонная музыка';
  audioBtn.setAttribute('aria-label', 'Настройки звука');
  audioBtn.textContent = sndEnabled ? '🔊' : '🔇';
  audioBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onToggleAudioMenu();
  });
  audioWrap.appendChild(audioBtn);

  const audioPop = document.createElement('div');
  audioPop.id = 'gameAudioPopover';
  audioPop.className = 'game-audio-popover' + (state.audioMenuOpen ? '' : ' hidden');
  audioPop.addEventListener('click', (e) => e.stopPropagation());
  buildAudioPopoverContent(audioPop, {
    sndEnabled,
    audioPrefs,
    onToggleSound,
    onToggleAmbient,
    onSetAmbientVolume,
    onToggleMusic,
    onSetMusicVolume,
    onNextTrack,
  });
  audioWrap.appendChild(audioPop);
  actionsCluster.appendChild(audioWrap);

  // Switch to Extended Dashboard Mode (1 click, persisted in DB)
  const extBtn = document.createElement('button');
  extBtn.type = 'button';
  extBtn.className = 'game-hud-btn mode-switch';
  extBtn.title = 'Переключить на расширенный многовкладочный дашборд';
  const extIco = document.createElement('span');
  extIco.textContent = '📊';
  const extTxt = document.createElement('span');
  extTxt.className = 'btn-label';
  extTxt.textContent = 'Расширенный';
  extBtn.append(extIco, extTxt);
  extBtn.addEventListener('click', () => onSwitchUiMode('extended'));
  actionsCluster.appendChild(extBtn);

  topRight.appendChild(actionsCluster);
  hudTop.appendChild(topRight);
  return hudTop;
}

function buildGameMobileLocStrip(ctx) {
  const { d, env, onSwitchLocation } = ctx;
  const { lv, activeLoc } = extractHudVars(d);

  const mobStrip = document.createElement('div');
  mobStrip.className = 'game-mobile-loc-strip';
  const mobLocs = document.createElement('div');
  mobLocs.className = 'game-mobile-locs';
  LOCATION_ITEMS.forEach((loc) => {
    const unlocked = Boolean(lv.unlocks && lv.unlocks.locations && lv.unlocks.locations[loc.key]);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'game-hud-btn sm' + (activeLoc === loc.key ? ' active' : '');
    b.disabled = !unlocked;
    b.textContent = unlocked ? `${loc.icon} ${loc.label}` : `${loc.icon} Ур.${loc.req}`;
    b.addEventListener('click', () => onSwitchLocation(loc.key));
    mobLocs.appendChild(b);
  });
  const mobEnv = document.createElement('span');
  mobEnv.className = 'game-env-chip sm';
  mobEnv.textContent = `${(SEASONS[env.season] || SEASONS.autumn).name} · ${WEATHER_RU[env.weather] || env.weather}`;
  mobStrip.append(mobLocs, mobEnv);
  return mobStrip;
}

function buildGameBottomHud(ctx) {
  const {
    d,
    state,
    onToggleSickMode,
    onOpenDrawer,
    onCloseDrawer,
    onReminderDo,
    onReminderMute,
    onReminderLater,
  } = ctx;
  const { p, h, gam, body, sickActive } = extractHudVars(d);

  const hudBottom = document.createElement('footer');
  hudBottom.className = 'game-hud-bottom';

  // Compact RPG Dialogue Strip (with smart balance reminder + tea toggle)
  const dlgStrip = document.createElement('div');
  dlgStrip.className = 'game-dialogue-strip';

  const dlgMain = document.createElement('div');
  dlgMain.className = 'game-dialogue-main';
  const spk = document.createElement('span');
  spk.className = 'game-dialogue-speaker';
  spk.textContent = state.dialogueSpeaker;
  const txt = document.createElement('div');
  txt.className = 'game-dialogue-text';

  const rem = p && p.balance_reminder;
  let remDismissed = state.reminderDismissedToday;
  try {
    if (localStorage.getItem('daymark_rem_dismissed_date') === h.today) remDismissed = true;
  } catch { /* ignore */ }
  const showRem = Boolean(rem && !remDismissed && !sickActive);
  txt.textContent = showRem ? rem.message : state.dialogueText;
  dlgMain.append(spk, txt);

  if (showRem) {
    const remRow = document.createElement('div');
    remRow.className = 'dialogue-reminder-actions';
    const doBtn = document.createElement('button');
    doBtn.type = 'button';
    doBtn.className = 'chip emerald';
    doBtn.textContent = rem.is_timed ? `⏱ Таймер (${rem.suggested_name})` : `💪 ${rem.suggested_name}`;
    doBtn.addEventListener('click', () => onReminderDo(rem));

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'chip';
    muteBtn.textContent = `Скрыть «${rem.muscle_name}»`;
    muteBtn.addEventListener('click', () => onReminderMute(rem));

    const laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.className = 'chip';
    laterBtn.textContent = 'Не сегодня';
    laterBtn.addEventListener('click', () => onReminderLater());

    remRow.append(doBtn, muteBtn, laterBtn);
    dlgMain.appendChild(remRow);
  }

  const dlgRight = document.createElement('div');
  dlgRight.className = 'game-dialogue-right';

  const rhythmMini = document.createElement('div');
  rhythmMini.className = 'game-rhythm-dots';
  rhythmMini.title = `Ритм дня: Утро ${h.rhythm.morning ? '✓' : '·'} / День ${h.rhythm.afternoon ? '✓' : '·'} / Вечер ${h.rhythm.evening ? '✓' : '·'}`;
  [
    { key: 'morning', ico: '🌅', lbl: 'Утро' },
    { key: 'afternoon', ico: '☀️', lbl: 'День' },
    { key: 'evening', ico: '🌙', lbl: 'Вечер' },
  ].forEach((sl) => {
    const dot = document.createElement('span');
    dot.className = 'game-rhythm-dot' + (h.rhythm[sl.key] ? ' done' : '');
    dot.textContent = sl.ico;
    dot.title = `${sl.lbl}: ${h.rhythm[sl.key] ? 'выполнено' : 'ещё нет'}`;
    rhythmMini.appendChild(dot);
  });

  const teaBtn = document.createElement('button');
  teaBtn.type = 'button';
  teaBtn.className = 'game-hud-btn sm' + (sickActive ? ' sick-active' : '');
  teaBtn.textContent = sickActive ? '☕ Чай ✓' : '☕ Чай';
  teaBtn.title = 'Режим восстановления с чаем (бережная пауза серии)';
  teaBtn.addEventListener('click', onToggleSickMode);

  dlgRight.append(rhythmMini, teaBtn);
  dlgStrip.append(dlgMain, dlgRight);

  // Mobile Portrait Quick-Deck
  const mobDeck = document.createElement('div');
  mobDeck.className = 'game-mobile-deck';

  const statBar = document.createElement('div');
  statBar.className = 'game-mob-stats';
  [
    { lbl: 'Сегодня', val: `${h.rhythm.today_sets} подх.`, cls: 'emerald' },
    { lbl: 'Серия', val: `${h.streak.current} дн.`, cls: 'accent' },
    { lbl: 'Форма', val: body.title, cls: '' },
  ].forEach((st) => {
    const cell = document.createElement('div');
    cell.className = 'game-mob-stat';
    const l = document.createElement('span');
    l.className = 'game-mob-stat-l';
    l.textContent = st.lbl;
    const v = document.createElement('span');
    v.className = 'game-mob-stat-v' + (st.cls ? ` ${st.cls}` : '');
    v.textContent = st.val;
    cell.append(l, v);
    statBar.appendChild(cell);
  });
  mobDeck.appendChild(statBar);

  const activeEx = (d.exercises || []).filter((e) => e.is_active).slice(0, 4);
  if (activeEx.length) {
    const qHead = document.createElement('div');
    qHead.className = 'game-mob-qhead';
    qHead.textContent = 'Быстрая тренировка';
    mobDeck.appendChild(qHead);

    const qGrid = document.createElement('div');
    qGrid.className = 'game-mob-qgrid';
    activeEx.forEach((ex) => {
      const qb = document.createElement('button');
      qb.type = 'button';
      qb.className = 'game-mob-qbtn';
      const nm = document.createElement('span');
      nm.className = 'game-mob-qname';
      nm.textContent = ex.name;
      const lvVal = document.createElement('span');
      lvVal.className = 'game-mob-qlast mono';
      lvVal.textContent = ex.last_value != null
        ? (ex.unit === 'seconds' ? `${ex.last_value}с` : `${ex.last_value}`)
        : (ex.unit === 'seconds' ? '⏱' : '+');
      qb.append(nm, lvVal);
      qb.addEventListener('click', () => {
        if (ctx.onQuickExerciseTap) ctx.onQuickExerciseTap(ex);
        else onOpenDrawer('journal');
      });
      qGrid.appendChild(qb);
    });
    mobDeck.appendChild(qGrid);
  }

  const nextAch = gam && gam.almost_ready && gam.almost_ready[0];
  if (nextAch) {
    const pctVal = Number(nextAch.progress_pct ?? nextAch.pct ?? 0);
    const achBtn = document.createElement('button');
    achBtn.type = 'button';
    achBtn.className = 'game-mob-next-ach';
    achBtn.addEventListener('click', () => onOpenDrawer('achievements'));
    const aTop = document.createElement('div');
    aTop.className = 'game-mob-ach-top';
    const aLbl = document.createElement('span');
    aLbl.textContent = `🏆 Почти готово: ${nextAch.title}`;
    const aPct = document.createElement('span');
    aPct.className = 'mono';
    aPct.style.color = nextAch.rarity_color || '#7be3a8';
    aPct.textContent = `${pctVal}%`;
    aTop.append(aLbl, aPct);
    const aTr = document.createElement('div');
    aTr.className = 'game-bar-track';
    const aFl = document.createElement('div');
    aFl.className = 'game-bar-fill tonus';
    if (nextAch.rarity_color) aFl.style.background = nextAch.rarity_color;
    aFl.style.width = `${Math.max(4, Math.min(100, pctVal))}%`;
    aTr.appendChild(aFl);
    achBtn.append(aTop, aTr);
    mobDeck.appendChild(achBtn);
  }

  // RPG Bottom Dock Bar
  const dock = document.createElement('nav');
  dock.className = 'game-dock';
  dock.setAttribute('aria-label', 'Игровое меню Daymark');

  const todaySets = h.rhythm.today_sets || 0;
  const unlockedAch = (gam && gam.summary && gam.summary.unlocked_count) || 0;
  const dockItems = [
    { id: 'journal', icon: '📖', label: 'Летопись', badge: todaySets > 0 ? String(todaySets) : '!', badgeKind: todaySets > 0 ? 'emerald' : 'accent' },
    { id: 'hero', icon: '⚔️', label: 'Герой', badge: `Ст.${body.stage}`, badgeKind: 'muted' },
    { id: 'achievements', icon: '🏆', label: 'Трофеи', badge: unlockedAch > 0 ? String(unlockedAch) : null, badgeKind: 'accent' },
    { id: 'shop', icon: '🕯', label: 'Лавка', badge: null },
    { id: 'exercises', icon: '💪', label: 'Упражн.', badge: null },
    { id: 'settings', icon: '⚙️', label: 'Мир', badge: null },
  ];

  dockItems.forEach((it) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.drawerId = it.id;
    b.className = 'game-dock-btn' + (state.gameDrawer === it.id ? ' active' : '');
    const ico = document.createElement('span');
    ico.className = 'game-dock-ico';
    ico.textContent = it.icon;
    const lbl = document.createElement('span');
    lbl.className = 'game-dock-lbl';
    lbl.textContent = it.label;
    b.append(ico, lbl);
    if (it.badge) {
      const bd = document.createElement('span');
      bd.className = `game-dock-badge ${it.badgeKind || ''}`;
      bd.textContent = it.badge;
      b.appendChild(bd);
    }
    b.addEventListener('click', () => {
      if (state.gameDrawer === it.id) onCloseDrawer();
      else onOpenDrawer(it.id);
    });
    dock.appendChild(b);
  });

  hudBottom.append(dlgStrip, mobDeck, dock);
  return hudBottom;
}

export function renderGameShell(ctx) {
  const {
    d,
    state,
    mountWorldBox,
    onCloseDrawer,
    onOpenDrawer,
    onSwitchUiMode,
    onToggleAudioMenu,
    onRenderDrawerContent,
    onLogout,
  } = ctx;

  const shell = document.createElement('div');
  shell.className = 'game-shell';

  shell.appendChild(buildGameTopHud(ctx));

  // ==================== CENTER LIVE HD-2D STAGE ====================
  const stageWrap = document.createElement('main');
  stageWrap.className = 'game-stage-wrap';

  const stageFrame = document.createElement('div');
  stageFrame.className = 'game-stage-frame';

  const canvasBox = document.createElement('div');
  canvasBox.id = 'worldCanvasBox';
  canvasBox.className = 'world-canvas-box game-canvas-box';
  mountWorldBox(canvasBox);

  stageFrame.appendChild(canvasBox);
  stageWrap.appendChild(stageFrame);
  stageWrap.appendChild(buildGameMobileLocStrip(ctx));
  shell.appendChild(stageWrap);

  // ==================== BOTTOM RPG DIALOGUE + DOCK ====================
  shell.appendChild(buildGameBottomHud(ctx));

  // ==================== SLIDE-OUT RPG DRAWER ROOT ====================
  const drawerRoot = document.createElement('div');
  drawerRoot.id = 'gameDrawerRoot';
  shell.appendChild(drawerRoot);

  // Close audio popover if user clicks anywhere else inside game shell
  shell.addEventListener('click', () => {
    if (state.audioMenuOpen) {
      onToggleAudioMenu(false);
    }
  });

  renderGameDrawer(drawerRoot, {
    d,
    state,
    onCloseDrawer,
    onOpenDrawer,
    onSwitchUiMode,
    onRenderDrawerContent,
    onLogout,
  });

  return shell;
}

export function updateGameShellInPlace(shell, ctx) {
  if (!shell) return;
  const { d, state, onCloseDrawer, onOpenDrawer, onSwitchUiMode, onRenderDrawerContent, onLogout } = ctx;

  const oldTop = shell.querySelector('.game-hud-top');
  const newTop = buildGameTopHud(ctx);
  if (oldTop) shell.replaceChild(newTop, oldTop);

  const stageWrap = shell.querySelector('.game-stage-wrap');
  const oldMobStrip = stageWrap && stageWrap.querySelector('.game-mobile-loc-strip');
  if (stageWrap && oldMobStrip) {
    stageWrap.replaceChild(buildGameMobileLocStrip(ctx), oldMobStrip);
  }

  const oldBottom = shell.querySelector('.game-hud-bottom');
  const newBottom = buildGameBottomHud(ctx);
  if (oldBottom) shell.replaceChild(newBottom, oldBottom);

  const drawerRoot = shell.querySelector('#gameDrawerRoot');
  if (drawerRoot) {
    renderGameDrawer(drawerRoot, {
      d,
      state,
      onCloseDrawer,
      onOpenDrawer,
      onSwitchUiMode,
      onRenderDrawerContent,
      onLogout,
    });
  }
}

export function buildAudioPopoverContent(container, opts) {
  const {
    sndEnabled,
    audioPrefs,
    onToggleSound,
    onToggleAmbient,
    onSetAmbientVolume,
    onToggleMusic,
    onSetMusicVolume,
    onNextTrack,
  } = opts;
  container.textContent = '';

  const head = document.createElement('div');
  head.className = 'game-audio-pop-head';
  const title = document.createElement('span');
  title.className = 'small';
  title.style.fontWeight = '700';
  title.textContent = 'Звук мира';
  const masterBtn = document.createElement('button');
  masterBtn.type = 'button';
  masterBtn.className = 'chip' + (sndEnabled ? ' active' : '');
  masterBtn.textContent = sndEnabled ? '🔊 Вкл' : '🔇 Выкл';
  masterBtn.addEventListener('click', onToggleSound);
  head.append(title, masterBtn);
  container.appendChild(head);

  // Atmosphere channel
  const ambOn = sndEnabled && audioPrefs.ambient;
  const ambChan = document.createElement('div');
  ambChan.className = 'audio-channel full' + (ambOn ? ' on' : '');
  const ambBtn = document.createElement('button');
  ambBtn.type = 'button';
  ambBtn.className = 'audio-ch-toggle';
  ambBtn.textContent = '🔥 Атм.';
  ambBtn.addEventListener('click', onToggleAmbient);
  const ambVol = document.createElement('input');
  ambVol.type = 'range';
  ambVol.min = '0';
  ambVol.max = '1';
  ambVol.step = '0.02';
  ambVol.value = String(audioPrefs.ambientVolume);
  ambVol.style.setProperty('--pct', `${Math.round(Number(audioPrefs.ambientVolume) * 100)}%`);
  ambVol.className = 'audio-ch-slider flex';
  ambVol.addEventListener('input', () => {
    ambVol.style.setProperty('--pct', `${Math.round(Number(ambVol.value) * 100)}%`);
    onSetAmbientVolume(ambVol.value);
  });
  ambChan.append(ambBtn, ambVol);
  container.appendChild(ambChan);

  // Music channel
  const musOn = sndEnabled && audioPrefs.music;
  const musChan = document.createElement('div');
  musChan.className = 'audio-channel full' + (musOn ? ' on' : '');
  const musBtn = document.createElement('button');
  musBtn.type = 'button';
  musBtn.className = 'audio-ch-toggle';
  musBtn.textContent = '🎵 Муз.';
  musBtn.addEventListener('click', onToggleMusic);
  const musVol = document.createElement('input');
  musVol.type = 'range';
  musVol.min = '0';
  musVol.max = '1';
  musVol.step = '0.02';
  musVol.value = String(audioPrefs.musicVolume);
  musVol.style.setProperty('--pct', `${Math.round(Number(audioPrefs.musicVolume) * 100)}%`);
  musVol.className = 'audio-ch-slider flex';
  musVol.addEventListener('input', () => {
    musVol.style.setProperty('--pct', `${Math.round(Number(musVol.value) * 100)}%`);
    onSetMusicVolume(musVol.value);
  });
  musChan.append(musBtn, musVol);
  if (musOn) {
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'audio-ch-next';
    nextBtn.textContent = '⏭';
    nextBtn.title = `Следующая композиция (${audioPrefs.trackName || ''})`;
    nextBtn.addEventListener('click', onNextTrack);
    musChan.appendChild(nextBtn);
  }
  container.appendChild(musChan);

  if (musOn && audioPrefs.trackName) {
    const trLbl = document.createElement('div');
    trLbl.className = 'small muted';
    trLbl.textContent = `♪ ${audioPrefs.trackName}`;
    container.appendChild(trLbl);
  }
}

function populateDrawerHeaderRight(headRight, drawerId, d, onLogout, onSwitchUiMode, onCloseDrawer) {
  headRight.textContent = '';
  if (drawerId === 'settings') {
    const outBtn = document.createElement('button');
    outBtn.type = 'button';
    outBtn.className = 'chip danger';
    outBtn.textContent = 'Выйти';
    outBtn.title = `Выйти из аккаунта (${d.user.display_name})`;
    outBtn.addEventListener('click', onLogout);
    headRight.appendChild(outBtn);
  } else {
    const extShort = document.createElement('button');
    extShort.type = 'button';
    extShort.className = 'chip';
    extShort.textContent = '📊 Шире';
    extShort.title = 'Открыть в расширенном многовкладочном режиме';
    extShort.addEventListener('click', () => onSwitchUiMode('extended', drawerId));
    headRight.appendChild(extShort);
  }

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'game-drawer-close';
  closeBtn.setAttribute('aria-label', 'Закрыть панель');
  closeBtn.textContent = '✕';
  closeBtn.addEventListener('click', onCloseDrawer);
  headRight.appendChild(closeBtn);
}

export function renderGameDrawer(root, ctx) {
  if (!root) return;
  const { d, state, onCloseDrawer, onSwitchUiMode, onRenderDrawerContent, onLogout } = ctx;

  // Sync active highlight on dock & top HUD buttons without re-rendering canvas
  document.querySelectorAll('.game-dock-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.drawerId === state.gameDrawer);
  });
  const heroHud = document.querySelector('.game-hero-hud');
  if (heroHud) heroHud.classList.toggle('active', state.gameDrawer === 'hero');
  const coinBtn = document.querySelector('.game-hud-btn.coin');
  if (coinBtn) coinBtn.classList.toggle('active', state.gameDrawer === 'shop');

  const drawerId = state.gameDrawer;
  if (!drawerId || !DRAWER_META[drawerId]) {
    root.textContent = '';
    return;
  }

  const meta = DRAWER_META[drawerId];
  const existingPanel = root.querySelector('.game-drawer');
  const existingBackdrop = root.querySelector('.game-drawer-backdrop');

  // If a drawer is already open, update its content IN PLACE without re-running slide animation
  // and preserve vertical scroll position when interacting inside the same drawer!
  if (existingPanel && existingBackdrop) {
    const sameDrawer = existingPanel.dataset.drawerId === drawerId;
    const body = existingPanel.querySelector('.game-drawer-body');
    const savedScroll = sameDrawer && body ? body.scrollTop : 0;

    existingBackdrop.classList.add('is-steady');
    existingPanel.className = `game-drawer is-steady drawer-${drawerId}`;
    existingPanel.dataset.drawerId = drawerId;
    existingPanel.setAttribute('aria-label', meta.title);

    const icoEl = existingPanel.querySelector('.game-drawer-ico');
    const titleEl = existingPanel.querySelector('.game-drawer-title');
    const headRight = existingPanel.querySelector('.game-drawer-head .inline-row');
    if (icoEl) icoEl.textContent = meta.icon;
    if (titleEl) titleEl.textContent = meta.title;
    if (headRight) {
      populateDrawerHeaderRight(headRight, drawerId, d, onLogout, onSwitchUiMode, onCloseDrawer);
    }

    if (body) {
      body.textContent = '';
      const contentEl = onRenderDrawerContent(drawerId);
      if (contentEl) body.appendChild(contentEl);
      body.scrollTop = savedScroll;
    }
    return;
  }

  // Drawer was closed -> mount fresh backdrop & panel so entry slide animation plays cleanly once
  root.textContent = '';

  const backdrop = document.createElement('div');
  backdrop.className = 'game-drawer-backdrop';
  backdrop.addEventListener('click', onCloseDrawer);

  const panel = document.createElement('aside');
  panel.className = `game-drawer drawer-${drawerId}`;
  panel.dataset.drawerId = drawerId;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', meta.title);
  panel.addEventListener('click', (e) => e.stopPropagation());

  const grab = document.createElement('div');
  grab.className = 'game-drawer-grab';
  panel.appendChild(grab);

  const head = document.createElement('div');
  head.className = 'game-drawer-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'game-drawer-title-wrap';
  const ico = document.createElement('span');
  ico.className = 'game-drawer-ico';
  ico.textContent = meta.icon;
  const title = document.createElement('h2');
  title.className = 'game-drawer-title';
  title.textContent = meta.title;
  titleWrap.append(ico, title);

  const headRight = document.createElement('div');
  headRight.className = 'inline-row';
  populateDrawerHeaderRight(headRight, drawerId, d, onLogout, onSwitchUiMode, onCloseDrawer);

  head.append(titleWrap, headRight);
  panel.appendChild(head);

  const body = document.createElement('div');
  body.className = 'game-drawer-body';
  const contentEl = onRenderDrawerContent(drawerId);
  if (contentEl) body.appendChild(contentEl);
  panel.appendChild(body);

  root.append(backdrop, panel);
}
