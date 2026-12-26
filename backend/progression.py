"""
Daymark Progression & Biomechanical Physiology Engine (Stage 2).
Deterministic single-source-of-truth calculation from raw workout_logs:

Layer 1: Level & XP (discipline & tenure — NEVER drops!)
  - Curve: XP(L -> L+1) = round(120 + 45*L + 18*(L^1.55))
  - Unlocks veteran era titles, showcase slots (1->2->3), heatmap palettes,
    and world locations (L1 Room -> L5 Yard -> L10 Hilltop).

Layer 2: Tonus / Бодрость (0..100% — "in shape right now")
  - High (80..100%) on steady rhythm, 1 missed day barely dents it,
    smooth decay after 3-4 days off, quick recovery in 2-3 active days.
  - Grants up to +15% soft XP bonus.

Layer 3: Realistic 3-Pillar Body Physiology (6 muscles x 15 Russian ranks)
  - Pillar 1: Confirmed working-set strength (top-5 sets over trailing 42 days,
    requires multiple confirmed sets so 1 lucky set cannot fake a stage).
  - Pillar 2: Sustained weekly volume over trailing 28 days.
  - Pillar 3: Adaptation flywheel + 21-day grace period + soft detraining
    after long breaks + 2.5x Muscle Memory upon return!
"""

import json
import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from backend.catalog import BUILTIN_BY_SLUG, MUSCLE_GROUPS, STAGE_SUBRANKS
from backend.heatmap import resolve_user_tz
from backend.workouts import compute_log_effective_load

SECONDARY_SCORE_CAP = 2.33   # Synergist work alone honestly caps around Спортсмен I
STABILIZER_SCORE_CAP = 0.85  # Stabilizer work alone NEVER crosses into Практик I (1.0)
LOCAL_TONUS_CAP = {"primary": 100.0, "secondary": 70.0, "stabilizer": 30.0}
ROLE_RANK = {"stabilizer": 1, "secondary": 2, "primary": 3}

# Veteran Era titles unlocked strictly by Level (tenure & discipline)
VETERAN_ERAS = [
    (1, "Путник"),
    (5, "Постоялец хижины"),
    (10, "Закалённый"),
    (20, "Хранитель ритма"),
    (35, "Ветеран"),
    (50, "Старейшина пути"),
    (75, "Мастер лет"),
    (100, "Легенда Daymark"),
]

# Calibrated biomechanical thresholds for the 5 visual stages (0..4) per muscle group.
# `power_bounds`: working-set equivalent needed to reach stage 1, 2, 3, 4, and 4.III ceiling.
# `weekly_bounds`: sustained weekly effective volume needed for stage 1, 2, 3, 4, and 4.III ceiling.
# Note: 50 push-ups x 3/day => power=50, weekly=1050 => solidly Stage 3 (3.I -> 3.II)!
#       20 push-ups x 3/day => power=20, weekly=420  => honestly caps at Stage 1 (1.I -> 1.II)!
#       5-min (300s) plank  => power=300             => honestly Stage 3.I/3.II (NOT Stage 4 Athlete)!
MUSCLE_SPECS = {
    "chest": {
        "unit_hint": "экв. отжиманий",
        "power_bounds": [0.0, 18.0, 33.0, 49.0, 75.0, 120.0],
        "weekly_bounds": [0.0, 240.0, 500.0, 850.0, 1300.0, 2000.0],
        "examples": "отжимания с пола, со стулом (×1.35) или брусья (×2.2)",
    },
    "back": {
        "unit_hint": "экв. подтягиваний",
        "power_bounds": [0.0, 5.0, 11.0, 18.0, 27.0, 42.0],
        "weekly_bounds": [0.0, 42.0, 95.0, 175.0, 280.0, 450.0],
        "examples": "подтягивания (классика, широкий ×1.2, обратный ×0.85)",
    },
    "arms": {
        "unit_hint": "очков силы рук",
        "power_bounds": [0.0, 9.0, 17.0, 27.0, 41.0, 65.0],
        "weekly_bounds": [0.0, 120.0, 260.0, 440.0, 700.0, 1100.0],
        "examples": "отжимания, алмазные, обратные подтягивания и брусья",
    },
    "legs": {
        "unit_hint": "экв. приседаний",
        "power_bounds": [0.0, 20.0, 45.0, 80.0, 130.0, 210.0],
        "weekly_bounds": [0.0, 240.0, 540.0, 950.0, 1500.0, 2400.0],
        "examples": "приседания, выпады (×1.6) или стульчик у стены",
    },
    "core": {
        "unit_hint": "экв. сек планки",
        "power_bounds": [0.0, 60.0, 150.0, 270.0, 480.0, 900.0],
        "weekly_bounds": [0.0, 420.0, 1050.0, 1900.0, 3400.0, 6000.0],
        "examples": "планка, скручивания (×4.5) или подъём ног в висе (×16)",
    },
    "stamina": {
        "unit_hint": "очков выносливости",
        "power_bounds": [0.0, 22.0, 42.0, 68.0, 105.0, 165.0],
        "weekly_bounds": [0.0, 300.0, 650.0, 1150.0, 1800.0, 2800.0],
        "examples": "общая плотность, регулярность и объём подходов",
    },
}


def xp_for_next_level(level: int) -> int:
    """XP required to advance from `level` to `level + 1`."""
    lv = max(1, int(level))
    return int(round(120 + 45 * lv + 18 * (lv ** 1.55)))


def level_from_total_xp(total_xp: int) -> dict:
    xp = max(0, int(total_xp))
    level = 1
    rem = xp
    while True:
        needed = xp_for_next_level(level)
        if rem >= needed:
            rem -= needed
            level += 1
        else:
            break
    pct = round((rem / needed) * 100.0, 1) if needed > 0 else 0.0
    era_title = VETERAN_ERAS[0][1]
    for min_lv, title in VETERAN_ERAS:
        if level >= min_lv:
            era_title = title
    return {
        "level": level,
        "total_xp": xp,
        "xp_in_level": rem,
        "xp_to_next": needed,
        "progress_pct": pct,
        "era_title": era_title,
        "unlocks": {
            "locations": {
                "room": True,
                "yard": level >= 5,
                "hill": level >= 10,
            },
            "showcase_slots": 3 if level >= 10 else (2 if level >= 5 else 1),
            "heatmap_palettes": [
                p for p, min_lv in [("emerald", 1), ("ember", 5), ("amethyst", 15), ("frost", 30)]
                if level >= min_lv
            ],
        },
    }


def _piecewise_stage_score(value: float, bounds: list[float]) -> float:
    """
    Maps a positive metric onto a continuous stage score in [0.0, 5.0]:
      [0.0, 1.0) -> Stage 0 (0.I, 0.II, 0.III)
      [1.0, 2.0) -> Stage 1 (1.I, 1.II, 1.III)
      [2.0, 3.0) -> Stage 2 (2.I, 2.II, 2.III)
      [3.0, 4.0) -> Stage 3 (3.I, 3.II, 3.III)
      [4.0, 5.0] -> Stage 4 (4.I, 4.II, 4.III)
    """
    if value <= 0.0:
        return 0.0
    for idx in range(len(bounds) - 1):
        lo = bounds[idx]
        hi = bounds[idx + 1]
        if value < hi:
            frac = (value - lo) / max(hi - lo, 1e-6)
            return idx + max(0.0, min(1.0, frac))
    return 5.0


def score_to_subrank(score: float) -> dict:
    """Maps continuous score [0.0, 5.0] to one of the 15 full Russian ranks."""
    clamped = max(0.0, min(5.0, float(score)))
    if clamped >= 5.0:
        idx = 14
        sub_pct = 100.0
    else:
        raw_idx = clamped * 3.0  # 0.0 .. 15.0
        idx = min(14, int(math.floor(raw_idx)))
        sub_pct = round((raw_idx - idx) * 100.0, 1)
    rank = STAGE_SUBRANKS[idx]
    next_rank = STAGE_SUBRANKS[idx + 1] if idx < 14 else None
    return {
        "rank_index": idx,
        "stage": rank["stage"],
        "sub": rank["sub"],
        "code": rank["code"],
        "stage_name": rank["stage_name"],
        "title": rank["title"],
        "sub_progress_pct": sub_pct,
        "next_title": next_rank["title"] if next_rank else None,
        "score": round(clamped, 3),
    }


def _compute_tonus(active_dates: set[date], today: date) -> dict:
    """
    Computes Tonus (0..100%) from recent daily consistency:
    - Steady rhythm keeps Tonus 85..100%.
    - 1 missed day barely drops Tonus (~95%).
    - Real gentle decay starts after 3+ consecutive days off.
    - Returns rapidly within 2-3 active days.
    """
    if not active_dates:
        return {
            "value": 0,
            "label": "Ожидание старта",
            "xp_bonus_pct": 0,
            "days_since_last": None,
        }

    # Walk the last 45 days up to today
    start = min(today - timedelta(days=44), max(min(active_dates), today - timedelta(days=44)))
    tonus = 35.0 if any(d < start for d in active_dates) else 0.0
    idle_streak = 0

    cur = start
    while cur <= today:
        if cur in active_dates:
            idle_streak = 0
            # Fast recovery + steady high ceiling
            gain = 32.0 if tonus < 65.0 else (18.0 if tonus < 88.0 else 8.0)
            tonus = min(100.0, tonus + gain)
        else:
            if cur == today:
                # Don't penalize today while it is still ongoing
                break
            idle_streak += 1
            if idle_streak == 1:
                tonus = max(0.0, tonus - 3.0)
            elif idle_streak == 2:
                tonus = max(0.0, tonus - 6.0)
            elif idle_streak == 3:
                tonus = max(0.0, tonus - 10.0)
            else:
                tonus = max(0.0, tonus - 13.0)
        cur += timedelta(days=1)

    val = int(round(max(0.0, min(100.0, tonus))))
    last_active = max(d for d in active_dates if d <= today) if any(d <= today for d in active_dates) else None
    days_since = (today - last_active).days if last_active else None

    if val >= 85:
        label = "Пиковая бодрость"
        bonus = 15
    elif val >= 65:
        label = "В хорошей форме"
        bonus = 10
    elif val >= 40:
        label = "Умеренный тонус"
        bonus = 5
    elif val > 0:
        label = "Лёгкий спад"
        bonus = 0
    else:
        label = "Пора размяться"
        bonus = 0

    return {
        "value": val,
        "label": label,
        "xp_bonus_pct": bonus,
        "days_since_last": days_since,
    }


def _extract_muscle_contributions(log: dict) -> tuple[dict[str, float], dict[str, float], dict[str, str]]:
    """
    Returns (set_power_by_muscle, volume_by_muscle, role_by_muscle) for a single workout log.
    Roles: 'primary' (full growth), 'secondary' (synergist, capped ~2.33), 'stabilizer' (capped ~0.85).
    """
    val = float(log["value"])
    load_factor = float(log.get("load_factor", 1.0))
    slug = str(log.get("exercise_slug", "") or "")
    try:
        meta = json.loads(log.get("meta_json") or "{}") if isinstance(log.get("meta_json"), str) else (log.get("meta") or {})
    except json.JSONDecodeError:
        meta = {}

    kg_mult = 1.0
    if slug in ("gripper_ring", "gripper_spring") and meta.get("resistance_kg"):
        baseline = 25.0 if slug == "gripper_ring" else 40.0
        kg_mult = max(0.5, min(3.0, float(meta["resistance_kg"]) / baseline))

    load = val * load_factor * kg_mult

    raw_power = log.get("muscle_power_json")
    raw_weights = log.get("muscle_weights_json")
    try:
        power_map = json.loads(raw_power) if isinstance(raw_power, str) else (raw_power or {})
    except json.JSONDecodeError:
        power_map = {}
    try:
        weights_map = json.loads(raw_weights) if isinstance(raw_weights, str) else (raw_weights or {})
    except json.JSONDecodeError:
        weights_map = {}

    builtin = BUILTIN_BY_SLUG.get(slug)
    builtin_roles = builtin.get("muscle_roles", {}) if builtin else {}

    set_power: dict[str, float] = {}
    volume: dict[str, float] = {}
    roles: dict[str, str] = {}

    def resolve_role(m_id: str) -> str:
        if m_id in builtin_roles:
            return builtin_roles[m_id]
        w = float(weights_map.get(m_id, 0.0))
        if w >= 0.35:
            return "primary"
        if w >= 0.16:
            return "secondary"
        return "stabilizer"

    for m_id, coeff in power_map.items():
        c = float(coeff)
        if c > 0:
            eff = val * c * (kg_mult if m_id == "arms" else 1.0)
            set_power[m_id] = eff
            volume[m_id] = eff
            roles[m_id] = resolve_role(m_id)

    # Fallback if a custom exercise only specified weights
    for m_id, w in weights_map.items():
        if m_id not in set_power and m_id != "stamina" and float(w) > 0:
            eff = load * float(w)
            set_power[m_id] = eff
            volume[m_id] = eff
            roles[m_id] = resolve_role(m_id)

    # Stamina receives holistic contribution from total session load
    set_power["stamina"] = load
    volume["stamina"] = load
    roles["stamina"] = builtin_roles.get("stamina", "primary")
    return set_power, volume, roles


def _tonus_label_ru(val: int) -> str:
    if val >= 80:
        return "Высокий"
    if val >= 55:
        return "Рабочий"
    if val >= 30:
        return "Слабый"
    if val > 0:
        return "Застой"
    return "Спит"


def _compute_local_muscle_tonus(day_roles: dict[date, str], today: date) -> int:
    """Computes per-muscle local tonus (0..100%) over trailing 45 days based on role intensity."""
    if not day_roles:
        return 0
    start = min(today - timedelta(days=44), max(min(day_roles.keys()), today - timedelta(days=44)))
    tonus = 25.0 if any(d < start and r in ("primary", "secondary") for d, r in day_roles.items()) else 0.0
    idle_streak = 0
    cur = start
    while cur <= today:
        role = day_roles.get(cur)
        if role:
            cap = LOCAL_TONUS_CAP.get(role, 30.0)
            if role in ("primary", "secondary"):
                idle_streak = 0
                gain = 34.0 if role == "primary" else 22.0
                if tonus < cap:
                    tonus = min(cap, tonus + gain)
            else:
                # Stabilizer work softly nudges tonus up to 30% max; does NOT halt target decay above 30%
                if tonus < cap:
                    tonus = min(cap, tonus + 10.0)
                elif cur != today:
                    idle_streak += 1
                    tonus = max(cap, tonus - (3.0 if idle_streak <= 2 else 7.0))
        else:
            if cur == today:
                break
            idle_streak += 1
            decay = 3.0 if idle_streak == 1 else (6.0 if idle_streak == 2 else (10.0 if idle_streak == 3 else 12.0))
            tonus = max(0.0, tonus - decay)
        cur += timedelta(days=1)
    return int(round(max(0.0, min(100.0, tonus))))


def _compute_muscles_physiology(logs: list[dict], today: date) -> dict[str, dict]:
    """
    Smart Physiology v2 — realistic day-by-day biomechanical adaptation for all 6 muscle groups:
    - Role-aware stimulus:
        * primary: full strength/volume progression up to Stage 4 (Атлет III), local tonus up to 100%
        * secondary (synergist): real strength capped at ~2.33 (Спортсмен I), local tonus up to 70%
        * stabilizer: capped strictly at ~0.85 (Новичок III — NEVER crosses into Практик I),
          local tonus capped at 30%, NEVER resets target-work idle counter!
    - Adaptation flywheel + 21-day grace period + soft detraining + 2.5x Muscle Memory!
    """
    # Per-muscle daily sets tagged with role: (power, role)
    daily_sets: dict[str, dict[date, list[tuple[float, str]]]] = {m["id"]: defaultdict(list) for m in MUSCLE_GROUPS}
    daily_vol: dict[str, dict[date, dict[str, float]]] = {
        m["id"]: defaultdict(lambda: {"primary": 0.0, "secondary": 0.0, "stabilizer": 0.0})
        for m in MUSCLE_GROUPS
    }
    daily_best_role: dict[str, dict[date, str]] = {m["id"]: {} for m in MUSCLE_GROUPS}

    for log in logs:
        d = date.fromisoformat(log["local_date"])
        if d > today:
            continue
        set_p, vol, roles = _extract_muscle_contributions(log)
        for m_id, p in set_p.items():
            if m_id in daily_sets and p > 0:
                role = roles.get(m_id, "primary")
                daily_sets[m_id][d].append((p, role))
                daily_vol[m_id][d][role] += vol.get(m_id, 0.0)
                prev_r = daily_best_role[m_id].get(d)
                if prev_r is None or ROLE_RANK[role] > ROLE_RANK[prev_r]:
                    daily_best_role[m_id][d] = role

    results: dict[str, dict] = {}

    for m_meta in MUSCLE_GROUPS:
        m_id = m_meta["id"]
        spec = MUSCLE_SPECS[m_id]
        m_sets = daily_sets[m_id]
        m_vol = daily_vol[m_id]
        m_roles = daily_best_role[m_id]

        if not m_sets:
            rank = score_to_subrank(0.0)
            results[m_id] = {
                "id": m_id,
                "name": m_meta["name"],
                "short": m_meta["short"],
                "color": m_meta["color"],
                **rank,
                "peak_score": 0.0,
                "target_score": 0.0,
                "muscle_memory_active": False,
                "working_power": 0.0,
                "weekly_volume": 0.0,
                "days_idle": None,
                "target_days_idle": None,
                "local_tonus": 0,
                "local_tonus_label": "Спит",
                "status": "inactive",
                "hint": f"Начни с базовых подходов ({spec['examples']}), чтобы пробудить эту группу.",
            }
            continue

        m_start = min(m_sets.keys())
        block_start = m_start
        current_score = 0.0
        peak_score = 0.0
        days_idle = 0           # Days since ANY primary/secondary target work
        days_since_any = 0

        recent_sets_42: list[tuple[date, float, str]] = []
        recent_vol_28: list[tuple[date, float, float, float]] = []
        vol_28_pri = 0.0
        vol_28_sec = 0.0
        vol_28_stab = 0.0

        last_target = 0.0
        last_power = 0.0
        last_weekly_vol = 0.0
        last_power_score = 0.0
        last_vol_score = 0.0
        had_target_work_ever = False
        last_target_date: date | None = None

        def eval_tier(sets_vals: list[float], vol_sum: float, weeks_sp: float) -> tuple[float, float, float, float, float]:
            cnt = len(sets_vals)
            if cnt == 0:
                return 0.0, 0.0, 0.0, 0.0, 0.0
            top_v = sorted(sets_vals, reverse=True)[:5]
            conf = min(1.0, cnt / 5.0)
            cp = (sum(top_v) / len(top_v)) * conf
            wv = max(0.0, vol_sum) / weeks_sp
            ps = _piecewise_stage_score(cp, spec["power_bounds"])
            vs = _piecewise_stage_score(wv, spec["weekly_bounds"])
            mn = min(ps, vs)
            av = 0.65 * ps + 0.35 * vs
            ts = min(5.0, mn + 0.35 * max(0.0, av - mn))
            return ts, cp, wv, ps, vs

        cur = m_start
        while cur <= today:
            cutoff_42 = cur - timedelta(days=41)
            while recent_sets_42 and recent_sets_42[0][0] < cutoff_42:
                recent_sets_42.pop(0)

            cutoff_28 = cur - timedelta(days=27)
            while recent_vol_28 and recent_vol_28[0][0] < cutoff_28:
                _, op, os_, ost = recent_vol_28.pop(0)
                vol_28_pri -= op
                vol_28_sec -= os_
                vol_28_stab -= ost

            todays_entries = m_sets.get(cur)
            day_role = m_roles.get(cur)
            is_target_day = day_role in ("primary", "secondary")

            if todays_entries:
                days_since_any = 0
                if is_target_day:
                    if days_idle > 21:
                        block_start = cur
                    days_idle = 0
                    had_target_work_ever = True
                    last_target_date = cur
                else:
                    # Stabilizer-only day does NOT reset target-work idle counter!
                    days_idle += 1
                for p_val, r_val in todays_entries:
                    recent_sets_42.append((cur, p_val, r_val))
                dv = m_vol[cur]
                recent_vol_28.append((cur, dv["primary"], dv["secondary"], dv["stabilizer"]))
                vol_28_pri += dv["primary"]
                vol_28_sec += dv["secondary"]
                vol_28_stab += dv["stabilizer"]
            else:
                days_idle += 1
                days_since_any += 1

            weeks_span = max(1.0, min(4.0, ((cur - block_start).days + 1) / 7.0))

            # Evaluate 3 physiological tiers with honest role ceilings
            pri_vals = [p for _, p, r in recent_sets_42 if r == "primary"]
            sec_vals = [p for _, p, r in recent_sets_42 if r in ("primary", "secondary")]
            all_vals = [p for _, p, _ in recent_sets_42]

            t_pri, cp_pri, wv_pri, ps_pri, vs_pri = eval_tier(pri_vals, vol_28_pri, weeks_span)
            t_sec_raw, cp_sec, wv_sec, ps_sec, vs_sec = eval_tier(sec_vals, vol_28_pri + vol_28_sec, weeks_span)
            t_sec = min(SECONDARY_SCORE_CAP, t_sec_raw)
            t_stab_raw, cp_stab, wv_stab, ps_stab, vs_stab = eval_tier(
                all_vals, vol_28_pri + vol_28_sec + vol_28_stab, weeks_span
            )
            t_stab = min(STABILIZER_SCORE_CAP, t_stab_raw)

            if t_pri >= t_sec and t_pri >= t_stab and pri_vals:
                target_score, confirmed_power, weekly_vol, power_score, vol_score = (
                    t_pri, cp_pri, wv_pri, ps_pri, vs_pri
                )
            elif t_sec >= t_stab and sec_vals:
                target_score, confirmed_power, weekly_vol, power_score, vol_score = (
                    t_sec, cp_sec, wv_sec, ps_sec, vs_sec
                )
            else:
                target_score, confirmed_power, weekly_vol, power_score, vol_score = (
                    t_stab, cp_stab, wv_stab, ps_stab, vs_stab
                )

            # Pillar 3: Adaptation flywheel + 21-day grace period + 2.5x Muscle Memory
            if is_target_day:
                if target_score > current_score:
                    gap = target_score - current_score
                    base_rate = 0.030 + 0.028 * min(gap, 3.0)
                    rate = base_rate * 2.5 if current_score < peak_score - 0.02 else base_rate
                    current_score = min(target_score, current_score + min(gap, rate))
                if current_score > peak_score:
                    peak_score = current_score
            elif day_role == "stabilizer":
                # Stabilizer work can gently warm up a total beginner up to 0.85 max,
                # and slows detraining by 40%, but NEVER levels a muscle past Новичок III!
                if current_score < STABILIZER_SCORE_CAP and target_score > current_score:
                    gap = min(STABILIZER_SCORE_CAP, target_score) - current_score
                    current_score = min(STABILIZER_SCORE_CAP, current_score + min(gap, 0.015))
                elif days_idle > 21 and current_score > STABILIZER_SCORE_CAP:
                    current_score = max(STABILIZER_SCORE_CAP, current_score - 0.0068)
            else:
                if days_idle > 21 and current_score > 0.0:
                    current_score = max(0.0, current_score - 0.0115)

            last_target = target_score
            last_power = confirmed_power
            last_weekly_vol = weekly_vol
            last_power_score = power_score
            last_vol_score = vol_score
            cur += timedelta(days=1)

        rank = score_to_subrank(current_score)
        muscle_memory_active = (peak_score - current_score) >= 0.15 and days_idle <= 21
        local_tonus = _compute_local_muscle_tonus(m_roles, today)
        target_days_idle = (today - last_target_date).days if last_target_date else None

        next_stage = min(4, rank["stage"] + 1)
        needed_power = spec["power_bounds"][next_stage]
        needed_weekly = spec["weekly_bounds"][next_stage]

        if rank["rank_index"] == 14:
            status = "maxed"
            hint = "Достигнут предел уровня атлета! Продолжай поддерживать эту вершину."
        elif not had_target_work_ever:
            status = "stabilizer_only"
            hint = (
                f"Пока работает только косвенно как стабилизатор (тонус {local_tonus}%). "
                f"Для реального роста добавь целевую нагрузку: {spec['examples']}."
            )
        elif days_idle > 21:
            status = "detraining"
            hint = (
                f"Давно не было целевой нагрузки ({days_idle} дн.). Форма слегка остыла, "
                f"но мышечная память вернёт её в 2.5× быстрее!"
            )
        elif muscle_memory_active:
            status = "memory"
            hint = "Мышечная память активна (2.5× скорость возврата к прежнему пику)!"
        elif last_target <= current_score + 0.08:
            status = "maintenance"
            if last_power_score <= last_vol_score:
                hint = (
                    f"Поддержание: текущая сила подхода (~{round(last_power, 1)} {spec['unit_hint']}) "
                    f"держит «{rank['title']}». Для роста выше — поднимай рабочий подход "
                    f"(ориентир: ~{int(needed_power)} {spec['unit_hint']}: {spec['examples']})."
                )
            else:
                hint = (
                    f"Силы подхода уже хватает, но не хватает регулярного объёма "
                    f"(~{int(last_weekly_vol)}/{int(needed_weekly)} в нед.). Добавь регулярных подходов!"
                )
        else:
            status = "growing"
            hint = (
                f"Нагрузка тянет вверх (потолок текущей формы: {score_to_subrank(last_target)['title']}). "
                f"Продолжай стабильно — адаптация идёт!"
            )

        results[m_id] = {
            "id": m_id,
            "name": m_meta["name"],
            "short": m_meta["short"],
            "color": m_meta["color"],
            **rank,
            "peak_score": round(peak_score, 3),
            "target_score": round(last_target, 3),
            "muscle_memory_active": muscle_memory_active,
            "working_power": round(last_power, 1),
            "weekly_volume": round(last_weekly_vol, 1),
            "days_idle": days_since_any,
            "target_days_idle": target_days_idle,
            "local_tonus": local_tonus,
            "local_tonus_label": _tonus_label_ru(local_tonus),
            "status": status,
            "hint": hint,
        }

    return results


def _compute_grip_summary(logs: list[dict], today: date) -> dict:
    """Dedicated Grip & Forearms summary for Ring & Spring hand expanders (kg + L/R reps)."""
    grip_logs = [
        lg for lg in logs
        if lg.get("exercise_slug") in ("gripper_ring", "gripper_spring")
        and date.fromisoformat(lg["local_date"]) <= today
    ]
    if not grip_logs:
        rank = score_to_subrank(0.0)
        return {
            **rank,
            "total_reps": 0,
            "total_sets": 0,
            "ring_reps": 0,
            "spring_reps": 0,
            "max_kg": 0,
            "last_kg": 0,
            "best_hand_reps": 0,
        }

    total_reps = 0
    ring_reps = 0
    spring_reps = 0
    max_kg = 0.0
    last_kg = 0.0
    best_hand_reps = 0
    recent_powers: list[float] = []
    cutoff_42 = today - timedelta(days=41)

    for lg in grip_logs:
        val = int(round(float(lg["value"])))
        slug = lg.get("exercise_slug", "")
        total_reps += val
        if slug == "gripper_ring":
            ring_reps += val
        else:
            spring_reps += val
        try:
            meta = json.loads(lg.get("meta_json") or "{}") if isinstance(lg.get("meta_json"), str) else (lg.get("meta") or {})
        except json.JSONDecodeError:
            meta = {}
        kg = float(meta.get("resistance_kg") or (25.0 if slug == "gripper_ring" else 40.0))
        if meta.get("resistance_kg"):
            max_kg = max(max_kg, kg)
            last_kg = kg
        l_r = int(meta.get("reps_left") or 0)
        r_r = int(meta.get("reps_right") or 0)
        per_hand = max(l_r, r_r) if (l_r or r_r) else max(1, val // 2)
        best_hand_reps = max(best_hand_reps, per_hand)
        if date.fromisoformat(lg["local_date"]) >= cutoff_42:
            # Strength index combining resistance kg and per-hand working reps
            recent_powers.append(kg * (1.0 + math.log1p(per_hand) * 0.35))

    if recent_powers:
        top_p = sorted(recent_powers, reverse=True)[:5]
        conf = min(1.0, len(recent_powers) / 4.0)
        eff_p = (sum(top_p) / len(top_p)) * conf
    else:
        eff_p = 0.0

    # Calibrated grip bounds: ~40 (20kg) -> Практик, ~85 (35-40kg) -> Спортсмен, ~140 (55-60kg) -> Мастер, ~210 (80kg+) -> Атлет
    grip_score = _piecewise_stage_score(eff_p, [0.0, 42.0, 88.0, 145.0, 215.0, 320.0])
    rank = score_to_subrank(grip_score)
    return {
        **rank,
        "total_reps": total_reps,
        "total_sets": len(grip_logs),
        "ring_reps": ring_reps,
        "spring_reps": spring_reps,
        "max_kg": int(max_kg) if max_kg == int(max_kg) else round(max_kg, 1),
        "last_kg": int(last_kg) if last_kg == int(last_kg) else round(last_kg, 1),
        "best_hand_reps": best_hand_reps,
    }


BALANCE_SUGGESTIONS = {
    "core": {
        "slug": "plank",
        "name": "Планка",
        "is_timed": True,
        "msg": "Кор и пресс давно без целевой нагрузки — как насчёт спокойного подхода в планке?",
    },
    "legs": {
        "slug": "squats",
        "name": "Приседания",
        "is_timed": False,
        "msg": "Ноги немного застоялись на фоне общего ритма — давай сделаем подход приседаний для баланса?",
    },
    "back": {
        "slug": "pullups",
        "name": "Подтягивания (классика)",
        "is_timed": False,
        "msg": "Спина ждёт внимания — если рядом есть турник, самое время сделать подход подтягиваний.",
    },
    "chest": {
        "slug": "pushups",
        "name": "Отжимания с пола",
        "is_timed": False,
        "msg": "Грудь и плечи немного остыли — короткий подход отжиманий быстро вернёт тонус.",
    },
    "arms": {
        "slug": "diamond_pushups",
        "name": "Алмазные отжимания",
        "is_timed": False,
        "msg": "Руки и хват давно без прицельной работы — можно добавить подход алмазных отжиманий или эспандер.",
    },
}


def _compute_balance_reminder(
    muscles: dict[str, dict],
    tonus: dict,
    total_sets: int,
    muted_muscles: set[str] | None = None,
    location_equipment: dict | None = None,
) -> dict | None:
    """Gentle, non-spammy balance reminder when rhythm is active but one muscle group is neglected."""
    if total_sets < 5 or int(tonus.get("value", 0)) < 45:
        return None
    muted = muted_muscles or set()
    has_any_pullup_bar = True
    if isinstance(location_equipment, dict):
        has_any_pullup_bar = any(
            bool((loc_cfg or {}).get("pullup_bar"))
            for loc_cfg in location_equipment.values()
        )

    candidates = []
    for m_id in ("core", "legs", "back", "chest", "arms"):
        if m_id in muted:
            continue
        m = muscles.get(m_id)
        if not m:
            continue
        # Respect missing pull-up bar if user never trained back and has no bar installed
        if m_id == "back" and not has_any_pullup_bar and m.get("target_days_idle") is None:
            continue
        lt = int(m.get("local_tonus", 0))
        t_idle = m.get("target_days_idle")
        if lt <= 35 and (t_idle is None or t_idle >= 7):
            # Prioritize zero-equipment muscles (core/legs/chest) ahead of never-trained pull-up bar back
            needs_bar_unseen = 1 if (m_id == "back" and t_idle is None) else 0
            candidates.append((needs_bar_unseen, lt, m_id, m))

    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1]))
    _, _, best_id, m = candidates[0]
    sugg = BALANCE_SUGGESTIONS[best_id]
    return {
        "muscle_id": best_id,
        "muscle_name": m["name"],
        "local_tonus": int(m["local_tonus"]),
        "target_days_idle": m.get("target_days_idle"),
        "suggested_slug": sugg["slug"],
        "suggested_name": sugg["name"],
        "is_timed": sugg["is_timed"],
        "message": sugg["msg"],
    }


def compute_progression(
    logs: list[dict],
    tz_name: str | None = "UTC",
    tz_offset_minutes: int = 0,
    bonus_xp: int = 0,
    now_utc: datetime | None = None,
    muted_reminder_muscles: set[str] | None = None,
    location_equipment: dict | None = None,
) -> dict:
    """
    Master deterministic progression calculation:
    - Total XP & Level (never drops!)
    - Tonus (0..100%)
    - All 6 Muscle Groups (15 full Russian ranks + muscle memory + hints)
    - Overall visual body stage summary
    """
    user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
    now_local = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz)
    today = now_local.date()

    # Group logs by date for daily XP + full-cycle bonuses
    logs_by_day: dict[date, list[dict]] = defaultdict(list)
    for log in logs:
        d = date.fromisoformat(log["local_date"])
        if d <= today:
            logs_by_day[d].append(log)

    active_dates = set(logs_by_day.keys())

    # Deterministic XP accumulation (chronological, never decreases!)
    raw_xp = 0.0
    running_tonus = 0.0
    prev_day: date | None = None

    for d in sorted(active_dates):
        if prev_day is not None:
            gap = (d - prev_day).days - 1
            if gap == 1:
                running_tonus = max(0.0, running_tonus - 3.0)
            elif gap == 2:
                running_tonus = max(0.0, running_tonus - 9.0)
            elif gap >= 3:
                running_tonus = max(0.0, running_tonus - (9.0 + (gap - 2) * 12.0))

        # Apply today's tonus gain
        gain = 32.0 if running_tonus < 65.0 else (18.0 if running_tonus < 88.0 else 8.0)
        running_tonus = min(100.0, running_tonus + gain)
        tonus_mult = 1.15 if running_tonus >= 85 else (1.10 if running_tonus >= 65 else (1.05 if running_tonus >= 40 else 1.0))

        day_logs = logs_by_day[d]
        day_xp = 0.0
        tods = set()
        for lg in day_logs:
            load = compute_log_effective_load(lg)
            set_xp = 10.0 + load * 0.8
            if lg.get("was_pr"):
                set_xp += 35.0
            day_xp += set_xp
            tods.add(lg.get("time_of_day", "afternoon"))

        # Full daily rhythm bonus (Morning + Afternoon + Evening)
        if {"morning", "afternoon", "evening"}.issubset(tods):
            day_xp += 25.0

        raw_xp += day_xp * tonus_mult
        prev_day = d

    total_xp = int(round(raw_xp)) + max(0, int(bonus_xp))
    level_info = level_from_total_xp(total_xp)
    tonus_info = _compute_tonus(active_dates, today)
    muscles = _compute_muscles_physiology(logs, today)
    grip_info = _compute_grip_summary(logs, today)
    balance_reminder = _compute_balance_reminder(
        muscles=muscles,
        tonus=tonus_info,
        total_sets=len(logs),
        muted_muscles=muted_reminder_muscles,
        location_equipment=location_equipment,
    )

    # Overall visual silhouette stage (weighted average of primary visible body groups)
    vis_score = (
        muscles["chest"]["score"] * 0.30
        + muscles["arms"]["score"] * 0.20
        + muscles["back"]["score"] * 0.20
        + muscles["legs"]["score"] * 0.15
        + muscles["core"]["score"] * 0.15
    )
    overall_body = score_to_subrank(vis_score)

    return {
        "level": level_info,
        "tonus": tonus_info,
        "overall_body": overall_body,
        "muscles": muscles,
        "grip": grip_info,
        "balance_reminder": balance_reminder,
    }
