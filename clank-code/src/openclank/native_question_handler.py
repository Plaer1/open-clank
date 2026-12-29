"""Owner-bound blocking questions for admitted experimental native turns."""

from __future__ import annotations

from typing import Any


class NativeQuestionHandler:
    def __init__(self, runtime: Any) -> None:
        self.runtime = runtime
        self.pending_requests: dict[str, tuple[Any, Any, Any, dict]] = {}
        self._submitting: set[str] = set()

    def present(self, turn: Any, event: dict[str, Any], *, authority=None) -> tuple[str, dict]:
        from src.openclank.acp_bridge import PendingQuestion, QuestionHandler

        from src.openclank.native_tool_presentation import question_fields
        questions = QuestionHandler._questions(question_fields(event["questions"]))
        question = PendingQuestion(
            mimo_request_id=event["question_id"],
            mimo_session_id=turn.session.session_id,
            odysseus_session_id=turn.session.session_id,
            owner=self.runtime.owner,
            turn_id=turn.turn_id,
            revision=0,
            plan_revision=0,
            questions=questions,
        )
        if authority is not None:
            question.request_id = "native_o08_question_" + question.request_id
        previous = self.pending_requests.get(question.request_id)
        if previous:
            if previous[0] != turn or previous[1].questions != questions:
                raise ValueError("Question identity changed")
            return question.request_id, previous[1].payload()
        self.pending_requests[question.request_id] = (turn, question, authority, event)
        return question.request_id, question.payload()

    async def resolve_result(
        self, request_id: str, *, owner: str, session_id: str,
        answers: list[list[str]] | None, rejected: bool, current=None,
    ) -> str:
        pending = self.pending_requests.get(request_id)
        if not pending or request_id in self._submitting or owner != self.runtime.owner or not self.runtime.is_alive(owner):
            return "stale"
        turn, question, authority, event = pending
        if turn.session.session_id != session_id:
            return "stale"
        if rejected:
            answers = None
        else:
            if not isinstance(answers, list) or len(answers) != len(question.questions):
                return "invalid_answer"
            from src.openclank.acp_bridge import QuestionHandler
            cleaned = []
            for answer, prompt in zip(answers, question.questions, strict=True):
                if not isinstance(answer, list) or not 1 <= len(answer) <= 9:
                    return "invalid_answer"
                try:
                    if any(not isinstance(value, str) or not value.strip() or len(value.encode("utf-16-le")) > 2048 for value in answer):
                        return "invalid_answer"
                except UnicodeEncodeError:
                    return "invalid_answer"
                choices = [value.strip() for value in answer]
                if not QuestionHandler.valid_choices(prompt, choices):
                    return "invalid_answer"
                cleaned.append(choices)
            answers = cleaned
        approved = None
        self._submitting.add(request_id)
        try:
            if authority is not None and (not callable(current) or not current()
                    or not await authority.question_current(event, answered=not rejected, current=current)
                    or self.pending_requests.get(request_id) is not pending):
                return "stale"
            if answers is not None and self.runtime.managed is not None and authority is None:
                approved = self.runtime.managed.approve_question(session_id, turn.turn_id, question.mimo_request_id)
                if approved is None:
                    return "stale"
            response = await self.runtime.supervisor.client.resolve_native_question(
                **self.runtime.identity, turn=turn, question_id=question.mimo_request_id, answers=answers,
            )
        except BaseException:
            if approved is not None and approved.question_id == question.mimo_request_id and not approved.continuation_started:
                approved.question_approved = False
            raise
        finally:
            self._submitting.discard(request_id)
        if response["accepted"]:
            self.pending_requests.pop(request_id, None)
            return "accepted"
        if approved is not None and approved.question_id == question.mimo_request_id and not approved.continuation_started:
            approved.question_approved = False
        if (response.get("error") or {}).get("code") == "question_invalid_answer":
            # The driver reopened the request. A timeout or stale response
            # gives no such guarantee, so never release the receipt for those.
            if authority is not None and self.pending_requests.get(request_id) is pending:
                authority.release_invalid_answer(event)
            return "invalid_answer"
        return "stale"

    def forget_turn(self, turn: Any) -> bool:
        keys = [request_id for request_id, (bound, *_) in self.pending_requests.items() if bound == turn]
        for request_id in keys:
            self.pending_requests.pop(request_id, None)
        return bool(keys)
