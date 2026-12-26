/**
 * Daymark Stage 3 UI Modules (pure XSS-safe DOM creation):
 * - Top-3 "Almost Ready" card
 * - Gentle Weekly Mini-Quests card
 * - Achievements & 4-Slot Honest Wardrobe + 12 Scene Relics tab
 * - Cozy Shop tab (strictly decor, pets, and basic tunic colors)
 * - Celebratory RPG Achievement Toast
 */

function fmtNum(n) {
  return Math.round(Number(n || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

function fmtDuration(sec) {
  const s = Math.round(Number(sec || 0));
  if (s >= 3600) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m > 0 ? `${h} ч ${m} мин` : `${h} ч`;
  }
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r > 0 ? `${m} мин ${r} сек` : `${m} мин`;
  }
  return `${s} сек`;
}

function fmtProgressValue(val, displayMode, unitLabel) {
  if (displayMode === 'duration') return fmtDuration(val);
  if (displayMode === 'stage') return `Ст. ${Math.round(val)}`;
  return unitLabel ? `${fmtNum(val)} ${unitLabel}` : fmtNum(val);
}

function fmtIsoDate(iso) {
  if (!iso || typeof iso !== 'string') return '';
  return iso.slice(0, 10);
}

const LOCATION_RU = {
  room: '🏠 Дом (Ур. 1)',
  yard: '🌳 Двор (Ур. 5)',
  hill: '🔥 Поляна (Ур. 10)',
  character: '👤 Одежда героя',
};

const SHOP_ICONS = {
  color: '🎨',
  decor: '🕯',
  pet: '🐾',
};

export function showAchievementToast(toastRoot, ach) {
  const el = document.createElement('div');
  el.className = `toast toast-achievement rarity-${ach.rarity || 'common'}`;
  const top = document.createElement('div');
  top.className = 'toast-ach-head';
  top.textContent = `🏆 Достижение (${ach.rarity_name || 'Награда'}) · +${ach.xp} XP`;
  const title = document.createElement('div');
  title.className = 'toast-ach-title';
  title.textContent = ach.title;
  el.append(top, title);
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 4600);
}

export function renderAlmostReadyCard(gam, onOpenAchievements = null) {
  const card = document.createElement('section');
  card.className = 'card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Почти готово (Топ-3)';
  head.appendChild(title);

  if (onOpenAchievements) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.textContent = `Все (${gam.summary.unlocked_count}/${gam.summary.total_count})`;
    btn.addEventListener('click', onOpenAchievements);
    head.appendChild(btn);
  }
  card.appendChild(head);

  const items = gam.almost_ready || [];
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'small muted';
    empty.textContent = 'Все открытые ветки достижений уже завершены!';
    card.appendChild(empty);
    return card;
  }

  const list = document.createElement('div');
  list.className = 'stack';
  list.style.gap = '9px';

  items.forEach((a) => {
    const row = document.createElement('div');
    row.className = 'almost-row';
    row.style.borderLeftColor = a.rarity_color;

    const top = document.createElement('div');
    top.className = 'bar-head';
    const nm = document.createElement('span');
    nm.style.fontWeight = '700';
    nm.textContent = a.title;
    const pct = document.createElement('span');
    pct.className = 'mono';
    pct.style.color = a.rarity_color;
    pct.style.fontWeight = '700';
    pct.textContent = `${a.progress_pct}%`;
    top.append(nm, pct);

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    fill.style.backgroundColor = a.rarity_color;
    fill.style.width = `${Math.max(2, Math.min(100, a.progress_pct))}%`;
    track.appendChild(fill);

    const sub = document.createElement('div');
    sub.className = 'bar-head small muted';
    const curTxt = fmtProgressValue(a.current, a.display_mode, a.unit_label);
    const tgtTxt = fmtProgressValue(a.target, a.display_mode, a.unit_label);
    const left = document.createElement('span');
    left.textContent = `${curTxt} / ${tgtTxt}`;
    const right = document.createElement('span');
    right.className = 'mono';
    right.textContent = `+${a.xp} XP`;
    sub.append(left, right);

    row.append(top, track, sub);
    list.appendChild(row);
  });

  card.appendChild(list);
  return card;
}

export function renderWeeklyQuestsCard(gam) {
  const qData = gam.quests;
  const card = document.createElement('section');
  card.className = 'card';

  const head = document.createElement('div');
  head.className = 'card-head';
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = `Недельные мини-квесты (${qData.week_key})`;
  const badge = document.createElement('span');
  badge.className = 'badge-tag';
  badge.textContent = `Выполнено всего: ${qData.total_completed}`;
  head.append(title, badge);
  card.appendChild(head);

  const note = document.createElement('div');
  note.className = 'small muted';
  note.textContent = 'Мягкие ориентиры недели для баланса — никогда не штрафуют и не ломают стрик.';
  card.appendChild(note);

  const list = document.createElement('div');
  list.className = 'stack';
  list.style.gap = '9px';

  (qData.items || []).forEach((q) => {
    const item = document.createElement('div');
    item.className = 'quest-row' + (q.completed ? ' done' : '');

    const top = document.createElement('div');
    top.className = 'bar-head';
    const nm = document.createElement('span');
    nm.style.fontWeight = '700';
    nm.textContent = (q.completed ? '✓ ' : '') + q.title;
    const rew = document.createElement('span');
    rew.className = 'mono small';
    rew.style.color = q.completed ? 'var(--emerald)' : 'var(--accent)';
    rew.textContent = q.completed ? 'Выполнено' : `+${q.reward_xp} XP · +${q.reward_coins} 🪙`;
    top.append(nm, rew);

    const desc = document.createElement('div');
    desc.className = 'small muted';
    desc.textContent = q.desc;

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill ' + (q.completed ? 'tonus' : 'xp');
    fill.style.width = `${Math.max(2, Math.min(100, q.progress_pct))}%`;
    track.appendChild(fill);

    const foot = document.createElement('div');
    foot.className = 'small muted mono';
    foot.textContent = `${Math.min(q.current, q.target)} / ${q.target} ${q.unit}`;

    item.append(top, desc, track, foot);
    list.appendChild(item);
  });

  card.appendChild(list);
  return card;
}

export function renderAchievementsTab(dashboard, uiState, handlers) {
  const gam = dashboard.gamification;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  // Top Summary & Sub-Tab Switcher
  const headerCard = document.createElement('section');
  headerCard.className = 'card hero-rpg-card';

  const topRow = document.createElement('div');
  topRow.className = 'card-head';

  const statsBox = document.createElement('div');
  statsBox.className = 'inline-row';
  statsBox.style.gap = '10px';
  const sumTitle = document.createElement('div');
  sumTitle.className = 'card-title';
  sumTitle.textContent = `Достижения: ${gam.summary.unlocked_count} / ${gam.summary.total_count}`;
  const xpPill = document.createElement('span');
  xpPill.className = 'badge-tag mono';
  xpPill.textContent = `Бонус XP: +${fmtNum(gam.summary.bonus_xp)}`;
  const pinPill = document.createElement('span');
  pinPill.className = 'badge-tag mono';
  pinPill.textContent = `Витрина: ${(gam.pinned || []).length}/${gam.summary.showcase_slots}`;
  statsBox.append(sumTitle, xpPill, pinPill);

  const subNav = document.createElement('div');
  subNav.className = 'inline-row';
  [
    { id: 'ladders', label: '🏆 Достижения' },
    { id: 'wardrobe', label: '⚔ Гардероб (4 слота)' },
    { id: 'relics', label: '🏛 Реликвии сцены' },
  ].forEach((st) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (uiState.achSubTab === st.id ? ' active' : '');
    b.textContent = st.label;
    b.addEventListener('click', () => handlers.onChangeSubTab(st.id));
    subNav.appendChild(b);
  });
  topRow.append(statsBox, subNav);
  headerCard.appendChild(topRow);
  wrap.appendChild(headerCard);

  if (uiState.achSubTab === 'wardrobe') {
    wrap.appendChild(renderWardrobeSection(gam, handlers));
    return wrap;
  }
  if (uiState.achSubTab === 'relics') {
    wrap.appendChild(renderRelicsSection(gam, handlers));
    return wrap;
  }

  // Sub-tab 1: Almost Ready + Category Filters + Compact Collapsible Ladders
  wrap.appendChild(renderAlmostReadyCard(gam));

  const filterCard = document.createElement('section');
  filterCard.className = 'card';
  const fRow = document.createElement('div');
  fRow.className = 'inline-row';
  [
    { id: 'all', name: 'Все категории' },
    ...gam.categories,
    { id: 'unlocked', name: `Открытые (${gam.summary.unlocked_count})` },
  ].forEach((cat) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (uiState.achCategory === cat.id ? ' active' : '');
    b.textContent = cat.name;
    b.addEventListener('click', () => handlers.onChangeCategory(cat.id));
    fRow.appendChild(b);
  });
  filterCard.appendChild(fRow);

  const filteredLadders = (gam.ladders || []).filter((ld) => {
    if (uiState.achCategory === 'all') return true;
    if (uiState.achCategory === 'unlocked') return ld.unlocked_count > 0;
    return ld.category === uiState.achCategory;
  });

  if (!filteredLadders.length) {
    const empty = document.createElement('div');
    empty.className = 'small muted';
    empty.textContent = 'В этой выборке пока нет достижений.';
    filterCard.appendChild(empty);
    wrap.appendChild(filterCard);
    return wrap;
  }

  const grid = document.createElement('div');
  grid.className = 'ladders-grid';

  filteredLadders.forEach((ld) => {
    const card = document.createElement('div');
    card.className = 'ladder-card';
    const act = ld.active_step;
    const isExpanded = uiState.expandedLadders.has(ld.id);

    const top = document.createElement('div');
    top.className = 'card-head';
    const lName = document.createElement('div');
    lName.className = 'ladder-name';
    lName.textContent = ld.name;
    const stepBadge = document.createElement('span');
    stepBadge.className = 'badge-tag mono';
    stepBadge.textContent = `${ld.unlocked_count} / ${ld.total_count}`;
    top.append(lName, stepBadge);
    card.appendChild(top);

    // Active / latest step highlight
    const activeBox = document.createElement('div');
    activeBox.className = 'ach-step-box' + (act.unlocked ? ' is-done' : '');
    activeBox.style.borderLeftColor = act.rarity_color;

    const aHead = document.createElement('div');
    aHead.className = 'card-head';
    const aTitle = document.createElement('div');
    aTitle.className = 'ach-title';
    aTitle.textContent = (act.unlocked ? '✓ ' : '') + act.title;
    const rTag = document.createElement('span');
    rTag.className = 'rarity-pill';
    rTag.style.borderColor = act.rarity_color;
    rTag.style.color = act.rarity_color;
    rTag.textContent = `${act.rarity_name} · +${fmtNum(act.xp)} XP`;
    aHead.append(aTitle, rTag);

    const aDesc = document.createElement('div');
    aDesc.className = 'small muted';
    aDesc.textContent = act.desc;

    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = 'bar-fill';
    fill.style.backgroundColor = act.rarity_color;
    fill.style.width = `${Math.max(act.unlocked ? 100 : 2, Math.min(100, act.progress_pct))}%`;
    track.appendChild(fill);

    const foot = document.createElement('div');
    foot.className = 'bar-head small muted';
    const progTxt = document.createElement('span');
    if (act.secret && !act.unlocked) {
      progTxt.textContent = 'Секретное условие';
    } else if (act.unlocked) {
      progTxt.textContent = `Получено: ${fmtIsoDate(act.unlocked_at)}`;
    } else {
      const cT = fmtProgressValue(act.current, act.display_mode, act.unit_label);
      const tT = fmtProgressValue(act.target, act.display_mode, act.unit_label);
      progTxt.textContent = `${cT} / ${tT} (${act.progress_pct}%)`;
    }
    foot.appendChild(progTxt);

    // Pin button directly on single-step unlocked achievements
    if (ld.total_count === 1 && act.unlocked) {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'chip' + (act.pinned ? ' active' : '');
      pinBtn.textContent = act.pinned ? '★ В витрине' : '☆ В витрину';
      pinBtn.addEventListener('click', () => handlers.onTogglePin(act.id, !act.pinned));
      foot.appendChild(pinBtn);
    }

    activeBox.append(aHead, aDesc, track, foot);
    card.appendChild(activeBox);

    // Expandable full ladder (if > 1 tier)
    if (ld.total_count > 1) {
      const expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'chip';
      expBtn.style.alignSelf = 'flex-start';
      expBtn.textContent = isExpanded
        ? 'Свернуть лестницу ▲'
        : `Вся ветка до вершины (${ld.total_count} ступ.) ▼`;
      expBtn.addEventListener('click', () => handlers.onToggleLadder(ld.id));
      card.appendChild(expBtn);

      if (isExpanded) {
        const tierList = document.createElement('div');
        tierList.className = 'ladder-tiers';
        ld.items.forEach((step) => {
          const row = document.createElement('div');
          row.className = 'tier-row' + (step.unlocked ? ' unlocked' : '');

          const left = document.createElement('div');
          left.className = 'tier-left';
          const dot = document.createElement('span');
          dot.className = 'muscle-dot';
          dot.style.backgroundColor = step.rarity_color;
          const nm = document.createElement('span');
          nm.textContent = (step.unlocked ? '✓ ' : '') + step.title;
          nm.style.fontWeight = step.unlocked ? '700' : '500';
          left.append(dot, nm);

          const right = document.createElement('div');
          right.className = 'inline-row';
          const xp = document.createElement('span');
          xp.className = 'small muted mono';
          xp.textContent = step.unlocked
            ? `${fmtIsoDate(step.unlocked_at)} · +${fmtNum(step.xp)} XP`
            : `${step.progress_pct}% · +${fmtNum(step.xp)} XP`;
          right.appendChild(xp);

          if (step.unlocked) {
            const pBtn = document.createElement('button');
            pBtn.type = 'button';
            pBtn.className = 'chip' + (step.pinned ? ' active' : '');
            pBtn.textContent = step.pinned ? '★' : '☆';
            pBtn.title = step.pinned ? 'Убрать из витрины' : 'Закрепить в витрине карточки героя';
            pBtn.addEventListener('click', () => handlers.onTogglePin(step.id, !step.pinned));
            right.appendChild(pBtn);
          }

          row.append(left, right);
          tierList.appendChild(row);
        });
        card.appendChild(tierList);
      }
    }

    grid.appendChild(card);
  });

  filterCard.appendChild(grid);
  wrap.appendChild(filterCard);
  return wrap;
}

function renderWardrobeSection(gam, handlers) {
  const eq = gam.equipment;
  const wrap = document.createElement('div');
  wrap.className = 'stack';

  const topCard = document.createElement('section');
  topCard.className = 'card';
  const head = document.createElement('div');
  head.className = 'card-head';
  const info = document.createElement('div');
  const t = document.createElement('div');
  t.className = 'card-title';
  t.textContent = 'Честное снаряжение (4 слота)';
  const sub = document.createElement('div');
  sub.className = 'small muted';
  sub.textContent = 'Открывается строго за достижения — никогда не продаётся за монеты. Всё можно свободно надевать и снимать.';
  info.append(t, sub);

  const tvBtn = document.createElement('button');
  tvBtn.type = 'button';
  tvBtn.className = 'chip' + (eq.training_view ? ' active' : '');
  tvBtn.textContent = eq.training_view ? '🏃 Тренировочный вид: Вкл' : '🏃 Тренировочный вид: Выкл';
  tvBtn.title = 'Показывать чистое тело героя без плаща и брони, чтобы видеть прогресс мышц.';
  tvBtn.addEventListener('click', () => handlers.onToggleTrainingView(!eq.training_view));
  head.append(info, tvBtn);
  topCard.appendChild(head);
  wrap.appendChild(topCard);

  eq.slots.forEach((slot) => {
    const slotCard = document.createElement('section');
    slotCard.className = 'card';
    const sHead = document.createElement('div');
    sHead.className = 'card-head';
    const sTitle = document.createElement('div');
    sTitle.className = 'card-title';
    sTitle.textContent = `${slot.icon} Слот: ${slot.name}`;
    const activeItem = eq.active[slot.id];
    const sState = document.createElement('span');
    sState.className = 'badge-tag';
    sState.textContent = activeItem ? `Надето: ${activeItem.name}` : 'Пусто';
    sHead.append(sTitle, sState);
    slotCard.appendChild(sHead);

    const grid = document.createElement('div');
    grid.className = 'gear-cards-grid';
    const slotItems = eq.items.filter((it) => it.slot === slot.id);

    slotItems.forEach((it) => {
      const card = document.createElement('div');
      card.className = 'gear-item-card' + (it.unlocked ? ' unlocked' : ' locked') + (it.equipped ? ' equipped' : '');
      if (it.unlocked) card.style.borderColor = it.equipped ? it.rarity_color : 'var(--border-hi)';

      const gTop = document.createElement('div');
      gTop.className = 'card-head';
      const iconBox = document.createElement('span');
      iconBox.className = 'gear-silhouette-badge';
      iconBox.style.borderColor = it.rarity_color;
      iconBox.textContent = it.unlocked ? slot.icon : '🔒';

      const rar = document.createElement('span');
      rar.className = 'rarity-pill';
      rar.style.borderColor = it.rarity_color;
      rar.style.color = it.rarity_color;
      rar.textContent = it.rarity_name;
      gTop.append(iconBox, rar);

      const nm = document.createElement('div');
      nm.className = 'gear-item-name';
      nm.textContent = it.name;

      const req = document.createElement('div');
      req.className = 'small muted';
      req.textContent = `Условие: ${it.requirement_text}`;

      card.append(gTop, nm, req);

      if (it.unlocked) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = it.equipped ? 'chip active' : 'chip emerald';
        btn.textContent = it.equipped ? 'Снять (Надето ✓)' : 'Надеть';
        btn.addEventListener('click', () => handlers.onEquipGear(slot.id, it.equipped ? null : it.id));
        card.appendChild(btn);
      } else {
        const track = document.createElement('div');
        track.className = 'bar-track';
        const fill = document.createElement('div');
        fill.className = 'bar-fill';
        fill.style.backgroundColor = it.rarity_color;
        fill.style.width = `${Math.max(2, Math.min(100, it.progress_pct))}%`;
        track.appendChild(fill);
        const pTxt = document.createElement('div');
        pTxt.className = 'small muted mono';
        pTxt.textContent = `Прогресс: ${fmtNum(it.progress.current)} / ${fmtNum(it.progress.target)} ${it.progress.unit} (${it.progress_pct}%)`;
        card.append(track, pTxt);
      }
      grid.appendChild(card);
    });

    slotCard.appendChild(grid);
    wrap.appendChild(slotCard);
  });

  return wrap;
}

function renderRelicsSection(gam, handlers) {
  const rels = gam.relics;
  const card = document.createElement('section');
  card.className = 'card';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Интерактивные RPG-реликвии мира (12 вех)';
  const desc = document.createElement('div');
  desc.className = 'small muted';
  desc.textContent = 'Появляются на своих нишах в Доме, во Дворе и на Поляне за ключевые достижения. Для «Почётного стенда трофеев» на стене можно выбрать любимый открытый трофей.';
  card.append(title, desc);

  const grid = document.createElement('div');
  grid.className = 'gear-cards-grid';

  rels.items.forEach((r) => {
    const el = document.createElement('div');
    el.className = 'gear-item-card' + (r.unlocked ? ' unlocked' : ' locked') + (r.mounted ? ' equipped' : '');

    const top = document.createElement('div');
    top.className = 'card-head';
    const loc = document.createElement('span');
    loc.className = 'badge-tag';
    loc.textContent = `${LOCATION_RU[r.location] || r.location} · ${r.niche}`;
    const rar = document.createElement('span');
    rar.className = 'rarity-pill';
    rar.style.borderColor = r.rarity_color;
    rar.style.color = r.rarity_color;
    rar.textContent = r.rarity_name;
    top.append(loc, rar);

    const nm = document.createElement('div');
    nm.className = 'gear-item-name';
    nm.textContent = (r.unlocked ? '🏛 ' : '🔒 ') + r.name;

    const req = document.createElement('div');
    req.className = 'small muted';
    req.textContent = `Условие: ${r.requirement_text}`;
    el.append(top, nm, req);

    if (r.unlocked) {
      if (r.wall_mountable) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = r.mounted ? 'chip active' : 'chip emerald';
        btn.textContent = r.mounted ? 'На стенде ✓ (Снять)' : 'Повесить на стенд';
        btn.addEventListener('click', () => handlers.onMountRelic(r.mounted ? '' : r.id));
        el.appendChild(btn);
      } else {
        const ok = document.createElement('span');
        ok.className = 'small';
        ok.style.color = 'var(--emerald)';
        ok.textContent = '✓ Открыто и установлено на своей нише';
        el.appendChild(ok);
      }
    } else {
      const track = document.createElement('div');
      track.className = 'bar-track';
      const fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.backgroundColor = r.rarity_color;
      fill.style.width = `${Math.max(2, Math.min(100, r.progress_pct))}%`;
      track.appendChild(fill);
      const pTxt = document.createElement('div');
      pTxt.className = 'small muted mono';
      pTxt.textContent = `${fmtNum(r.progress.current)} / ${fmtNum(r.progress.target)} ${r.progress.unit} (${r.progress_pct}%)`;
      el.append(track, pTxt);
    }

    grid.appendChild(el);
  });

  card.appendChild(grid);
  return card;
}

export function renderCozyShopTab(dashboard, handlers) {
  const gam = dashboard.gamification;
  const shop = gam.shop;
  const userLevel = dashboard.progression ? dashboard.progression.level.level : 1;

  const wrap = document.createElement('div');
  wrap.className = 'stack';

  // Shop Banner
  const headCard = document.createElement('section');
  headCard.className = 'card hero-rpg-card';
  const hTop = document.createElement('div');
  hTop.className = 'card-head';

  const left = document.createElement('div');
  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Уютная лавка';
  const sub = document.createElement('div');
  sub.className = 'small muted';
  sub.textContent = 'Только уютный декор хижины, питомцы и базовые цвета одежды. Боевое оружие, плащи и реликвии здесь не продаются — только за честные достижения!';
  left.append(title, sub);

  const wallet = document.createElement('div');
  wallet.className = 'coin-wallet-box';
  const wVal = document.createElement('div');
  wVal.className = 'coin-wallet-val mono';
  wVal.textContent = `🪙 ${fmtNum(shop.balance)}`;
  const wSub = document.createElement('div');
  wSub.className = 'small muted';
  wSub.textContent = `Всего заработано: ${fmtNum(shop.coins_earned)}`;
  wallet.append(wVal, wSub);

  hTop.append(left, wallet);
  headCard.appendChild(hTop);
  wrap.appendChild(headCard);

  // Group items by unlock_level shelves
  const shelves = new Map();
  shop.items.forEach((it) => {
    if (!shelves.has(it.unlock_level)) shelves.set(it.unlock_level, []);
    shelves.get(it.unlock_level).push(it);
  });

  Array.from(shelves.entries())
    .sort((a, b) => a[0] - b[0])
    .forEach(([reqLv, items]) => {
      const shelfOpen = userLevel >= reqLv;
      const shelfCard = document.createElement('section');
      shelfCard.className = 'card' + (shelfOpen ? '' : ' shelf-locked');

      const sHead = document.createElement('div');
      sHead.className = 'card-head';
      const sTitle = document.createElement('div');
      sTitle.className = 'card-title';
      sTitle.textContent = `Полка Уровня ${reqLv}`;
      const sTag = document.createElement('span');
      sTag.className = 'loc-pill' + (shelfOpen ? ' unlocked' : '');
      sTag.textContent = shelfOpen ? 'Полка открыта ✓' : `Откроется на Ур. ${reqLv}`;
      sHead.append(sTitle, sTag);
      shelfCard.appendChild(sHead);

      const grid = document.createElement('div');
      grid.className = 'gear-cards-grid';

      items.forEach((it) => {
        const card = document.createElement('div');
        card.className = 'shop-item-card' + (it.owned ? ' owned' : '');

        const iTop = document.createElement('div');
        iTop.className = 'card-head';
        const badge = document.createElement('div');
        badge.className = 'inline-row';
        if (it.swatch) {
          const sw = document.createElement('span');
          sw.className = 'shop-color-swatch';
          sw.style.backgroundColor = it.swatch;
          badge.appendChild(sw);
        } else {
          const ic = document.createElement('span');
          ic.textContent = SHOP_ICONS[it.category] || '✨';
          badge.appendChild(ic);
        }
        const loc = document.createElement('span');
        loc.className = 'badge-tag';
        loc.textContent = LOCATION_RU[it.location] || it.location;
        badge.appendChild(loc);

        const price = document.createElement('span');
        price.className = 'mono shop-price';
        price.textContent = it.owned ? 'Куплено ✓' : `🪙 ${fmtNum(it.price)}`;
        iTop.append(badge, price);

        const nm = document.createElement('div');
        nm.className = 'gear-item-name';
        nm.textContent = it.name;

        const desc = document.createElement('div');
        desc.className = 'small muted';
        desc.textContent = it.desc;

        card.append(iTop, nm, desc);

        if (it.owned) {
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          toggleBtn.className = it.equipped ? 'chip active' : 'chip';
          toggleBtn.textContent = it.equipped ? 'Активно ✓ (Убрать)' : 'Установить';
          toggleBtn.addEventListener('click', () => handlers.onToggleShopItem(it.id, !it.equipped));
          card.appendChild(toggleBtn);
        } else {
          const buyBtn = document.createElement('button');
          buyBtn.type = 'button';
          buyBtn.className = it.can_buy ? 'primary' : 'chip';
          buyBtn.disabled = !it.can_buy;
          if (!it.level_unlocked) {
            buyBtn.textContent = `Нужен Ур. ${it.unlock_level}`;
          } else if (shop.balance < it.price) {
            buyBtn.textContent = `Не хватает ещё ${fmtNum(it.price - shop.balance)} 🪙`;
          } else {
            buyBtn.textContent = `Купить за ${fmtNum(it.price)} 🪙`;
          }
          buyBtn.addEventListener('click', () => handlers.onBuyShopItem(it.id));
          card.appendChild(buyBtn);
        }

        grid.appendChild(card);
      });

      shelfCard.appendChild(grid);
      wrap.appendChild(shelfCard);
    });

  return wrap;
}
