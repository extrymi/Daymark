"""
Daymark Stage 3 Engine:
- ~160+ Achievements across 5 categories, 5 rarity grades, compact collapsible ladders,
  secret (???) achievements, Top-3 "Almost Ready", and 1->2->3 Profile Showcase pinning.
- 4 Slots of Honest Equipment (strictly unlocked via achievements, NEVER sold for coins,
  and nothing legendary/epic in Week 1!) + 12 Interactive RPG Scene Relics.
- Coins & Cozy Shop (shelves by level: basic tunic colors, candles, rug, plants, pets,
  hearth upgrades — strictly NO weapons, cloaks, or combat relics).
- Soft Weekly Mini-Quests (support weak zones like core/back, never penalize or break streak).
"""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import json

from backend.db import Database, utc_now_iso
from backend.heatmap import resolve_user_tz
from backend.workouts import compute_log_effective_load


class ShopError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


RARITY_META = {
    "common": {"name": "Обычное", "color": "#c89b6d", "order": 1},
    "rare": {"name": "Редкое", "color": "#52b788", "order": 2},
    "epic": {"name": "Эпическое", "color": "#b87cff", "order": 3},
    "legendary": {"name": "Легендарное", "color": "#f4a261", "order": 4},
    "mythic": {"name": "Мифическое", "color": "#ffd166", "order": 5},
}

CATEGORY_META = [
    {"id": "volume", "name": "Объём и дистанция"},
    {"id": "consistency", "name": "Дни, ритм и стрики"},
    {"id": "strength", "name": "Сила одного подхода (PR)"},
    {"id": "body", "name": "Уровни и развитие тела"},
    {"id": "character", "name": "Характер, сезоны и секреты"},
]

GEAR_SLOTS = [
    {"id": "weapon", "name": "Оружие", "icon": "⚔"},
    {"id": "head", "name": "Голова / Шея", "icon": "👑"},
    {"id": "cloak", "name": "Плащ / Спина", "icon": "🧣"},
    {"id": "accessory", "name": "Аксессуары / Броня", "icon": "🛡"},
]


def _fmt_num(n: int) -> str:
    return f"{int(n):,}".replace(",", " ")


def _fmt_sec_ru(sec: int) -> str:
    if sec >= 3600:
        h = sec // 3600
        return f"{h} ч"
    if sec >= 60:
        m = sec // 60
        return f"{m} мин"
    return f"{sec} сек"


def _build_achievements_catalog() -> list[dict]:
    items: list[dict] = []

    def add(
        aid: str,
        category: str,
        ladder_id: str,
        ladder_name: str,
        tier: int,
        title: str,
        desc: str,
        rarity: str,
        xp: int,
        metric: str,
        target: float,
        unit_label: str = "",
        secret: bool = False,
        display_mode: str = "number",  # number | duration | stage
    ):
        items.append(
            {
                "id": aid,
                "category": category,
                "ladder_id": ladder_id,
                "ladder_name": ladder_name,
                "tier": tier,
                "title": title,
                "desc": desc,
                "rarity": rarity,
                "xp": xp,
                "metric": metric,
                "target": float(target),
                "unit_label": unit_label,
                "secret": secret,
                "display_mode": display_mode,
            }
        )

    # ==================== I. VOLUME LADDERS ====================
    pushup_steps = [
        (100, "common", 50, "Первая сотня отжиманий"),
        (500, "common", 80, "Пятьсот отжиманий"),
        (1_000, "rare", 160, "Тысяча отжиманий"),
        (2_500, "rare", 240, "Рубеж 2 500 отжиманий"),
        (5_000, "rare", 350, "Пять тысяч отжиманий"),
        (10_000, "epic", 700, "Десять тысяч отжиманий"),
        (25_000, "epic", 1_000, "Четверть ста тысяч"),
        (50_000, "epic", 1_500, "Пятьдесят тысяч отжиманий"),
        (100_000, "legendary", 4_000, "Сто тысяч отжиманий"),
        (500_000, "legendary", 9_000, "Полмиллиона отжиманий"),
        (1_000_000, "mythic", 25_000, "Миллион отжиманий"),
    ]
    for i, (t, rar, xp, title) in enumerate(pushup_steps, 1):
        add(
            f"vol_pushups_{t}",
            "volume",
            "vol_pushups",
            "Отжимания (все вариации)",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} отжиманий (с пола, со стулом, алмазных).",
            rar,
            xp,
            "vol_pushups",
            t,
            "раз",
        )

    squat_steps = [
        (100, "common", 50, "Сотня приседаний"),
        (500, "common", 80, "Пятьсот приседаний"),
        (1_000, "rare", 150, "Тысяча приседаний"),
        (5_000, "rare", 300, "Пять тысяч приседаний"),
        (10_000, "epic", 650, "Десять тысяч приседаний"),
        (50_000, "epic", 1_300, "Пятьдесят тысяч приседаний"),
        (100_000, "legendary", 3_500, "Сто тысяч приседаний"),
        (500_000, "legendary", 8_000, "Полмиллиона приседаний"),
        (1_000_000, "mythic", 25_000, "Миллион приседаний"),
    ]
    for i, (t, rar, xp, title) in enumerate(squat_steps, 1):
        add(
            f"vol_squats_{t}",
            "volume",
            "vol_squats",
            "Приседания и выпады",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} приседаний и выпадов.",
            rar,
            xp,
            "vol_squats",
            t,
            "раз",
        )

    pullup_steps = [
        (25, "common", 60, "Первые 25 подтягиваний"),
        (100, "common", 100, "Сотня на турнике"),
        (500, "rare", 250, "Пятьсот подтягиваний"),
        (1_000, "rare", 400, "Тысяча подтягиваний"),
        (5_000, "epic", 900, "Пять тысяч подтягиваний"),
        (10_000, "epic", 1_600, "Десять тысяч подтягиваний"),
        (50_000, "legendary", 5_000, "Пятьдесят тысяч подтягиваний"),
        (100_000, "legendary", 10_000, "Сто тысяч подтягиваний"),
        (250_000, "mythic", 25_000, "Четверть миллиона на турнике"),
    ]
    for i, (t, rar, xp, title) in enumerate(pullup_steps, 1):
        add(
            f"vol_pullups_{t}",
            "volume",
            "vol_pullups",
            "Подтягивания (все хваты)",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} подтягиваний.",
            rar,
            xp,
            "vol_pullups",
            t,
            "раз",
        )

    dips_steps = [
        (50, "common", 60, "Первые 50 на брусьях"),
        (250, "common", 100, "250 на брусьях"),
        (1_000, "rare", 260, "Тысяча на брусьях"),
        (5_000, "epic", 700, "Пять тысяч на брусьях"),
        (15_000, "epic", 1_300, "15 000 на брусьях"),
        (50_000, "legendary", 4_000, "50 000 на брусьях"),
        (100_000, "legendary", 8_000, "Сто тысяч на брусьях"),
        (500_000, "mythic", 25_000, "Полмиллиона на брусьях"),
    ]
    for i, (t, rar, xp, title) in enumerate(dips_steps, 1):
        add(
            f"vol_dips_{t}",
            "volume",
            "vol_dips",
            "Отжимания на брусьях",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} отжиманий на брусьях.",
            rar,
            xp,
            "vol_dips",
            t,
            "раз",
        )

    plank_steps = [
        (120, "common", 50, "2 минуты планки"),
        (600, "common", 90, "10 минут планки"),
        (1_800, "rare", 200, "Полчаса планки"),
        (3_600, "epic", 600, "Час железного кора"),
        (18_000, "epic", 1_400, "5 часов планки"),
        (72_000, "legendary", 4_500, "20 часов планки"),
        (360_000, "mythic", 25_000, "100 часов планки"),
    ]
    for i, (t, rar, xp, title) in enumerate(plank_steps, 1):
        add(
            f"vol_plank_{t}",
            "volume",
            "vol_plank",
            "Планка (суммарное время)",
            i,
            title,
            f"Простоять в планке суммарно {_fmt_sec_ru(t)}.",
            rar,
            xp,
            "vol_plank",
            t,
            "сек",
            display_mode="duration",
        )

    abs_steps = [
        (100, "common", 50, "Сотня на пресс"),
        (500, "common", 80, "Пятьсот на пресс"),
        (1_000, "rare", 180, "Тысяча на пресс"),
        (5_000, "rare", 350, "Пять тысяч на пресс"),
        (25_000, "epic", 900, "25 000 на пресс"),
        (100_000, "legendary", 3_500, "Сто тысяч на пресс"),
        (500_000, "mythic", 25_000, "Полмиллиона на пресс"),
    ]
    for i, (t, rar, xp, title) in enumerate(abs_steps, 1):
        add(
            f"vol_abs_{t}",
            "volume",
            "vol_abs",
            "Пресс и скручивания",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} скручиваний или подъёмов ног в висе.",
            rar,
            xp,
            "vol_abs",
            t,
            "раз",
        )

    grip_steps = [
        (100, "common", 45, "Первая сотня хвата"),
        (500, "common", 80, "Крепкие кисти"),
        (2_500, "rare", 200, "Стальной хват"),
        (10_000, "epic", 700, "Железные предплечья"),
        (50_000, "legendary", 3_200, "Тиски мастера"),
        (250_000, "mythic", 22_000, "Несокрушимая хватка"),
    ]
    for i, (t, rar, xp, title) in enumerate(grip_steps, 1):
        add(
            f"vol_grip_{t}",
            "volume",
            "vol_grip",
            "Кисти и эспандер (суммарно)",
            i,
            title,
            f"Выполнить суммарно {_fmt_num(t)} сжатий кистевого эспандера.",
            rar,
            xp,
            "vol_grip",
            t,
            "раз",
        )

    sets_steps = [
        (1, "common", 40, "Первая зарубка"),
        (10, "common", 60, "Десять подходов"),
        (50, "common", 100, "Полсотни подходов"),
        (100, "rare", 180, "Сотня подходов"),
        (500, "rare", 350, "Пятьсот подходов"),
        (1_000, "epic", 800, "Тысяча подходов"),
        (5_000, "legendary", 3_500, "Пять тысяч подходов"),
        (10_000, "legendary", 7_500, "Десять тысяч подходов"),
        (25_000, "mythic", 25_000, "Летопись из 25 000 подходов"),
    ]
    for i, (t, rar, xp, title) in enumerate(sets_steps, 1):
        add(
            f"vol_sets_{t}",
            "volume",
            "vol_sets",
            "Общий счётчик подходов",
            i,
            title,
            f"Записать суммарно {_fmt_num(t)} тренировочных подходов.",
            rar,
            xp,
            "total_sets",
            t,
            "подх.",
        )

    # ==================== II. CONSISTENCY, RHYTHM & STREAKS ====================
    streak_steps = [
        (3, "common", 50, "Три дня подряд"),
        (7, "common", 90, "Неделя в строю"),
        (14, "rare", 200, "Две недели без срыва"),
        (30, "rare", 350, "Месяц дисциплины"),
        (60, "epic", 700, "Два месяца подряд"),
        (100, "epic", 1_100, "Стодневная серия"),
        (180, "epic", 1_600, "Полгода без остановки"),
        (365, "legendary", 5_000, "Год без срыва"),
        (1_000, "mythic", 25_000, "Тысяча дней подряд"),
    ]
    for i, (t, rar, xp, title) in enumerate(streak_steps, 1):
        add(
            f"cons_streak_{t}",
            "consistency",
            "cons_streak",
            "Серия дней (стрик)",
            i,
            title,
            f"Удержать серию в {_fmt_num(t)} дн. подряд (с учётом макс. 1 дня заморозки).",
            rar,
            xp,
            "best_streak",
            t,
            "дн.",
        )

    active_days_steps = [
        (7, "common", 60, "Первая активная неделя"),
        (30, "rare", 180, "30 активных дней"),
        (60, "rare", 300, "60 активных дней"),
        (100, "epic", 650, "Сотня активных дней"),
        (180, "epic", 1_100, "Полгода стажа"),
        (365, "legendary", 4_000, "Полный год тренировок"),
        (730, "legendary", 7_500, "Два года в деле"),
        (1_000, "legendary", 10_000, "Тысяча активных дней"),
        (2_000, "mythic", 25_000, "Две тысячи дней стажа"),
    ]
    for i, (t, rar, xp, title) in enumerate(active_days_steps, 1):
        add(
            f"cons_days_{t}",
            "consistency",
            "cons_days",
            "Всего активных дней",
            i,
            title,
            f"Провести тренировки в {_fmt_num(t)} разных днях (честный стаж не сгорает).",
            rar,
            xp,
            "active_days",
            t,
            "дн.",
        )

    cycle_steps = [
        (1, "common", 60, "Первый полный цикл дня"),
        (7, "rare", 180, "7 полных циклов"),
        (30, "epic", 650, "30 полных циклов"),
        (100, "epic", 1_400, "100 полных циклов"),
        (365, "legendary", 5_000, "365 полных циклов"),
        (1_000, "mythic", 25_000, "1 000 полных циклов"),
    ]
    for i, (t, rar, xp, title) in enumerate(cycle_steps, 1):
        add(
            f"cons_cycle_{t}",
            "consistency",
            "cons_cycle",
            "Полный цикл дня (Утро · День · Вечер)",
            i,
            title,
            f"Закрыть Утро, День и Вечер в один день {_fmt_num(t)} раз.",
            rar,
            xp,
            "full_cycle_days",
            t,
            "дн.",
        )

    morning_steps = [
        (10, "common", 60, "Бодрое утро (10)"),
        (30, "rare", 180, "Утренний ритм (30)"),
        (100, "epic", 600, "100 утренних подходов"),
        (500, "legendary", 3_000, "500 утренних подходов"),
        (1_000, "legendary", 6_500, "Тысяча рассветов"),
    ]
    for i, (t, rar, xp, title) in enumerate(morning_steps, 1):
        add(
            f"cons_morning_{t}",
            "consistency",
            "cons_morning",
            "Утренние подходы (05:00–10:59)",
            i,
            title,
            f"Выполнить {_fmt_num(t)} подходов утром (05:00–10:59).",
            rar,
            xp,
            "morning_sets",
            t,
            "подх.",
        )

    evening_steps = [
        (10, "common", 60, "Вечерняя смена (10)"),
        (30, "rare", 180, "Вечерний ритм (30)"),
        (100, "epic", 600, "100 вечерних подходов"),
        (500, "legendary", 3_000, "500 вечерних подходов"),
        (1_000, "legendary", 6_500, "Тысяча вечеров"),
    ]
    for i, (t, rar, xp, title) in enumerate(evening_steps, 1):
        add(
            f"cons_evening_{t}",
            "consistency",
            "cons_evening",
            "Вечерние подходы (18:00–23:59)",
            i,
            title,
            f"Выполнить {_fmt_num(t)} подходов вечером (18:00–23:59).",
            rar,
            xp,
            "evening_sets",
            t,
            "подх.",
        )

    # ==================== III. SINGLE-SET STRENGTH (PR) ====================
    pr_ladders = [
        (
            "pr_pushups",
            "Отжимания с пола за 1 подход",
            "best_pushups",
            "раз",
            "number",
            [
                (25, "common", 60, "25 отжиманий за подход"),
                (40, "rare", 180, "40 отжиманий за подход"),
                (60, "rare", 320, "60 отжиманий за подход"),
                (100, "epic", 900, "Сотня за один подход"),
                (150, "legendary", 3_500, "150 отжиманий за подход"),
                (250, "legendary", 8_000, "250 отжиманий за подход"),
                (500, "mythic", 25_000, "500 отжиманий за подход"),
            ],
        ),
        (
            "pr_decline",
            "Отжимания со стулом за 1 подход",
            "best_decline_pushups",
            "раз",
            "number",
            [
                (20, "common", 60, "20 со стулом за подход"),
                (35, "rare", 180, "35 со стулом за подход"),
                (50, "rare", 340, "50 со стулом за подход"),
                (75, "epic", 850, "75 со стулом за подход"),
                (100, "legendary", 3_500, "100 со стулом за подход"),
                (200, "mythic", 25_000, "200 со стулом за подход"),
            ],
        ),
        (
            "pr_squats",
            "Приседания за 1 подход",
            "best_squats",
            "раз",
            "number",
            [
                (25, "common", 50, "25 приседаний за подход"),
                (50, "common", 90, "50 приседаний за подход"),
                (100, "rare", 240, "100 приседаний за подход"),
                (200, "epic", 750, "200 приседаний за подход"),
                (350, "legendary", 3_000, "350 приседаний за подход"),
                (500, "legendary", 7_000, "500 приседаний за подход"),
                (1_000, "mythic", 25_000, "1 000 приседаний за подход"),
            ],
        ),
        (
            "pr_pullups",
            "Подтягивания за 1 подход",
            "best_pullups",
            "раз",
            "number",
            [
                (10, "common", 80, "10 подтягиваний за подход"),
                (15, "rare", 200, "15 подтягиваний за подход"),
                (25, "epic", 700, "25 подтягиваний за подход"),
                (35, "epic", 1_400, "35 подтягиваний за подход"),
                (50, "legendary", 5_000, "50 подтягиваний за подход"),
                (100, "mythic", 25_000, "100 подтягиваний за подход"),
            ],
        ),
        (
            "pr_dips",
            "Брусья за 1 подход",
            "best_dips",
            "раз",
            "number",
            [
                (15, "common", 70, "15 на брусьях за подход"),
                (25, "rare", 200, "25 на брусьях за подход"),
                (40, "epic", 650, "40 на брусьях за подход"),
                (60, "epic", 1_300, "60 на брусьях за подход"),
                (100, "legendary", 4_500, "100 на брусьях за подход"),
                (200, "mythic", 25_000, "200 на брусьях за подход"),
            ],
        ),
        (
            "pr_plank",
            "Планка за 1 подход",
            "best_plank",
            "сек",
            "duration",
            [
                (60, "common", 60, "Минута в планке"),
                (120, "common", 100, "2 минуты в планке"),
                (240, "rare", 240, "4 минуты в планке"),
                (420, "epic", 750, "7 минут в планке"),
                (600, "epic", 1_400, "10 минут в планке"),
                (1_200, "legendary", 4_500, "20 минут в планке"),
                (3_600, "mythic", 25_000, "Час в одной планке"),
            ],
        ),
        (
            "pr_hang",
            "Вис на турнике за 1 подход",
            "best_hang",
            "сек",
            "duration",
            [
                (60, "common", 60, "Минута виса"),
                (120, "rare", 180, "2 минуты виса"),
                (180, "rare", 320, "3 минуты виса"),
                (300, "epic", 850, "5 минут виса"),
                (600, "legendary", 4_000, "10 минут виса"),
                (1_200, "mythic", 25_000, "20 минут виса"),
            ],
        ),
    ]
    for lid, lname, metric, unit_lbl, dmode, steps in pr_ladders:
        for i, (t, rar, xp, title) in enumerate(steps, 1):
            val_txt = _fmt_sec_ru(t) if dmode == "duration" else f"{_fmt_num(t)} {unit_lbl}"
            add(
                f"{lid}_{t}",
                "strength",
                lid,
                lname,
                i,
                title,
                f"Сделать {val_txt} за один подход ({lname.lower()}).",
                rar,
                xp,
                metric,
                t,
                unit_lbl,
                display_mode=dmode,
            )

    # ==================== IV. LEVELS & BODY PHYSIOLOGY ====================
    level_steps = [
        (5, "common", 80, "Уровень 5 · Выход во двор"),
        (10, "rare", 220, "Уровень 10 · Тропа на холм"),
        (25, "epic", 750, "Уровень 25 · Четверть сотни"),
        (50, "legendary", 3_000, "Уровень 50 · Старейшина"),
        (100, "legendary", 8_000, "Уровень 100 · Легенда Daymark"),
        (250, "mythic", 25_000, "Уровень 250 · За горизонтом"),
    ]
    for i, (t, rar, xp, title) in enumerate(level_steps, 1):
        add(
            f"body_level_{t}",
            "body",
            "body_level",
            "Уровень персонажа",
            i,
            title,
            f"Достичь {t}-го уровня стажа и дисциплины.",
            rar,
            xp,
            "level",
            t,
            "ур.",
        )

    any_muscle_steps = [
        (1, "common", 80, "Первая группа — Практик"),
        (2, "rare", 250, "Первая группа — Спортсмен"),
        (3, "epic", 800, "Первая группа — Мастер"),
        (4, "legendary", 3_500, "Первая группа — Атлет"),
    ]
    for i, (t, rar, xp, title) in enumerate(any_muscle_steps, 1):
        add(
            f"body_any_{t}",
            "body",
            "body_any",
            "Развитие сильной группы мышц",
            i,
            title,
            f"Довести любую из 6 групп мышц до Стадии {t}.",
            rar,
            xp,
            "max_muscle_stage",
            t,
            "ст.",
            display_mode="stage",
        )

    all_muscle_steps = [
        (1, "rare", 220, "Полный баланс: Практик"),
        (2, "epic", 750, "Полный баланс: Спортсмен"),
        (3, "legendary", 3_000, "Полный баланс: Мастер"),
        (4, "mythic", 25_000, "Полный баланс: Атлет"),
    ]
    for i, (t, rar, xp, title) in enumerate(all_muscle_steps, 1):
        add(
            f"body_all_{t}",
            "body",
            "body_all",
            "Сбалансированный герой (все 6 групп)",
            i,
            title,
            f"Довести все 6 групп мышц одновременно до Стадии {t}.",
            rar,
            xp,
            "min_muscle_stage",
            t,
            "ст.",
            display_mode="stage",
        )

    add(
        "body_core_habit",
        "body",
        "body_core_habit",
        "Укрепление слабой зоны",
        1,
        "Привычка к кору",
        "Сделать 10 подходов на пресс или планку — не бросить слабую зону после старта.",
        "common",
        80,
        "core_sets",
        10,
        "подх.",
    )

    # ==================== V. CHARACTER, SEASONS & SECRETS ====================
    add(
        "char_phoenix",
        "character",
        "char_phoenix",
        "Возвращение в строй",
        1,
        "Феникс",
        "Вернуться к тренировкам после паузы в 5 и более дней.",
        "rare",
        180,
        "returned_after_break",
        1,
        "",
        secret=True,
    )
    add(
        "char_warm_rest",
        "character",
        "char_warm_rest",
        "Бережный отдых",
        1,
        "Тёплый привал",
        "Переждать недомогание в режиме восстановления с чаем и вернуться к тренировкам.",
        "rare",
        180,
        "returned_after_sick",
        1,
        "",
        secret=True,
    )
    add(
        "char_night_watch",
        "character",
        "char_night_watch",
        "Ночная зарубка",
        1,
        "Полуночный дозор",
        "Записать подход между 00:00 и 04:59.",
        "rare",
        150,
        "night_sets",
        1,
        "подх.",
        secret=True,
    )
    add(
        "char_all_weather",
        "character",
        "char_all_weather",
        "Непогода не помеха",
        1,
        "В любую погоду",
        "Потренироваться и в дождь, и в снег на сцене Daymark.",
        "rare",
        220,
        "rain_and_snow_count",
        2,
        "",
        secret=True,
    )
    add(
        "char_architect",
        "character",
        "char_architect",
        "Своя программа",
        1,
        "Свой маршрут",
        "Создать собственное пользовательское упражнение.",
        "common",
        70,
        "custom_exercises_count",
        1,
        "",
        secret=True,
    )
    add(
        "char_four_seasons",
        "character",
        "char_four_seasons",
        "Круг времён года",
        1,
        "Круг времён года",
        "Иметь тренировки во все 4 сезона (Весна, Лето, Осень, Зима).",
        "epic",
        900,
        "seasons_count",
        4,
        "сез.",
    )
    add(
        "char_weekend_warrior",
        "character",
        "char_weekend_warrior",
        "Выходные в строю",
        1,
        "Выходной воин",
        "Тренироваться 4 выходных недели подряд (суббота или воскресенье).",
        "rare",
        220,
        "consecutive_weekends",
        4,
        "нед.",
    )

    pr_count_steps = [
        (1, "common", 50, "Первый рекорд"),
        (10, "rare", 180, "Десять личных рекордов"),
        (50, "epic", 700, "Полсотни рекордов"),
        (100, "legendary", 3_000, "Сотня шагов выше себя"),
    ]
    for i, (t, rar, xp, title) in enumerate(pr_count_steps, 1):
        add(
            f"char_pr_{t}",
            "character",
            "char_pr",
            "Шаг выше себя (рекорды PR)",
            i,
            title,
            f"Побить личный рекорд {_fmt_num(t)} раз.",
            rar,
            xp,
            "pr_count",
            t,
            "PR",
        )

    quest_steps = [
        (1, "common", 60, "Первый недельный квест"),
        (5, "rare", 200, "Пять квестов"),
        (20, "epic", 700, "Двадцать квестов"),
        (52, "legendary", 3_500, "Год квестов (52)"),
    ]
    for i, (t, rar, xp, title) in enumerate(quest_steps, 1):
        add(
            f"char_quest_{t}",
            "character",
            "char_quest",
            "Искатель квестов",
            i,
            title,
            f"Выполнить {_fmt_num(t)} мягких недельных квестов.",
            rar,
            xp,
            "completed_quests",
            t,
            "кв.",
        )

    return items


ACHIEVEMENTS_CATALOG: list[dict] = _build_achievements_catalog()
ACHIEVEMENTS_BY_ID: dict[str, dict] = {a["id"]: a for a in ACHIEVEMENTS_CATALOG}


# ==================== 4 SLOTS OF HONEST EQUIPMENT (STRICTLY VIA ACHIEVEMENTS!) ====================
# Never sold for coins! Nothing epic/legendary achievable in Week 1.
# `spoiler_protected=True` hides visual art details in sandbox/locked previews per ART_BIBLE.
EQUIPMENT_CATALOG: list[dict] = [
    # --- Weapon slot ---
    {
        "id": "wooden_sword",
        "slot": "weapon",
        "name": "Деревянный тренировочный меч",
        "rarity": "common",
        "spoiler_protected": False,
        "requirement_text": "50 подходов (примерно 2–3 недели ритма)",
        "conditions": [("total_sets", 50, "подх.")],
    },
    {
        "id": "iron_dagger",
        "slot": "weapon",
        "name": "Железный кинжал",
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "2 500 отжиманий",
        "conditions": [("vol_pushups", 2_500, "отж.")],
    },
    {
        "id": "battle_axe",
        "slot": "weapon",
        "name": "Тяжёлая секира",
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "5 000 приседаний или 500 подтягиваний",
        "conditions": [("vol_squats", 5_000, "прис."), ("vol_pullups", 500, "подт.")],
    },
    {
        "id": "steel_sword",
        "slot": "weapon",
        "name": "Стальной рыцарский меч",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "10 000 отжиманий",
        "conditions": [("vol_pushups", 10_000, "отж.")],
    },
    {
        "id": "runic_blade",
        "slot": "weapon",
        "name": "Зачарованный рунический клинок",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "50 000 отжиманий или 180 активных дней",
        "conditions": [("vol_pushups", 50_000, "отж."), ("active_days", 180, "дн.")],
    },
    {
        "id": "dragon_slayer",
        "slot": "weapon",
        "name": "Двуручник «Убийца Драконов»",
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "100 000 отжиманий или 365 активных дней",
        "conditions": [("vol_pushups", 100_000, "отж."), ("active_days", 365, "дн.")],
    },
    {
        "id": "star_blade",
        "slot": "weapon",
        "name": "Звёздный Клинок Миллиона",
        "rarity": "mythic",
        "spoiler_protected": True,
        "requirement_text": "1 000 000 отжиманий",
        "conditions": [("vol_pushups", 1_000_000, "отж.")],
    },
    # --- Head / Neck slot ---
    {
        "id": "apprentice_band",
        "slot": "head",
        "name": "Повязка ученика",
        "rarity": "rare",
        "spoiler_protected": False,
        "requirement_text": "14-дневный стрик без срыва",
        "conditions": [("best_streak", 14, "дн.")],
    },
    {
        "id": "guardian_circlet",
        "slot": "head",
        "name": "Обруч стража",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "100 активных дней",
        "conditions": [("active_days", 100, "дн.")],
    },
    {
        "id": "four_winds_scarf",
        "slot": "head",
        "name": "Шарф четырёх ветров",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "Тренировки во все 4 сезона",
        "conditions": [("seasons_count", 4, "сез.")],
    },
    {
        "id": "sun_wreath",
        "slot": "head",
        "name": "Золотой венок солнца",
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "365-дневный стрик",
        "conditions": [("best_streak", 365, "дн.")],
    },
    {
        "id": "mythic_crown",
        "slot": "head",
        "name": "Мифическая Корона",
        "rarity": "mythic",
        "spoiler_protected": True,
        "requirement_text": "1 000 000 отжиманий или 1 000 000 приседаний",
        "conditions": [("vol_pushups", 1_000_000, "отж."), ("vol_squats", 1_000_000, "прис.")],
    },
    # --- Cloak / Back slot ---
    {
        "id": "wanderer_cloak",
        "slot": "cloak",
        "name": "Потёртый плащ странника",
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "60 активных дней или 1 000 подтягиваний",
        "conditions": [("active_days", 60, "дн."), ("vol_pullups", 1_000, "подт.")],
    },
    {
        "id": "veteran_cloak",
        "slot": "cloak",
        "name": "Алый плащ ветерана",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "180-дневный стрик или 5 000 подтягиваний",
        "conditions": [("best_streak", 180, "дн."), ("vol_pullups", 5_000, "подт.")],
    },
    {
        "id": "berserk_cloak",
        "slot": "cloak",
        "name": "Чёрный плащ Берсерка",
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "100 000 отжиманий или 10 000 подтягиваний",
        "conditions": [("vol_pushups", 100_000, "отж."), ("vol_pullups", 10_000, "подт.")],
    },
    {
        "id": "star_mantle",
        "slot": "cloak",
        "name": "Звёздная мантия Миллиона",
        "rarity": "mythic",
        "spoiler_protected": True,
        "requirement_text": "1 000 000 отжиманий или 1 000 000 приседаний",
        "conditions": [("vol_pushups", 1_000_000, "отж."), ("vol_squats", 1_000_000, "прис.")],
    },
    # --- Accessory / Armor slot ---
    {
        "id": "leather_bracers",
        "slot": "accessory",
        "name": "Кожаные наручи",
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "5 000 отжиманий",
        "conditions": [("vol_pushups", 5_000, "отж.")],
    },
    {
        "id": "core_amulet",
        "slot": "accessory",
        "name": "Амулет ядра",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "60 минут суммарной планки",
        "conditions": [("vol_plank", 3_600, "сек")],
    },
    {
        "id": "steel_pauldron",
        "slot": "accessory",
        "name": "Стальной наплечник",
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "Уровень 25 или 25 000 отжиманий",
        "conditions": [("level", 25, "ур."), ("vol_pushups", 25_000, "отж.")],
    },
    {
        "id": "guardian_cuirass",
        "slot": "accessory",
        "name": "Нагрудник стража",
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "Уровень 50 или 50 000 отжиманий",
        "conditions": [("level", 50, "ур."), ("vol_pushups", 50_000, "отж.")],
    },
]
EQUIPMENT_BY_ID: dict[str, dict] = {e["id"]: e for e in EQUIPMENT_CATALOG}


# ==================== INTERACTIVE RPG SCENE RELICS (STRICTLY VIA ACHIEVEMENTS!) ====================
RELICS_CATALOG: list[dict] = [
    {
        "id": "grimoire",
        "name": "Гримуар дисциплины",
        "location": "room",
        "niche": "Каминная полка",
        "wall_mountable": False,
        "rarity": "common",
        "spoiler_protected": False,
        "requirement_text": "50 подходов",
        "conditions": [("total_sets", 50, "подх.")],
    },
    {
        "id": "dawn_lantern",
        "name": "Фонарь рассвета",
        "location": "room",
        "niche": "У окна",
        "wall_mountable": False,
        "rarity": "rare",
        "spoiler_protected": False,
        "requirement_text": "30 утренних подходов",
        "conditions": [("morning_sets", 30, "подх.")],
    },
    {
        "id": "resilience_shield",
        "name": "Щит стойкости",
        "location": "room",
        "niche": "Почётный стенд трофеев",
        "wall_mountable": True,
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "14-дневный стрик",
        "conditions": [("best_streak", 14, "дн.")],
    },
    {
        "id": "blade_rack",
        "name": "Стойка с клинком",
        "location": "room",
        "niche": "Почётный стенд трофеев",
        "wall_mountable": True,
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "1 000 отжиманий",
        "conditions": [("vol_pushups", 1_000, "отж.")],
    },
    {
        "id": "endurance_cup",
        "name": "Кубок выдержки",
        "location": "room",
        "niche": "Каминная полка",
        "wall_mountable": False,
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "30 активных дней",
        "conditions": [("active_days", 30, "дн.")],
    },
    {
        "id": "core_crystal",
        "name": "Кристалл ядра",
        "location": "room",
        "niche": "Каминная полка",
        "wall_mountable": False,
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "30 мин планки или 1 000 скручиваний",
        "conditions": [("vol_plank", 1_800, "сек"), ("vol_abs", 1_000, "раз")],
    },
    {
        "id": "runic_crest",
        "name": "Герб с руническим клинком",
        "location": "room",
        "niche": "Почётный стенд трофеев",
        "wall_mountable": True,
        "rarity": "epic",
        "spoiler_protected": True,
        "requirement_text": "10 000 отжиманий",
        "conditions": [("vol_pushups", 10_000, "отж.")],
    },
    {
        "id": "back_runestone",
        "name": "Рунический камень спины",
        "location": "yard",
        "niche": "Двор у турника",
        "wall_mountable": False,
        "rarity": "rare",
        "spoiler_protected": True,
        "requirement_text": "500 подтягиваний",
        "conditions": [("vol_pullups", 500, "подт.")],
    },
    {
        "id": "titan_monument",
        "name": "Монумент Титана",
        "location": "yard",
        "niche": "Двор у тропы",
        "wall_mountable": False,
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "100 000 отжиманий",
        "conditions": [("vol_pushups", 100_000, "отж.")],
    },
    {
        "id": "sun_banner",
        "name": "Знамя Солнца",
        "location": "yard",
        "niche": "Двор у крыльца",
        "wall_mountable": False,
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "365 активных дней",
        "conditions": [("active_days", 365, "дн.")],
    },
    {
        "id": "eternal_flame",
        "name": "Вечное пламя закалки",
        "location": "hill",
        "niche": "Поляна на холме",
        "wall_mountable": False,
        "rarity": "legendary",
        "spoiler_protected": True,
        "requirement_text": "500 000 отжиманий",
        "conditions": [("vol_pushups", 500_000, "отж.")],
    },
    {
        "id": "star_altar",
        "name": "Звёздный алтарь Миллиона",
        "location": "hill",
        "niche": "Поляна · Небесный эффект",
        "wall_mountable": False,
        "rarity": "mythic",
        "spoiler_protected": True,
        "requirement_text": "1 000 000 отжиманий или приседаний",
        "conditions": [("vol_pushups", 1_000_000, "отж."), ("vol_squats", 1_000_000, "прис.")],
    },
]
RELICS_BY_ID: dict[str, dict] = {r["id"]: r for r in RELICS_CATALOG}


# ==================== COZY SHOP (STRICTLY COZY DECOR, PETS & BASIC COLORS — NO COMBAT GEAR!) ====================
# Calibrated meaningful prices (~35-55 coins/day + 45/weekly quest => Cat takes ~3.5-4 weeks of steady work!)
SHOP_ITEMS: list[dict] = [
    # --- Level 1 Shelf: Basic Tunic Colors ---
    {
        "id": "shirt_graphite",
        "name": "Туника «Графит»",
        "category": "color",
        "unlock_level": 1,
        "price": 260,
        "location": "character",
        "swatch": "#323846",
        "desc": "Спокойный сланцево-графитовый цвет базовой одежды.",
    },
    {
        "id": "shirt_burgundy",
        "name": "Туника «Тёмный бордо»",
        "category": "color",
        "unlock_level": 1,
        "price": 300,
        "location": "character",
        "swatch": "#5e2a35",
        "desc": "Глубокий тёплый бордовый оттенок повседневной туники.",
    },
    {
        "id": "shirt_pine",
        "name": "Туника «Хвойный лес»",
        "category": "color",
        "unlock_level": 1,
        "price": 300,
        "location": "character",
        "swatch": "#274737",
        "desc": "Приглушённый лесной зелёный цвет базовой одежды.",
    },
    {
        "id": "shirt_sand",
        "name": "Туника «Льняной песок»",
        "category": "color",
        "unlock_level": 1,
        "price": 340,
        "location": "character",
        "swatch": "#6f5d47",
        "desc": "Тёплый натуральный льняной тон.",
    },
    # --- Level 3 Shelf: Cozy Cabin Basics ---
    {
        "id": "hearth_candles",
        "name": "Свечи на каминную полку",
        "category": "decor",
        "unlock_level": 3,
        "price": 480,
        "location": "room",
        "desc": "Мягкий тёплый огонёк на каминной полке по вечерам.",
    },
    {
        "id": "window_plant",
        "name": "Растение на подоконник",
        "category": "decor",
        "unlock_level": 3,
        "price": 560,
        "location": "room",
        "desc": "Небольшой горшок с зеленью у окна хижины.",
    },
    {
        "id": "woven_rug",
        "name": "Плотный плетёный коврик",
        "category": "decor",
        "unlock_level": 3,
        "price": 680,
        "location": "room",
        "desc": "Уютный коврик для домашних тренировок в центре комнаты.",
    },
    # --- Level 7 Shelf: Cabin Warmth & First Pet ---
    {
        "id": "bench_blanket",
        "name": "Тёплый плед на скамью",
        "category": "decor",
        "unlock_level": 7,
        "price": 950,
        "location": "room",
        "desc": "Шерстяной плед на деревянной скамье для вечернего отдыха.",
    },
    {
        "id": "pet_cat",
        "name": "Питомец: Кот у камина",
        "category": "pet",
        "unlock_level": 7,
        "price": 1_800,
        "location": "room",
        "desc": "Дремлет на лежанке у тёплого очага и наблюдает за тренировками.",
    },
    # --- Level 15 Shelf: Living Yard ---
    {
        "id": "yard_fireflies",
        "name": "Светлячки и бабочки во дворе",
        "category": "decor",
        "unlock_level": 15,
        "price": 2_400,
        "location": "yard",
        "desc": "Оживляют двор днём и мягко мерцают в летние вечера.",
    },
    {
        "id": "pet_owl",
        "name": "Питомец: Сова во дворе",
        "category": "pet",
        "unlock_level": 15,
        "price": 4_200,
        "location": "yard",
        "desc": "Устраивается на ветке старого дерева рядом с турником.",
    },
    # --- Level 25 Shelf: Master Hearth ---
    {
        "id": "hearth_upgrade",
        "name": "Отделка камина и фонарь крыльца",
        "category": "decor",
        "unlock_level": 25,
        "price": 7_500,
        "location": "room",
        "desc": "Кованая решётка у очага и тёплый уличный фонарь на крыльце.",
    },
    # --- Level 40 Shelf: Veteran Companion ---
    {
        "id": "pet_dog",
        "name": "Пёс-спутник во дворе",
        "category": "pet",
        "unlock_level": 40,
        "price": 14_000,
        "location": "yard",
        "desc": "Верный спутник, встречающий тебя во дворе и на тропе к холму.",
    },
]
SHOP_BY_ID: dict[str, dict] = {s["id"]: s for s in SHOP_ITEMS}


def _evaluate_conditions(conditions: list[tuple[str, float, str]], metrics: dict) -> tuple[bool, float, dict]:
    """
    OR-evaluation across a list of (metric_key, target, unit_label) conditions.
    Returns (unlocked, best_progress_pct, best_condition_detail).
    """
    unlocked = False
    best_pct = 0.0
    best_detail = {"current": 0, "target": 1, "unit": ""}
    for key, target, unit_lbl in conditions:
        cur = float(metrics.get(key, 0.0))
        pct = min(100.0, round((cur / max(target, 1e-6)) * 100.0, 1))
        if cur >= target:
            unlocked = True
        if pct >= best_pct:
            best_pct = pct
            best_detail = {
                "current": int(round(cur)),
                "target": int(round(target)),
                "unit": unit_lbl,
                "metric": key,
            }
    return unlocked, (100.0 if unlocked else best_pct), best_detail


def compute_metrics_snapshot(
    logs: list[dict],
    heatmap: dict,
    progression: dict,
    sick_dates: set[str],
    custom_exercises_count: int,
    completed_quests_count: int,
) -> dict:
    """Computes all achievement, equipment, and relic metrics deterministically."""
    vol_pushups = 0.0
    vol_squats = 0.0
    vol_pullups = 0.0
    vol_dips = 0.0
    vol_plank = 0.0
    vol_abs = 0.0
    vol_grip = 0.0
    core_sets = 0

    best_pushups = 0.0
    best_decline = 0.0
    best_squats = 0.0
    best_pullups = 0.0
    best_dips = 0.0
    best_plank = 0.0
    best_hang = 0.0

    pr_count = 0
    night_sets = 0
    morning_sets = 0
    evening_sets = 0
    seasons_seen: set[str] = set()
    weathers_seen: set[str] = set()
    day_tods: dict[str, set[str]] = defaultdict(set)
    active_dates: set[date] = set()
    weekend_weeks: set[tuple[int, int]] = set()

    for lg in logs:
        val = float(lg["value"])
        slug = lg.get("exercise_slug") or ""
        cat = lg.get("exercise_category") or ""
        d_str = lg["local_date"]
        d_obj = date.fromisoformat(d_str)
        active_dates.add(d_obj)

        tod = lg.get("time_of_day", "afternoon")
        day_tods[d_str].add(tod)
        if tod == "morning":
            morning_sets += 1
        elif tod == "evening":
            evening_sets += 1
        elif tod == "night":
            night_sets += 1

        if lg.get("was_pr"):
            pr_count += 1

        season = (lg.get("season") or "").lower()
        if season in ("spring", "summer", "autumn", "winter"):
            seasons_seen.add(season)
        weather = (lg.get("weather_code") or "").lower()
        if weather:
            weathers_seen.add(weather)

        if d_obj.weekday() in (5, 6):
            iso_y, iso_w, _ = d_obj.isocalendar()
            weekend_weeks.add((iso_y, iso_w))

        # Category & exercise volume / single-set PR
        if cat == "pushups":
            vol_pushups += val
            if slug == "decline_pushups":
                best_decline = max(best_decline, val)
            else:
                best_pushups = max(best_pushups, val)
        elif cat == "squats":
            vol_squats += val
            if slug == "squats":
                best_squats = max(best_squats, val)
        elif cat == "pullups":
            vol_pullups += val
            best_pullups = max(best_pullups, val)
        elif cat == "dips":
            vol_dips += val
            best_dips = max(best_dips, val)
        elif cat == "plank":
            vol_plank += val
            best_plank = max(best_plank, val)
            core_sets += 1
        elif cat == "abs":
            vol_abs += val
            core_sets += 1
        elif cat == "hang":
            best_hang = max(best_hang, val)
        elif cat == "grip":
            vol_grip += val

    # Full-cycle days (morning + afternoon + evening)
    full_cycle_days = sum(
        1 for tods in day_tods.values() if {"morning", "afternoon", "evening"}.issubset(tods)
    )

    # Returned after 5+ days break ("Phoenix")
    sorted_days = sorted(active_dates)
    returned_after_break = 0
    for i in range(1, len(sorted_days)):
        if (sorted_days[i] - sorted_days[i - 1]).days >= 6:  # >= 5 full days gap between workouts
            returned_after_break = 1
            break

    # Returned after sick-mode rest ("Warm Rest")
    returned_after_sick = 0
    if sick_dates and sorted_days:
        sick_objs = [date.fromisoformat(s) for s in sick_dates]
        earliest_sick = min(sick_objs)
        if any(d > earliest_sick for d in sorted_days):
            returned_after_sick = 1

    # Consecutive active weekends (ISO week numbers)
    consecutive_weekends = 0
    if weekend_weeks:
        # Map each (iso_y, iso_w) to its Monday date for clean +7d continuity
        mondays = sorted({date.fromisocalendar(y, w, 1) for y, w in weekend_weeks})
        run = 1
        consecutive_weekends = 1
        for i in range(1, len(mondays)):
            if (mondays[i] - mondays[i - 1]).days == 7:
                run += 1
                consecutive_weekends = max(consecutive_weekends, run)
            else:
                run = 1

    rain_and_snow = int("rain" in weathers_seen) + int("snow" in weathers_seen)

    muscles = progression.get("muscles", {})
    stages = [int(m.get("stage", 0)) for m in muscles.values()] if muscles else [0]
    max_muscle_stage = max(stages) if stages else 0
    min_muscle_stage = min(stages) if len(stages) == 6 else 0

    return {
        "vol_pushups": vol_pushups,
        "vol_squats": vol_squats,
        "vol_pullups": vol_pullups,
        "vol_dips": vol_dips,
        "vol_plank": vol_plank,
        "vol_abs": vol_abs,
        "vol_grip": vol_grip,
        "total_sets": len(logs),
        "best_streak": int(heatmap["streak"]["best"]),
        "current_streak": int(heatmap["streak"]["current"]),
        "active_days": int(heatmap["totals"]["active_days"]),
        "full_cycle_days": full_cycle_days,
        "morning_sets": morning_sets,
        "evening_sets": evening_sets,
        "night_sets": night_sets,
        "best_pushups": best_pushups,
        "best_decline_pushups": best_decline,
        "best_squats": best_squats,
        "best_pullups": best_pullups,
        "best_dips": best_dips,
        "best_plank": best_plank,
        "best_hang": best_hang,
        "level": int(progression["level"]["level"]),
        "max_muscle_stage": max_muscle_stage,
        "min_muscle_stage": min_muscle_stage,
        "core_sets": core_sets,
        "returned_after_break": returned_after_break,
        "returned_after_sick": returned_after_sick,
        "rain_and_snow_count": rain_and_snow,
        "custom_exercises_count": int(custom_exercises_count),
        "seasons_count": len(seasons_seen),
        "consecutive_weekends": consecutive_weekends,
        "pr_count": pr_count,
        "completed_quests": int(completed_quests_count),
    }


def compute_coins_earned(logs: list[dict], completed_quests_count: int) -> int:
    """Deterministic fair coin earning (never negative, no exploit loop)."""
    day_tods: dict[str, set[str]] = defaultdict(set)
    coins = 0
    for lg in logs:
        load = compute_log_effective_load(lg)
        # ~10..20 coins per working set (capped at 28 per single set to prevent weird spikes)
        set_coins = min(28, int(round(8 + min(load, 100.0) * 0.16)))
        coins += set_coins
        day_tods[lg["local_date"]].add(lg.get("time_of_day", "afternoon"))
    # Full daily cycle bonus (+15 coins)
    for tods in day_tods.values():
        if {"morning", "afternoon", "evening"}.issubset(tods):
            coins += 15
    # Weekly quest bonus (+45 coins each)
    coins += int(completed_quests_count) * 45
    return coins


def build_weekly_quests(
    logs: list[dict],
    today: date,
    stored_completed: set[str],
) -> tuple[str, list[dict], list[str]]:
    """
    Generates 3 gentle, non-punishing weekly mini-quests for the current ISO week:
    1) Rhythm / Active Days (4 active days this week)
    2) Steady Volume (12 sets this week)
    3) Weak-zone gentle nudge (Core/Plank OR Back/Pull-ups OR Morning/Evening rhythm)
    Returns (week_key, quests_list, newly_completed_ids).
    """
    iso_y, iso_w, _ = today.isocalendar()
    week_key = f"{iso_y}-W{iso_w:02d}"
    week_start = date.fromisocalendar(iso_y, iso_w, 1)
    week_end = week_start + timedelta(days=6)

    week_logs = [
        lg for lg in logs
        if week_start <= date.fromisoformat(lg["local_date"]) <= week_end
    ]
    # Evaluate weak-zone quest selection from the 14 days BEFORE this ISO week started,
    # so logging sets toward the current week's quest never causes the quest to switch mid-week!
    pre_week_start = week_start - timedelta(days=14)
    recent_14 = [
        lg for lg in logs
        if pre_week_start <= date.fromisoformat(lg["local_date"]) < week_start
    ]

    week_days = len({lg["local_date"] for lg in week_logs})
    week_sets = len(week_logs)
    week_core = sum(1 for lg in week_logs if lg.get("exercise_category") in ("plank", "abs"))
    week_back = sum(1 for lg in week_logs if lg.get("exercise_category") == "pullups")
    week_morning = sum(1 for lg in week_logs if lg.get("time_of_day") == "morning")

    recent_core = sum(1 for lg in recent_14 if lg.get("exercise_category") in ("plank", "abs"))
    recent_back = sum(1 for lg in recent_14 if lg.get("exercise_category") == "pullups")

    # Gentle third quest adapts to least-trained zone without forcing anything
    if recent_core <= recent_back and recent_core < 4:
        q3_id = "weekly_core_3"
        q3_title = "Внимание кору и прессу"
        q3_desc = "Сделать 3 подхода планки или скручиваний за неделю."
        q3_cur = week_core
        q3_target = 3
        q3_unit = "подх."
    elif recent_back < 4:
        q3_id = "weekly_back_3"
        q3_title = "Укрепить спину"
        q3_desc = "Сделать 3 подхода подтягиваний за неделю."
        q3_cur = week_back
        q3_target = 3
        q3_unit = "подх."
    else:
        q3_id = "weekly_morning_3"
        q3_title = "Утренний старт"
        q3_desc = "Записать 3 утренних подхода (05:00–10:59) на этой неделе."
        q3_cur = week_morning
        q3_target = 3
        q3_unit = "подх."

    defs = [
        {
            "id": "weekly_days_4",
            "title": "Спокойный ритм недели",
            "desc": "Потренироваться хотя бы 4 дня на этой неделе.",
            "current": week_days,
            "target": 4,
            "unit": "дн.",
            "reward_xp": 60,
            "reward_coins": 45,
        },
        {
            "id": "weekly_sets_12",
            "title": "Дюжина подходов",
            "desc": "Записать 12 подходов любых упражнений за текущую неделю.",
            "current": week_sets,
            "target": 12,
            "unit": "подх.",
            "reward_xp": 60,
            "reward_coins": 45,
        },
        {
            "id": q3_id,
            "title": q3_title,
            "desc": q3_desc,
            "current": q3_cur,
            "target": q3_target,
            "unit": q3_unit,
            "reward_xp": 60,
            "reward_coins": 45,
        },
    ]

    newly_completed: list[str] = []
    quests_out: list[dict] = []
    for q in defs:
        done_now = q["current"] >= q["target"] or q["id"] in stored_completed
        if done_now and q["id"] not in stored_completed:
            newly_completed.append(q["id"])
        pct = 100.0 if done_now else min(99.9, round((q["current"] / max(q["target"], 1)) * 100.0, 1))
        quests_out.append(
            {
                **q,
                "completed": done_now,
                "progress_pct": pct,
            }
        )
    return week_key, quests_out, newly_completed


class GamificationService:
    """Manages achievements sync, showcase pinning, 4-slot equipment, cozy shop, quests & sick mode."""

    def __init__(self, db: Database):
        self.db = db

    def get_bonus_xp_from_db(self, user_id: int) -> int:
        """Returns already-persisted permanent bonus XP from unlocked achievements & completed quests."""
        with self.db.connect() as conn:
            ach_ids = [
                r["achievement_id"]
                for r in conn.execute(
                    "SELECT achievement_id FROM user_achievements WHERE user_id = ?", (user_id,)
                ).fetchall()
            ]
            q_count = conn.execute(
                "SELECT COUNT(*) AS c FROM weekly_quests WHERE user_id = ? AND completed_at IS NOT NULL",
                (user_id,),
            ).fetchone()["c"]
        ach_xp = sum(ACHIEVEMENTS_BY_ID[aid]["xp"] for aid in ach_ids if aid in ACHIEVEMENTS_BY_ID)
        return int(ach_xp) + int(q_count) * 60

    def sync_and_evaluate(
        self,
        user_id: int,
        logs: list[dict],
        heatmap: dict,
        progression: dict,
        sick_dates: set[str],
        tz_name: str | None = "UTC",
        tz_offset_minutes: int = 0,
        now_utc: datetime | None = None,
    ) -> dict:
        """
        Single source of truth for Stage 3:
        1) Evaluates weekly quests & persists newly completed quests.
        2) Evaluates all ~160+ achievements & persists newly unlocked achievements with timestamps.
        3) Evaluates 4-slot gear & 12 scene relics with spoiler-guard metadata.
        4) Evaluates Coins & Cozy Shop inventory.
        5) Returns full payload + `newly_unlocked` list for celebratory toasts!
        """
        user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
        today = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date()
        now_iso = utc_now_iso()

        with self.db.connect() as conn:
            custom_ex_cnt = conn.execute(
                "SELECT COUNT(*) AS c FROM exercises WHERE user_id = ? AND is_builtin = 0",
                (user_id,),
            ).fetchone()["c"]

            iso_y, iso_w, _ = today.isocalendar()
            cur_week_key = f"{iso_y}-W{iso_w:02d}"
            stored_week_q = {
                r["quest_id"]
                for r in conn.execute(
                    "SELECT quest_id FROM weekly_quests WHERE user_id = ? AND week_key = ? AND completed_at IS NOT NULL",
                    (user_id, cur_week_key),
                ).fetchall()
            }
            week_key, weekly_quests, new_q_ids = build_weekly_quests(logs, today, stored_week_q)
            for qid in new_q_ids:
                conn.execute(
                    """
                    INSERT INTO weekly_quests (user_id, week_key, quest_id, completed_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(user_id, week_key, quest_id) DO UPDATE SET completed_at = COALESCE(completed_at, excluded.completed_at)
                    """,
                    (user_id, week_key, qid, now_iso),
                )

            total_completed_quests = conn.execute(
                "SELECT COUNT(*) AS c FROM weekly_quests WHERE user_id = ? AND completed_at IS NOT NULL",
                (user_id,),
            ).fetchone()["c"]

            existing_achs = {
                r["achievement_id"]: r["unlocked_at"]
                for r in conn.execute(
                    "SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?",
                    (user_id,),
                ).fetchall()
            }

            metrics = compute_metrics_snapshot(
                logs=logs,
                heatmap=heatmap,
                progression=progression,
                sick_dates=sick_dates,
                custom_exercises_count=int(custom_ex_cnt),
                completed_quests_count=int(total_completed_quests),
            )

            newly_unlocked: list[dict] = []
            for a in ACHIEVEMENTS_CATALOG:
                cur_val = float(metrics.get(a["metric"], 0.0))
                if cur_val >= a["target"] and a["id"] not in existing_achs:
                    conn.execute(
                        "INSERT OR IGNORE INTO user_achievements (user_id, achievement_id, unlocked_at) VALUES (?, ?, ?)",
                        (user_id, a["id"], now_iso),
                    )
                    existing_achs[a["id"]] = now_iso
                    newly_unlocked.append(
                        {
                            "id": a["id"],
                            "title": a["title"],
                            "rarity": a["rarity"],
                            "rarity_name": RARITY_META[a["rarity"]]["name"],
                            "xp": a["xp"],
                        }
                    )

            # Settings, equipment, pinned achievements, wall relic, shop purchases
            srow = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
            if not srow:
                self.db.seed_user_defaults(conn, user_id)
                srow = conn.execute("SELECT * FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()

            equipped_gear = json.loads(srow["equipment_json"] or "{}")
            pinned_ids = json.loads(srow["pinned_achievements_json"] or "[]")
            wall_relic_id = srow["wall_relic_id"]
            training_view = bool(srow["training_view"])
            sick_mode = bool(srow["sick_mode"])
            spoiler_guard = bool(srow["spoiler_guard"])
            coins_spent = int(srow["coins_spent"] or 0)

            purchased_rows = {
                r["item_id"]: {
                    "purchased_at": r["purchased_at"],
                    "equipped": bool(r["equipped"]),
                }
                for r in conn.execute(
                    "SELECT item_id, purchased_at, equipped FROM user_shop_items WHERE user_id = ?",
                    (user_id,),
                ).fetchall()
            }

        # Build enriched achievement entries + ladders + Top-3 Almost Ready
        ach_entries: list[dict] = []
        ladders_map: dict[str, dict] = {}
        unlocked_count = 0

        for a in ACHIEVEMENTS_CATALOG:
            unlocked_at = existing_achs.get(a["id"])
            is_unlocked = unlocked_at is not None
            if is_unlocked:
                unlocked_count += 1
            cur_val = float(metrics.get(a["metric"], 0.0))
            pct = 100.0 if is_unlocked else min(99.9, round((cur_val / max(a["target"], 1e-6)) * 100.0, 1))
            hide_secret = bool(a["secret"]) and not is_unlocked

            entry = {
                "id": a["id"],
                "category": a["category"],
                "ladder_id": a["ladder_id"],
                "ladder_name": a["ladder_name"],
                "tier": a["tier"],
                "title": "???" if hide_secret else a["title"],
                "desc": "Секретное достижение — откроется в ходе тренировок." if hide_secret else a["desc"],
                "rarity": a["rarity"],
                "rarity_name": RARITY_META[a["rarity"]]["name"],
                "rarity_color": RARITY_META[a["rarity"]]["color"],
                "xp": a["xp"],
                "current": 0 if hide_secret else (int(round(cur_val)) if cur_val == int(cur_val) else round(cur_val, 1)),
                "target": int(round(a["target"])),
                "unit_label": a["unit_label"],
                "display_mode": a["display_mode"],
                "progress_pct": 0.0 if hide_secret else pct,
                "unlocked": is_unlocked,
                "unlocked_at": unlocked_at,
                "secret": bool(a["secret"]),
                "pinned": a["id"] in pinned_ids,
            }
            ach_entries.append(entry)

            ld = ladders_map.setdefault(
                a["ladder_id"],
                {
                    "id": a["ladder_id"],
                    "name": a["ladder_name"],
                    "category": a["category"],
                    "items": [],
                },
            )
            ld["items"].append(entry)

        # Compact ladders summary (active step + expandable full ladder)
        ladders: list[dict] = []
        for ld in ladders_map.values():
            ld_items = sorted(ld["items"], key=lambda x: x["tier"])
            done_n = sum(1 for x in ld_items if x["unlocked"])
            active_step = next((x for x in ld_items if not x["unlocked"]), ld_items[-1])
            ladders.append(
                {
                    "id": ld["id"],
                    "name": ld["name"],
                    "category": ld["category"],
                    "unlocked_count": done_n,
                    "total_count": len(ld_items),
                    "active_step": active_step,
                    "items": ld_items,
                }
            )

        # Top-3 "Almost Ready" (highest % among non-secret, next-in-ladder locked achievements)
        almost_candidates = [
            ld["active_step"]
            for ld in ladders
            if not ld["active_step"]["unlocked"] and not ld["active_step"]["secret"]
        ]
        almost_candidates.sort(key=lambda x: (-x["progress_pct"], x["xp"], x["id"]))
        almost_ready = almost_candidates[:3]

        # Valid pinned achievements for the Character Card Showcase (1->2->3 slots by Level)
        max_slots = int(progression["level"]["unlocks"]["showcase_slots"])
        ach_by_id_enriched = {e["id"]: e for e in ach_entries}
        pinned_list = [
            ach_by_id_enriched[aid]
            for aid in pinned_ids
            if aid in ach_by_id_enriched and ach_by_id_enriched[aid]["unlocked"]
        ][:max_slots]

        # Evaluate 4-slot Equipment
        gear_out: list[dict] = []
        unlocked_gear_ids: set[str] = set()
        for g in EQUIPMENT_CATALOG:
            is_unlk, pct, best_c = _evaluate_conditions(g["conditions"], metrics)
            if is_unlk:
                unlocked_gear_ids.add(g["id"])
            is_equipped = is_unlk and equipped_gear.get(g["slot"]) == g["id"]
            masked = (not is_unlk) and g["spoiler_protected"] and spoiler_guard
            gear_out.append(
                {
                    "id": g["id"],
                    "slot": g["slot"],
                    "name": "Скрытая награда" if masked else g["name"],
                    "rarity": g["rarity"],
                    "rarity_name": RARITY_META[g["rarity"]]["name"],
                    "rarity_color": RARITY_META[g["rarity"]]["color"],
                    "requirement_text": g["requirement_text"],
                    "unlocked": is_unlk,
                    "equipped": is_equipped,
                    "progress_pct": pct,
                    "progress": best_c,
                    "spoiler_masked": masked,
                }
            )

        # Clean active equipped summary per slot (for Character Card)
        active_equipment: dict[str, dict | None] = {}
        for sl in GEAR_SLOTS:
            eq_id = equipped_gear.get(sl["id"])
            if eq_id and eq_id in unlocked_gear_ids:
                g = EQUIPMENT_BY_ID[eq_id]
                active_equipment[sl["id"]] = {
                    "id": g["id"],
                    "name": g["name"],
                    "rarity": g["rarity"],
                    "rarity_color": RARITY_META[g["rarity"]]["color"],
                }
            else:
                active_equipment[sl["id"]] = None

        # Evaluate 12 Scene Relics
        relics_out: list[dict] = []
        for r in RELICS_CATALOG:
            is_unlk, pct, best_c = _evaluate_conditions(r["conditions"], metrics)
            masked = (not is_unlk) and r["spoiler_protected"] and spoiler_guard
            relics_out.append(
                {
                    "id": r["id"],
                    "name": "Тайная реликвия" if masked else r["name"],
                    "location": r["location"],
                    "niche": r["niche"],
                    "wall_mountable": r["wall_mountable"],
                    "mounted": is_unlk and r["wall_mountable"] and wall_relic_id == r["id"],
                    "rarity": r["rarity"],
                    "rarity_name": RARITY_META[r["rarity"]]["name"],
                    "rarity_color": RARITY_META[r["rarity"]]["color"],
                    "requirement_text": r["requirement_text"],
                    "unlocked": is_unlk,
                    "progress_pct": pct,
                    "progress": best_c,
                    "spoiler_masked": masked,
                }
            )

        # Coins & Cozy Shop
        coins_earned = compute_coins_earned(logs, int(total_completed_quests))
        coins_balance = max(0, coins_earned - coins_spent)
        user_level = int(progression["level"]["level"])

        shop_out: list[dict] = []
        for item in SHOP_ITEMS:
            purch = purchased_rows.get(item["id"])
            owned = purch is not None
            level_ok = user_level >= item["unlock_level"]
            shop_out.append(
                {
                    **item,
                    "owned": owned,
                    "equipped": bool(purch["equipped"]) if owned else False,
                    "purchased_at": purch["purchased_at"] if owned else None,
                    "level_unlocked": level_ok,
                    "can_buy": (not owned) and level_ok and coins_balance >= item["price"],
                }
            )

        return {
            "summary": {
                "unlocked_count": unlocked_count,
                "total_count": len(ACHIEVEMENTS_CATALOG),
                "bonus_xp": self.get_bonus_xp_from_db(user_id),
                "showcase_slots": max_slots,
            },
            "categories": CATEGORY_META,
            "rarities": RARITY_META,
            "almost_ready": almost_ready,
            "pinned": pinned_list,
            "ladders": ladders,
            "newly_unlocked": newly_unlocked,
            "equipment": {
                "slots": GEAR_SLOTS,
                "items": gear_out,
                "active": active_equipment,
                "training_view": training_view,
            },
            "relics": {
                "items": relics_out,
                "wall_relic_id": wall_relic_id,
            },
            "shop": {
                "coins_earned": coins_earned,
                "coins_spent": coins_spent,
                "balance": coins_balance,
                "items": shop_out,
            },
            "quests": {
                "week_key": week_key,
                "items": weekly_quests,
                "total_completed": int(total_completed_quests),
                "newly_completed": new_q_ids,
            },
            "sick_mode": {
                "active": sick_mode,
                "today_marked": today.isoformat() in sick_dates,
            },
        }

    def pin_achievement(self, user_id: int, achievement_id: str, pin: bool, max_slots: int) -> list[str]:
        if achievement_id not in ACHIEVEMENTS_BY_ID:
            raise ShopError("Достижение не найдено.", 404)
        with self.db.connect() as conn:
            has_ach = conn.execute(
                "SELECT 1 FROM user_achievements WHERE user_id = ? AND achievement_id = ?",
                (user_id, achievement_id),
            ).fetchone()
            if pin and not has_ach:
                raise ShopError("Нельзя закрепить ещё не открытое достижение.", 400)
            row = conn.execute(
                "SELECT pinned_achievements_json FROM user_settings WHERE user_id = ?", (user_id,)
            ).fetchone()
            pinned = json.loads((row["pinned_achievements_json"] if row else "[]") or "[]")
            pinned = [p for p in pinned if p in ACHIEVEMENTS_BY_ID]
            if pin:
                if achievement_id not in pinned:
                    if len(pinned) >= max_slots:
                        raise ShopError(
                            f"Все доступные слоты витрины ({max_slots}) заняты. Сначала открепите одно достижение.",
                            400,
                        )
                    pinned.append(achievement_id)
            else:
                pinned = [p for p in pinned if p != achievement_id]
            conn.execute(
                "UPDATE user_settings SET pinned_achievements_json = ? WHERE user_id = ?",
                (json.dumps(pinned), user_id),
            )
            return pinned

    def set_equipment(
        self,
        user_id: int,
        slot: str | None,
        item_id: str | None,
        training_view: bool | None,
        wall_relic_id: str | None,
        unlocked_gear_ids: set[str],
        unlocked_relic_ids: set[str],
    ) -> dict:
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT equipment_json, training_view, wall_relic_id FROM user_settings WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            eq = json.loads((row["equipment_json"] if row else "{}") or "{}")
            cur_tv = bool(row["training_view"]) if row else False
            cur_wall = row["wall_relic_id"] if row else None

            if slot is not None:
                valid_slots = {s["id"] for s in GEAR_SLOTS}
                if slot not in valid_slots:
                    raise ShopError("Неизвестный слот снаряжения.", 400)
                if item_id is None or item_id == "":
                    eq[slot] = None
                else:
                    item = EQUIPMENT_BY_ID.get(item_id)
                    if not item or item["slot"] != slot:
                        raise ShopError("Предмет не подходит для этого слота.", 400)
                    if item_id not in unlocked_gear_ids:
                        raise ShopError("Этот предмет ещё не открыт за достижения.", 403)
                    eq[slot] = item_id

            if training_view is not None:
                cur_tv = bool(training_view)

            if wall_relic_id is not None:
                if wall_relic_id == "":
                    cur_wall = None
                else:
                    rel = RELICS_BY_ID.get(wall_relic_id)
                    if not rel or not rel["wall_mountable"]:
                        raise ShopError("Эту реликвию нельзя повесить на настенный стенд.", 400)
                    if wall_relic_id not in unlocked_relic_ids:
                        raise ShopError("Эта реликвия ещё не открыта.", 403)
                    cur_wall = wall_relic_id

            conn.execute(
                "UPDATE user_settings SET equipment_json = ?, training_view = ?, wall_relic_id = ? WHERE user_id = ?",
                (json.dumps(eq), 1 if cur_tv else 0, cur_wall, user_id),
            )
        return {"equipment": eq, "training_view": cur_tv, "wall_relic_id": cur_wall}

    def buy_shop_item(self, user_id: int, item_id: str, user_level: int, coins_earned: int) -> dict:
        if item_id in EQUIPMENT_BY_ID or item_id in RELICS_BY_ID:
            raise ShopError("Боевое снаряжение и реликвии никогда не продаются за монеты — только за честные достижения!", 403)
        item = SHOP_BY_ID.get(item_id)
        if not item:
            raise ShopError("Товар не найден в Уютной лавке.", 404)
        if user_level < item["unlock_level"]:
            raise ShopError(f"Полка откроется на {item['unlock_level']}-м уровне.", 403)

        now_iso = utc_now_iso()
        with self.db.connect() as conn:
            already = conn.execute(
                "SELECT 1 FROM user_shop_items WHERE user_id = ? AND item_id = ?",
                (user_id, item_id),
            ).fetchone()
            if already:
                raise ShopError("Этот предмет уже куплен.", 409)

            row = conn.execute(
                "SELECT coins_spent, appearance_json FROM user_settings WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            spent = int(row["coins_spent"] or 0) if row else 0
            balance = coins_earned - spent
            if balance < item["price"]:
                raise ShopError(f"Недостаточно монет (нужно {item['price']}, есть {max(0, balance)}).", 400)

            new_spent = spent + int(item["price"])
            conn.execute(
                "UPDATE user_settings SET coins_spent = ? WHERE user_id = ?",
                (new_spent, user_id),
            )
            # If it's a shirt color, unequip other shirt colors and apply swatch to appearance_json
            if item["category"] == "color":
                color_ids = [s["id"] for s in SHOP_ITEMS if s["category"] == "color"]
                placeholders = ",".join("?" for _ in color_ids)
                conn.execute(
                    f"UPDATE user_shop_items SET equipped = 0 WHERE user_id = ? AND item_id IN ({placeholders})",
                    (user_id, *color_ids),
                )
                app = json.loads((row["appearance_json"] if row else "{}") or "{}")
                app["shirt_color"] = item["swatch"]
                conn.execute(
                    "UPDATE user_settings SET appearance_json = ? WHERE user_id = ?",
                    (json.dumps(app), user_id),
                )
            conn.execute(
                "INSERT INTO user_shop_items (user_id, item_id, purchased_at, equipped) VALUES (?, ?, ?, 1)",
                (user_id, item_id, now_iso),
            )
        return {"ok": True, "item_id": item_id, "balance": max(0, coins_earned - new_spent)}

    def toggle_shop_item(self, user_id: int, item_id: str, equipped: bool) -> dict:
        item = SHOP_BY_ID.get(item_id)
        if not item:
            raise ShopError("Товар не найден.", 404)
        with self.db.connect() as conn:
            row = conn.execute(
                "SELECT equipped FROM user_shop_items WHERE user_id = ? AND item_id = ?",
                (user_id, item_id),
            ).fetchone()
            if not row:
                raise ShopError("Сначала купите этот предмет в лавке.", 400)

            if item["category"] == "color" and equipped:
                color_ids = [s["id"] for s in SHOP_ITEMS if s["category"] == "color"]
                placeholders = ",".join("?" for _ in color_ids)
                conn.execute(
                    f"UPDATE user_shop_items SET equipped = 0 WHERE user_id = ? AND item_id IN ({placeholders})",
                    (user_id, *color_ids),
                )
                srow = conn.execute("SELECT appearance_json FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
                app = json.loads((srow["appearance_json"] if srow else "{}") or "{}")
                app["shirt_color"] = item["swatch"]
                conn.execute(
                    "UPDATE user_settings SET appearance_json = ? WHERE user_id = ?",
                    (json.dumps(app), user_id),
                )
            conn.execute(
                "UPDATE user_shop_items SET equipped = ? WHERE user_id = ? AND item_id = ?",
                (1 if equipped else 0, user_id, item_id),
            )
        return {"ok": True, "item_id": item_id, "equipped": bool(equipped)}

    def ensure_active_sick_days(
        self,
        user_id: int,
        tz_name: str | None = "UTC",
        tz_offset_minutes: int = 0,
        now_utc: datetime | None = None,
    ) -> None:
        """
        If `sick_mode` is currently active, automatically backfills `daily_flags(sick_day=1)`
        across consecutive unlogged days up to `today` (max 30 days) so a user resting in bed
        for several days without opening the app never loses their streak!
        """
        user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
        today = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date()
        today_str = today.isoformat()

        with self.db.connect(readonly=True) as conn:
            srow = conn.execute("SELECT sick_mode FROM user_settings WHERE user_id = ?", (user_id,)).fetchone()
            if not srow or not bool(srow["sick_mode"]):
                return
            already_today = conn.execute(
                "SELECT 1 FROM daily_flags WHERE user_id = ? AND local_date = ? AND sick_day = 1",
                (user_id, today_str),
            ).fetchone()
            last_sick_row = conn.execute(
                "SELECT MAX(local_date) AS d FROM daily_flags WHERE user_id = ? AND sick_day = 1 AND local_date <= ?",
                (user_id, today_str),
            ).fetchone()
            last_log_row = conn.execute(
                "SELECT MAX(local_date) AS d FROM workout_logs WHERE user_id = ? AND local_date <= ?",
                (user_id, today_str),
            ).fetchone()

        candidates = []
        for r in (last_sick_row, last_log_row):
            if r and r["d"]:
                try:
                    candidates.append(date.fromisoformat(r["d"]))
                except ValueError:
                    pass
        anchor = max(candidates) if candidates else today
        start_d = max(today - timedelta(days=30), anchor)
        if already_today and start_d >= today:
            return

        to_mark: list[str] = []
        cur = start_d
        while cur <= today:
            if cur > anchor or cur == today:
                to_mark.append(cur.isoformat())
            cur += timedelta(days=1)

        if not to_mark:
            return
        with self.db.connect() as conn:
            for ds in to_mark:
                conn.execute(
                    """
                    INSERT INTO daily_flags (user_id, local_date, sick_day, note)
                    VALUES (?, ?, 1, 'Режим восстановления с чаем')
                    ON CONFLICT(user_id, local_date) DO UPDATE SET sick_day = 1
                    """,
                    (user_id, ds),
                )

    def set_sick_mode(
        self,
        user_id: int,
        active: bool,
        tz_name: str | None = "UTC",
        tz_offset_minutes: int = 0,
        now_utc: datetime | None = None,
    ) -> dict:
        user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
        today_str = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date().isoformat()
        with self.db.connect() as conn:
            conn.execute(
                "UPDATE user_settings SET sick_mode = ? WHERE user_id = ?",
                (1 if active else 0, user_id),
            )
            if active:
                conn.execute(
                    """
                    INSERT INTO daily_flags (user_id, local_date, sick_day, note)
                    VALUES (?, ?, 1, 'Режим восстановления с чаем')
                    ON CONFLICT(user_id, local_date) DO UPDATE SET sick_day = 1
                    """,
                    (user_id, today_str),
                )
            else:
                conn.execute(
                    "UPDATE daily_flags SET sick_day = 0 WHERE user_id = ? AND local_date = ?",
                    (user_id, today_str),
                )
        return {"ok": True, "active": bool(active), "today": today_str}
