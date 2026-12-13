from flask import Blueprint, jsonify

from .. import shop
from . import body, done

bp = Blueprint("shop", __name__, url_prefix="/api")


@bp.get("/rewards")
def listing():
    return jsonify(shop.listing())


@bp.post("/rewards")
def create():
    return done({"reward": shop.create_reward(body())}, 201)


@bp.patch("/rewards/<int:reward_id>")
def update(reward_id):
    return done({"reward": shop.update_reward(reward_id, body())})


@bp.delete("/rewards/<int:reward_id>")
def delete(reward_id):
    shop.delete_reward(reward_id)
    return done()


@bp.post("/rewards/<int:reward_id>/buy")
def buy(reward_id):
    return done(shop.buy(reward_id), 201)


@bp.post("/purchases")
def buy_custom():
    return done(shop.buy_custom(body()), 201)


@bp.put("/goal")
def set_goal():
    rid = body().get("reward_id")
    shop.set_goal(int(rid) if rid is not None else None)
    return done()
