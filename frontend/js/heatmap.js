/**
 * Renders both Daymark Heatmap views cleanly (XSS-safe DOM creation):
 * 1) Compact Monthly Calendar (default on main screen)
 * 2) Expanded Auto-Growing Heatmap (week -> month -> 3m -> 6m -> year + year switcher)
 */

const MONTH_NAMES = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];
const WD_SHORT = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const SPAN_LABELS = {
  auto: 'Авто',
  week: 'Неделя',
  month: 'Месяц',
  '3m': '3 мес.',
  '6m': 'Полгода',
  year: 'Год',
};

function cellTooltipText(cell) {
  const parts = [cell.date];
  if (cell.sets > 0) {
    parts.push(`${cell.sets} подх. · нагрузка ${cell.load} (норма ~${cell.norm})`);
    if (cell.has_pr) parts.push('Личный рекорд!');
  } else if (cell.freeze_used) {
    parts.push('День отдыха (сработала заморозка стрика — пропуск честный)');
  } else if (cell.sick_day) {
    parts.push('Режим восстановления');
  } else if (cell.is_future) {
    parts.push('Будущий день');
  } else {
    parts.push('Без тренировок');
  }
  return parts.join(' — ');
}

export function renderHeatmapCard(container, options) {
  const {
    heatmap,
    paletteColors,
    viewMode,          // 'compact' | 'expanded'
    expandedMode,      // 'auto' | 'week' | 'month' | '3m' | '6m' | 'year'
    selectedDate,
    onChangeView,
    onChangeSpan,
    onChangeYear,
    onSelectDate,
  } = options;

  container.textContent = '';

  // Header controls
  const head = document.createElement('div');
  head.className = 'card-head';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = 'Тепловая карта дней';
  head.appendChild(title);

  const modeBtns = document.createElement('div');
  modeBtns.className = 'inline-row';
  [
    { id: 'compact', label: 'Компактная (месяц)' },
    { id: 'expanded', label: 'Расширенная' },
  ].forEach((m) => {
    const btn = document.createElement('button');
    btn.className = 'chip' + (viewMode === m.id ? ' active' : '');
    btn.textContent = m.label;
    btn.addEventListener('click', () => onChangeView(m.id));
    modeBtns.appendChild(btn);
  });
  head.appendChild(modeBtns);
  container.appendChild(head);

  // Expanded controls (auto-growing span & year switcher)
  if (viewMode === 'expanded') {
    const expCtrl = document.createElement('div');
    expCtrl.className = 'hm-controls';

    const spanRow = document.createElement('div');
    spanRow.className = 'inline-row';
    const autoName = SPAN_LABELS[heatmap.expanded.auto_span] || 'Неделя';
    ['auto', 'week', 'month', '3m', '6m', 'year'].forEach((sp) => {
      const btn = document.createElement('button');
      btn.className = 'chip' + (expandedMode === sp ? ' active' : '');
      btn.textContent = sp === 'auto' ? `Авто (${autoName})` : SPAN_LABELS[sp];
      btn.addEventListener('click', () => onChangeSpan(sp));
      spanRow.appendChild(btn);
    });
    expCtrl.appendChild(spanRow);

    if (heatmap.expanded.active_span === 'year' && heatmap.expanded.available_years.length > 0) {
      const yearRow = document.createElement('div');
      yearRow.className = 'inline-row';
      heatmap.expanded.available_years.forEach((yr) => {
        const yb = document.createElement('button');
        yb.className = 'chip' + (heatmap.expanded.selected_year === yr ? ' active' : '');
        yb.textContent = String(yr);
        yb.addEventListener('click', () => onChangeYear(yr));
        yearRow.appendChild(yb);
      });
      expCtrl.appendChild(yearRow);
    }
    container.appendChild(expCtrl);
  }

  // Body
  if (viewMode === 'compact') {
    const sub = document.createElement('div');
    sub.className = 'muted small';
    sub.textContent = `${MONTH_NAMES[heatmap.compact_month.month - 1]} ${heatmap.compact_month.year} · Личная норма дня: ~${heatmap.personal_norm} ед. нагрузки`;
    container.appendChild(sub);

    const grid = document.createElement('div');
    grid.className = 'hm-month-grid';

    WD_SHORT.forEach((wd) => {
      const w = document.createElement('div');
      w.className = 'hm-wd-head';
      w.textContent = wd;
      grid.appendChild(w);
    });

    for (let i = 0; i < heatmap.compact_month.first_weekday; i++) {
      grid.appendChild(document.createElement('div'));
    }

    heatmap.compact_month.cells.forEach((cell) => {
      const el = document.createElement('div');
      el.className = 'hm-day-cell';
      if (cell.is_today) el.classList.add('is-today');
      if (cell.is_future) el.classList.add('is-future');
      if (cell.freeze_used) el.classList.add('freeze-cell');
      if (cell.sick_day) el.classList.add('sick-cell');
      if (selectedDate === cell.date) el.classList.add('is-selected');
      el.style.backgroundColor = paletteColors[cell.level] || paletteColors[0];
      el.dataset.level = String(cell.level);
      el.title = cellTooltipText(cell);

      const dayNum = document.createElement('span');
      dayNum.textContent = String(Number(cell.date.slice(8, 10)));
      el.appendChild(dayNum);

      if (cell.freeze_used) {
        const subMark = document.createElement('span');
        subMark.className = 'hm-sub';
        subMark.textContent = '🛡';
        el.appendChild(subMark);
      } else if (cell.sick_day) {
        const subMark = document.createElement('span');
        subMark.className = 'hm-sub';
        subMark.textContent = '☕';
        el.appendChild(subMark);
      } else if (cell.sets > 0) {
        const subMark = document.createElement('span');
        subMark.className = 'hm-sub';
        subMark.textContent = `${cell.sets}`;
        el.appendChild(subMark);
      }

      if (cell.has_pr) {
        const dot = document.createElement('span');
        dot.className = 'hm-pr-dot';
        el.appendChild(dot);
      }

      if (!cell.is_future) {
        el.addEventListener('click', () => onSelectDate(cell.date));
      }
      grid.appendChild(el);
    });
    container.appendChild(grid);
  } else {
    const exp = heatmap.expanded;
    const sub = document.createElement('div');
    sub.className = 'muted small';
    sub.textContent = `Период: ${exp.start_date} — ${exp.end_date} · Стаж: ${heatmap.tenure_days} дн. · Норма дня: ~${heatmap.personal_norm} ед.`;
    container.appendChild(sub);

    if (exp.active_span === 'week') {
      const row = document.createElement('div');
      row.className = 'hm-week-row';
      exp.cells.forEach((cell) => {
        const card = document.createElement('div');
        card.className = 'hm-week-card';
        if (cell.is_today) card.classList.add('is-today');
        if (cell.freeze_used) card.classList.add('freeze-cell');
        if (cell.sick_day) card.classList.add('sick-cell');
        if (selectedDate === cell.date) card.classList.add('is-selected');
        card.style.backgroundColor = paletteColors[cell.level] || paletteColors[0];
        card.dataset.level = String(cell.level);
        card.title = cellTooltipText(cell);

        const wd = document.createElement('div');
        wd.className = 'small muted';
        wd.textContent = WD_SHORT[cell.weekday];
        const dn = document.createElement('div');
        dn.style.fontWeight = '700';
        dn.textContent = cell.date.slice(8, 10);
        const st = document.createElement('div');
        st.className = 'small';
        st.textContent = cell.freeze_used
          ? '🛡 Отдых'
          : (cell.sick_day ? '☕ Чай' : (cell.sets > 0 ? `${cell.sets} подх.` : '—'));
        card.append(wd, dn, st);
        card.addEventListener('click', () => onSelectDate(cell.date));
        row.appendChild(card);
      });
      container.appendChild(row);
    } else {
      const scroll = document.createElement('div');
      scroll.className = 'hm-expanded-scroll';
      const grid = document.createElement('div');
      grid.className = 'hm-git-grid';

      // Pad leading weekdays so Monday aligns with row 0
      const firstWd = exp.cells.length > 0 ? exp.cells[0].weekday : 0;
      for (let i = 0; i < firstWd; i++) {
        const empty = document.createElement('div');
        empty.style.width = '14px';
        empty.style.height = '14px';
        grid.appendChild(empty);
      }

      exp.cells.forEach((cell) => {
        const sq = document.createElement('div');
        sq.className = 'hm-git-cell';
        if (cell.is_today) sq.classList.add('is-today');
        if (cell.freeze_used) sq.classList.add('freeze-cell');
        if (cell.sick_day) sq.classList.add('sick-cell');
        if (selectedDate === cell.date) sq.classList.add('is-selected');
        sq.style.backgroundColor = paletteColors[cell.level] || paletteColors[0];
        sq.title = cellTooltipText(cell);
        sq.addEventListener('click', () => onSelectDate(cell.date));
        grid.appendChild(sq);
      });

      scroll.appendChild(grid);
      container.appendChild(scroll);
    }
  }

  // Legend
  const legend = document.createElement('div');
  legend.className = 'hm-legend';
  const hint = document.createElement('span');
  hint.textContent = 'Клик по дню показывает подходы · 🛡 = заморозка · ☕ = отдых (без закраски)';
  const swWrap = document.createElement('span');
  swWrap.className = 'hm-legend-swatches';
  const low = document.createElement('span');
  low.textContent = 'Меньше';
  swWrap.appendChild(low);
  paletteColors.forEach((col) => {
    const s = document.createElement('span');
    s.className = 'hm-swatch';
    s.style.backgroundColor = col;
    swWrap.appendChild(s);
  });
  const hi = document.createElement('span');
  hi.textContent = 'Больше';
  swWrap.appendChild(hi);
  legend.append(hint, swWrap);
  container.appendChild(legend);
}
