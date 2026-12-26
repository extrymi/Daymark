"""
Daymark Analytics & Chart Series (Stage 2):
- Honest period-over-period comparisons (This Week vs Last Week, This Month vs Last Month)
- Per-exercise working-set & daily volume time-series for charts (no demotivating forecasts!)
"""

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from backend.heatmap import resolve_user_tz
from backend.workouts import compute_log_effective_load


def _pct_delta(cur: float, prev: float) -> float | None:
    if prev <= 0:
        return None
    return round(((cur - prev) / prev) * 100.0, 1)


def _summarize_period(logs: list[dict], start_d: date, end_d: date) -> dict:
    sets = 0
    reps = 0.0
    seconds = 0.0
    load = 0.0
    active_days = set()
    prs = 0

    for lg in logs:
        d = date.fromisoformat(lg["local_date"])
        if start_d <= d <= end_d:
            sets += 1
            val = float(lg["value"])
            if lg.get("unit") == "seconds":
                seconds += val
            else:
                reps += val
            load += compute_log_effective_load(lg)
            active_days.add(d)
            if lg.get("was_pr"):
                prs += 1

    return {
        "start": start_d.isoformat(),
        "end": end_d.isoformat(),
        "sets": sets,
        "reps": int(reps) if reps.is_integer() else round(reps, 1),
        "seconds": int(round(seconds)),
        "load": round(load, 1),
        "active_days": len(active_days),
        "prs": prs,
    }


def compute_period_comparisons(
    logs: list[dict],
    tz_name: str | None = "UTC",
    tz_offset_minutes: int = 0,
    now_utc: datetime | None = None,
) -> dict:
    user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
    today = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date()

    # Rolling 7 days vs previous 7 days (fair on Monday morning too!)
    cur_week_start = today - timedelta(days=6)
    prev_week_end = cur_week_start - timedelta(days=1)
    prev_week_start = prev_week_end - timedelta(days=6)

    cur_w = _summarize_period(logs, cur_week_start, today)
    prev_w = _summarize_period(logs, prev_week_start, prev_week_end)

    # Rolling 30 days vs previous 30 days
    cur_month_start = today - timedelta(days=29)
    prev_month_end = cur_month_start - timedelta(days=1)
    prev_month_start = prev_month_end - timedelta(days=29)

    cur_m = _summarize_period(logs, cur_month_start, today)
    prev_m = _summarize_period(logs, prev_month_start, prev_month_end)

    return {
        "week": {
            "current": cur_w,
            "previous": prev_w,
            "delta_sets": cur_w["sets"] - prev_w["sets"],
            "delta_load_pct": _pct_delta(cur_w["load"], prev_w["load"]),
            "delta_reps": cur_w["reps"] - prev_w["reps"],
            "delta_days": cur_w["active_days"] - prev_w["active_days"],
        },
        "month": {
            "current": cur_m,
            "previous": prev_m,
            "delta_sets": cur_m["sets"] - prev_m["sets"],
            "delta_load_pct": _pct_delta(cur_m["load"], prev_m["load"]),
            "delta_reps": cur_m["reps"] - prev_m["reps"],
            "delta_days": cur_m["active_days"] - prev_m["active_days"],
        },
    }


def compute_exercise_series(
    logs: list[dict],
    exercise_id: int,
    range_days: int = 90,
    tz_name: str | None = "UTC",
    tz_offset_minutes: int = 0,
    now_utc: datetime | None = None,
) -> dict:
    """
    Returns chronological daily points for a specific exercise:
    - best_set: highest single set that day (working strength trend)
    - avg_set: average per set that day
    - daily_total: total reps/seconds that day (daily volume trend)
    - sets: number of sets that day
    """
    user_tz = resolve_user_tz(tz_name, tz_offset_minutes)
    today = (now_utc or datetime.now(timezone.utc)).astimezone(user_tz).date()
    cutoff = None if range_days <= 0 else (today - timedelta(days=range_days - 1))

    by_day: dict[str, list[float]] = defaultdict(list)
    unit = "reps"
    ex_name = ""
    all_time_best = 0.0
    total_volume = 0.0
    total_sets = 0

    for lg in logs:
        if int(lg["exercise_id"]) != int(exercise_id):
            continue
        unit = lg.get("unit", "reps")
        ex_name = lg.get("exercise_name", ex_name)
        val = float(lg["value"])
        total_sets += 1
        total_volume += val
        if val > all_time_best:
            all_time_best = val

        d = date.fromisoformat(lg["local_date"])
        if cutoff is not None and d < cutoff:
            continue
        if d <= today:
            by_day[lg["local_date"]].append(val)

    points = []
    for d_str in sorted(by_day.keys()):
        vals = by_day[d_str]
        best = max(vals)
        tot = sum(vals)
        avg = tot / len(vals)
        points.append({
            "date": d_str,
            "best_set": int(best) if best.is_integer() else round(best, 1),
            "avg_set": round(avg, 1),
            "daily_total": int(tot) if tot.is_integer() else round(tot, 1),
            "sets": len(vals),
        })

    return {
        "exercise_id": int(exercise_id),
        "exercise_name": ex_name,
        "unit": unit,
        "range_days": range_days,
        "summary": {
            "total_sets": total_sets,
            "total_volume": int(total_volume) if total_volume.is_integer() else round(total_volume, 1),
            "best_set": int(all_time_best) if all_time_best.is_integer() else round(all_time_best, 1),
            "active_days": len(points),
        },
        "points": points,
    }
