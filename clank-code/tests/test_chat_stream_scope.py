def test_agent_error_sse_parser_keeps_typed_recovery_fields():
    from routes.chat_routes import _agent_error_from_sse

    frame = (
        "event: error\n"
        'data: {"code":"MODEL_CAPABILITY_UNKNOWN","error":"Certify tools.",'
        '"status":409,"actions":["certify_or_decline_tools"],'
        '"details":{"endpoint_id":"ep","model_id":"model"}}\n\n'
    )
    assert _agent_error_from_sse(frame) == {
        "code": "MODEL_CAPABILITY_UNKNOWN",
        "error": "Certify tools.",
        "status": 409,
        "actions": ["certify_or_decline_tools"],
        "details": {"endpoint_id": "ep", "model_id": "model"},
    }


async def test_stream_failure_preserves_original_error_even_if_cleanup_fails():
    from routes.chat_routes import _agent_terminal_frames

    error = 'event: error\ndata: {"error":"Selected model is unavailable."}\n\n'

    async def source():
        yield error
        raise ConnectionError("private socket description")

    assert [frame async for frame in _agent_terminal_frames(source())] == [error, "data: [DONE]\n\n"]


async def test_unconfirmed_eof_is_an_error_after_partial_output():
    from routes.chat_routes import _agent_terminal_frames, _agent_error_from_sse

    async def source():
        yield 'data: {"delta":"partial reply"}\n\n'

    frames = [frame async for frame in _agent_terminal_frames(source())]
    assert _agent_error_from_sse(frames[-2])["code"] == "AGENT_STREAM_INTERRUPTED"
    assert frames[-1] == "data: [DONE]\n\n"
