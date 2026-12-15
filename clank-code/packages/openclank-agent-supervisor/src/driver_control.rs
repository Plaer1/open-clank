use crate::driver_session::DriverSession;
use crate::driver_wire::{decode, encode_response, DriverWireError, MAX_DRIVER_ENVELOPE_BYTES};
#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
use crate::driver_wire::{decode_response, encode, DriverCommand, DriverEnvelope, DriverResponse};
use std::io::{self, Read, Write};
#[cfg(unix)]
pub(crate) type DriverPipe = UnixStream;
#[cfg(all(windows, feature = "tonic-transport"))]
pub(crate) type DriverPipe = crate::windows_child_pipe::WindowsDriverPipe;
#[cfg(all(windows, feature = "tonic-transport"))]
pub(crate) use crate::windows_child_pipe::WindowsControlProcess;
use thiserror::Error;

#[cfg(unix)]
use std::os::unix::io::AsRawFd;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[cfg(unix)]
use nix::sys::signal::{killpg, Signal};
#[cfg(unix)]
use nix::unistd::Pid;
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
use std::sync::{Arc, Mutex};
#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
use std::time::Duration;
#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
use {
    sha2::{Digest, Sha256},
    std::collections::BTreeMap,
    std::sync::mpsc::{self, SyncSender},
};

#[derive(Debug, Error)]
pub enum DriverControlError {
    #[error("driver control I/O failed: {0}")]
    Io(#[from] io::Error),
    #[error("driver control frame rejected: {0}")]
    Wire(#[from] DriverWireError),
    #[error("driver control frame is truncated")]
    Truncated,
    #[error("driver control process is unsupported on this platform")]
    UnsupportedPlatform,
    #[error("driver control process spawn failed: {0}")]
    Spawn(String),
    #[error("driver turn stream was cancelled by its consumer")]
    StreamCancelled,
    #[error("matching driver turn is not active")]
    NoActiveTurn,
    #[error("matching driver question is not pending")]
    NoPendingQuestion,
    #[error("driver did not accept the question response")]
    QuestionRejected,
}

#[derive(Clone, Default)]
pub struct DriverTurnControls {
    #[cfg(any(unix, all(windows, feature = "tonic-transport")))]
    active: Arc<Mutex<Option<ActiveTurn>>>,
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
struct ActiveTurn {
    writer: DriverPipe,
    cancel: DriverEnvelope,
    cancel_sent: bool,
    cancel_acknowledged: bool,
    replies: BTreeMap<(DriverCommand, String), ReplyState>,
    session_replies: BTreeMap<String, SyncSender<DriverResponse>>,
    session_sequence: u64,
    answer_sequence: u64,
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
enum ReplyState {
    Open,
    Awaiting {
        request_id: String,
        field: &'static str,
        reply: SyncSender<bool>,
    },
    Resolved,
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
impl ActiveTurn {
    fn matches(&self, session_id: &str, run_id: &str, turn_id: &str) -> bool {
        self.cancel.session_id == session_id
            && self.cancel.run_id.as_deref() == Some(run_id)
            && self.cancel.turn_id.as_deref() == Some(turn_id)
    }

    fn write(&mut self, request: &DriverEnvelope) -> Result<(), DriverControlError> {
        let frame = encode(request)?;
        if let Err(error) = write_frame(&mut self.writer, &frame) {
            // A partial frame cannot be retried on this connection.
            #[cfg(unix)]
            let _ = self.writer.shutdown(std::net::Shutdown::Both);
            #[cfg(windows)]
            let _ = self.writer.disconnect();
            return Err(error);
        }
        Ok(())
    }

    fn awaiting_replies(&self) -> bool {
        !self.session_replies.is_empty() || (self.cancel_sent && !self.cancel_acknowledged)
            || self
                .replies
                .values()
                .any(|question| matches!(question, ReplyState::Awaiting { .. }))
    }

    fn consume_reply(&mut self, response: DriverResponse) -> Result<(), DriverControlError> {
        if let Some(sender) = self.session_replies.remove(&response.request_id) {
            let _ = sender.send(response);
            return Ok(());
        }
        if response.request_id == self.cancel.request_id {
            if !self.cancel_sent || self.cancel_acknowledged {
                return Err(DriverWireError::ResponseField("request_id").into());
            }
            validate_reply(&response, "cancellation_requested")?;
            self.cancel_acknowledged = true;
            return Ok(());
        }
        let question = self.replies.values_mut().find(|state| {
            matches!(state, ReplyState::Awaiting { request_id, .. } if response.request_id == *request_id)
        }).ok_or(DriverWireError::ResponseField("request_id"))?;
        let ReplyState::Awaiting { field, .. } = question else { unreachable!() };
        validate_reply(&response, field)?;
        let updated = if response.ok {
            ReplyState::Resolved
        } else {
            ReplyState::Open
        };
        if let ReplyState::Awaiting { reply, .. } = std::mem::replace(question, updated) {
            let _ = reply.send(response.ok);
        }
        Ok(())
    }
}

impl DriverTurnControls {
    /// Multiplex session input on the existing reader while the actor is busy.
    pub(crate) fn actor_input(&self, session_id: &str, payload: &serde_json::Value)
        -> Result<Option<DriverResponse>, DriverControlError> {
        #[cfg(any(unix, all(windows, feature = "tonic-transport")))]
        {
            let receiver = {
                let mut lock = self.active.lock().map_err(|_| DriverControlError::NoActiveTurn)?;
                let Some(active) = lock.as_mut().filter(|a| a.cancel.session_id == session_id) else { return Ok(None) };
                if active.cancel_sent || active.session_replies.len() >= 8 { return Err(DriverControlError::NoActiveTurn); }
                active.session_sequence = active.session_sequence.checked_add(1).ok_or(DriverControlError::NoActiveTurn)?;
                let mut hash = Sha256::new();
                hash.update(b"openclank-session-input-v1");
                hash.update(active.cancel.request_id.as_bytes());
                hash.update(active.session_sequence.to_be_bytes());
                let id = hex::encode(&hash.finalize()[..16]);
                let request = DriverEnvelope { command: DriverCommand::ActorInput, request_id: id.clone(),
                    run_id: None, turn_id: None, idempotency_key: Some(id.clone()), payload: payload.clone(),
                    ..active.cancel.clone() };
                active.write(&request)?;
                let (sender, receiver) = mpsc::sync_channel(1);
                active.session_replies.insert(id, sender);
                receiver
            };
            receiver.recv_timeout(Duration::from_secs(5)).map(Some).map_err(|e| io::Error::other(e).into())
        }
        #[cfg(not(any(unix, all(windows, feature = "tonic-transport"))))]
        { let _ = (session_id, payload); Ok(None) }
    }

    pub fn cancel(
        &self,
        session_id: &str,
        run_id: &str,
        turn_id: &str,
    ) -> Result<(), DriverControlError> {
        #[cfg(any(unix, all(windows, feature = "tonic-transport")))]
        {
            let mut lock = self
                .active
                .lock()
                .map_err(|_| DriverControlError::NoActiveTurn)?;
            let active = lock
                .as_mut()
                .filter(|turn| turn.matches(session_id, run_id, turn_id))
                .ok_or(DriverControlError::NoActiveTurn)?;
            if !active.cancel_sent {
                active.write(&active.cancel.clone())?;
                active.cancel_sent = true;
            }
            Ok(())
        }
        #[cfg(not(any(unix, all(windows, feature = "tonic-transport"))))]
        {
            let _ = (session_id, run_id, turn_id);
            Err(DriverControlError::UnsupportedPlatform)
        }
    }

    pub fn resolve_question(
        &self,
        session_id: &str,
        run_id: &str,
        turn_id: &str,
        question_id: &str,
        answers: Option<Vec<Vec<String>>>,
    ) -> Result<(), DriverControlError> {
        self.resolve_interaction(
            session_id, run_id, turn_id, question_id, DriverCommand::ResolveQuestion, "question_resolved",
            serde_json::json!({"question_id": question_id, "answers": answers}),
        )
    }

    pub fn resolve_file_read(
        &self,
        session_id: &str,
        run_id: &str,
        turn_id: &str,
        file_request_id: &str,
        text: Option<String>,
        truncated: bool,
    ) -> Result<(), DriverControlError> {
        let payload = match text {
            Some(text) => serde_json::json!({"file_request_id": file_request_id, "text": text, "truncated": truncated}),
            None => serde_json::json!({"file_request_id": file_request_id, "text": null, "error": "unavailable"}),
        };
        self.resolve_interaction(
            session_id, run_id, turn_id, file_request_id, DriverCommand::ResolveFileRead, "file_read_resolved", payload,
        )
    }

    pub fn resolve_permission(
        &self, session_id: &str, run_id: &str, turn_id: &str, permission_id: &str, receipt_id: &str, allow: bool,
    ) -> Result<(), DriverControlError> {
        self.resolve_interaction(
            session_id, run_id, turn_id, &format!("{permission_id}:{receipt_id}"), DriverCommand::ResolvePermission, "permission_resolved",
            serde_json::json!({"permission_id": permission_id, "receipt_id": receipt_id, "allow": allow}),
        )
    }

    fn resolve_interaction(
        &self,
        session_id: &str,
        run_id: &str,
        turn_id: &str,
        interaction_id: &str,
        command: DriverCommand,
        field: &'static str,
        payload: serde_json::Value,
    ) -> Result<(), DriverControlError> {
        #[cfg(any(unix, all(windows, feature = "tonic-transport")))]
        {
            let receiver = {
                let mut lock = self
                    .active
                    .lock()
                    .map_err(|_| DriverControlError::NoActiveTurn)?;
                let active = lock
                    .as_mut()
                    .filter(|turn| turn.matches(session_id, run_id, turn_id))
                    .ok_or(DriverControlError::NoActiveTurn)?;
                if !matches!(active.replies.get(&(command, interaction_id.to_owned())), Some(ReplyState::Open))
                    || active.answer_sequence >= 128
                {
                    return Err(DriverControlError::NoPendingQuestion);
                }
                active.answer_sequence += 1;
                let mut hash = Sha256::new();
                hash.update(b"openclank-driver-interaction-v1");
                hash.update(active.cancel.request_id.as_bytes());
                hash.update(active.answer_sequence.to_be_bytes());
                let request_id = hex::encode(&hash.finalize()[..16]);
                let request = DriverEnvelope {
                    request_id: request_id.clone(),
                    command,
                    payload,
                    idempotency_key: Some(request_id.clone()),
                    ..active.cancel.clone()
                };
                active.write(&request)?;
                let (reply, receiver) = mpsc::sync_channel(1);
                active.replies.insert(
                    (command, interaction_id.to_owned()),
                    ReplyState::Awaiting { request_id, field, reply },
                );
                receiver
            };
            match receiver.recv_timeout(Duration::from_secs(5)) {
                Ok(true) => Ok(()),
                Ok(false) => Err(DriverControlError::QuestionRejected),
                Err(error) => Err(io::Error::other(error).into()),
            }
        }
        #[cfg(not(any(unix, all(windows, feature = "tonic-transport"))))]
        {
            let _ = (session_id, run_id, turn_id, interaction_id, command, field, payload);
            Err(DriverControlError::UnsupportedPlatform)
        }
    }
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
struct ActiveTurnGuard<'a>(Option<&'a DriverTurnControls>);

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
impl ActiveTurnGuard<'_> {
    fn with_active<T>(
        &self,
        work: impl FnOnce(&mut ActiveTurn) -> Result<T, DriverControlError>,
    ) -> Result<T, DriverControlError> {
        let controls = self.0.ok_or(DriverControlError::NoActiveTurn)?;
        let mut lock = controls
            .active
            .lock()
            .map_err(|_| DriverControlError::NoActiveTurn)?;
        work(lock.as_mut().ok_or(DriverControlError::NoActiveTurn)?)
    }

    fn finish(&mut self) -> Result<ActiveTurn, DriverControlError> {
        let controls = self.0.take().ok_or(DriverControlError::NoActiveTurn)?;
        controls
            .active
            .lock()
            .map_err(|_| DriverControlError::NoActiveTurn)?
            .take()
            .ok_or(DriverControlError::NoActiveTurn)
    }
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
impl Drop for ActiveTurnGuard<'_> {
    fn drop(&mut self) {
        let _ = self.finish();
    }
}

#[cfg(unix)]
pub struct DriverControlProcess {
    child: Child,
    control: UnixStream,
}

#[cfg(unix)]
impl DriverControlProcess {
    /// Spawn a control-only driver with fd 3 bound to one private socket end.
    /// PTY attachment and descendant containment are deliberately separate
    /// admission work; this helper proves only the inherited control seam.
    pub fn spawn(
        spec: &crate::process::SpawnSpec,
        allowed_environment: &[&str],
    ) -> Result<Self, DriverControlError> {
        spec.validate(allowed_environment)
            .map_err(|error| DriverControlError::Spawn(error.to_string()))?;
        let (parent, child_end) = UnixStream::pair()?;
        let child_fd = child_end.as_raw_fd();
        let mut command = Command::new(&spec.program);
        command.args(&spec.args);
        command.current_dir(&spec.cwd);
        command.env_clear();
        for (key, value) in &spec.environment {
            command.env(key, value);
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        unsafe {
            command.pre_exec(move || {
                if nix::libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                if nix::libc::dup2(child_fd, 3) == -1 {
                    return Err(io::Error::last_os_error());
                }
                if nix::libc::fcntl(3, nix::libc::F_SETFD, 0) == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let child = command
            .spawn()
            .map_err(|error| DriverControlError::Spawn(error.to_string()))?;
        drop(child_end);
        Ok(Self {
            child,
            control: parent,
        })
    }

    pub fn control(&mut self) -> &mut UnixStream {
        &mut self.control
    }

    /// Send exactly one validated request and read exactly one response on the
    /// private inherited descriptor. This is intentionally synchronous: the
    /// runtime actor owns one control stream, so concurrent callers must be
    /// serialized by that actor rather than racing frames on the wire.
    pub fn exchange(
        &mut self,
        envelope: &DriverEnvelope,
    ) -> Result<DriverResponse, DriverControlError> {
        write_frame(&mut self.control, &encode(envelope)?)?;
        read_response(&mut self.control, &envelope.request_id)
    }

    pub fn wait(&mut self) -> Result<std::process::ExitStatus, DriverControlError> {
        self.child
            .wait()
            .map_err(|error| DriverControlError::Spawn(error.to_string()))
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    #[cfg(feature = "tonic-transport")]
    pub(crate) fn is_running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub fn start_token(&self) -> Result<String, DriverControlError> {
        crate::process::process_start_token(self.pid())
            .map_err(|error| DriverControlError::Spawn(error.to_string()))
    }

    pub fn kill(&mut self) -> Result<(), DriverControlError> {
        self.child
            .kill()
            .map_err(|error| DriverControlError::Spawn(error.to_string()))
    }

    pub fn kill_group(&mut self) -> Result<(), DriverControlError> {
        if self
            .child
            .try_wait()
            .map_err(|error| DriverControlError::Spawn(error.to_string()))?
            .is_some()
        {
            return Ok(());
        }
        killpg(Pid::from_raw(self.child.id() as i32), Signal::SIGKILL)
            .map_err(|error| DriverControlError::Spawn(error.to_string()))
    }
}

#[cfg(not(any(unix, all(windows, feature = "tonic-transport"))))]
pub struct DriverControlProcess;

#[cfg(not(any(unix, all(windows, feature = "tonic-transport"))))]
impl DriverControlProcess {
    pub fn spawn(
        _spec: &crate::process::SpawnSpec,
        _allowed_environment: &[&str],
    ) -> Result<Self, DriverControlError> {
        Err(DriverControlError::UnsupportedPlatform)
    }
}

/// Run one bounded length-delimited control stream until EOF or shutdown.
///
/// The caller owns the full-duplex descriptor and process identity. This
/// helper only frames/validates messages and delegates lifecycle authority to
/// `DriverSession`; it never reads PTY bytes or provider credentials.
pub fn run<R: Read, W: Write>(reader: &mut R, writer: &mut W) -> Result<(), DriverControlError> {
    let mut session = DriverSession::default();
    loop {
        let Some(frame) = read_frame(reader)? else {
            return Ok(());
        };
        let envelope = decode(&frame)?;
        let shutdown = matches!(
            envelope.command,
            crate::driver_wire::DriverCommand::Shutdown
        );
        let response = session.handle(envelope);
        let encoded = encode_response(&response)?;
        write_frame(writer, &encoded)?;
        if shutdown {
            return Ok(());
        }
    }
}

#[cfg(all(windows, feature = "tonic-transport"))]
pub(crate) fn exchange_unary(
    control: &mut DriverPipe,
    envelope: &DriverEnvelope,
) -> Result<DriverResponse, DriverControlError> {
    write_frame(control, &encode(envelope)?)?;
    read_response(control, &envelope.request_id)
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
fn read_response(
    reader: &mut impl Read,
    request_id: &str,
) -> Result<DriverResponse, DriverControlError> {
    let decoded = read_any_response(reader)?;
    if decoded.request_id != request_id {
        return Err(DriverWireError::ResponseField("request_id").into());
    }
    Ok(decoded)
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
fn read_any_response(reader: &mut impl Read) -> Result<DriverResponse, DriverControlError> {
    let response = read_frame(reader)?.ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "driver exited before responding",
        )
    })?;
    decode_response(&response).map_err(Into::into)
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
pub(crate) fn exchange_stream(
    control: &mut DriverPipe,
    envelope: &DriverEnvelope,
    controls: &DriverTurnControls,
    cancel_id: String,
    emit: &mut dyn FnMut(DriverResponse) -> bool,
) -> Result<DriverResponse, DriverControlError> {
    let mut guard = {
        let mut active = controls
            .active
            .lock()
            .map_err(|_| DriverControlError::NoActiveTurn)?;
        if active.is_some() {
            return Err(DriverWireError::ResponseField("turn_binding").into());
        }
        #[allow(unused_mut)]
        let mut writer = control.try_clone()?;
        writer.set_write_timeout(Some(Duration::from_secs(5)))?;
        write_frame(control, &encode(envelope)?)?;
        *active = Some(ActiveTurn {
            writer,
            cancel: DriverEnvelope {
                request_id: cancel_id.clone(),
                command: DriverCommand::CancelTurn,
                payload: serde_json::json!({}),
                deadline_unix_ms: None,
                idempotency_key: Some(cancel_id.clone()),
                ..envelope.clone()
            },
            cancel_sent: false,
            cancel_acknowledged: false,
            replies: BTreeMap::new(),
            session_replies: BTreeMap::new(),
            session_sequence: 0,
            answer_sequence: 0,
        });
        ActiveTurnGuard(Some(controls))
    };
    let first = read_turn_response(control, envelope, &guard)?;
    if matches!(
        first.event.as_deref(),
        Some(
            "turn_delta" | "turn_completed" | "turn_failed" | "turn_cancelled" | "question_request" | "file_read_request" | "permission_request"
        )
    ) {
        return Err(DriverWireError::ResponseField("event").into());
    }
    if envelope.command != DriverCommand::SubmitTurn
        || first.event.as_deref() != Some("accepted")
        || first
            .payload
            .as_ref()
            .and_then(|payload| payload["stream"].as_bool())
            != Some(true)
    {
        complete_turn(control, &mut guard)?;
        return Ok(first);
    }

    let run_id = envelope
        .run_id
        .as_deref()
        .ok_or(DriverWireError::Field("run_id"))?;
    let turn_id = envelope
        .turn_id
        .as_deref()
        .ok_or(DriverWireError::Field("turn_id"))?;
    for sequence in 1..=65_536 {
        let response = read_turn_response(control, envelope, &guard)?;
        let payload = response
            .payload
            .as_ref()
            .ok_or(DriverWireError::ResponseField("payload"))?;
        if payload["session_id"].as_str() != Some(envelope.session_id.as_str())
            || payload["run_id"].as_str() != Some(run_id)
            || payload["turn_id"].as_str() != Some(turn_id)
            || payload["sequence"].as_u64() != Some(sequence)
        {
            return Err(DriverWireError::ResponseField("turn_binding").into());
        }

        match response.event.as_deref() {
            Some("permission_request") => {
                let id = payload["permission_id"].as_str().ok_or(DriverWireError::ResponseField("permission_id"))?;
                let receipt = payload["receipt_id"].as_str().ok_or(DriverWireError::ResponseField("receipt_id"))?;
                let tool = payload["tool_name"].as_str().ok_or(DriverWireError::ResponseField("tool_name"))?;
                if envelope.payload["managed"]["o08_permissions"] != serde_json::Value::Bool(true)
                    || !envelope.payload["allowed_tools"].as_array().is_some_and(|roster|
                        roster.iter().any(|name| name.as_str() == Some(tool)))
                {
                    return Err(DriverWireError::ResponseField("permission_authority").into());
                }
                guard.with_active(|active| {
                    let key = (DriverCommand::ResolvePermission, format!("{id}:{receipt}"));
                    if active.replies.len() >= 32 || active.replies.keys().any(|(command, key)|
                        *command == DriverCommand::ResolvePermission
                            && key.split_once(':').is_some_and(|(previous_id, _)| previous_id == id))
                    {
                        return Err(DriverWireError::ResponseField("permission_id").into());
                    }
                    active.replies.insert(key, ReplyState::Open);
                    Ok(())
                })?;
                if !emit(response) {
                    return Err(DriverControlError::StreamCancelled);
                }
            }
            Some("question_request" | "file_read_request") => {
                let (command, id_field, intent, tool) = if response.event.as_deref() == Some("question_request") {
                    (DriverCommand::ResolveQuestion, "question_id", "manual_question", "question")
                } else {
                    (DriverCommand::ResolveFileRead, "file_request_id", "native_files_read", "read_file")
                };
                let id = payload[id_field].as_str().ok_or(DriverWireError::ResponseField(id_field))?;
                let o08_registry = envelope.payload["managed"].get("o08_registry_tools");
                let question_authority = if tool == "question" && o08_registry.is_some() {
                    o08_registry.and_then(serde_json::Value::as_array).is_some_and(|tools|
                        tools.iter().any(|name| name.as_str() == Some("question")))
                        && payload["tool_call_id"].as_str().is_some_and(|v| !v.is_empty() && v.len() <= 128)
                        && [("receipt_id", 32), ("arguments_sha256", 64)].iter().all(|(key, len)|
                            payload[*key].as_str().is_some_and(|v| v.len() == *len &&
                                v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))))
                } else {
                    envelope.payload[intent].as_bool() == Some(true)
                        && ["tool_call_id", "receipt_id", "arguments_sha256"].iter().all(|key| payload.get(*key).is_none())
                };
                if !question_authority
                    || (envelope.payload["allowed_tools"] != serde_json::json!([tool])
                        && !(envelope.payload["managed"].is_object()
                            && envelope.payload["allowed_tools"].as_array().is_some_and(|roster|
                                roster.iter().any(|name| name.as_str() == Some(tool)))))
                {
                    return Err(DriverWireError::ResponseField("interaction_authority").into());
                }
                guard.with_active(|active| {
                    let key = (command, id.to_owned());
                    if active.replies.len() >= 32 || active.replies.contains_key(&key) {
                        return Err(DriverWireError::ResponseField(id_field).into());
                    }
                    active.replies.insert(key, ReplyState::Open);
                    Ok(())
                })?;
                if !emit(response) {
                    return Err(DriverControlError::StreamCancelled);
                }
            }
            Some("turn_delta") => {
                if !emit(response) {
                    return Err(DriverControlError::StreamCancelled);
                }
            }
            Some("turn_completed" | "turn_failed" | "turn_cancelled") => {
                complete_turn(control, &mut guard)?;
                return Ok(response);
            }
            _ => return Err(DriverWireError::ResponseField("event").into()),
        }
    }
    Err(DriverWireError::ResponseField("sequence").into())
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
fn read_turn_response(
    control: &mut DriverPipe,
    submit: &DriverEnvelope,
    guard: &ActiveTurnGuard<'_>,
) -> Result<DriverResponse, DriverControlError> {
    loop {
        let response = read_any_response(control)?;
        if response.request_id == submit.request_id {
            return Ok(response);
        }
        guard.with_active(|active| active.consume_reply(response))?;
    }
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
fn complete_turn(
    control: &mut DriverPipe,
    guard: &mut ActiveTurnGuard<'_>,
) -> Result<(), DriverControlError> {
    let mut active = guard.finish()?;
    if active.awaiting_replies() {
        // A turn can finish before its control replies. Drain them before reuse.
        let original_timeout = control.read_timeout()?;
        control.set_read_timeout(Some(Duration::from_secs(5)))?;
        let result = (|| {
            while active.awaiting_replies() {
                active.consume_reply(read_any_response(control)?)?;
            }
            Ok::<(), DriverControlError>(())
        })();
        control.set_read_timeout(original_timeout)?;
        result?;
    }
    Ok(())
}

#[cfg(any(unix, all(windows, feature = "tonic-transport")))]
fn validate_reply(response: &DriverResponse, field: &str) -> Result<(), DriverControlError> {
    if response.ok
        && (response.event.as_deref() != Some("accepted")
            || response
                .payload
                .as_ref()
                .and_then(|payload| payload[field].as_bool())
                != Some(true))
    {
        return Err(DriverWireError::ResponseField("control_reply").into());
    }
    Ok(())
}

fn read_frame<R: Read>(reader: &mut R) -> Result<Option<Vec<u8>>, DriverControlError> {
    let mut header = [0u8; 4];
    match reader.read(&mut header[..1])? {
        0 => return Ok(None),
        1 => {}
        _ => unreachable!(),
    }
    reader.read_exact(&mut header[1..]).map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            DriverControlError::Truncated
        } else {
            DriverControlError::Io(error)
        }
    })?;
    let length = u32::from_be_bytes(header) as usize;
    if length == 0 || length > MAX_DRIVER_ENVELOPE_BYTES {
        return Err(DriverWireError::TooLarge.into());
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            DriverControlError::Truncated
        } else {
            DriverControlError::Io(error)
        }
    })?;
    Ok(Some(body))
}

fn write_frame<W: Write>(writer: &mut W, body: &[u8]) -> Result<(), DriverControlError> {
    let length = u32::try_from(body.len()).map_err(|_| DriverWireError::TooLarge)?;
    writer.write_all(&length.to_be_bytes())?;
    writer.write_all(body)?;
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::driver_wire::decode_response;
    use serde_json::json;

    fn frame(command: &str, payload: serde_json::Value) -> Vec<u8> {
        let body = serde_json::to_vec(&json!({
            "schema_version": 1,
            "request_id": "a".repeat(32),
            "owner_subject_id": "subject-1",
            "session_id": "session-1",
            "runtime_id": "runtime-1",
            "runtime_epoch": "b".repeat(32),
            "runtime_generation": 2,
            "command": command,
            "payload": payload
        }))
        .expect("json");
        let mut output = (body.len() as u32).to_be_bytes().to_vec();
        output.extend(body);
        output
    }

    #[test]
    fn control_loop_round_trips_activation_and_shutdown() {
        let activation = json!({
            "registration_id": "e".repeat(32),
            "callback_endpoint": "/tmp/callback.sock",
            "callback_nonce": "N".repeat(43),
            "callback_binding_sha256": "f".repeat(64)
        });
        let mut input = frame(
            "hello",
            json!({
                "protocol_major": 1,
                "protocol_minor": 0,
                "schema_sha256": "c".repeat(64),
                "binding": "d".repeat(64)
            }),
        );
        input.extend(frame("activate", activation));
        input.extend(frame("shutdown", json!({})));
        let mut output = Vec::new();
        run(&mut input.as_slice(), &mut output).expect("control loop");
        let mut cursor = output.as_slice();
        let mut events = Vec::new();
        while cursor.len() >= 4 {
            let length = u32::from_be_bytes(cursor[..4].try_into().unwrap()) as usize;
            let end = 4 + length;
            events.push(decode_response(&cursor[4..end]).expect("response").event);
            cursor = &cursor[end..];
        }
        assert_eq!(
            events,
            vec![
                Some("hello_ack".into()),
                Some("activated".into()),
                Some("shutdown_ack".into())
            ]
        );
    }

    #[test]
    fn control_loop_rejects_truncated_body_without_partial_response() {
        let input = vec![0, 0, 0, 12, b'{'];
        let mut output = Vec::new();
        assert!(matches!(
            run(&mut input.as_slice(), &mut output),
            Err(DriverControlError::Truncated)
        ));
        assert!(output.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn driver_stream_emits_only_ordered_turn_frames() {
        let request = decode(include_bytes!(
            "../../../contracts/openclank/agent-driver-v1/fixtures/submit-turn.json"
        ))
        .unwrap();
        let delta = decode_response(include_bytes!(
            "../../../contracts/openclank/agent-driver-v1/fixtures/responses/turn-delta.json"
        ))
        .unwrap();

        for terminal_sequence in [2, 3] {
            let (mut host, mut peer) = UnixStream::pair().unwrap();
            let accepted = DriverResponse {
                schema_version: 1,
                request_id: request.request_id.clone(),
                ok: true,
                event: Some("accepted".into()),
                payload: Some(json!({"stream": true})),
                error: None,
            };
            let terminal = DriverResponse {
                event: Some("turn_completed".into()),
                payload: Some(json!({
                    "session_id": request.session_id,
                    "run_id": request.run_id,
                    "turn_id": request.turn_id,
                    "sequence": terminal_sequence,
                })),
                ..accepted.clone()
            };
            for response in [&accepted, &delta, &terminal] {
                write_frame(&mut peer, &encode_response(response).unwrap()).unwrap();
            }
            let mut emitted = Vec::new();
            let result = exchange_stream(
                &mut host,
                &request,
                &DriverTurnControls::default(),
                "c".repeat(32),
                &mut |response| {
                    emitted.push(response);
                    true
                },
            );
            assert_eq!(emitted, [delta.clone()]);
            match terminal_sequence {
                2 => assert_eq!(result.unwrap(), terminal),
                _ => assert!(matches!(
                    result,
                    Err(DriverControlError::Wire(DriverWireError::ResponseField(
                        "turn_binding"
                    )))
                )),
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn driver_stream_controls_reach_peer_while_the_primary_reply_is_blocked() {
        use std::thread;

        let mut request = decode(include_bytes!(
            "../../../contracts/openclank/agent-driver-v1/fixtures/submit-turn.json"
        ))
        .unwrap();
        request.payload = json!({"manual_question": true, "allowed_tools": ["question"]});
        let question = decode_response(include_bytes!(
            "../../../contracts/openclank/agent-driver-v1/fixtures/responses/question-request.json"
        ))
        .unwrap();
        let question_id = question.payload.as_ref().unwrap()["question_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let (mut host, mut peer) = UnixStream::pair().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        host.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let controls = DriverTurnControls::default();
        let (events, received) = mpsc::sync_channel(1);
        let driver_reply = |id: &str, event: &str, payload| DriverResponse {
            schema_version: 1,
            request_id: id.to_owned(),
            ok: true,
            event: Some(event.to_owned()),
            payload: Some(payload),
            error: None,
        };
        let write_reply = |peer: &mut UnixStream, response: DriverResponse| {
            write_frame(peer, &encode_response(&response).unwrap()).unwrap();
        };
        let read_command =
            |peer: &mut UnixStream| decode(&read_frame(peer).unwrap().unwrap()).unwrap();

        thread::scope(|scope| {
            let stream = scope.spawn(|| {
                exchange_stream(
                    &mut host,
                    &request,
                    &controls,
                    "c".repeat(32),
                    &mut |event| events.send(event).is_ok(),
                )
            });
            let submit = read_command(&mut peer);
            assert_eq!(submit.command, DriverCommand::SubmitTurn);
            write_reply(
                &mut peer,
                driver_reply(&request.request_id, "accepted", json!({"stream": true})),
            );
            write_reply(&mut peer, question);
            assert_eq!(
                received
                    .recv_timeout(Duration::from_secs(2))
                    .unwrap()
                    .event
                    .as_deref(),
                Some("question_request")
            );

            let answer = scope.spawn(|| {
                controls.resolve_question(
                    "fixture-session",
                    "fixture-run",
                    "fixture-turn",
                    &question_id,
                    Some(vec![vec!["Yes".into()]]),
                )
            });
            let resolve = read_command(&mut peer);
            assert_eq!(resolve.command, DriverCommand::ResolveQuestion);
            assert_eq!(resolve.payload["answers"], json!([["Yes"]]));
            write_reply(
                &mut peer,
                driver_reply(
                    &resolve.request_id,
                    "accepted",
                    json!({"question_resolved": true}),
                ),
            );
            answer.join().unwrap().unwrap();
            assert!(matches!(
                controls.resolve_question(
                    "fixture-session",
                    "fixture-run",
                    "fixture-turn",
                    &question_id,
                    None
                ),
                Err(DriverControlError::NoPendingQuestion)
            ));

            assert!(matches!(
                controls.cancel("other-session", "fixture-run", "fixture-turn"),
                Err(DriverControlError::NoActiveTurn)
            ));
            controls
                .cancel("fixture-session", "fixture-run", "fixture-turn")
                .unwrap();
            controls
                .cancel("fixture-session", "fixture-run", "fixture-turn")
                .unwrap();
            let cancel = read_command(&mut peer);
            assert_eq!(cancel.command, DriverCommand::CancelTurn);
            assert_eq!(cancel.turn_id, request.turn_id);
            let terminal = json!({
                "session_id": "fixture-session", "run_id": "fixture-run", "turn_id": "fixture-turn", "sequence": 2,
            });
            write_reply(
                &mut peer,
                driver_reply(&request.request_id, "turn_cancelled", terminal),
            );
            write_reply(
                &mut peer,
                driver_reply(
                    &cancel.request_id,
                    "accepted",
                    json!({"cancellation_requested": true}),
                ),
            );
            assert_eq!(
                stream.join().unwrap().unwrap().event.as_deref(),
                Some("turn_cancelled")
            );
            assert!(matches!(
                controls.cancel("fixture-session", "fixture-run", "fixture-turn"),
                Err(DriverControlError::NoActiveTurn)
            ));
        });
    }

    #[cfg(unix)]
    #[test]
    fn unix_driver_process_receives_only_the_explicit_control_descriptor() {
        use std::collections::BTreeMap;
        use std::path::PathBuf;

        let spec = crate::process::SpawnSpec {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "printf ok >&3".into()],
            cwd: PathBuf::from("/tmp"),
            environment: BTreeMap::new(),
        };
        let mut process = DriverControlProcess::spawn(&spec, &[]).expect("spawn");
        let mut output = [0u8; 2];
        process
            .control()
            .read_exact(&mut output)
            .expect("control read");
        assert_eq!(&output, b"ok");
        assert!(process.wait().expect("wait").success());
    }
}
