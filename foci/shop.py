"""Rewards and purchases."""
from datetime import date, timedelta

from . import db, settings
from .errors import APIError
from .points import balance, to_points, to_scaled
from .timeutil import day_bounds, now_str, parse_datetime, today

PERIODS = ("day", "week", "month")


def _period_start(period: str) -> date:
    t = today()
    if period == "day":
        return t
    if period == "week":
        return t - timedelta(days=t.weekday())
    return t.replace(day=1)


def _bought_count(reward_id, since: date | None = None) -> int:
    sql = "SELECT COUNT(*) FROM purchases WHERE reward_id = ? AND refunded_at IS NULL"
    args = [reward_id]
    if since:
        sql += " AND logged_at >= ?"
        args.append(day_bounds(since, None)[0])
    return db.scalar(sql, args, default=0)


def serialize(row, bal: int | None = None) -> dict:
    bal = balance() if bal is None else bal
    times = _bought_count(row["id"])
    used = _bought_count(row["id"], _period_start(row["limit_period"])) if row["limit_count"] else None
    reason = None
    if row["one_time"] and times:
        reason = "Already owned"
    elif row["limit_count"] and used >= row["limit_count"]:
        reason = f"Limit reached this {row['limit_period']}"
    elif row["price"] > bal:
        reason = f"Need {to_points(row['price'] - bal):,.2f}".rstrip("0").rstrip(".") + " more"
    return {
        "id": row["id"], "name": row["name"], "price": to_points(row["price"]),
        "one_time": bool(row["one_time"]), "limit_count": row["limit_count"],
        "limit_period": row["limit_period"], "times_bought": times, "used_in_period": used,
        "can_buy": reason is None, "blocked_reason": reason,
        "is_goal": settings.get("goal_reward_id") == row["id"],
    }


def get_reward(reward_id):
    row = db.query("SELECT * FROM rewards WHERE id = ? AND archived = 0", (reward_id,), one=True)
    if row is None:
        raise APIError("Reward not found", 404)
    return row


def listing() -> dict:
    bal = balance()
    rewards = [serialize(r, bal) for r in db.query("SELECT * FROM rewards WHERE archived = 0 ORDER BY price, id")]
    goal = next((r for r in rewards if r["is_goal"]), None)
    recent = [purchase_dict(r) for r in db.query("SELECT * FROM purchases ORDER BY logged_at DESC, id DESC LIMIT 12")]
    return {"balance": to_points(bal), "rewards": rewards, "goal": goal, "recent": recent}


def purchase_dict(r) -> dict:
    return {"id": r["id"], "reward_id": r["reward_id"], "name": r["name"], "price": to_points(r["price"]),
            "logged_at": r["logged_at"], "refunded_at": r["refunded_at"]}


def _clean(payload, partial=False) -> dict:
    out = {}
    if "name" in payload or not partial:
        name = " ".join(str(payload.get("name") or "").split())
        if not name:
            raise APIError("Give the reward a name")
        if len(name) > 80:
            raise APIError("Name is too long")
        out["name"] = name
    if "price" in payload or not partial:
        price = to_scaled(payload.get("price") or 0)
        if price <= 0:
            raise APIError("Price must be more than zero")
        out["price"] = price
    if "one_time" in payload:
        out["one_time"] = 1 if payload["one_time"] else 0
    if "limit_count" in payload or "limit_period" in payload:
        count = payload.get("limit_count")
        period = payload.get("limit_period")
        if count in (None, "", 0, "0"):
            out["limit_count"], out["limit_period"] = None, None
        else:
            try:
                count = int(count)
            except (TypeError, ValueError):
                raise APIError("Limit must be a whole number")
            if count < 1 or count > 1000:
                raise APIError("Limit must be between 1 and 1000")
            if period not in PERIODS:
                raise APIError("Choose a limit period")
            out["limit_count"], out["limit_period"] = count, period
    return out


def create_reward(payload):
    data = _clean(payload)
    data.setdefault("one_time", 0)
    data["created_at"] = now_str()
    rid = db.execute(f"INSERT INTO rewards ({', '.join(data)}) VALUES ({', '.join('?' * len(data))})",
                     tuple(data.values()))
    return serialize(get_reward(rid))


def update_reward(reward_id, payload):
    get_reward(reward_id)
    data = _clean(payload, partial=True)
    if data:
        db.execute(f"UPDATE rewards SET {', '.join(f'{k} = ?' for k in data)} WHERE id = ?",
                   (*data.values(), reward_id))
    return serialize(get_reward(reward_id))


def delete_reward(reward_id):
    get_reward(reward_id)
    # Archive rather than delete so purchase history keeps its link.
    db.execute("UPDATE rewards SET archived = 1 WHERE id = ?", (reward_id,))
    if settings.get("goal_reward_id") == reward_id:
        settings.put("goal_reward_id", None)


def set_goal(reward_id):
    if reward_id is not None:
        get_reward(reward_id)
    settings.put("goal_reward_id", reward_id)


def buy(reward_id) -> dict:
    row = get_reward(reward_id)
    info = serialize(row)
    if not info["can_buy"]:
        raise APIError(info["blocked_reason"])
    pid = db.execute("INSERT INTO purchases (reward_id, name, price, logged_at) VALUES (?, ?, ?, ?)",
                     (row["id"], row["name"], row["price"], now_str()))
    return {"purchase_id": pid, "price": to_points(row["price"])}


def buy_custom(payload) -> dict:
    data = _clean({"name": payload.get("name"), "price": payload.get("price")})
    if data["price"] > balance():
        raise APIError("Not enough points")
    pid = db.execute("INSERT INTO purchases (name, price, logged_at) VALUES (?, ?, ?)",
                     (data["name"], data["price"], now_str()))
    return {"purchase_id": pid, "price": to_points(data["price"])}


def get_purchase(pid):
    row = db.query("SELECT * FROM purchases WHERE id = ?", (pid,), one=True)
    if row is None:
        raise APIError("Purchase not found", 404)
    return row


def refund(pid, undo=False):
    row = get_purchase(pid)
    if undo:
        if not row["refunded_at"]:
            raise APIError("Purchase isn't refunded")
        if row["price"] > balance():
            raise APIError("Not enough points to restore this purchase")
        db.execute("UPDATE purchases SET refunded_at = NULL WHERE id = ?", (pid,))
    else:
        if row["refunded_at"]:
            raise APIError("Already refunded")
        db.execute("UPDATE purchases SET refunded_at = ? WHERE id = ?", (now_str(), pid))


def update_purchase(pid, payload):
    row = get_purchase(pid)
    data = {}
    if "name" in payload:
        data["name"] = _clean({"name": payload["name"], "price": 1})["name"]
    if "price" in payload:
        price = to_scaled(payload["price"])
        if price <= 0:
            raise APIError("Price must be more than zero")
        if not row["refunded_at"] and price - row["price"] > balance():
            raise APIError("Not enough points for that price")
        data["price"] = price
    if "logged_at" in payload:
        dt = parse_datetime(payload["logged_at"])
        if dt is None:
            raise APIError("Date is required")
        data["logged_at"] = dt.strftime("%Y-%m-%d %H:%M:%S")
    if data:
        db.execute(f"UPDATE purchases SET {', '.join(f'{k} = ?' for k in data)} WHERE id = ?",
                   (*data.values(), pid))


def delete_purchase(pid):
    get_purchase(pid)
    db.execute("DELETE FROM purchases WHERE id = ?", (pid,))
