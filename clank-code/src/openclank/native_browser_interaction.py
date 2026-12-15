"""Bind interactive native controls to the current named browser account."""

def browser_native_interaction(request, owner):
    from src.openclank.account_request_barrier import _current_admission
    from src.openclank.foreground_admission import assert_foreground_credential, native_foreground_supervisor

    state = request.app.state
    supervisor = native_foreground_supervisor(state)
    auth = getattr(state, "auth_manager", None)
    barrier = getattr(state, "account_request_barrier", None)
    capture = getattr(state, "capture_original_credential", None)
    admission = _current_admission.get()
    if (getattr(supervisor, "backend_name", None) != "rust" or auth is None or barrier is None
            or not callable(capture) or getattr(request.state, "api_token", False)
            or getattr(request.state, "internal_tool_authenticated", False)):
        return None, lambda: False
    try:
        account = auth.account_id(owner)
        credential = capture(request, owner, account) if account else None
    except (ValueError, RuntimeError):
        credential = None

    def current():
        if (not callable(credential) or state.auth_manager is not auth
                or native_foreground_supervisor(state) is not supervisor
                or getattr(state, "capture_original_credential", None) is not capture):
            return False
        try:
            assert_foreground_credential(
                owner=owner, account=account, auth=auth, barrier=barrier, admission=admission,
                credential_current=credential,
            )
            return True
        except (ValueError, RuntimeError):
            return False

    return supervisor, current
