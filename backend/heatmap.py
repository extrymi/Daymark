"""
Honest, self-adapting GitHub-style Heatmap, Streak (with max 1-day freeze),
Day Rhythm (Morning / Afternoon / Evening), and Timezone-aware Day Boundaries.
"""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import json
from statistics import median
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def resolve_user_tz(tz_name: str | None, tz_offset_minutes: int = 0):
    """Returns a tzinfo object from IANA tz_name with safe numeric-offset fallback."""
    if tz_name:
        try:
            return ZoneInfo(tz_name)
        except (ZoneInfoNotFoundError, KeyError, ValueError):
            pass
    return timezone(timedelta(minutes=int(tz_offset_minutes or 0)))


def classify_time_of_day(local_hour: int) -> str:
    if 5 <= local_hour <= 10:
        return "morning"
    if 11 <= local_hour <= 17:
        return "afternoon"
    if 18 <= local_hour <= 23:
        return "evening"
    return "night"


def parse_performed_at(
    performed_at_str: str | None,
    tz_name: str | None,
    tz_offset_minutes: int = 0,
    now_utc: datetime | None = None,
) -> tuple[str, str, int, str]:
    """
    Parses optional ISO timestamp (or local YYYY-MM-DDTHH:MM) into:
    (utc_iso, local_date 'YYYY-MM-DD', local_hour 0..23, time_of_day).
    """
    user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
    if not performed_at_str:
        dt_utc = (now_utc or datetime.now(timezone.utc)).astimezone(timezone.utc)
        dt_local = dt_utc.astimezone(user_tz)
    else:
        raw = performed_at_str.strip()
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt_local = dt.replace(tzinfo=user_tz)
            dt_utc = dt_local.astimezone(timezone.utc)
        else:
            dt_utc = dt.astimezone(timezone.utc)
            dt_local = dt_utc.astimezone(user_tz)

    dt_utc = dt_utc.replace(microsecond=0)
    local_date = dt_local.date().isoformat()
    local_hour = dt_local.hour
    tod = classify_time_of_day(local_hour)
    return dt_utc.isoformat(), local_date, local_hour, tod


def _compute_streak_and_freezes(
    active_dates: set[date],
    today: date,
    sick_dates: set[date] | None = None,
) -> dict:
    """
    Honest streak algorithm with MAX 1-day freeze shield + fair 7-active-day recharge:
    - Once a streak starts, 1 freeze shield is ready (`freeze_available = True`).
    - A single missed day automatically consumes the shield: streak survives across
      that 1 day, and that date is recorded in `freeze_dates` (cell stays honestly level 0).
    - After being used, the shield recharges after 7 active days (max capacity = 1, never stacks).
    - Two consecutive missed days always break the streak.
    - Sick/recovery days (`sick_dates`) gently pause the streak without faking activity (level stays 0).
    """
    RECHARGE_DAYS = 7
    sick_set = sick_dates or set()
    if not active_dates:
        return {
            "current_streak": 0,
            "best_streak": 0,
            "freeze_available": True,
            "days_until_freeze": 0,
            "freeze_dates": set(),
            "streak_at_risk": False,
        }

    first_day = min(active_dates)
    last_day = max(today, max(active_dates))

    streak = 0
    best_streak = 0
    freeze_ready = True
    recharge_progress = RECHARGE_DAYS
    freeze_dates: set[date] = set()

    cur = first_day
    while cur <= last_day:
        if cur in active_dates:
            streak += 1
            if not freeze_ready:
                recharge_progress += 1
                if recharge_progress >= RECHARGE_DAYS:
                    freeze_ready = True
            if streak > best_streak:
                best_streak = streak
        else:
            # Don't prematurely penalize today while the day isn't over yet
            if cur == today:
                break
            if cur in sick_set:
                # Honest rest/recovery pause: keeps streak alive without incrementing it
                cur += timedelta(days=1)
                continue
            if streak > 0 and freeze_ready:
                # Consume the single freeze shield (max 1 missed day in a row!)
                freeze_ready = False
                recharge_progress = 0
                freeze_dates.add(cur)
            else:
                streak = 0
                # Fresh streak gets a shield again only after recharge if already spent
        cur += timedelta(days=1)

    today_active = today in active_dates
    yesterday = today - timedelta(days=1)
    yesterday_ok = yesterday in active_dates or yesterday in freeze_dates or yesterday in sick_set
    streak_at_risk = (not today_active) and (today not in sick_set) and streak > 0 and yesterday_ok

    return {
        "current_streak": streak,
        "best_streak": best_streak,
        "freeze_available": freeze_ready,
        "days_until_freeze": 0 if freeze_ready else max(1, RECHARGE_DAYS - recharge_progress),
        "freeze_dates": {d.isoformat() for d in freeze_dates},
        "streak_at_risk": streak_at_risk,
    }


def _adaptive_intensity(load: float, norm: float, has_pr: bool) -> int:
    """Maps daily weighted load relative to personal trailing median into 0..4."""
    if load <= 0:
        return 0
    ratio = load / max(norm, 1.0)
    if ratio < 0.50:
        return 1
    if ratio < 0.90:
        return 2
    if ratio <= 1.25 and not has_pr:
        return 3
    return 4


def compute_heatmap_and_summary(
    logs: list[dict],
    sick_dates: set[str],
    user_created_at_iso: str,
    tz_name: str | None = "UTC",
    tz_offset_minutes: int = 0,
    now_utc: datetime | None = None,
    requested_mode: str = "auto",
    requested_year: int | None = None,
) -> dict:
    """
    Computes:
    - Honest self-adapting daily levels (0..4) using trailing personal median of active days
    - Two heatmap modes:
      1) compact_month: current month calendar grid
      2) expanded: auto-grows with tenure (week -> month -> 3m -> 6m -> year + year switcher)
    - Honest streak + max 1-day freeze (never colors a skipped day as active)
    - Today's rhythm (morning / afternoon / evening)
    - All-time summary counters
    """
    user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
    now_local = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz)
    today = now_local.date()

    # Aggregate logs per local_date
    by_day: dict[str, dict] = {}
    exercise_totals: dict[str, dict] = {}
    tod_counts = {"morning": 0, "afternoon": 0, "evening": 0, "night": 0}
    total_sets = len(logs)
    total_reps = 0.0
    total_seconds = 0.0
    category_totals = {
        "pushups": 0.0,
        "squats": 0.0,
        "pullups": 0.0,
        "dips": 0.0,
        "plank": 0.0,
        "abs": 0.0,
        "grip": 0.0,
    }

    for log in logs:
        d_str = log["local_date"]
        val = float(log["value"])
        unit = log.get("unit", "reps")
        if unit == "seconds":
            total_seconds += val
        else:
            total_reps += val
        cat = log.get("exercise_category", "")
        if cat in category_totals:
            category_totals[cat] += val
        slug = str(log.get("exercise_slug", "") or "")
        mult = 1.0
        if slug in ("gripper_ring", "gripper_spring"):
            raw_m = log.get("meta")
            if not isinstance(raw_m, dict):
                try:
                    raw_m = json.loads(log.get("meta_json") or "{}") if isinstance(log.get("meta_json"), str) else {}
                except json.JSONDecodeError:
                    raw_m = {}
            if raw_m.get("resistance_kg"):
                baseline = 25.0 if slug == "gripper_ring" else 40.0
                mult = max(0.5, min(3.0, float(raw_m["resistance_kg"]) / baseline))
        load = round(val * float(log.get("load_factor", 1.0)) * mult, 1)
        entry = by_day.setdefault(
            d_str,
            {
                "date": d_str,
                "load": 0.0,
                "sets": 0,
                "has_pr": False,
                "tods": set(),
            },
        )
        entry["load"] += load
        entry["sets"] += 1
        if log.get("was_pr"):
            entry["has_pr"] = True
        tod = log.get("time_of_day", "afternoon")
        entry["tods"].add(tod)
        if tod in tod_counts:
            tod_counts[tod] += 1

        ex_key = log.get("exercise_slug") or str(log["exercise_id"])
        ex_agg = exercise_totals.setdefault(
            ex_key,
            {
                "exercise_id": log["exercise_id"],
                "slug": ex_key,
                "name": log.get("exercise_name", ex_key),
                "unit": log.get("unit", "reps"),
                "total": 0.0,
                "sets": 0,
                "best_set": 0.0,
            },
        )
        val = float(log["value"])
        ex_agg["total"] += val
        ex_agg["sets"] += 1
        if val > ex_agg["best_set"]:
            ex_agg["best_set"] = val

    # Compute trailing personal norm for each active day chronologically
    sorted_active_strs = sorted(by_day.keys())
    active_dates_objs = {date.fromisoformat(s) for s in sorted_active_strs}
    day_levels: dict[str, int] = {}
    day_norms: dict[str, float] = {}
    prev_loads: list[float] = []

    for d_str in sorted_active_strs:
        load = by_day[d_str]["load"]
        # Use trailing 14..30 active days median; bootstrap gracefully on first 3 active days
        window = prev_loads[-28:]
        if not window:
            # First day ever: compare gently against a sensible modest baseline blended with today
            norm = max(35.0, load)
        elif len(window) < 4:
            norm = median(window + [load])
        else:
            norm = median(window)
        day_norms[d_str] = round(norm, 2)
        day_levels[d_str] = _adaptive_intensity(load, norm, by_day[d_str]["has_pr"])
        prev_loads.append(load)

    current_personal_norm = round(median(prev_loads[-28:]), 1) if prev_loads else 50.0

    # Streak & max-1-day freeze (respecting honest recovery/sick days)
    sick_dates_objs = {date.fromisoformat(s) for s in sick_dates if len(s) == 10}
    streak_info = _compute_streak_and_freezes(active_dates_objs, today, sick_dates_objs)
    freeze_dates = streak_info["freeze_dates"]

    # Helper to serialize any calendar cell honestly
    def build_cell(d: date) -> dict:
        ds = d.isoformat()
        info = by_day.get(ds)
        is_freeze = ds in freeze_dates and info is None
        is_sick = ds in sick_dates and info is None
        return {
            "date": ds,
            "weekday": d.weekday(),  # 0=Mon .. 6=Sun
            "level": day_levels.get(ds, 0),  # Always 0 on skipped/freeze/sick days!
            "sets": info["sets"] if info else 0,
            "load": round(info["load"], 1) if info else 0.0,
            "norm": day_norms.get(ds, current_personal_norm),
            "has_pr": bool(info["has_pr"]) if info else False,
            "freeze_used": is_freeze,
            "sick_day": is_sick,
            "is_today": d == today,
            "is_future": d > today,
        }

    # 1) Compact mode: current month calendar
    month_start = today.replace(day=1)
    if today.month == 12:
        next_month = today.replace(year=today.year + 1, month=1, day=1)
    else:
        next_month = today.replace(month=today.month + 1, day=1)
    month_days_count = (next_month - month_start).days
    compact_cells = [build_cell(month_start + timedelta(days=i)) for i in range(month_days_count)]

    # 2) Expanded adaptive mode: auto-grows with user tenure
    try:
        reg_dt = datetime.fromisoformat(user_created_at_iso.replace("Z", "+00:00")).astimezone(user_tz).date()
    except (ValueError, TypeError):
        reg_dt = today
    earliest = min(active_dates_objs | {reg_dt, today})
    tenure_days = max(1, (today - earliest).days + 1)

    if tenure_days <= 7:
        auto_span = "week"
    elif tenure_days <= 30:
        auto_span = "month"
    elif tenure_days <= 90:
        auto_span = "3m"
    elif tenure_days <= 180:
        auto_span = "6m"
    else:
        auto_span = "year"

    valid_modes = ("auto", "week", "month", "3m", "6m", "year")
    eff_mode = requested_mode if requested_mode in valid_modes else "auto"
    active_span = auto_span if eff_mode == "auto" else eff_mode

    available_years = sorted({d.year for d in (active_dates_objs | {reg_dt, today})}, reverse=True)
    selected_year = requested_year if (requested_year in available_years) else today.year

    if active_span == "week":
        start_d = today - timedelta(days=6)
        end_d = today
    elif active_span == "month":
        start_d = today - timedelta(days=29)
        end_d = today
    elif active_span == "3m":
        start_d = today - timedelta(days=89)
        end_d = today
    elif active_span == "6m":
        start_d = today - timedelta(days=179)
        end_d = today
    else:
        # Year view: if current year & user hasn't explicitly picked a past year, show rolling 365 or calendar year
        if requested_year and requested_year in available_years:
            start_d = date(selected_year, 1, 1)
            end_d = min(today, date(selected_year, 12, 31)) if selected_year == today.year else date(selected_year, 12, 31)
        else:
            start_d = today - timedelta(days=364)
            end_d = today

    span_days = (end_d - start_d).days + 1
    expanded_cells = [build_cell(start_d + timedelta(days=i)) for i in range(span_days)]

    # Today's rhythm (Morning / Afternoon / Evening)
    today_info = by_day.get(today.isoformat())
    today_tods = today_info["tods"] if today_info else set()
    rhythm = {
        "morning": "morning" in today_tods,
        "afternoon": "afternoon" in today_tods,
        "evening": "evening" in today_tods,
        "night": "night" in today_tods,
        "full_cycle": {"morning", "afternoon", "evening"}.issubset(today_tods),
        "today_sets": today_info["sets"] if today_info else 0,
        "today_load": round(today_info["load"], 1) if today_info else 0.0,
        "today_level": day_levels.get(today.isoformat(), 0),
    }

    # Favorite time of day & most popular exercise
    fav_tod = max(tod_counts.items(), key=lambda kv: kv[1])[0] if total_sets > 0 else None
    sorted_exercises = sorted(exercise_totals.values(), key=lambda x: (-x["sets"], -x["total"], x["name"]))
    most_popular = sorted_exercises[0] if sorted_exercises else None

    return {
        "today": today.isoformat(),
        "personal_norm": current_personal_norm,
        "tenure_days": tenure_days,
        "rhythm": rhythm,
        "streak": {
            "current": streak_info["current_streak"],
            "best": streak_info["best_streak"],
            "freeze_available": streak_info["freeze_available"],
            "days_until_freeze": streak_info["days_until_freeze"],
            "at_risk": streak_info["streak_at_risk"],
        },
        "compact_month": {
            "year": today.year,
            "month": today.month,
            "first_weekday": month_start.weekday(),
            "cells": compact_cells,
        },
        "expanded": {
            "auto_span": auto_span,
            "active_span": active_span,
            "start_date": start_d.isoformat(),
            "end_date": end_d.isoformat(),
            "available_years": available_years,
            "selected_year": selected_year,
            "cells": expanded_cells,
        },
        "totals": {
            "total_sets": total_sets,
            "total_reps": int(total_reps) if total_reps.is_integer() else round(total_reps, 1),
            "total_seconds": int(round(total_seconds)),
            "active_days": len(active_dates_objs),
            "favorite_time_of_day": fav_tod,
            "most_popular_exercise": most_popular,
            "category_totals": {k: int(v) if v.is_integer() else round(v, 1) for k, v in category_totals.items()},
            "time_of_day_counts": tod_counts,
            "exercises": sorted_exercises,
        },
    }
