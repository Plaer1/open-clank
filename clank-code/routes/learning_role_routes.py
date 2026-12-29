"""Private role settings. Generic preferences cannot import or overwrite CLI consent."""
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from routes import prefs_routes as store
from src.openclank import learning_roles as roles
from src.openclank.chat_routing import list_chat_routes
from src.openclank.learning_cli import available


def register_learning_role_routes(app):
    @app.api_route("/api/learning/roles", methods=["GET", "PUT", "POST"])
    def learning_roles(request: Request, body: dict | None = None):
        owner, account = store.binder_owner(request)
        manager = request.app.state.auth_manager
        token = request.cookies.get("open_clank_session")

        def check():
            if (not token or manager.get_username_for_token(token) != owner
                    or manager.account_id(owner) != account or manager.is_account_lifecycle_fenced(owner)):
                raise HTTPException(409, "Account changed")

        with store.PREFERENCE_LOCK:
            check()
            prefs = store._load_for_user(owner)
            saved = prefs.get("learning_roles", {})
            if saved.get("account_id") != account:
                saved = {}
            revision = saved.get("revision", 0)
            settings = {k: v for k, v in saved.items() if k not in ("revision", "account_id")}
            if request.method != "GET":
                if (not body or body.get("account_id") != account or type(body.get("revision")) is not int
                        or body["revision"] != revision):
                    raise HTTPException(409, "Settings changed. Reload before editing.")
                try:
                    settings = roles.validate_settings(body.get("settings"))
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from None
                if request.method == "PUT":
                    revision += 1
                    prefs["learning_roles"] = dict(settings, revision=revision, account_id=account)
                    check()
                    store._save_for_user_unlocked(owner, prefs)
        choices = []
        for group in list_chat_routes(owner):
            for route in group:
                if "chat.complete" in route.operations or "vision.describe" in route.operations:
                    choices.append({"model": route.model_route_id, "label": f"{route.connection_label} · {route.display_name}",
                                    "reasoning": route.capabilities.get("reasoning_effort", []),
                                    "family": route.family_id, "lane": route.billing_lane,
                                    "vision": "vision.describe" in route.operations})
        preview = {"learning_roles": settings}
        projections = {}
        for role in roles.ROLES:
            projected = roles.compose_role(role, preview, tools=("search",) if role == "researcher" else ())
            try:
                projected["route"] = roles.effective_route(role, preview)
            except ValueError as exc:
                projected["error"] = str(exc)
            projections[role] = projected
        cli = {key: available(key, account) for key in ("claude", "agy")}
        check()
        return JSONResponse({"account_id": account, "revision": revision, "settings": settings,
                             "roles": projections, "models": choices, "cli": cli,
                             "slots": roles.SLOTS, "defaults": roles.ROLES, "teaching": roles.TEACHING},
                            headers={"Cache-Control": "no-store"})
