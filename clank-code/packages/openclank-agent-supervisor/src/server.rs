use crate::driver_wire::DriverResponse;
use crate::runtime_actor::{ActorError, OwnerRuntime, OwnerRuntimeActor, OwnerRuntimeHandle};
use crate::{build_id, schema_sha256, Readiness, PROTOCOL_MAJOR};
use base64::Engine;
use protocol::{
    agent_supervisor_server::AgentSupervisor, AckSemanticRequest, AckSemanticResponse,
    ActivateDriverCallbackRequest, ActivateDriverCallbackResponse, Capability, HealthRequest,
    CloseSessionRequest, CloseSessionResponse, HealthResponse, InteractionMode, NegotiateRequest, NegotiateResponse,
    OpenOwnerRuntimeRequest,
    OpenOwnerRuntimeResponse, OpenSessionRequest, OpenSessionResponse, OwnerRef, ProtocolVersion,
    RequestMeta, RuntimeBinding, SemanticEvent as WireSemanticEvent, SemanticStreamItem,
    SessionBinding, SupervisorError, TerminalDescriptor, TurnRequest, TurnStreamItem,
};
use serde_json::json;
use sha2::{Digest, Sha256};

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use tonic::metadata::MetadataValue;
use tonic::{Request, Response, Status};

use crate::protocol;
use crate::driver_wire::valid_message_id;
use crate::semantic::{SemanticEpoch, SemanticEvent, SemanticJournal};

fn driver_mode(mode: i32) -> Option<&'static str> {
    match InteractionMode::try_from(mode).ok()? {
        InteractionMode::Chat => Some("chat"),
        InteractionMode::Plan => Some("plan"),
        InteractionMode::Agent => Some("agent"),
        InteractionMode::Unspecified => None,
    }
}

#[cfg(unix)]
#[path = "warm_slot.rs"]
mod warm_slot;

struct RuntimeEntry {
    _actor: OwnerRuntimeActor,
    retiring: bool,
    handle: OwnerRuntimeHandle,
    binding: RuntimeBinding,
    driver_pid: u64,
    driver_start_token: String,
    callback_registration_id: String,
}

struct SessionEntry {
    binding: SessionBinding,
    semantic_epoch: Vec<u8>,
    journal: SemanticJournal,
}

#[derive(Debug, Clone)]
pub struct DriverLaunchSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

#[derive(Clone)]
pub struct HealthOnlyService {
    runtimes: Arc<Mutex<BTreeMap<String, RuntimeEntry>>>,
    sessions: Arc<Mutex<BTreeMap<String, SessionEntry>>>,
    driver_launch: Option<Arc<DriverLaunchSpec>>,
    native_profile_root: Option<Arc<PathBuf>>,
    #[cfg(unix)]
    warm_slot: Option<warm_slot::WarmSlot>,
}

impl Default for HealthOnlyService {
    fn default() -> Self {
        Self {
            runtimes: Arc::new(Mutex::new(BTreeMap::new())),
            sessions: Arc::new(Mutex::new(BTreeMap::new())),
            driver_launch: None,
            native_profile_root: None,
            #[cfg(unix)]
            warm_slot: None,
        }
    }
}

impl HealthOnlyService {
    /// Opt-in launch configuration. The RPC never accepts an executable or
    /// shell fragment from its caller; the daemon owner supplies this once at
    /// startup and SpawnSpec still applies the absolute-cwd/minimal-env
    /// boundary.
    pub fn with_driver_launch(spec: DriverLaunchSpec) -> Self {
        Self {
            runtimes: Arc::new(Mutex::new(BTreeMap::new())),
            sessions: Arc::new(Mutex::new(BTreeMap::new())),
            driver_launch: Some(Arc::new(spec)),
            native_profile_root: None,
            #[cfg(unix)]
            warm_slot: None,
        }
    }

    pub fn with_native_profile(mut self, root: PathBuf) -> Self {
        self.native_profile_root = Some(Arc::new(root));
        self
    }

}

#[cfg(unix)]
fn native_driver_environment(
    root: &Path,
    owner: &OwnerRef,
    create_profile: bool,
) -> std::io::Result<BTreeMap<String, String>> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt};

    let private_directory = |path: &Path| -> std::io::Result<()> {
        let metadata = path.symlink_metadata()?;
        if !metadata.is_dir()
            || metadata.uid() != nix::unistd::Uid::current().as_raw()
            || metadata.mode() & 0o777 != 0o700
        {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        Ok(())
    };
    if !root.is_absolute() || root.canonicalize()? != root {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    private_directory(root)?;
    let profile = root.join(hex_bytes(&Sha256::digest(owner.subject_id.as_bytes())));
    if create_profile {
        match std::fs::DirBuilder::new().mode(0o700).create(&profile) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    match private_directory(&profile) {
        Ok(()) => {}
        Err(error) if !create_profile && error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let home = profile.to_str().ok_or(std::io::ErrorKind::InvalidInput)?;
    Ok(native_launch_environment(home))
}

const NATIVE_DRIVER_ENV_KEYS: &[&str] = &[
    "OPENCLANK_NATIVE_DRIVER",
    "OPENCLANK_HOME",
    "OPEN_CLANK_AGENT_NATIVE_MANAGED",
    "OPEN_CLANK_MANAGED",
];

fn native_launch_environment(home: &str) -> BTreeMap<String, String> {
    let managed = std::env::var_os("OPEN_CLANK_AGENT_NATIVE_MANAGED");
    driver_environment_for_mode(home, managed.as_deref())
}

fn driver_environment_for_mode(
    home: &str,
    managed: Option<&std::ffi::OsStr>,
) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::from([
        ("OPENCLANK_NATIVE_DRIVER".into(), "1".into()),
        ("OPENCLANK_HOME".into(), home.into()),
    ]);
    if managed == Some(std::ffi::OsStr::new("1")) {
        environment.insert("OPEN_CLANK_AGENT_NATIVE_MANAGED".into(), "1".into());
        environment.insert("OPEN_CLANK_MANAGED".into(), "1".into());
    }
    environment
}

impl HealthOnlyService {
    #[cfg(windows)]
    fn launch_windows_driver(
        &self,
        spec: &DriverLaunchSpec,
        owner: &OwnerRef,
        binding: &RuntimeBinding,
    ) -> Result<crate::driver_process::DirectDriverProcess, crate::driver_process::DriverProcessError> {
        use crate::driver_control::DriverControlError;
        use crate::driver_process::{DirectDriverProcess, DriverIdentity};
        use crate::process::SpawnSpec;
        use crate::windows_child_pipe::random_binding;
        use crate::windows_host_pipe::protect_profile_directory;

        let root = self.native_profile_root.as_deref().ok_or_else(|| {
            DriverControlError::Spawn("Windows native process requires a private profile".into())
        })?;
        std::fs::create_dir_all(root).map_err(DriverControlError::Io)?;
        protect_profile_directory(root).map_err(DriverControlError::Io)?;
        let owner_key = hex::encode(Sha256::digest(owner.subject_id.as_bytes()));
        let profile = root.join(owner_key);
        match std::fs::create_dir(&profile) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(DriverControlError::Io(error).into()),
        }
        protect_profile_directory(&profile).map_err(DriverControlError::Io)?;
        let home = profile.to_str().ok_or_else(|| {
            DriverControlError::Spawn("Windows native profile path is not Unicode".into())
        })?;
        let environment = native_launch_environment(home);
        std::thread::scope(|scope| scope.spawn(|| {
            DirectDriverProcess::spawn(
                &SpawnSpec {
                    program: spec.program.clone(), args: spec.args.clone(),
                    cwd: spec.cwd.clone(), environment,
                },
                NATIVE_DRIVER_ENV_KEYS,
                DriverIdentity {
                    owner_subject_id: owner.subject_id.clone(),
                    session_id: "owner-runtime".into(),
                    runtime_id: binding.runtime_id.clone(),
                    runtime_epoch: hex_bytes(&binding.epoch),
                    runtime_generation: binding.generation,
                },
                schema_sha256(),
                random_binding().map_err(DriverControlError::Io)?,
            )
        }).join()).map_err(|_| DriverControlError::Spawn("Windows driver launch thread failed".into()))?
    }

    fn current_session_handle(
        &self,
        owner: &OwnerRef,
        session: &SessionBinding,
    ) -> Option<OwnerRuntimeHandle> {
        let runtime = session.runtime.as_ref()?;
        if !owner_binding_matches(runtime.owner.as_ref(), owner) {
            return None;
        }
        let key = format!("{}\u{1f}{}", runtime.runtime_id, session.session_id);
        let bound = self.sessions.lock().ok()?.get(&key)
            .is_some_and(|entry| entry.binding == *session);
        if !bound {
            return None;
        }
        self.runtimes.lock().ok()?.values()
            .find(|entry| entry.binding == *runtime)
            .map(|entry| entry.handle.clone())
    }

    fn authorize_turn_control(
        &self,
        request: Option<&RequestMeta>,
        turn: Option<&protocol::TurnBinding>,
    ) -> Result<(String, OwnerRuntimeHandle), SupervisorError> {
        let (owner, request_id) = request_meta(request)?;
        let stale = || safe_error(&request_id, "stale_turn", "turn is not current", "authority", false);
        let turn = turn.ok_or_else(&stale)?;
        let session = turn.session.as_ref().ok_or_else(&stale)?;
        if turn.run_id.is_empty() || turn.run_id.len() > 128
            || turn.turn_id.is_empty() || turn.turn_id.len() > 128
        {
            return Err(stale());
        }
        let handle = self.current_session_handle(owner, session).ok_or_else(&stale)?;
        Ok((request_id, handle))
    }

    pub(crate) async fn read_tool_roster(
        &self,
        request: Request<protocol::ReadToolRosterRequest>,
    ) -> Result<Response<protocol::ReadToolRosterResponse>, Status> {
        let request = request.into_inner();
        let response = async {
            let (owner, request_id) = request_meta(request.meta.as_ref())?;
            let unavailable = || safe_error(
                &request_id, "tool_roster_unavailable", "tool roster is unavailable", "authority", true,
            );
            let binding = request.runtime.as_ref().ok_or_else(&unavailable)?;
            let runtime_handle = || {
                if !owner_binding_matches(binding.owner.as_ref(), owner) {
                    return None;
                }
                self.runtimes.lock().ok()?.values()
                    .find(|entry| entry.binding == *binding)
                    .map(|entry| entry.handle.clone())
            };
            let handle = runtime_handle().ok_or_else(&unavailable)?;
            if !std::path::Path::new(&request.workspace_directory).is_absolute()
                || request.workspace_directory.len() > 4096 || request.workspace_directory.contains('\0')
                || request.model.len() > 256 || request.model.split_once('/').is_none_or(|(provider, model)|
                    provider.is_empty() || model.is_empty() || request.model.chars().any(char::is_control))
                || request.policy_json.len() > 24 * 1024
            {
                return Err(unavailable());
            }
            let policy: BTreeMap<String, bool> = serde_json::from_slice(&request.policy_json).map_err(|_| unavailable())?;
            if policy.len() > 256 || policy.keys().any(|name| !roster_name(name)) {
                return Err(unavailable());
            }
            let mode = if request.mode == InteractionMode::Unspecified as i32 {
                "chat"
            } else {
                driver_mode(request.mode).ok_or_else(&unavailable)?
            };
            let mut payload = json!({
                "workspace_directory": request.workspace_directory, "model": request.model,
                "policy": policy, "mode": mode,
            });
            if !request.engine_session_id.is_empty() {
                if !request.engine_session_id.strip_prefix("ses_").is_some_and(|id|
                    id.len() == 26 && id.bytes().all(|byte| byte.is_ascii_alphanumeric()))
                {
                    return Err(unavailable());
                }
                payload["engine_session_id"] = json!(request.engine_session_id);
            }
            let response = tokio::task::spawn_blocking(move || handle.read_tool_roster(payload))
                .await.map_err(|_| unavailable())?.map_err(|_| safe_error(
                    &request_id, "tool_roster_transport_unavailable",
                    "tool roster transport is unavailable", "driver", true,
                ))?;
            if runtime_handle().is_none() {
                return Err(unavailable());
            }
            if !response.ok {
                let code = match response.error.as_ref().map(|error| error.code.as_str()) {
                    Some("session_invalid") => "tool_roster_session_invalid",
                    Some("driver_operation_failed") => "tool_roster_driver_failed",
                    Some("tool_roster_unavailable") => "tool_roster_unavailable",
                    _ => "tool_roster_driver_rejected",
                };
                return Err(safe_error(&request_id, code,
                    "engine declined tool roster inspection", "driver", false));
            }
            project_tool_roster(response).ok_or_else(|| safe_error(
                &request_id, "tool_roster_invalid", "engine returned an invalid tool roster", "driver", false,
            ))
        }.await;
        Ok(Response::new(response.unwrap_or_else(|error| protocol::ReadToolRosterResponse {
            error: Some(error), ..Default::default()
        })))
    }

    pub(crate) async fn actor_input(
        &self, request: Request<protocol::ActorInputRequest>,
    ) -> Result<Response<protocol::ActorInputResponse>, Status> {
        use protocol::actor_input_request::Action;
        let request = request.into_inner();
        let response = async {
            let (owner, id) = request_meta(request.meta.as_ref())?;
            let stale = || safe_error(&id, "stale_session", "Session is no longer current", "authority", false);
            let invalid = || safe_error(&id, "actor_input_invalid", "Invalid actor input request", "session", false);
            let session = request.session.as_ref().ok_or_else(stale)?;
            let handle = self.current_session_handle(owner, session).ok_or_else(stale)?;
            let action = match Action::try_from(request.action) {
                Ok(Action::ListQuestions) => "list_questions",
                Ok(Action::ListReceipts) => "list_receipts",
                Ok(Action::Admit) => "admit",
                Ok(Action::Cancel) => "cancel",
                Ok(Action::Resume) => "resume",
                Ok(Action::CancelExecution) => "cancel_execution",
                Ok(Action::ListWorkers) => "list_workers",
                Ok(Action::InspectWorker) => "inspect_worker",
                Ok(Action::SteerWorker) => "steer_worker",
                Ok(Action::CompactContext) => "compact_context",
                _ => return Err(invalid()),
            };
            if request.actor_id.is_empty() || request.actor_id.len() > 200 || request.arguments_json.len() > 65536 {
                return Err(invalid());
            }
            let args: serde_json::Map<String, serde_json::Value> =
                serde_json::from_slice(&request.arguments_json).map_err(|_| invalid())?;
            let payload = json!({"action": action, "actorID": request.actor_id, "arguments": args, "binding": {
                "mapRevision": request.map_revision, "mappingRevision": request.mapping_revision,
                "workspaceRevision": request.workspace_revision }});
            let sid = session.session_id.clone();
            let unavailable = || safe_error(&id, "actor_input_unavailable", "Actor input is unavailable", "session", true);
            let reply = tokio::task::spawn_blocking(move || handle.actor_input(sid, payload))
                .await.map_err(|_| unavailable())?.map_err(|_| unavailable())?;
            if self.current_session_handle(owner, session).is_none() { return Err(stale()); }
            if !reply.ok { return Err(safe_error(&id, "actor_input_conflict", "Actor input or its binding changed", "session", false)); }
            let result = reply.payload.as_ref().and_then(|v| v.get("result")).ok_or_else(unavailable)?;
            let data = serde_json::to_vec(result).map_err(|_| unavailable())?;
            if data.len() > 196608 { return Err(unavailable()); }
            Ok(protocol::ActorInputResponse { result_json: data, error: None })
        }.await;
        Ok(Response::new(response.unwrap_or_else(|error| protocol::ActorInputResponse {
            error: Some(error), ..Default::default()
        })))
    }

    pub(crate) async fn read_session_messages(
        &self,
        request: Request<protocol::ReadSessionMessagesRequest>,
    ) -> Result<Response<protocol::ReadSessionMessagesResponse>, Status> {
        let request = request.into_inner();
        let response = async {
            let (owner, request_id) = request_meta(request.meta.as_ref())?;
            let stale = || safe_error(
                &request_id, "stale_session", "session is not current", "authority", false,
            );
            let session = request.session.as_ref().ok_or_else(&stale)?;
            let handle = self.current_session_handle(owner, session).ok_or_else(&stale)?;
            if !(1..=50).contains(&request.limit)
                || (!request.before.is_empty() && !valid_message_id(&request.before))
            {
                return Err(safe_error(
                    request_id, "message_page_invalid", "message page input is invalid", "session", false,
                ));
            }
            let mut payload = json!({"limit": request.limit});
            if !request.before.is_empty() {
                payload["before"] = json!(request.before);
            }
            let session_id = session.session_id.clone();
            let unavailable = || safe_error(
                &request_id, "message_page_unavailable", "session messages are unavailable", "session", true,
            );
            let response = tokio::task::spawn_blocking(move || handle.read_session_messages(session_id, payload))
                .await.map_err(|_| unavailable())?.map_err(|_| unavailable())?;
            if self.current_session_handle(owner, session).is_none() {
                return Err(stale());
            }
            if response.error.as_ref().is_some_and(|error| error.code == "message_cursor_invalid") {
                return Err(safe_error(
                    request_id, "message_cursor_invalid", "message cursor is unavailable for this session", "session", false,
                ));
            }
            project_message_page(response, request.limit as usize).ok_or_else(unavailable)
        }.await;
        Ok(Response::new(response.unwrap_or_else(|error| protocol::ReadSessionMessagesResponse {
            error: Some(error),
            ..Default::default()
        })))
    }

    pub(crate) async fn cancel_turn(
        &self,
        request: Request<protocol::CancelTurnRequest>,
    ) -> Result<Response<protocol::TurnControlResponse>, Status> {
        let request = request.into_inner();
        let result = match self.authorize_turn_control(request.meta.as_ref(), request.turn.as_ref()) {
            Ok((request_id, handle)) => {
                let turn = request.turn.expect("authorized turn");
                let session = turn.session.expect("authorized session");
                tokio::task::spawn_blocking(move || {
                    handle.turn_controls.cancel(&session.session_id, &turn.run_id, &turn.turn_id)
                        .map_err(|_| safe_error(request_id, "cancel_unavailable", "active turn could not be cancelled", "turn", false))
                }).await.map_err(|_| Status::internal("cancel task unavailable"))?
            }
            Err(error) => Err(error),
        };
        Ok(Response::new(turn_control_response(result)))
    }

    pub(crate) async fn retire_owner_runtime(
        &self,
        request: Request<protocol::RetireOwnerRuntimeRequest>,
    ) -> Result<Response<protocol::TurnControlResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(bound) => bound,
            Err(error) => return Ok(Response::new(turn_control_response(Err(error)))),
        };
        let stale = || {
            safe_error(
                &request_id,
                "stale_generation",
                "owner runtime binding is not current",
                "authority",
                false,
            )
        };
        let Some(runtime) = request
            .runtime
            .filter(|runtime| owner_binding_matches(runtime.owner.as_ref(), owner))
        else {
            return Ok(Response::new(turn_control_response(Err(stale()))));
        };
        let (key, handle) = {
            let mut runtimes = self
                .runtimes
                .lock()
                .map_err(|_| Status::internal("runtime registry unavailable"))?;
            let Some((key, entry)) = runtimes
                .iter_mut()
                .find(|(_, entry)| entry.binding == runtime)
            else {
                return Ok(Response::new(turn_control_response(Err(stale()))));
            };
            entry.retiring = true;
            (key.clone(), entry.handle.clone())
        };

        let runtimes = self.runtimes.clone();
        let sessions = self.sessions.clone();
        let task_request_id = request_id.clone();
        let retire = tokio::task::spawn_blocking(move || {
            handle.retire().map_err(|_| {
                safe_error(
                    &task_request_id,
                    "runtime_retirement_uncertain",
                    "owner runtime retirement could not be confirmed",
                    "runtime_actor",
                    false,
                )
            })?;
            let mut runtimes = runtimes.lock().map_err(|_| {
                safe_error(
                    &task_request_id,
                    "runtime_registry_unavailable",
                    "runtime registry unavailable",
                    "runtime_actor",
                    false,
                )
            })?;
            let mut sessions = sessions.lock().map_err(|_| {
                safe_error(
                    &task_request_id,
                    "session_registry_unavailable",
                    "session registry unavailable",
                    "runtime_actor",
                    false,
                )
            })?;
            if runtimes
                .get(&key)
                .is_some_and(|entry| entry.binding == runtime)
            {
                sessions.retain(|_, entry| entry.binding.runtime.as_ref() != Some(&runtime));
                runtimes.remove(&key);
            }
            Ok(())
        });
        let result = match tokio::time::timeout(std::time::Duration::from_secs(8), retire).await {
            Ok(Ok(result)) => result,
            _ => Err(safe_error(
                &request_id,
                "runtime_retirement_uncertain",
                "owner runtime retirement could not be confirmed",
                "runtime_actor",
                false,
            )),
        };
        Ok(Response::new(turn_control_response(result)))
    }

    pub(crate) async fn resolve_native_file_read(
        &self,
        request: Request<protocol::ResolveNativeFileReadRequest>,
    ) -> Result<Response<protocol::TurnControlResponse>, Status> {
        let request = request.into_inner();
        let result = match self.authorize_turn_control(request.meta.as_ref(), request.turn.as_ref()) {
            Ok((request_id, handle)) => {
                let turn = request.turn.expect("authorized turn");
                let session = turn.session.expect("authorized session");
                if request.file_request_id.len() != 32
                    || !request.file_request_id.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    || request.text.as_ref().is_some_and(|text| text.len() > 16 * 1024 || text.contains('\0'))
                    || (request.text.is_none() && request.truncated)
                {
                    return Ok(Response::new(turn_control_response(Err(safe_error(
                        request_id, "file_reply_invalid", "file response is malformed", "turn", false,
                    )))));
                }
                tokio::task::spawn_blocking(move || {
                    handle.turn_controls.resolve_file_read(
                        &session.session_id, &turn.run_id, &turn.turn_id, &request.file_request_id,
                        request.text, request.truncated,
                    ).map_err(|_| safe_error(request_id, "file_request_stale",
                        "file request is no longer pending for the turn", "turn", false))
                }).await.map_err(|_| Status::internal("file reply task unavailable"))?
            }
            Err(error) => Err(error),
        };
        Ok(Response::new(turn_control_response(result)))
    }

    pub(crate) async fn resolve_native_permission(
        &self,
        request: Request<protocol::ResolveNativePermissionRequest>,
    ) -> Result<Response<protocol::TurnControlResponse>, Status> {
        let request = request.into_inner();
        let result = match self.authorize_turn_control(request.meta.as_ref(), request.turn.as_ref()) {
            Ok((request_id, handle)) => {
                let turn = request.turn.expect("authorized turn");
                let session = turn.session.expect("authorized session");
                if !crate::driver_wire::valid_permission_id(&request.permission_id)
                    || request.receipt_id.len() != 32 || !request.receipt_id.bytes().all(|byte|
                        byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                {
                    return Ok(Response::new(turn_control_response(Err(safe_error(
                        request_id, "permission_reply_invalid", "permission response is malformed", "turn", false,
                    )))));
                }
                tokio::task::spawn_blocking(move || {
                    handle.turn_controls.resolve_permission(
                        &session.session_id, &turn.run_id, &turn.turn_id, &request.permission_id,
                        &request.receipt_id, request.allow,
                    ).map_err(|_| safe_error(
                        request_id, "permission_request_stale", "permission is no longer pending for the turn", "turn", false,
                    ))
                }).await.map_err(|_| Status::internal("permission reply task unavailable"))?
            }
            Err(error) => Err(error),
        };
        Ok(Response::new(turn_control_response(result)))
    }

    pub(crate) async fn resolve_native_question(
        &self,
        request: Request<protocol::ResolveNativeQuestionRequest>,
    ) -> Result<Response<protocol::TurnControlResponse>, Status> {
        let request = request.into_inner();
        let result = match self.authorize_turn_control(request.meta.as_ref(), request.turn.as_ref()) {
            Ok((request_id, handle)) => {
                let turn = request.turn.expect("authorized turn");
                let session = turn.session.expect("authorized session");
                if request.question_id.is_empty() || request.question_id.len() > 128
                    || (request.rejected && !request.answers.is_empty())
                    || (!request.rejected && (request.answers.is_empty() || request.answers.len() > 16))
                    || request.answers.iter().any(|answer| answer.values.is_empty() || answer.values.len() > 16
                        || answer.values.iter().any(|value| value.is_empty() || value.len() > 8192))
                {
                    return Ok(Response::new(turn_control_response(Err(safe_error(
                        request_id, "question_invalid_answer", "question answers are malformed", "turn", false,
                    )))));
                }
                let answers = (!request.rejected).then(|| request.answers.into_iter().map(|answer| answer.values).collect());
                tokio::task::spawn_blocking(move || {
                    handle.turn_controls.resolve_question(&session.session_id, &turn.run_id, &turn.turn_id,
                        &request.question_id, answers).map_err(|error| {
                        if matches!(error, crate::driver_control::DriverControlError::QuestionRejected) {
                            safe_error(request_id, "question_invalid_answer", "driver rejected the question answers", "turn", false)
                        } else {
                            safe_error(request_id, "question_stale", "question is no longer pending for the turn", "turn", false)
                        }
                    })
                }).await.map_err(|_| Status::internal("question task unavailable"))?
            }
            Err(error) => Err(error),
        };
        Ok(Response::new(turn_control_response(result)))
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DriverMessagePage {
    messages: Vec<DriverTextMessage>,
    next_cursor: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DriverTextMessage {
    id: String,
    role: DriverMessageRole,
    text: Vec<String>,
    created_unix_ms: u64,
    truncated: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum DriverMessageRole {
    User,
    Assistant,
}

fn project_message_page(
    response: crate::driver_wire::DriverResponse,
    limit: usize,
) -> Option<protocol::ReadSessionMessagesResponse> {
    use protocol::session_text_message::Role;

    if !response.ok || response.event.as_deref() != Some("accepted") {
        return None;
    }
    let payload = response.payload?;
    if serde_json::to_vec(&payload).ok()?.len() > 128 * 1024 {
        return None;
    }
    let page: DriverMessagePage = serde_json::from_value(payload).ok()?;
    if page.messages.len() > limit
        || page.next_cursor.as_ref().is_some_and(|cursor| {
            page.messages.first().is_none_or(|oldest| oldest.id != *cursor)
        })
    {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut messages = Vec::with_capacity(page.messages.len());
    for message in page.messages {
        if !valid_message_id(&message.id)
            || !seen.insert(message.id.clone())
            || serde_json::to_vec(&message.text).ok()?.len() > 2050
        {
            return None;
        }
        let role = match message.role {
            DriverMessageRole::User => Role::User,
            DriverMessageRole::Assistant => Role::Assistant,
        };
        messages.push(protocol::SessionTextMessage {
            id: message.id,
            role: role as i32,
            text: message.text,
            created_unix_ms: message.created_unix_ms,
            truncated: message.truncated,
        });
    }
    Some(protocol::ReadSessionMessagesResponse {
        messages,
        next_cursor: page.next_cursor.unwrap_or_default(),
        error: None,
    })
}

fn turn_control_response(result: Result<(), SupervisorError>) -> protocol::TurnControlResponse {
    protocol::TurnControlResponse {
        accepted: result.is_ok(),
        error: result.err(),
    }
}

fn safe_error(
    request_id: impl Into<String>,
    code: &str,
    message: &str,
    phase: &str,
    retryable: bool,
) -> SupervisorError {
    SupervisorError {
        code: code.to_owned(),
        safe_message: message.to_owned(),
        retryable,
        phase: phase.to_owned(),
        request_id: request_id.into(),
    }
}

fn hex_bytes(bytes: &[u8]) -> String {
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write;
        let _ = write!(result, "{byte:02x}");
    }
    result
}

fn decode_hex(value: &str) -> Vec<u8> {
    let bytes = value.as_bytes();
    if bytes.len() % 2 != 0 {
        return Vec::new();
    }
    bytes
        .chunks_exact(2)
        .map(|chunk| {
            let high = (chunk[0] as char).to_digit(16).unwrap_or(0);
            let low = (chunk[1] as char).to_digit(16).unwrap_or(0);
            ((high << 4) | low) as u8
        })
        .collect()
}

fn request_meta(meta: Option<&RequestMeta>) -> Result<(&OwnerRef, String), SupervisorError> {
    let meta = meta.ok_or_else(|| {
        safe_error(
            "",
            "malformed_request",
            "request metadata is required",
            "protocol",
            false,
        )
    })?;
    let request_id = meta.request_id.clone();
    let owner = meta.owner.as_ref().ok_or_else(|| {
        safe_error(
            &request_id,
            "malformed_request",
            "owner binding is required",
            "authority",
            false,
        )
    })?;
    if owner.subject_id.is_empty() || owner.subject_id.len() > 128 {
        return Err(safe_error(
            &request_id,
            "malformed_request",
            "owner binding is malformed",
            "authority",
            false,
        ));
    }
    let Some(protocol) = meta.protocol.as_ref() else {
        return Err(safe_error(
            &request_id,
            "malformed_request",
            "negotiated protocol binding is required",
            "protocol",
            false,
        ));
    };
    if protocol.major > 1 || protocol.minor > 0 {
        return Err(safe_error(
            &request_id,
            "incompatible_protocol",
            "supervisor protocol is not supported",
            "protocol",
            false,
        ));
    }
    if protocol.schema_sha256 != schema_sha256().as_bytes() {
        return Err(safe_error(
            &request_id,
            "schema_mismatch",
            "supervisor schema identity is not supported",
            "protocol",
            false,
        ));
    }
    Ok((owner, request_id))
}

fn roster_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 128
        && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._:*-".contains(&byte))
}

fn project_tool_roster(response: DriverResponse) -> Option<protocol::ReadToolRosterResponse> {
    if !response.ok || response.event.as_deref() != Some("tool_roster") {
        return None;
    }
    let payload = response.payload?;
    if payload.as_object()?.len() != 2 {
        return None;
    }
    let revision = payload["registry_revision"].as_str()?;
    if revision.len() != 64 || !revision.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let rows = payload["tools"].as_array()?;
    if rows.len() > 256 {
        return None;
    }
    let mut names = std::collections::BTreeSet::new();
    let mut tools = Vec::with_capacity(rows.len());
    for row in rows {
        if row.as_object()?.len() != 4 {
            return None;
        }
        let (name, canonical_name, action) = (
            row["name"].as_str()?, row["canonical_name"].as_str()?, row["action"].as_str()?,
        );
        if !roster_name(name) || !roster_name(canonical_name) || !names.insert(name)
            || !matches!(action, "allow" | "ask" | "deny") {
            return None;
        }
        tools.push(protocol::ToolRosterEntry {
            name: name.into(), canonical_name: canonical_name.into(), action: action.into(),
            native_authority: row["native_authority"].as_bool()?,
        });
    }
    Some(protocol::ReadToolRosterResponse { registry_revision: revision.into(), tools, error: None })
}

fn owner_binding_matches(bound: Option<&OwnerRef>, requested: &OwnerRef) -> bool {
    bound.map(|value| {
        value.subject_id == requested.subject_id
            && value.auth_generation == requested.auth_generation
    }) == Some(true)
}

fn runtime_capabilities() -> Vec<Capability> {
    vec![
        Capability {
            name: "runtime_actor".into(),
            supported: true,
            detail_code: "generation_fenced".into(),
        },
        Capability {
            name: "driver".into(),
            supported: false,
            detail_code: "driver_not_attached".into(),
        },
    ]
}

fn attached_runtime_capabilities() -> Vec<Capability> {
    let mut capabilities = runtime_capabilities();
    if let Some(driver) = capabilities
        .iter_mut()
        .find(|capability| capability.name == "driver")
    {
        driver.supported = true;
        driver.detail_code = "driver_attached_waiting_activation".into();
    }
    capabilities
}

fn driver_capabilities(payload: Option<&serde_json::Value>) -> Vec<Capability> {
    payload
        .and_then(serde_json::Value::as_object)
        .and_then(|value| value.get("capabilities"))
        .and_then(serde_json::Value::as_object)
        .map(|capabilities| {
            capabilities
                .iter()
                .filter_map(|(name, value)| {
                    if name.is_empty() || name.len() > 64 {
                        return None;
                    }
                    value.as_bool().map(|supported| Capability {
                        name: name.clone(),
                        supported,
                        detail_code: if supported {
                            "driver_declared"
                        } else {
                            "driver_unavailable"
                        }
                        .into(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn runtime_key(owner: &OwnerRef, adapter_id: &str, generation: u64, fingerprint: &[u8]) -> String {
    format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
        owner.subject_id,
        owner.auth_generation,
        adapter_id,
        generation,
        hex_bytes(fingerprint)
    )
}

fn fresh_epoch() -> [u8; 16] {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let mut digest = Sha256::new();
    digest.update(std::process::id().to_be_bytes());
    digest.update(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_nanos().to_be_bytes());
    digest.update(SEQUENCE.fetch_add(1, Ordering::Relaxed).to_be_bytes());
    digest.finalize()[..16].try_into().expect("epoch is 16 bytes")
}

fn runtime_binding(
    owner: &OwnerRef,
    adapter_id: &str,
    generation: u64,
    fingerprint: &[u8],
    key: &str,
    instance_epoch: &[u8; 16],
) -> RuntimeBinding {
    let mut digest = Sha256::new();
    digest.update(instance_epoch);
    digest.update(key.as_bytes());
    let digest = digest.finalize();
    RuntimeBinding {
        owner: Some(owner.clone()),
        runtime_id: format!("rt-{}", hex_bytes(&digest[..16])),
        epoch: digest[..16].to_vec(),
        generation,
        fingerprint: fingerprint.to_vec(),
        adapter_id: adapter_id.to_owned(),
    }
}

fn session_driver_error(
    result: Result<crate::driver_wire::DriverResponse, ActorError>,
    request_id: &str,
) -> Option<SupervisorError> {
    match result {
        Ok(response) if response.ok => None,
        Err(ActorError::DriverNotAttached) => None,
        Ok(response) => Some(match response.error {
            Some(error) => safe_error(
                request_id,
                &error.code,
                &error.safe_message,
                "driver",
                error.retryable,
            ),
            None => safe_error(
                request_id,
                "driver_protocol_error",
                "driver session rejected",
                "driver",
                false,
            ),
        }),
        Err(_) => Some(safe_error(
            request_id,
            "driver_unavailable",
            "driver session unavailable",
            "driver",
            true,
        )),
    }
}

fn driver_events(
    payload: Option<&serde_json::Value>,
    owner: &OwnerRef,
    session: &SessionBinding,
    semantic_epoch: &str,
    run_id: &str,
    turn_id: &str,
) -> Result<Vec<SemanticEvent>, &'static str> {
    let Some(events) = payload
        .and_then(serde_json::Value::as_object)
        .and_then(|value| value.get("events"))
        .and_then(serde_json::Value::as_array)
    else {
        return Err("driver returned no semantic event batch");
    };
    if events.is_empty() || events.len() > 64 {
        return Err("driver semantic event batch is outside the bounded limit");
    }
    let runtime = session
        .runtime
        .as_ref()
        .ok_or("session runtime is missing")?;
    let runtime_epoch = hex_bytes(&runtime.epoch);
    let semantic_epoch = semantic_epoch.to_owned();
    events
        .iter()
        .map(|raw| {
            let object = raw
                .as_object()
                .ok_or("driver semantic event must be an object")?;
            let bounded_text = |name: &str, limit: usize| {
                object
                    .get(name)
                    .and_then(serde_json::Value::as_str)
                    .filter(|value| value.len() <= limit)
                    .ok_or("driver semantic event identity is malformed")
            };
            let op = bounded_text("op", 64)?.to_owned();
            if !matches!(
                op.as_str(),
                "snapshot_reset"
                    | "turn_upsert"
                    | "turn_remove"
                    | "message_upsert"
                    | "thought_upsert"
                    | "text_append"
                    | "tool_upsert"
                    | "tool_progress"
                    | "tool_result"
                    | "plan_upsert"
                    | "task_upsert"
                    | "interaction_upsert"
                    | "interaction_remove"
                    | "secret_request"
                    | "secret_resolved"
                    | "usage_merge"
                    | "metrics_merge"
                    | "commands_replace"
                    | "config_merge"
                    | "actor_upsert"
                    | "actor_remove"
                    | "session_merge"
                    | "error_upsert"
                    | "terminal_upsert"
                    | "terminal_remove"
                    | "run_completed"
                    | "run_cancelled"
                    | "resync_required"
            ) {
                return Err("driver semantic event operation is not supported");
            }
            let entity_kind = bounded_text("entity_kind", 64)?.to_owned();
            let entity_id = bounded_text("entity_id", 128)?.to_owned();
            let event_payload = object.get("payload").cloned().unwrap_or_else(|| json!({}));
            if !event_payload.is_object() {
                return Err("driver semantic event payload must be an object");
            }
            let append_offset_utf8_bytes = object
                .get("append_offset_utf8_bytes")
                .map(|value| value.as_u64().ok_or("driver append offset is malformed"))
                .transpose()?;
            if op == "text_append" && append_offset_utf8_bytes.is_none() {
                return Err("driver text append requires a UTF-8 offset");
            }
            if op != "text_append" && append_offset_utf8_bytes.is_some() {
                return Err("driver append offset is only valid for text append");
            }
            Ok(SemanticEvent {
                owner_subject_id: owner.subject_id.clone(),
                session_id: session.session_id.clone(),
                runtime_id: runtime.runtime_id.clone(),
                runtime_epoch: runtime_epoch.clone(),
                runtime_generation: runtime.generation,
                run_id: run_id.to_owned(),
                turn_id: turn_id.to_owned(),
                semantic_epoch: semantic_epoch.clone(),
                seq: 0,
                emitted_unix_ms: 0,
                op,
                entity_kind,
                entity_id,
                payload: event_payload,
                payload_sha256: String::new(),
                append_offset_utf8_bytes,
            })
        })
        .collect()
}

#[derive(Clone)]
struct TurnPublisher {
    sessions: Arc<Mutex<BTreeMap<String, SessionEntry>>>,
    session: SessionBinding,
    session_key: String,
    run_id: String,
    turn_id: String,
    request_id: String,
    sender: tokio::sync::mpsc::Sender<Result<TurnStreamItem, Status>>,
    error_sent: Arc<AtomicBool>,
}

impl TurnPublisher {
    fn permission(&self, response: DriverResponse) -> bool {
        let Some(payload) = response.payload else { return false; };
        let string = |name| payload[name].as_str().unwrap_or_default().to_owned();
        let patterns = payload["patterns"].as_array().into_iter().flatten()
            .filter_map(|value| value.as_str().map(str::to_owned)).collect();
        self.sender.blocking_send(Ok(TurnStreamItem {
            item: Some(protocol::turn_stream_item::Item::PermissionRequest(protocol::NativePermissionRequest {
                permission_id: string("permission_id"), tool_call_id: string("tool_call_id"),
                tool_name: string("tool_name"), assistant_message_id: string("assistant_message_id"),
                receipt_id: string("receipt_id"), arguments_sha256: string("arguments_sha256"),
                permission: string("permission"), patterns,
            })),
        })).is_ok()
    }

    fn file_read(&self, response: DriverResponse) -> bool {
        let Some(payload) = response.payload else { return false; };
        let Some(file_request_id) = payload["file_request_id"].as_str() else { return false; };
        let Some(relative_path) = payload["relative_path"].as_str() else { return false; };
        self.sender.blocking_send(Ok(TurnStreamItem {
            item: Some(protocol::turn_stream_item::Item::FileReadRequest(protocol::FileReadRequest {
                file_request_id: file_request_id.to_owned(),
                relative_path: relative_path.to_owned(),
            })),
        })).is_ok()
    }

    fn publish(&self, payload: &serde_json::Value) -> bool {
        self.publish_payload(Some(payload)).is_some()
    }

    fn publish_payload(&self, payload: Option<&serde_json::Value>) -> Option<()> {
        let result = self.append(payload);
        match result {
            Ok(events) => {
                for event in events {
                    // Replay remains available when the subscriber disconnects.
                    let _ = self.sender.blocking_send(Ok(TurnStreamItem {
                        item: Some(protocol::turn_stream_item::Item::Event(wire_event(event))),
                    }));
                }
                Some(())
            }
            Err(message) => {
                self.error("driver_protocol_error", message, "driver", false);
                None
            }
        }
    }

    fn append(
        &self,
        payload: Option<&serde_json::Value>,
    ) -> Result<Vec<SemanticEvent>, &'static str> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "session registry unavailable")?;
        let entry = sessions
            .get_mut(&self.session_key)
            .filter(|entry| entry.binding == self.session)
            .ok_or("turn session is not current")?;
        let owner = self
            .session
            .runtime
            .as_ref()
            .and_then(|runtime| runtime.owner.as_ref())
            .ok_or("session owner is missing")?;
        let events = driver_events(
            payload,
            owner,
            &self.session,
            &hex_bytes(&entry.semantic_epoch),
            &self.run_id,
            &self.turn_id,
        )?;
        let single = events.len() == 1;
        let persist = |journal: &mut SemanticJournal| {
            events
                .into_iter()
                .map(|event| {
                    journal
                        .append(event)
                        .map_err(|_| "driver semantic event exceeded the bounded journal")
                })
                .collect::<Result<Vec<_>, _>>()
        };
        if single {
            return persist(&mut entry.journal);
        }
        let mut journal = entry.journal.clone();
        let stored = persist(&mut journal)?;
        entry.journal = journal;
        Ok(stored)
    }

    fn error(&self, code: &str, message: &str, phase: &str, retryable: bool) {
        if self.error_sent.swap(true, Ordering::Relaxed) {
            return;
        }
        let _ = self.sender.blocking_send(Ok(TurnStreamItem {
            item: Some(protocol::turn_stream_item::Item::Error(safe_error(
                &self.request_id,
                code,
                message,
                phase,
                retryable,
            ))),
        }));
    }
}

fn relay_driver_event(
    response: DriverResponse,
    offsets: &mut BTreeMap<String, usize>,
) -> Result<serde_json::Value, &'static str> {
    let payload = response
        .payload
        .as_ref()
        .ok_or("driver stream payload is missing")?;
    let event = match response.event.as_deref().unwrap_or_default() {
        "turn_delta" => {
            let part = payload
                .get("part_id")
                .and_then(serde_json::Value::as_str)
                .filter(|part| !part.is_empty() && part.len() <= 128)
                .ok_or("driver delta part is invalid")?;
            let text = payload
                .get("text")
                .and_then(serde_json::Value::as_str)
                .ok_or("driver delta text is invalid")?;
            let kind = payload
                .get("kind")
                .and_then(serde_json::Value::as_str)
                .filter(|kind| matches!(*kind, "text" | "reasoning"))
                .ok_or("driver delta kind is invalid")?;
            if offsets.len() >= 2048 && !offsets.contains_key(part) {
                return Err("driver delta part limit exceeded");
            }
            let offset = offsets.entry(part.to_owned()).or_default();
            let event = json!({
                "op": "text_append", "entity_kind": kind, "entity_id": part,
                "payload": {"text": text}, "append_offset_utf8_bytes": *offset,
            });
            *offset = offset.saturating_add(text.len());
            event
        }
        "question_request" => {
            let question_id = payload.get("question_id").and_then(serde_json::Value::as_str)
                .filter(|id| !id.is_empty() && id.len() <= 128)
                .ok_or("driver question identity is invalid")?;
            let questions = payload.get("questions").and_then(serde_json::Value::as_array)
                .filter(|questions| !questions.is_empty() && questions.len() <= 16)
                .ok_or("driver question prompts are invalid")?;
            let mut card = json!({"question_id": question_id, "questions": questions});
            for key in ["tool_call_id", "receipt_id", "arguments_sha256"] {
                if let Some(value) = payload.get(key) {
                    card[key] = value.clone();
                }
            }
            json!({
                "op": "interaction_upsert", "entity_kind": "question", "entity_id": question_id,
                "payload": card,
            })
        }
        "turn_completed" | "turn_cancelled" | "turn_failed" => {
            let (op, details) = match response.event.as_deref().unwrap_or_default() {
                "turn_completed" => {
                    let mut details = serde_json::Map::new();
                    if let Some(usage) = payload.get("usage").and_then(serde_json::Value::as_object) {
                        let mut counts = serde_json::Map::new();
                        for key in ["total", "input", "output", "reasoning"] {
                            if let Some(value) = usage.get(key).and_then(serde_json::Value::as_u64) {
                                counts.insert(key.into(), json!(value));
                            }
                        }
                        if let Some(cache) = usage.get("cache").and_then(serde_json::Value::as_object) {
                            for key in ["read", "write"] {
                                if let Some(value) = cache.get(key).and_then(serde_json::Value::as_u64) {
                                    counts.insert(format!("cache_{key}"), json!(value));
                                }
                            }
                        }
                        if !counts.is_empty() {
                            details.insert("usage".into(), json!(counts));
                        }
                    }
                    if let Some(context) = payload.get("context") {
                        if let (Some(hard), Some(threshold), Some(automatic), Some(model)) = (
                            context["hard"].as_u64(), context["threshold"].as_u64(),
                            context["automatic"].as_bool(), context["model"].as_str(),
                        ) {
                            if hard > 0 && threshold > 0 && threshold <= hard && !model.is_empty() && model.len() <= 256 {
                                details.insert("context".into(), json!({
                                    "hard": hard, "threshold": threshold, "automatic": automatic, "model": model,
                                }));
                            }
                        }
                    }
                    ("run_completed", json!(details))
                }
                "turn_cancelled" => ("run_cancelled", json!({})),
                _ => (
                    "error_upsert",
                    json!({
                        "code": payload.get("code").and_then(serde_json::Value::as_str).unwrap_or("driver_failed"),
                        "safe_message": payload.get("safe_message").and_then(serde_json::Value::as_str).unwrap_or("driver turn failed"),
                        "retryable": false,
                    }),
                ),
            };
            json!({ "op": op, "entity_kind": "turn", "entity_id": payload["turn_id"], "payload": details })
        }
        _ => return Err("driver stream event is unsupported"),
    };
    Ok(json!({ "events": [event] }))
}

fn wire_event(event: SemanticEvent) -> WireSemanticEvent {
    WireSemanticEvent {
        owner_subject_id: event.owner_subject_id,
        session_id: event.session_id,
        runtime_id: event.runtime_id,
        runtime_epoch: event.runtime_epoch,
        runtime_generation: event.runtime_generation,
        run_id: event.run_id,
        turn_id: event.turn_id,
        semantic_epoch: decode_hex(&event.semantic_epoch),
        seq: event.seq,
        emitted_unix_ms: event.emitted_unix_ms,
        op: event.op,
        entity_kind: event.entity_kind,
        entity_id: event.entity_id,
        payload_json: serde_json::to_vec(&event.payload).unwrap_or_default(),
        payload_sha256: decode_hex(&event.payload_sha256),
        append_offset_utf8_bytes: event.append_offset_utf8_bytes.unwrap_or(0),
    }
}

fn semantic_event_for_grade(event: SemanticEvent, grade: &str) -> Option<SemanticEvent> {
    if grade == "off" {
        return None;
    }
    let retained = match grade {
        "delta" => true,
        // Block delivery is the browser-safe default: complete upserts and
        // merges are retained, while token append deltas are represented by a
        // same-sequence placeholder so cursors remain contiguous.
        "block" => event.op != "text_append",
        // Turn delivery exposes only turn lifecycle/snapshot state. The
        // snapshot is retained so a fresh reducer can initialize safely.
        "turn" => matches!(
            event.op.as_str(),
            "snapshot_reset" | "turn_upsert" | "turn_remove" | "run_completed" | "run_cancelled"
        ),
        _ => false,
    };
    if retained {
        return Some(event);
    }
    let mut filtered = event;
    filtered.op = "filtered".into();
    filtered.entity_kind.clear();
    filtered.entity_id.clear();
    filtered.payload = json!({});
    filtered.payload_sha256 = hex::encode(Sha256::digest(b"{}"));
    filtered.append_offset_utf8_bytes = None;
    Some(filtered)
}

#[tonic::async_trait]
impl AgentSupervisor for HealthOnlyService {
    type AttachSemanticStream = Pin<
        Box<dyn tokio_stream::Stream<Item = Result<SemanticStreamItem, Status>> + Send + 'static>,
    >;
    type RunTurnStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<TurnStreamItem, Status>> + Send + 'static>>;

    async fn negotiate(
        &self,
        request: Request<NegotiateRequest>,
    ) -> Result<Response<NegotiateResponse>, Status> {
        let request = request.into_inner();
        let request_id = request.request_id;
        let protocol = request.protocol.unwrap_or_default();
        let server_protocol = ProtocolVersion {
            major: 1,
            minor: 0,
            schema_sha256: schema_sha256().into_bytes(),
            features: vec!["transport".into(), "protocol".into(), "health".into()],
        };
        let capabilities = vec![
            Capability {
                name: "transport".into(),
                supported: true,
                detail_code: if cfg!(windows) {
                    "windows_named_pipe_owner_sid"
                } else {
                    "unix_uds_peer_uid"
                }.into(),
            },
            Capability {
                name: "protocol".into(),
                supported: true,
                detail_code: "v1".into(),
            },
            Capability {
                name: "health".into(),
                supported: true,
                detail_code: "phased".into(),
            },
            Capability {
                name: "runtime_actor".into(),
                supported: true,
                detail_code: "generation_fenced_rpc".into(),
            },
            Capability {
                name: "session".into(),
                supported: true,
                detail_code: "bounded_snapshot_epoch".into(),
            },
            Capability {
                name: "driver".into(),
                supported: self.driver_launch.is_some(),
                detail_code: if self.driver_launch.is_some() {
                    "direct_driver_lifecycle"
                } else {
                    "launch_not_configured"
                }
                .into(),
            },
        ];
        let mut supported = vec![
            "transport",
            "protocol",
            "health",
            "runtime_actor",
            "session",
        ];
        if self.driver_launch.is_some() {
            supported.push("driver");
        }
        #[cfg(unix)]
        let mut capabilities = capabilities;
        #[cfg(unix)]
        if self.warm_slot.is_some() {
            supported.push("warm_driver");
            capabilities.push(Capability {
                name: "warm_driver".into(),
                supported: true,
                detail_code: "hello_only_account_fenced".into(),
            });
        }
        let error = if protocol.major != 1 || protocol.minor > 0 {
            Some(SupervisorError {
                code: "incompatible_protocol".into(),
                safe_message: "supervisor protocol is not supported".into(),
                retryable: false,
                phase: "protocol".into(),
                request_id: request_id.clone(),
            })
        } else if protocol.schema_sha256 != schema_sha256().as_bytes()
            && !protocol.schema_sha256.is_empty()
        {
            Some(SupervisorError {
                code: "schema_mismatch".into(),
                safe_message: "supervisor schema identity is not supported".into(),
                retryable: false,
                phase: "protocol".into(),
                request_id: request_id.clone(),
            })
        } else if request
            .required_features
            .iter()
            .any(|feature| !supported.contains(&feature.as_str()))
        {
            Some(SupervisorError {
                code: "feature_missing".into(),
                safe_message: "one or more required supervisor features are unavailable".into(),
                retryable: false,
                phase: "protocol".into(),
                request_id: request_id.clone(),
            })
        } else {
            None
        };
        Ok(Response::new(NegotiateResponse {
            protocol: Some(server_protocol),
            server_build: build_id().to_owned(),
            capabilities,
            error,
        }))
    }

    async fn health(
        &self,
        _request: Request<HealthRequest>,
    ) -> Result<Response<HealthResponse>, Status> {
        let readiness = Readiness::health_only();
        Ok(Response::new(HealthResponse {
            protocol_major: PROTOCOL_MAJOR.to_owned(),
            build_id: build_id().to_owned(),
            transport: readiness.transport,
            protocol: readiness.protocol,
            containment: readiness.containment,
            runtime_actor: readiness.runtime_actor,
            driver: readiness.driver,
            tool_policy: readiness.tool_policy,
            ready: readiness.ready,
            schema_sha256: schema_sha256(),
        }))
    }

    async fn open_owner_runtime(
        &self,
        request: Request<OpenOwnerRuntimeRequest>,
    ) -> Result<Response<OpenOwnerRuntimeResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(OpenOwnerRuntimeResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(error),
                    ..Default::default()
                }));
            }
        };
        if request.adapter_id.is_empty() || request.adapter_id.len() > 128 {
            return Ok(Response::new(OpenOwnerRuntimeResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "adapter identity is malformed",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        if request.projection_fingerprint.len() != 32 {
            return Ok(Response::new(OpenOwnerRuntimeResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "projection fingerprint must be 32 bytes",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        let key = runtime_key(
            owner,
            &request.adapter_id,
            request.expected_generation,
            &request.projection_fingerprint,
        );
        let mut runtimes = self
            .runtimes
            .lock()
            .map_err(|_| Status::internal("runtime registry unavailable"))?;
        if let Some(entry) = runtimes.get(&key) {
            if entry.retiring {
                return Ok(Response::new(OpenOwnerRuntimeResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(safe_error(request_id, "runtime_retiring", "owner runtime is retiring", "runtime_actor", true)),
                    ..Default::default()
                }));
            }
            return Ok(Response::new(OpenOwnerRuntimeResponse {
                runtime: Some(entry.binding.clone()),
                capabilities: if entry.driver_pid == 0 {
                    runtime_capabilities()
                } else {
                    attached_runtime_capabilities()
                },
                driver_pid: entry.driver_pid,
                driver_start_token: entry.driver_start_token.clone(),
                callback_registration_id: entry.callback_registration_id.clone(),
                driver_ready: false,
                ..Default::default()
            }));
        }
        if self.native_profile_root.is_some()
            && runtimes.values().any(|entry| entry.binding.owner.as_ref()
                .is_some_and(|bound| bound.subject_id == owner.subject_id))
        {
            return Ok(Response::new(OpenOwnerRuntimeResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id, "native_runtime_identity_changed",
                    "an earlier runtime owns this native profile", "authority", false,
                )),
                ..Default::default()
            }));
        }
        let runtime = OwnerRuntime::new(
            owner.subject_id.clone(),
            request.expected_generation,
            hex_bytes(&request.projection_fingerprint),
        );
        let actor = OwnerRuntimeActor::spawn(runtime, 32)
            .map_err(|_| Status::resource_exhausted("owner runtime command queue unavailable"))?;
        let handle = actor.handle();
        #[allow(unused_mut)]
        let mut binding = runtime_binding(
            owner,
            &request.adapter_id,
            request.expected_generation,
            &request.projection_fingerprint,
            &key,
            &fresh_epoch(),
        );
        let mut driver_pid = 0_u64;
        let mut driver_start_token = String::new();
        let mut callback_registration_id = String::new();
        if let Some(spec) = self.driver_launch.as_deref() {
            #[cfg(any(unix, windows))]
            {
                #[cfg(unix)]
                let warm = self.claim_warm_driver(owner, &key);
                #[cfg(unix)]
                if let Some(process) = warm.as_ref() {
                    binding.runtime_id.clone_from(&process.identity().runtime_id);
                    binding.epoch = hex::decode(&process.identity().runtime_epoch)
                        .expect("warm driver identity epoch is generated by the host");
                }
                #[cfg(unix)]
                let environment = match self.native_profile_root.as_deref() {
                    Some(root) => match native_driver_environment(root, owner, true) {
                        Ok(environment) => environment,
                        Err(_) => {
                            return Ok(Response::new(OpenOwnerRuntimeResponse {
                                capabilities: runtime_capabilities(),
                                error: Some(safe_error(
                                    request_id, "native_profile_unavailable",
                                    "native driver profile is unavailable", "authority", false,
                                )),
                                ..Default::default()
                            }));
                        }
                    },
                    None => BTreeMap::new(),
                };
                #[cfg(unix)]
                let launched = warm.map_or_else(
                    || warm_slot::start_driver(spec, environment, &binding, owner, &request_id, None),
                    Ok,
                );
                #[cfg(windows)]
                let launched = self.launch_windows_driver(spec, owner, &binding);
                let process = match launched {
                    Ok(process) => process,
                    Err(error) => {
                        eprintln!("Open Clank direct driver admission failed: {error}");
                        return Ok(Response::new(OpenOwnerRuntimeResponse {
                            capabilities: runtime_capabilities(),
                            error: Some(safe_error(
                                request_id,
                                "unavailable",
                                "driver process could not be admitted",
                                "driver",
                                true,
                            )),
                            ..Default::default()
                        }));
                    }
                };
                driver_pid = process.pid() as u64;
                driver_start_token = match process.start_token() {
                    Ok(token) => token,
                    Err(_) => {
                        return Ok(Response::new(OpenOwnerRuntimeResponse {
                            capabilities: runtime_capabilities(),
                            error: Some(safe_error(
                                request_id,
                                "unavailable",
                                "driver process identity is unavailable",
                                "driver",
                                true,
                            )),
                            ..Default::default()
                        }));
                    }
                };
                let mut registration_digest = Sha256::new();
                registration_digest.update(binding.runtime_id.as_bytes());
                registration_digest.update(b"callback");
                callback_registration_id = hex_bytes(&registration_digest.finalize()[..16]);
                if handle.attach_driver(process).is_err() {
                    return Ok(Response::new(OpenOwnerRuntimeResponse {
                        capabilities: runtime_capabilities(),
                        error: Some(safe_error(
                            request_id,
                            "unavailable",
                            "driver process could not be attached",
                            "runtime_actor",
                            true,
                        )),
                        ..Default::default()
                    }));
                }
            }
            #[cfg(not(any(unix, windows)))]
            {
                return Ok(Response::new(OpenOwnerRuntimeResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(safe_error(
                        request_id,
                        "unavailable",
                        "driver process backend is unavailable",
                        "containment",
                        true,
                    )),
                    ..Default::default()
                }));
            }
        }
        runtimes.insert(
            key,
            RuntimeEntry {
                _actor: actor,
                retiring: false,
                handle,
                binding: binding.clone(),
                driver_pid,
                driver_start_token: driver_start_token.clone(),
                callback_registration_id: callback_registration_id.clone(),
            },
        );
        Ok(Response::new(OpenOwnerRuntimeResponse {
            runtime: Some(binding),
            capabilities: if driver_pid == 0 {
                runtime_capabilities()
            } else {
                attached_runtime_capabilities()
            },
            driver_pid,
            driver_start_token,
            callback_registration_id,
            driver_ready: false,
            ..Default::default()
        }))
    }

    async fn open_session(
        &self,
        request: Request<OpenSessionRequest>,
    ) -> Result<Response<OpenSessionResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(OpenSessionResponse {
                    error: Some(error),
                    ..Default::default()
                }));
            }
        };
        let runtime = match request.runtime.as_ref() {
            Some(binding) => binding,
            None => {
                return Ok(Response::new(OpenSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "malformed_request",
                        "runtime binding is required",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            }
        };
        if request.session_id.is_empty()
            || request.session_id.len() > 128
            || request.workspace_id.len() > 128
        {
            return Ok(Response::new(OpenSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "session binding is malformed",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        if !owner_binding_matches(runtime.owner.as_ref(), owner) {
            return Ok(Response::new(OpenSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "forbidden",
                    "session owner binding is not permitted",
                    "authority",
                    false,
                )),
                ..Default::default()
            }));
        }
        if request.snapshot_json.len() > 1024 * 1024 || request.config_json.len() > 1024 * 1024 {
            return Ok(Response::new(OpenSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "session snapshot exceeds the bounded limit",
                    "protocol",
                    false,
                )),
                ..Default::default()
            }));
        }
        if !request.snapshot_sha256.is_empty() {
            if request.snapshot_sha256.len() != 32
                || Sha256::digest(&request.snapshot_json).as_slice() != request.snapshot_sha256
            {
                return Ok(Response::new(OpenSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "malformed_request",
                        "session snapshot digest does not match",
                        "protocol",
                        false,
                    )),
                    ..Default::default()
                }));
            }
        }
        let driver_config: serde_json::Value = if request.config_json.is_empty() {
            json!({})
        } else {
            match serde_json::from_slice::<serde_json::Value>(&request.config_json) {
                Ok(config) if config.is_object() => config,
                _ => {
                    return Ok(Response::new(OpenSessionResponse {
                        error: Some(safe_error(
                            request_id,
                            "malformed_request",
                            "session configuration must be a JSON object",
                            "protocol",
                            false,
                        )),
                        ..Default::default()
                    }));
                }
            }
        };
        let mut driver_payload = if driver_config.get("workspace_directory").is_some() {
            json!({})
        } else {
            json!({
                "workspace_id": request.workspace_id,
                "snapshot_sha256": hex_bytes(&Sha256::digest(&request.snapshot_json)),
                "snapshot_bytes": request.snapshot_json.len(),
                "transcript_revision": request.transcript_revision,
                "config_sha256": hex_bytes(&Sha256::digest(&request.config_json)),
                "config_bytes": request.config_json.len(),
            })
        };
        // Forward only declared focus and engine session identity. Canonical
        // snapshot contents stay on the host.
        for (key, limit) in [("workspace_directory", 4096), ("engine_session_id", 128)] {
            if let Some(value) = driver_config.get(key) {
                if !value.as_str().is_some_and(|text| {
                    !text.is_empty()
                        && text.len() <= limit
                        && !text.contains('\0')
                        && (key != "workspace_directory" || Path::new(text).is_absolute())
                }) {
                    return Ok(Response::new(OpenSessionResponse {
                        error: Some(safe_error(
                            request_id,
                            "malformed_request",
                            "session configuration has invalid focus or engine identity",
                            "protocol",
                            false,
                        )),
                        ..Default::default()
                    }));
                }
                driver_payload[key] = value.clone();
            }
        }
        let restore = !request.snapshot_json.is_empty()
            || request.transcript_revision > 0
            || driver_config
                .get("restore")
                .and_then(serde_json::Value::as_bool)
                == Some(true);
        let snapshot_payload = if request.snapshot_json.is_empty() {
            None
        } else {
            let payload = match serde_json::from_slice::<serde_json::Value>(&request.snapshot_json)
            {
                Ok(payload) if payload.is_object() => payload,
                _ => {
                    return Ok(Response::new(OpenSessionResponse {
                        error: Some(safe_error(
                            request_id,
                            "malformed_request",
                            "session snapshot must be a JSON object",
                            "protocol",
                            false,
                        )),
                        ..Default::default()
                    }));
                }
            };
            Some(payload)
        };
        let runtime_handle = {
            let runtimes = self
                .runtimes
                .lock()
                .map_err(|_| Status::internal("runtime registry unavailable"))?;
            let Some(runtime_entry) = runtimes
                .values()
                .find(|entry| entry.binding.runtime_id == runtime.runtime_id)
            else {
                return Ok(Response::new(OpenSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "stale_generation",
                        "runtime binding is not current",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            };
            if runtime_entry.binding != *runtime {
                return Ok(Response::new(OpenSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "stale_generation",
                        "runtime binding is not current",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            }
            runtime_entry.handle.clone()
        };
        let session_key = format!("{}\u{1f}{}", runtime.runtime_id, request.session_id);
        let workspace_conflict = |entry: &SessionEntry| entry.binding.workspace_id != request.workspace_id;
        let mismatch = || OpenSessionResponse {
            error: Some(safe_error(
                &request_id, "stale_session", "session workspace binding is not current", "runtime_actor", false,
            )),
            ..Default::default()
        };
        if self.sessions.lock().map_err(|_| Status::internal("session registry unavailable"))?
            .get(&session_key).is_some_and(workspace_conflict)
        {
            return Ok(Response::new(mismatch()));
        }
        let mut epoch_digest = Sha256::new();
        epoch_digest.update(fresh_epoch());
        epoch_digest.update(runtime.runtime_id.as_bytes());
        epoch_digest.update(request.session_id.as_bytes());
        epoch_digest.update(request.transcript_revision.to_be_bytes());
        let epoch_digest = epoch_digest.finalize();
        let epoch = epoch_digest[..16].to_vec();
        let mut epoch_array = [0_u8; 16];
        epoch_array.copy_from_slice(&epoch);
        let binding = SessionBinding {
            runtime: Some(runtime.clone()),
            session_id: request.session_id,
            workspace_id: request.workspace_id,
        };
        let mut journal = SemanticJournal::new(SemanticEpoch(epoch_array), 16 * 1024 * 1024, 2_000);
        if let Some(payload) = snapshot_payload {
            let _ = journal.append(SemanticEvent {
                owner_subject_id: owner.subject_id.clone(),
                session_id: binding.session_id.clone(),
                runtime_id: runtime.runtime_id.clone(),
                runtime_epoch: hex_bytes(&runtime.epoch),
                runtime_generation: runtime.generation,
                run_id: String::new(),
                turn_id: String::new(),
                semantic_epoch: hex_bytes(&epoch),
                seq: 0,
                emitted_unix_ms: 0,
                op: "snapshot_reset".into(),
                entity_kind: "session".into(),
                entity_id: binding.session_id.clone(),
                payload,
                payload_sha256: String::new(),
                append_offset_utf8_bytes: None,
            });
        }
        let driver_session_id = binding.session_id.clone();
        let result = tokio::task::spawn_blocking(move || {
            if restore {
                runtime_handle.restore_session(driver_session_id, driver_payload)
            } else {
                runtime_handle.open_session(driver_session_id, driver_payload)
            }
        }).await.map_err(|_| Status::internal("session opening task unavailable"))?;
        if let Some(error) = session_driver_error(result, &request_id) {
            return Ok(Response::new(OpenSessionResponse {
                error: Some(error),
                ..Default::default()
            }));
        }

        let mut sessions = self.sessions.lock().map_err(|_| Status::internal("session registry unavailable"))?;
        let entry = sessions.entry(session_key).or_insert(SessionEntry {
            binding: binding.clone(),
            journal,
            semantic_epoch: epoch,
        });
        if entry.binding.workspace_id != binding.workspace_id {
            return Ok(Response::new(mismatch()));
        }
        let retained_tail = entry.journal.tail_seq();
        let retained_head = retained_tail.saturating_sub(entry.journal.retained_events().saturating_sub(1) as u64);
        Ok(Response::new(OpenSessionResponse {
            session: Some(entry.binding.clone()),
            semantic_epoch: entry.semantic_epoch.clone(),
            retained_head,
            retained_tail,
            terminals: Vec::<TerminalDescriptor>::new(),
            ..Default::default()
        }))
    }

    async fn close_session(
        &self,
        request: Request<CloseSessionRequest>,
    ) -> Result<Response<CloseSessionResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(error),
                    ..Default::default()
                }))
            }
        };
        let Some(session) = request.session.as_ref() else {
            return Ok(Response::new(CloseSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "session binding is required",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        };
        let Some(runtime) = session.runtime.as_ref() else {
            return Ok(Response::new(CloseSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "runtime binding is required",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        };
        if session.session_id.is_empty()
            || session.session_id.len() > 128
            || !owner_binding_matches(runtime.owner.as_ref(), owner)
        {
            return Ok(Response::new(CloseSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "forbidden",
                    "session binding is not permitted",
                    "authority",
                    false,
                )),
                ..Default::default()
            }));
        }
        let handle = {
            let runtimes = self
                .runtimes
                .lock()
                .map_err(|_| Status::internal("runtime registry unavailable"))?;
            let Some(entry) = runtimes.values().find(|entry| entry.binding == *runtime) else {
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "stale_generation",
                        "runtime binding is not current",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            };
            entry.handle.clone()
        };
        let session_key = format!("{}\u{1f}{}", runtime.runtime_id, session.session_id);
        {
            let sessions = self
                .sessions
                .lock()
                .map_err(|_| Status::internal("session registry unavailable"))?;
            let Some(entry) = sessions.get(&session_key) else {
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "stale_session",
                        "session binding is not current",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            };
            if entry.binding != *session {
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "stale_session",
                        "session binding is not current",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            }
        }
        match handle.close_session(session.session_id.clone()) {
            Ok(response) if response.ok => {}
            Err(crate::runtime_actor::ActorError::DriverNotAttached) => {}
            Ok(response) => {
                let driver_error = response.error;
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        driver_error
                            .as_ref()
                            .map(|error| error.code.as_str())
                            .unwrap_or("driver_protocol_error"),
                        driver_error
                            .as_ref()
                            .map(|error| error.safe_message.as_str())
                            .unwrap_or("driver rejected session close"),
                        "driver",
                        driver_error
                            .as_ref()
                            .map(|error| error.retryable)
                            .unwrap_or(false),
                    )),
                    ..Default::default()
                }));
            }
            Err(_) => {
                return Ok(Response::new(CloseSessionResponse {
                    error: Some(safe_error(
                        request_id,
                        "unavailable",
                        "driver session close is unavailable",
                        "driver",
                        true,
                    )),
                    ..Default::default()
                }));
            }
        }
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| Status::internal("session registry unavailable"))?;
        let Some(entry) = sessions.get(&session_key) else {
            return Ok(Response::new(CloseSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "stale_session",
                    "session binding is not current",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        };
        if entry.binding != *session {
            return Ok(Response::new(CloseSessionResponse {
                error: Some(safe_error(
                    request_id,
                    "stale_session",
                    "session binding is not current",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        sessions.remove(&session_key);
        Ok(Response::new(CloseSessionResponse {
            closed: true,
            ..Default::default()
        }))
    }

    async fn attach_semantic(
        &self,
        request: Request<protocol::AttachSemanticRequest>,
    ) -> Result<Response<Self::AttachSemanticStream>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
        };
        let session = match request.session.as_ref() {
            Some(session) => session,
            None => {
                let error = safe_error(
                    request_id,
                    "malformed_request",
                    "session binding is required",
                    "semantic",
                    false,
                );
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
        };
        if request.semantic_epoch.len() != 16
            || session.session_id.is_empty()
            || session.runtime.is_none()
            || !owner_binding_matches(
                session
                    .runtime
                    .as_ref()
                    .and_then(|runtime| runtime.owner.as_ref()),
                owner,
            )
        {
            let error = safe_error(
                request_id,
                "malformed_request",
                "semantic session binding is malformed",
                "semantic",
                false,
            );
            let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                item: Some(protocol::semantic_stream_item::Item::Error(error)),
            })]);
            return Ok(Response::new(Box::pin(stream)));
        }
        let grade = if request.grade.is_empty() {
            "block"
        } else {
            request.grade.as_str()
        };
        if !matches!(grade, "off" | "turn" | "block" | "delta") {
            let error = safe_error(
                request_id,
                "malformed_request",
                "semantic subscription grade is invalid",
                "semantic",
                false,
            );
            let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                item: Some(protocol::semantic_stream_item::Item::Error(error)),
            })]);
            return Ok(Response::new(Box::pin(stream)));
        }
        let runtime = session.runtime.as_ref().expect("validated runtime");
        let session_key = format!("{}\u{1f}{}", runtime.runtime_id, session.session_id);
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| Status::internal("session registry unavailable"))?;
        let Some(entry) = sessions.get(&session_key) else {
            let error = safe_error(
                request_id,
                "stale_session",
                "semantic session is not current",
                "semantic",
                false,
            );
            let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                item: Some(protocol::semantic_stream_item::Item::Error(error)),
            })]);
            return Ok(Response::new(Box::pin(stream)));
        };
        if entry.binding != *session {
            let error = safe_error(
                request_id,
                "stale_session",
                "semantic session binding is not current",
                "semantic",
                false,
            );
            let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                item: Some(protocol::semantic_stream_item::Item::Error(error)),
            })]);
            return Ok(Response::new(Box::pin(stream)));
        }
        let mut epoch = [0_u8; 16];
        epoch.copy_from_slice(&request.semantic_epoch);
        let events = match entry
            .journal
            .replay(&SemanticEpoch(epoch), request.since_seq)
        {
            Ok(events) => events,
            Err(crate::semantic::SemanticJournalError::WrongEpoch) => {
                let error = safe_error(
                    request_id,
                    "stale_epoch",
                    "semantic epoch is not current",
                    "semantic",
                    false,
                );
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
            Err(crate::semantic::SemanticJournalError::CursorAhead) => {
                let error = safe_error(
                    request_id,
                    "malformed_request",
                    "semantic cursor is ahead of the journal",
                    "semantic",
                    false,
                );
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
            Err(crate::semantic::SemanticJournalError::ReplayGap { oldest_seq }) => {
                let error = safe_error(
                    request_id,
                    "replay_gap",
                    &format!("semantic replay starts at sequence {oldest_seq}"),
                    "semantic",
                    false,
                );
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
            Err(
                crate::semantic::SemanticJournalError::PayloadNotObject
                | crate::semantic::SemanticJournalError::PayloadTooLarge,
            ) => {
                let error = safe_error(
                    request_id,
                    "internal",
                    "semantic journal could not be replayed",
                    "semantic",
                    false,
                );
                let stream = tokio_stream::iter(vec![Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Error(error)),
                })]);
                return Ok(Response::new(Box::pin(stream)));
            }
        };
        let items = events
            .into_iter()
            .filter_map(|event| semantic_event_for_grade(event, grade))
            .map(|event| {
                Ok(SemanticStreamItem {
                    item: Some(protocol::semantic_stream_item::Item::Event(
                        WireSemanticEvent {
                            owner_subject_id: event.owner_subject_id,
                            session_id: event.session_id,
                            runtime_id: event.runtime_id,
                            runtime_epoch: event.runtime_epoch,
                            runtime_generation: event.runtime_generation,
                            run_id: event.run_id,
                            turn_id: event.turn_id,
                            semantic_epoch: decode_hex(&event.semantic_epoch),
                            seq: event.seq,
                            emitted_unix_ms: event.emitted_unix_ms,
                            op: event.op,
                            entity_kind: event.entity_kind,
                            entity_id: event.entity_id,
                            payload_json: serde_json::to_vec(&event.payload).unwrap_or_default(),
                            payload_sha256: decode_hex(&event.payload_sha256),
                            append_offset_utf8_bytes: event.append_offset_utf8_bytes.unwrap_or(0),
                        },
                    )),
                })
            })
            .collect::<Vec<_>>();
        Ok(Response::new(Box::pin(tokio_stream::iter(items))))
    }

    async fn ack_semantic(
        &self,
        request: Request<AckSemanticRequest>,
    ) -> Result<Response<AckSemanticResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(AckSemanticResponse {
                    error: Some(error),
                    ..Default::default()
                }))
            }
        };
        let session = match request.session.as_ref() {
            Some(session) => session,
            None => {
                return Ok(Response::new(AckSemanticResponse {
                    error: Some(safe_error(
                        request_id,
                        "malformed_request",
                        "session binding is required",
                        "semantic",
                        false,
                    )),
                    ..Default::default()
                }));
            }
        };
        let Some(runtime) = session.runtime.as_ref() else {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "runtime binding is required",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        };
        if request.semantic_epoch.len() != 16
            || !owner_binding_matches(runtime.owner.as_ref(), owner)
        {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "semantic binding is malformed",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        }
        let session_key = format!("{}\u{1f}{}", runtime.runtime_id, session.session_id);
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| Status::internal("session registry unavailable"))?;
        let Some(entry) = sessions.get(&session_key) else {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "stale_session",
                    "semantic session is not current",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        };
        if entry.binding != *session {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "stale_session",
                    "semantic session binding is not current",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        }
        let mut epoch = [0_u8; 16];
        epoch.copy_from_slice(&request.semantic_epoch);
        if entry.journal.epoch() != SemanticEpoch(epoch) {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "stale_epoch",
                    "semantic epoch is not current",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        }
        if request.highest_contiguous_seq > entry.journal.tail_seq() {
            return Ok(Response::new(AckSemanticResponse {
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "semantic ACK is ahead of the journal",
                    "semantic",
                    false,
                )),
                ..Default::default()
            }));
        }
        Ok(Response::new(AckSemanticResponse {
            accepted_seq: request.highest_contiguous_seq,
            ..Default::default()
        }))
    }

    async fn run_turn(
        &self,
        request: Request<TurnRequest>,
    ) -> Result<Response<Self::RunTurnStream>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                    TurnStreamItem {
                        item: Some(protocol::turn_stream_item::Item::Error(error)),
                    },
                )]))))
            }
        };
        let turn = match request.turn.as_ref() {
            Some(turn) => turn,
            None => {
                let error = safe_error(
                    request_id,
                    "malformed_request",
                    "turn binding is required",
                    "turn",
                    false,
                );
                return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                    TurnStreamItem {
                        item: Some(protocol::turn_stream_item::Item::Error(error)),
                    },
                )]))));
            }
        };
        let session = match turn.session.as_ref() {
            Some(session) => session,
            None => {
                let error = safe_error(
                    request_id,
                    "malformed_request",
                    "session binding is required",
                    "turn",
                    false,
                );
                return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                    TurnStreamItem {
                        item: Some(protocol::turn_stream_item::Item::Error(error)),
                    },
                )]))));
            }
        };
        let Some(runtime) = session.runtime.as_ref() else {
            let error = safe_error(
                request_id,
                "malformed_request",
                "runtime binding is required",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        };
        if turn.run_id.is_empty()
            || turn.run_id.len() > 128
            || turn.turn_id.is_empty()
            || turn.turn_id.len() > 128
            || !owner_binding_matches(runtime.owner.as_ref(), owner)
        {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn binding is malformed",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        let Some(mode) = driver_mode(request.mode) else {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn interaction mode is invalid",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        };
        if request.prompt_json.len() > 1024 * 1024 || request.driver_config_json.len() > 1024 * 1024
        {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn payload exceeds the bounded limit",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        if (!request.transcript_sha256.is_empty() && request.transcript_sha256.len() != 32)
            || (!request.plan_sha256.is_empty() && request.plan_sha256.len() != 32)
        {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn authority digest is malformed",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        if !request.prompt_sha256.is_empty()
            && (request.prompt_sha256.len() != 32
                || Sha256::digest(&request.prompt_json).as_slice() != request.prompt_sha256)
        {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn prompt digest does not match",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        let mut payload = if request.prompt_json.is_empty() {
            serde_json::json!({})
        } else {
            match serde_json::from_slice::<serde_json::Value>(&request.prompt_json) {
                Ok(value) if value.is_object() => value,
                _ => {
                    let error = safe_error(
                        request_id,
                        "malformed_request",
                        "turn prompt must be a JSON object",
                        "turn",
                        false,
                    );
                    return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                        TurnStreamItem {
                            item: Some(protocol::turn_stream_item::Item::Error(error)),
                        },
                    )]))));
                }
            }
        };
        if payload.get("mode").is_some_and(|value| value.as_str() != Some(mode)) {
            let error = safe_error(
                request_id,
                "malformed_request",
                "turn prompt interaction mode does not match its binding",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(TurnStreamItem {
                item: Some(protocol::turn_stream_item::Item::Error(error)),
            })]))));
        }
        payload["mode"] = json!(mode);
        let session_key = format!("{}\u{1f}{}", runtime.runtime_id, session.session_id);
        let sessions = self
            .sessions
            .lock()
            .map_err(|_| Status::internal("session registry unavailable"))?;
        if !sessions.contains_key(&session_key) {
            let error = safe_error(
                request_id,
                "stale_session",
                "turn session is not current",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        if sessions.get(&session_key).map(|entry| &entry.binding) != Some(session) {
            let error = safe_error(
                request_id,
                "stale_session",
                "turn session binding is not current",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        }
        drop(sessions);
        let runtimes = self
            .runtimes
            .lock()
            .map_err(|_| Status::internal("runtime registry unavailable"))?;
        let Some(entry) = runtimes.values().find(|entry| entry.binding == *runtime && !entry.retiring) else {
            let error = safe_error(
                request_id,
                "stale_generation",
                "turn runtime is not current",
                "turn",
                false,
            );
            return Ok(Response::new(Box::pin(tokio_stream::iter(vec![Ok(
                TurnStreamItem {
                    item: Some(protocol::turn_stream_item::Item::Error(error)),
                },
            )]))));
        };
        let handle = entry.handle.clone();
        drop(runtimes);
        let (sender, receiver) = tokio::sync::mpsc::channel(32);
        let publisher = TurnPublisher {
            sessions: self.sessions.clone(),
            session: session.clone(),
            session_key,
            run_id: turn.run_id.clone(),
            turn_id: turn.turn_id.clone(),
            request_id,
            sender,
            error_sent: Arc::new(AtomicBool::new(false)),
        };
        tokio::task::spawn_blocking(move || {
            let mut offsets = BTreeMap::new();
            let events = publisher.clone();
            let result = handle.submit_turn(
                publisher.session.session_id.clone(),
                payload,
                publisher.run_id.clone(),
                publisher.turn_id.clone(),
                Box::new(
                    move |response| {
                        if response.event.as_deref() == Some("file_read_request") {
                            return events.file_read(response);
                        }
                        if response.event.as_deref() == Some("permission_request") {
                            return events.permission(response);
                        }
                        match relay_driver_event(response, &mut offsets) {
                        Ok(payload) => events.publish(&payload),
                        Err(message) => {
                            events.error("driver_protocol_error", message, "driver", false);
                            false
                        }
                        }
                    },
                ),
            );
            match result {
                Ok(response) if response.ok => {
                    match response.event.as_deref().unwrap_or_default() {
                        "turn_completed" | "turn_cancelled" | "turn_failed" => {
                            match relay_driver_event(response, &mut BTreeMap::new()) {
                                Ok(payload) => {
                                    publisher.publish(&payload);
                                }
                                Err(message) => publisher.error(
                                    "driver_protocol_error",
                                    message,
                                    "driver",
                                    false,
                                ),
                            }
                        }
                        _ => {
                            publisher.publish_payload(response.payload.as_ref());
                        }
                    }
                }
                Ok(response) => match response.error {
                    Some(error) => {
                        publisher.error(&error.code, &error.safe_message, "driver", error.retryable)
                    }
                    None => publisher.error(
                        "driver_protocol_error",
                        "driver rejected the turn",
                        "driver",
                        false,
                    ),
                },
                Err(ActorError::DriverNotAttached) => publisher.error(
                    "not_ready",
                    "driver process is not attached",
                    "driver",
                    true,
                ),
                Err(ActorError::TurnAlreadyAdmitted) => publisher.error(
                    "turn_already_admitted",
                    "turn already admitted; attach to semantic replay",
                    "admission",
                    false,
                ),
                Err(
                    ActorError::QueueFull
                    | ActorError::TurnCapacity
                    | ActorError::Retired
                    | ActorError::Draining,
                ) => publisher.error(
                    "turn_admission_unavailable",
                    "runtime cannot admit the turn",
                    "admission",
                    false,
                ),
                Err(_) => publisher.error(
                    "turn_outcome_unknown",
                    "driver turn outcome could not be confirmed",
                    "driver",
                    false,
                ),
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(receiver),
        )))
    }

    async fn activate_driver_callback(
        &self,
        request: Request<ActivateDriverCallbackRequest>,
    ) -> Result<Response<ActivateDriverCallbackResponse>, Status> {
        let request = request.into_inner();
        let (owner, request_id) = match request_meta(request.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(ActivateDriverCallbackResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(error),
                    ..Default::default()
                }));
            }
        };
        let binding = match request.runtime.as_ref() {
            Some(binding) => binding,
            None => {
                return Ok(Response::new(ActivateDriverCallbackResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(safe_error(
                        request_id,
                        "malformed_request",
                        "runtime binding is required",
                        "runtime_actor",
                        false,
                    )),
                    ..Default::default()
                }));
            }
        };
        let bound_owner = binding.owner.as_ref();
        if !owner_binding_matches(bound_owner, owner)
            || binding.runtime_id.is_empty()
            || binding.epoch.len() != 16
            || binding.fingerprint.len() != 32
        {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "stale_generation",
                    "runtime binding is not current",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        if request.callback_registration_id.len() != 32
            || !request
                .callback_registration_id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            || request.driver_pid == 0
            || request.driver_start_token.is_empty()
            || request.callback_endpoint.is_empty()
            || request.callback_endpoint.len() > 512
            || request.callback_endpoint.contains('\0')
            || request.callback_nonce.len() != 32
            || request.callback_binding_sha256.len() != 32
        {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "callback binding is malformed",
                    "driver",
                    false,
                )),
                ..Default::default()
            }));
        }
        let runtimes = self
            .runtimes
            .lock()
            .map_err(|_| Status::internal("runtime registry unavailable"))?;
        let entry = runtimes
            .values()
            .find(|entry| entry.binding.runtime_id == binding.runtime_id);
        let Some(entry) = entry else {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "stale_generation",
                    "runtime binding is not current",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        };
        if entry.binding != *binding {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "stale_generation",
                    "runtime binding is not current",
                    "runtime_actor",
                    false,
                )),
                ..Default::default()
            }));
        }
        if entry.driver_pid == 0 {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "not_ready",
                    "driver process is not attached",
                    "driver",
                    true,
                )),
                ..Default::default()
            }));
        }
        if entry.driver_pid != request.driver_pid
            || entry.driver_start_token != request.driver_start_token
            || entry.callback_registration_id != request.callback_registration_id
        {
            return Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "stale_generation",
                    "driver identity is not current",
                    "driver",
                    false,
                )),
                ..Default::default()
            }));
        }
        let handle = entry.handle.clone();
        drop(runtimes);
        let payload = json!({
            "registration_id": request.callback_registration_id,
            "callback_endpoint": request.callback_endpoint,
            "callback_nonce": base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(&request.callback_nonce),
            "callback_binding_sha256": hex_bytes(&request.callback_binding_sha256),
        });
        match handle.activate_driver(payload) {
            Ok(response) if response.ok => {
                let mut capabilities = attached_runtime_capabilities();
                capabilities.extend(driver_capabilities(response.payload.as_ref()));
                Ok(Response::new(ActivateDriverCallbackResponse {
                    driver_ready: response
                        .payload
                        .as_ref()
                        .and_then(|payload| payload.get("ready"))
                        .and_then(|value| value.as_bool())
                        .unwrap_or(false),
                    capabilities,
                    ..Default::default()
                }))
            }
            Ok(response) => Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: attached_runtime_capabilities(),
                error: Some(match response.error {
                    Some(error) => safe_error(
                        request_id,
                        &error.code,
                        &error.safe_message,
                        "driver",
                        error.retryable,
                    ),
                    None => safe_error(
                        request_id,
                        "driver_protocol_error",
                        "driver activation rejected",
                        "driver",
                        false,
                    ),
                }),
                ..Default::default()
            })),
            Err(crate::runtime_actor::ActorError::DriverNotAttached) => {
                Ok(Response::new(ActivateDriverCallbackResponse {
                    capabilities: runtime_capabilities(),
                    error: Some(safe_error(
                        request_id,
                        "not_ready",
                        "driver process is not attached",
                        "driver",
                        true,
                    )),
                    ..Default::default()
                }))
            }
            Err(_) => Ok(Response::new(ActivateDriverCallbackResponse {
                capabilities: runtime_capabilities(),
                error: Some(safe_error(
                    request_id,
                    "unavailable",
                    "driver activation is unavailable",
                    "driver",
                    true,
                )),
                ..Default::default()
            })),
        }
    }
}

#[cfg(unix)]
pub async fn serve_unix(
    socket_path: &Path,
    expected_session: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    serve_unix_with_service(socket_path, expected_session, HealthOnlyService::default()).await
}

#[cfg(unix)]
pub async fn serve_unix_with_service(
    socket_path: &Path,
    expected_session: &str,
    service: HealthOnlyService,
) -> Result<(), Box<dyn std::error::Error>> {
    use protocol::agent_supervisor_server::AgentSupervisorServer;
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    use tokio::net::UnixListener;
    use tokio_stream::wrappers::UnixListenerStream;
    use tonic::transport::server::UdsConnectInfo;

    let parent = socket_path
        .parent()
        .ok_or_else(|| "socket path has no parent")?;
    std::fs::create_dir_all(parent)?;
    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
    if socket_path.exists() {
        let metadata = std::fs::symlink_metadata(socket_path)?;
        if !metadata.file_type().is_socket() {
            return Err("refusing to replace non-socket runtime endpoint".into());
        }
        std::fs::remove_file(socket_path)?;
    }
    let listener = UnixListener::bind(socket_path)?;
    std::fs::set_permissions(socket_path, std::fs::Permissions::from_mode(0o600))?;
    let incoming = UnixListenerStream::new(listener);
    if expected_session.is_empty() {
        return Err("supervisor session binding is required".into());
    }
    let session_value: MetadataValue<_> = expected_session.parse()?;
    let expected_uid = nix::unistd::geteuid().as_raw();
    let service = tonic::service::interceptor::InterceptedService::new(
        AgentSupervisorServer::new(service),
        move |request: Request<()>| {
            if request.metadata().get("x-open-clank-session") != Some(&session_value) {
                return Err(Status::unauthenticated("invalid local session binding"));
            }
            let peer_uid = request
                .extensions()
                .get::<UdsConnectInfo>()
                .and_then(|info| info.peer_cred.as_ref())
                .map(|cred| cred.uid());
            if peer_uid != Some(expected_uid) {
                return Err(Status::unauthenticated("invalid local peer identity"));
            }
            Ok(request)
        },
    );
    let result = tonic::transport::Server::builder()
        .add_service(service)
        .serve_with_incoming_shutdown(incoming, shutdown_signal())
        .await;
    let _ = std::fs::remove_file(socket_path);
    result?;
    let _ = schema_sha256();
    Ok(())
}

pub(crate) async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                .expect("SIGTERM handler");
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {},
            _ = terminate.recv() => {},
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(not(unix))]
pub async fn serve_unix(_socket_path: &Path) -> Result<(), Box<dyn std::error::Error>> {
    Err("Unix-domain transport is unavailable on this platform".into())
}

#[cfg(not(unix))]
pub async fn serve_unix_with_service(
    _socket_path: &Path,
    _expected_session: &str,
    _service: HealthOnlyService,
) -> Result<(), Box<dyn std::error::Error>> {
    Err("Unix-domain transport is unavailable on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{
        AckSemanticRequest, ActivateDriverCallbackRequest, AttachSemanticRequest,
        CloseSessionRequest, OpenOwnerRuntimeRequest, OpenSessionRequest, OwnerRef,
        ProtocolVersion, RequestMeta, TurnRequest,
    };
    use tokio_stream::StreamExt;

    #[test]
    fn managed_driver_gets_both_flags_and_only_allowed_keys() {
        let env = driver_environment_for_mode("profile", Some("1".as_ref()));
        assert_eq!(env["OPENCLANK_HOME"], "profile");
        assert_eq!(env["OPENCLANK_NATIVE_DRIVER"], "1");
        assert_eq!(env["OPEN_CLANK_AGENT_NATIVE_MANAGED"], "1");
        assert_eq!(env["OPEN_CLANK_MANAGED"], "1");
        assert_eq!(env.len(), 4);
        assert!(env.keys().all(|key| NATIVE_DRIVER_ENV_KEYS.contains(&key.as_str())));
    }

    #[test]
    fn unmanaged_driver_requires_exact_opt_in_for_managed_flags() {
        for mode in [None, Some("0".as_ref()), Some("true".as_ref())] {
            let env = driver_environment_for_mode("profile", mode);
            assert_eq!(env.len(), 2);
            assert_eq!(env["OPENCLANK_HOME"], "profile");
            assert_eq!(env["OPENCLANK_NATIVE_DRIVER"], "1");
        }
    }

    fn meta(subject_id: &str, request_id: &str) -> RequestMeta {
        RequestMeta {
            protocol: Some(ProtocolVersion {
                major: 1,
                minor: 0,
                schema_sha256: schema_sha256().into_bytes(),
                features: vec!["runtime_actor".into()],
            }),
            request_id: request_id.into(),
            idempotency_key: request_id.into(),
            owner: Some(OwnerRef {
                subject_id: subject_id.into(),
                username: format!("{subject_id}@example.test"),
                auth_generation: 3,
            }),
            deadline_unix_ms: 0,
            authority: Vec::new(),
        }
    }

    #[test]
    fn semantic_grade_filters_without_breaking_sequence_identity() {
        let mut event = SemanticEvent {
            seq: 7,
            op: "text_append".into(),
            entity_kind: "message".into(),
            entity_id: "message-1".into(),
            payload: json!({"text": "hello"}),
            append_offset_utf8_bytes: Some(5),
            ..Default::default()
        };
        let filtered = semantic_event_for_grade(event.clone(), "block").expect("placeholder");
        assert_eq!(filtered.seq, 7);
        assert_eq!(filtered.op, "filtered");
        assert!(filtered.entity_kind.is_empty());
        assert_eq!(filtered.payload, json!({}));
        assert!(filtered.append_offset_utf8_bytes.is_none());
        assert!(semantic_event_for_grade(event.clone(), "off").is_none());
        assert_eq!(semantic_event_for_grade(event.clone(), "delta"), Some(event.clone()));
        event.op = "turn_upsert".into();
        assert_eq!(semantic_event_for_grade(event.clone(), "turn"), Some(event));
    }

    #[test]
    fn driver_event_operations_are_allowlisted_and_append_offsets_are_typed() {
        let owner = OwnerRef {
            subject_id: "subject-events".into(),
            username: "events@example.test".into(),
            auth_generation: 3,
        };
        let session = SessionBinding {
            runtime: Some(RuntimeBinding {
                owner: Some(owner.clone()),
                runtime_id: "runtime-events".into(),
                epoch: vec![1; 16],
                generation: 2,
                fingerprint: vec![2; 32],
                adapter_id: "fixture".into(),
            }),
            session_id: "session-events".into(),
            workspace_id: "workspace-events".into(),
        };
        let unknown = driver_events(
            Some(&json!({
                "events": [{
                    "op": "make_secret",
                    "entity_kind": "message",
                    "entity_id": "m1",
                    "payload": {}
                }]
            })),
            &owner,
            &session,
            "a".repeat(32).as_str(),
            "run-1",
            "turn-1",
        );
        assert_eq!(unknown, Err("driver semantic event operation is not supported"));
        let missing_offset = driver_events(
            Some(&json!({
                "events": [{
                    "op": "text_append",
                    "entity_kind": "message",
                    "entity_id": "m1",
                    "payload": {"text": "hello"}
                }]
            })),
            &owner,
            &session,
            "a".repeat(32).as_str(),
            "run-1",
            "turn-1",
        );
        assert_eq!(
            missing_offset,
            Err("driver text append requires a UTF-8 offset")
        );
    }

    #[tokio::test]
    async fn owner_runtime_rpc_reuses_exact_generation_binding() {
        let service = HealthOnlyService::default();
        let first = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-a", "request-1")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![7; 32],
                expected_generation: 4,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(first.error.is_none());
        assert!(!first.driver_ready);
        let first_binding = first.runtime.clone().expect("binding");
        assert_eq!(first_binding.generation, 4);
        assert_eq!(first_binding.fingerprint, vec![7; 32]);

        let second = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-a", "request-2")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![7; 32],
                expected_generation: 4,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(second.runtime.expect("binding"), first_binding);

        let replacement = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-a", "request-3")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![8; 32],
                expected_generation: 5,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_ne!(
            replacement.runtime.expect("binding").runtime_id,
            first_binding.runtime_id
        );

        let mut new_auth = meta("subject-a", "request-4");
        new_auth.owner.as_mut().expect("owner").auth_generation = 4;
        let auth_replacement = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(new_auth),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![7; 32],
                expected_generation: 4,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_ne!(
            auth_replacement.runtime.expect("binding").runtime_id,
            first_binding.runtime_id
        );
    }

    #[tokio::test]
    async fn owner_retirement_is_scope_bound_and_reopen_has_fresh_epoch() {
        let service = HealthOnlyService::default();
        let open = OpenOwnerRuntimeRequest {
            meta: Some(meta("subject-a", "open")),
            adapter_id: "mimo".into(),
            projection_fingerprint: vec![7; 32],
            expected_generation: 4,
        };
        let binding = service.open_owner_runtime(Request::new(open.clone())).await.unwrap().into_inner().runtime.unwrap();
        let deny = service.retire_owner_runtime(Request::new(protocol::RetireOwnerRuntimeRequest {
            meta: Some(meta("foreign", "foreign-retire")),
            runtime: Some(binding.clone()),
        })).await.unwrap().into_inner();
        assert!(!deny.accepted);
        assert_eq!(deny.error.unwrap().code, "stale_generation");
        let retired = service.retire_owner_runtime(Request::new(protocol::RetireOwnerRuntimeRequest {
            meta: Some(meta("subject-a", "retire")),
            runtime: Some(binding.clone()),
        })).await.unwrap().into_inner();
        assert!(retired.accepted);
        let reopened = service.open_owner_runtime(Request::new(open)).await.unwrap().into_inner().runtime.unwrap();
        assert_ne!(binding.epoch, reopened.epoch);
        assert_ne!(binding.runtime_id, reopened.runtime_id);
    }

    #[tokio::test]
    async fn callback_activation_is_typed_not_ready_until_a_driver_is_attached() {
        let service = HealthOnlyService::default();
        let opened = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-a", "request-1")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![7; 32],
                expected_generation: 4,
            }))
            .await
            .expect("rpc")
            .into_inner();
        let runtime = opened.runtime.expect("binding");
        let response = service
            .activate_driver_callback(Request::new(ActivateDriverCallbackRequest {
                meta: Some(meta("subject-a", "request-2")),
                runtime: Some(runtime.clone()),
                callback_registration_id: "a".repeat(32),
                driver_pid: 42,
                driver_start_token: "start-token".into(),
                callback_endpoint: "/private/callback.sock".into(),
                callback_nonce: vec![9; 32],
                callback_binding_sha256: vec![10; 32],
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(!response.driver_ready);
        let error = response.error.expect("typed error");
        assert_eq!(error.code, "not_ready");
        assert_eq!(error.phase, "driver");
        assert!(error.retryable);
    }

    #[tokio::test]
    async fn session_open_binds_runtime_workspace_and_snapshot_digest() {
        let service = HealthOnlyService::default();
        let opened = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-session", "request-runtime")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![4; 32],
                expected_generation: 2,
            }))
            .await
            .expect("rpc")
            .into_inner();
        let runtime = opened.runtime.expect("runtime");
        let snapshot = br#"{"transcript":[]}"#;
        let snapshot_hash = Sha256::digest(snapshot).to_vec();
        let first = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-session", "request-session")),
                runtime: Some(runtime.clone()),
                session_id: "session-1".into(),
                workspace_id: "workspace-1".into(),
                snapshot_json: snapshot.to_vec(),
                snapshot_sha256: snapshot_hash,
                transcript_revision: 7,
                config_json: br#"{}"#.to_vec(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(first.error.is_none());
        assert_eq!(first.retained_head, 1);
        assert_eq!(first.retained_tail, 1);
        assert_eq!(first.semantic_epoch.len(), 16);
        let binding = first.session.clone().expect("session");
        assert_eq!(binding.workspace_id, "workspace-1");

        let mut stale_auth = meta("subject-session", "request-session-stale-auth");
        stale_auth.owner.as_mut().expect("owner").auth_generation = 4;
        let denied = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(stale_auth),
                runtime: Some(runtime.clone()),
                session_id: "session-stale-auth".into(),
                workspace_id: "workspace-1".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 0,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(denied.error.expect("stale auth error").code, "forbidden");

        let second = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-session", "request-session-2")),
                runtime: Some(runtime),
                session_id: "session-1".into(),
                workspace_id: "workspace-1".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 99,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(second.session.expect("session"), binding);
        assert_eq!(second.semantic_epoch, first.semantic_epoch);
    }

    #[tokio::test]
    async fn session_close_removes_exact_binding_and_is_idempotently_stale_afterward() {
        let service = HealthOnlyService::default();
        let runtime = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-close", "request-runtime")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![6; 32],
                expected_generation: 2,
            }))
            .await
            .expect("rpc")
            .into_inner()
            .runtime
            .expect("runtime");
        let session = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-close", "request-open")),
                runtime: Some(runtime.clone()),
                session_id: "session-close".into(),
                workspace_id: "workspace-close".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 0,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner()
            .session
            .expect("session");
        let closed = service
            .close_session(Request::new(CloseSessionRequest {
                meta: Some(meta("subject-close", "request-close")),
                session: Some(session.clone()),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(closed.error.is_none());
        assert!(closed.closed);

        let stale = service
            .close_session(Request::new(CloseSessionRequest {
                meta: Some(meta("subject-close", "request-close-again")),
                session: Some(session),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(stale.error.expect("stale session").code, "stale_session");
        assert!(!stale.closed);
    }

    #[tokio::test]
    async fn semantic_attach_replays_snapshot_and_reports_epoch_gaps() {
        let service = HealthOnlyService::default();
        let runtime = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-semantic", "request-runtime")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![5; 32],
                expected_generation: 2,
            }))
            .await
            .expect("rpc")
            .into_inner()
            .runtime
            .expect("runtime");
        let snapshot = br#"{"messages":[]}"#;
        let opened = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-semantic", "request-session")),
                runtime: Some(runtime.clone()),
                session_id: "session-semantic".into(),
                workspace_id: "workspace-semantic".into(),
                snapshot_json: snapshot.to_vec(),
                snapshot_sha256: Sha256::digest(snapshot).to_vec(),
                transcript_revision: 1,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let session = opened.session.expect("session");
        let mut stream = service
            .attach_semantic(Request::new(AttachSemanticRequest {
                meta: Some(meta("subject-semantic", "request-attach")),
                session: Some(session.clone()),
                semantic_epoch: opened.semantic_epoch.clone(),
                since_seq: 0,
                grade: "block".into(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let item = stream.next().await.expect("snapshot event").expect("item");
        match item.item.expect("oneof") {
            protocol::semantic_stream_item::Item::Event(event) => {
                assert_eq!(event.seq, 1);
                assert_eq!(event.op, "snapshot_reset");
                assert_eq!(event.payload_json, snapshot);
            }
            protocol::semantic_stream_item::Item::Error(error) => {
                panic!("unexpected error: {error:?}")
            }
        }
        let mut off_stream = service
            .attach_semantic(Request::new(AttachSemanticRequest {
                meta: Some(meta("subject-semantic", "request-off")),
                session: Some(session.clone()),
                semantic_epoch: opened.semantic_epoch.clone(),
                since_seq: 0,
                grade: "off".into(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(off_stream.next().await.is_none());
        let mut gap_stream = service
            .attach_semantic(Request::new(AttachSemanticRequest {
                meta: Some(meta("subject-semantic", "request-gap")),
                session: Some(session.clone()),
                semantic_epoch: opened.semantic_epoch.clone(),
                since_seq: 9,
                grade: "block".into(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let gap = gap_stream.next().await.expect("gap event").expect("item");
        match gap.item.expect("oneof") {
            protocol::semantic_stream_item::Item::Error(error) => {
                assert_eq!(error.code, "malformed_request");
            }
            protocol::semantic_stream_item::Item::Event(_) => panic!("unexpected event"),
        }
        let accepted = service
            .ack_semantic(Request::new(AckSemanticRequest {
                meta: Some(meta("subject-semantic", "request-ack")),
                session: Some(session.clone()),
                semantic_epoch: opened.semantic_epoch.clone(),
                highest_contiguous_seq: 1,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(accepted.error.is_none());
        assert_eq!(accepted.accepted_seq, 1);
        let ahead = service
            .ack_semantic(Request::new(AckSemanticRequest {
                meta: Some(meta("subject-semantic", "request-ack-ahead")),
                session: Some(session),
                semantic_epoch: opened.semantic_epoch,
                highest_contiguous_seq: 9,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(ahead.error.expect("typed error").code, "malformed_request");
    }

    #[tokio::test]
    async fn run_turn_reaches_actor_and_stays_typed_not_ready_without_driver() {
        let service = HealthOnlyService::default();
        let runtime = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-turn", "request-runtime")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![3; 32],
                expected_generation: 2,
            }))
            .await
            .expect("rpc")
            .into_inner()
            .runtime
            .expect("runtime");
        let session = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-turn", "request-session")),
                runtime: Some(runtime.clone()),
                session_id: "session-turn".into(),
                workspace_id: "workspace-turn".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 0,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner()
            .session
            .expect("session");
        let mut invalid_mode = service
            .run_turn(Request::new(TurnRequest {
                meta: Some(meta("subject-turn", "request-invalid-mode")),
                turn: Some(protocol::TurnBinding {
                    session: Some(session.clone()),
                    run_id: "run-invalid".into(),
                    turn_id: "turn-invalid".into(),
                }),
                mode: 0,
                prompt_json: br#"{"prompt":"hello"}"#.to_vec(),
                prompt_sha256: Sha256::digest(br#"{"prompt":"hello"}"#).to_vec(),
                transcript_sha256: Vec::new(),
                transcript_revision: 0,
                plan_sha256: Vec::new(),
                plan_revision: 0,
                driver_config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let invalid_mode_item = invalid_mode
            .next()
            .await
            .expect("invalid mode result")
            .expect("item");
        match invalid_mode_item.item.expect("oneof") {
            protocol::turn_stream_item::Item::Error(error) => {
                assert_eq!(error.code, "malformed_request")
            }
            _ => panic!("invalid mode reached driver"),
        }
        let mut mode_mismatch = service
            .run_turn(Request::new(TurnRequest {
                meta: Some(meta("subject-turn", "request-mode-mismatch")),
                turn: Some(protocol::TurnBinding {
                    session: Some(session.clone()),
                    run_id: "run-mode-mismatch".into(),
                    turn_id: "turn-mode-mismatch".into(),
                }),
                mode: InteractionMode::Plan as i32,
                prompt_json: br#"{"mode":"agent"}"#.to_vec(),
                ..Default::default()
            }))
            .await
            .expect("rpc")
            .into_inner();
        match mode_mismatch.next().await.expect("mode mismatch result").expect("item").item.expect("oneof") {
            protocol::turn_stream_item::Item::Error(error) => {
                assert_eq!(error.code, "malformed_request");
                assert_eq!(error.safe_message, "turn prompt interaction mode does not match its binding");
            }
            _ => panic!("mode mismatch reached driver"),
        }
        let mut invalid_digest = service
            .run_turn(Request::new(TurnRequest {
                meta: Some(meta("subject-turn", "request-invalid-digest")),
                turn: Some(protocol::TurnBinding {
                    session: Some(session.clone()),
                    run_id: "run-invalid-digest".into(),
                    turn_id: "turn-invalid-digest".into(),
                }),
                mode: 3,
                prompt_json: br#"{"prompt":"hello"}"#.to_vec(),
                prompt_sha256: Sha256::digest(br#"{"prompt":"hello"}"#).to_vec(),
                transcript_sha256: vec![7; 31],
                transcript_revision: 1,
                plan_sha256: Vec::new(),
                plan_revision: 0,
                driver_config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let invalid_digest_item = invalid_digest
            .next()
            .await
            .expect("invalid digest result")
            .expect("item");
        match invalid_digest_item.item.expect("oneof") {
            protocol::turn_stream_item::Item::Error(error) => {
                assert_eq!(error.code, "malformed_request")
            }
            _ => panic!("invalid digest reached driver"),
        }
        let mut stream = service
            .run_turn(Request::new(TurnRequest {
                meta: Some(meta("subject-turn", "request-turn")),
                turn: Some(protocol::TurnBinding {
                    session: Some(session),
                    run_id: "run-1".into(),
                    turn_id: "turn-1".into(),
                }),
                mode: 3,
                prompt_json: br#"{"prompt":"hello"}"#.to_vec(),
                prompt_sha256: Sha256::digest(br#"{"prompt":"hello"}"#).to_vec(),
                transcript_sha256: Vec::new(),
                transcript_revision: 0,
                plan_sha256: Vec::new(),
                plan_revision: 0,
                driver_config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        let item = stream.next().await.expect("turn result").expect("item");
        match item.item.expect("oneof") {
            protocol::turn_stream_item::Item::Error(error) => assert_eq!(error.code, "not_ready"),
            _ => panic!("unexpected semantic event"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn native_profiles_are_private_and_bound_to_immutable_owner() {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

        let temp = tempfile::tempdir().expect("temp");
        let root = temp.path().canonicalize().expect("canonical temp").join("native");
        std::fs::DirBuilder::new().mode(0o700).create(&root).expect("root");
        let mut owner = OwnerRef {
            subject_id: "account-a".into(),
            username: "alice".into(),
            auth_generation: 1,
        };
        let first = native_driver_environment(&root, &owner, true).expect("first profile");
        owner.username = "renamed".into();
        assert_eq!(first, native_driver_environment(&root, &owner, true).expect("renamed profile"));
        owner.subject_id = "account-b".into();
        let second = native_driver_environment(&root, &owner, true).expect("second profile");
        assert_ne!(first["OPENCLANK_HOME"], second["OPENCLANK_HOME"]);
        assert_eq!(first["OPENCLANK_NATIVE_DRIVER"], "1");
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).expect("permissions");
        assert!(native_driver_environment(&root, &owner, true).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn configured_driver_is_spawned_attached_and_activated_by_the_actor() {
        use std::path::Path;

        let python = ["/usr/bin/python3", "/opt/homebrew/bin/python3"]
            .into_iter()
            .find(|path| Path::new(path).is_file())
            .expect("python fixture");
        let script = r#"
import json, os, struct
def read_exact(n):
    data = bytearray()
    while len(data) < n:
        part = os.read(3, n-len(data))
        if not part: return None
        data.extend(part)
    return bytes(data)
def send(value):
    body = json.dumps(value, separators=(',', ':')).encode()
    os.write(3, struct.pack('>I', len(body)) + body)
while True:
    header = read_exact(4)
    if header is None: break
    body = read_exact(struct.unpack('>I', header)[0])
    if body is None: break
    request = json.loads(body)
    command = request['command']
    if command == 'hello':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'hello_ack', 'payload': {'ready': False, 'capabilities': {}}})
    elif command == 'activate':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'activated', 'payload': {'callback_ready': True, 'ready': False, 'capabilities': {'semantic_transcript': False}}})
    elif command == 'open_session':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'accepted', 'payload': {'session_open': True}})
    elif command == 'restore_session':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'accepted', 'payload': {'session_restored': True}})
    elif command == 'read_session_messages':
        assert request['session_id'] == 'session-driver'
        assert request['payload'] == {'limit': 1}
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'accepted', 'payload': {'messages': [{'id': 'msg_fixture', 'role': 'assistant', 'text': ['fixture text'], 'created_unix_ms': 10, 'truncated': False}], 'next_cursor': 'msg_fixture'}})
    elif command == 'submit_turn' and request['payload'].get('stream'):
        envelope = {'schema_version': 1, 'request_id': request['request_id'], 'ok': True}
        identity = {key: request[key] for key in ('session_id', 'run_id', 'turn_id')}
        send({**envelope, 'event': 'accepted', 'payload': {'stream': True}})
        for sequence, text in enumerate(('α', 'B'), 1):
            send({**envelope, 'event': 'turn_delta', 'payload': {**identity, 'sequence': sequence, 'part_id': 'part', 'kind': 'text', 'text': text}})
        send({**envelope, 'event': 'turn_completed', 'payload': {**identity, 'sequence': 3}})
    elif command == 'submit_turn':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'accepted', 'payload': {'events': [{'op': 'message_upsert', 'entity_kind': 'message', 'entity_id': request['turn_id'], 'payload': {'text': 'fixture event'}}]}})
    elif command == 'shutdown':
        send({'schema_version': 1, 'request_id': request['request_id'], 'ok': True, 'event': 'shutdown_ack', 'payload': {'closed': True}})
        break
"#;
        let service = HealthOnlyService::with_driver_launch(DriverLaunchSpec {
            program: python.into(),
            args: vec!["-c".into(), script.into()],
            cwd: "/tmp".into(),
        });
        let opened = service
            .open_owner_runtime(Request::new(OpenOwnerRuntimeRequest {
                meta: Some(meta("subject-driver", "request-driver")),
                adapter_id: "mimo".into(),
                projection_fingerprint: vec![6; 32],
                expected_generation: 9,
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(opened.error.is_none());
        assert!(opened.driver_pid > 0);
        assert!(!opened.driver_start_token.is_empty());
        assert_eq!(opened.callback_registration_id.len(), 32);
        assert!(opened
            .capabilities
            .iter()
            .any(|capability| capability.name == "driver" && capability.supported));
        let runtime = opened.runtime.expect("binding");
        let session = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-driver", "request-session")),
                runtime: Some(runtime.clone()),
                session_id: "session-driver".into(),
                workspace_id: "workspace-driver".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 0,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner()
            .session
            .expect("session");
        let activated = service
            .activate_driver_callback(Request::new(ActivateDriverCallbackRequest {
                meta: Some(meta("subject-driver", "request-activate")),
                runtime: Some(runtime.clone()),
                callback_registration_id: opened.callback_registration_id,
                driver_pid: opened.driver_pid,
                driver_start_token: opened.driver_start_token,
                callback_endpoint: "/tmp/callback.sock".into(),
                callback_nonce: vec![8; 32],
                callback_binding_sha256: vec![9; 32],
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(activated.error.is_none());
        assert!(!activated.driver_ready);
        assert!(activated
            .capabilities
            .iter()
            .any(|capability| capability.name == "semantic_transcript" && !capability.supported));
        let page = service
            .read_session_messages(Request::new(protocol::ReadSessionMessagesRequest {
                meta: Some(meta("subject-driver", "request-page")),
                session: Some(session.clone()),
                limit: 1,
                before: String::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(page.error.is_none());
        assert_eq!(page.next_cursor, "msg_fixture");
        assert_eq!(page.messages[0].text, ["fixture text"]);
        assert_eq!(
            page.messages[0].role,
            protocol::session_text_message::Role::Assistant as i32
        );
        let foreign = service
            .read_session_messages(Request::new(protocol::ReadSessionMessagesRequest {
                meta: Some(meta("other-owner", "request-foreign-page")),
                session: Some(session.clone()),
                limit: 1,
                before: String::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert_eq!(foreign.error.expect("cross-owner rejection").code, "stale_session");
        assert!(foreign.messages.is_empty());
        let reopened = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-driver", "request-session-reopen")),
                runtime: Some(runtime.clone()),
                session_id: "session-driver".into(),
                workspace_id: "workspace-driver".into(),
                snapshot_json: Vec::new(),
                snapshot_sha256: Vec::new(),
                transcript_revision: 1,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(reopened.error.is_none());
        assert_eq!(reopened.session.expect("reopened").session_id, "session-driver");
        let restore_snapshot = br#"{"messages":[]}"#;
        let restored = service
            .open_session(Request::new(OpenSessionRequest {
                meta: Some(meta("subject-driver", "request-session-restore")),
                runtime: Some(runtime.clone()),
                session_id: "session-driver".into(),
                workspace_id: "workspace-driver".into(),
                snapshot_json: restore_snapshot.to_vec(),
                snapshot_sha256: Sha256::digest(restore_snapshot).to_vec(),
                transcript_revision: 2,
                config_json: Vec::new(),
            }))
            .await
            .expect("rpc")
            .into_inner();
        assert!(restored.error.is_none());
        let mut request = TurnRequest {
            meta: Some(meta("subject-driver", "request-turn")),
            turn: Some(protocol::TurnBinding {
                session: Some(session),
                run_id: "run-driver".into(),
                turn_id: "turn-driver".into(),
            }),
            mode: 3,
            prompt_json: br#"{"prompt":"hello"}"#.to_vec(),
            prompt_sha256: Sha256::digest(br#"{"prompt":"hello"}"#).to_vec(),
            transcript_sha256: Vec::new(),
            transcript_revision: 0,
            plan_sha256: Vec::new(),
            plan_revision: 0,
            driver_config_json: Vec::new(),
        };
        let mut turn = service
            .run_turn(Request::new(request.clone()))
            .await
            .expect("rpc")
            .into_inner();
        let result = turn.next().await.expect("turn result").expect("item");
        match result.item.expect("oneof") {
            protocol::turn_stream_item::Item::Event(event) => {
                assert_eq!(event.op, "message_upsert");
                assert_eq!(event.entity_id, "turn-driver");
                assert_eq!(event.seq, 1);
            }
            protocol::turn_stream_item::Item::Error(error) => panic!("unexpected error: {error:?}"),
            _ => panic!("unexpected callback"),
        }
        let mut duplicate = service
            .run_turn(Request::new(request.clone()))
            .await
            .expect("duplicate response")
            .into_inner();
        let item = duplicate
            .next()
            .await
            .expect("duplicate item")
            .expect("item");
        assert!(matches!(
            item.item.expect("duplicate oneof"),
            protocol::turn_stream_item::Item::Error(error) if error.code == "turn_already_admitted" && !error.retryable
        ));
        assert!(duplicate.next().await.is_none());

        let binding = request.turn.as_mut().expect("turn binding");
        binding.turn_id = "turn-stream".into();
        request.prompt_json = br#"{"stream":true}"#.to_vec();
        request.prompt_sha256 = Sha256::digest(&request.prompt_json).to_vec();
        let stable_session = binding.session.clone();
        let mut stream = service
            .run_turn(Request::new(request))
            .await
            .expect("stream response")
            .into_inner();
        let first = stream
            .next()
            .await
            .expect("first delta")
            .expect("stream item");
        assert!(matches!(first.item,
            Some(protocol::turn_stream_item::Item::Event(event))
            if event.op == "text_append" && event.seq == 2));
        drop(stream);

        let foreign_cancel = service
            .cancel_turn(Request::new(protocol::CancelTurnRequest {
                meta: Some(meta("foreign-subject", "foreign-cancel")),
                turn: Some(protocol::TurnBinding {
                    session: stable_session.clone(),
                    run_id: "run-driver".into(),
                    turn_id: "turn-stream".into(),
                }),
            }))
            .await
            .expect("cancel response")
            .into_inner();
        assert!(!foreign_cancel.accepted);
        assert_eq!(foreign_cancel.error.expect("cancel failure").code, "stale_turn");

        let mut replayed = false;
        for _ in 0..50 {
            let replay = service
                .attach_semantic(Request::new(protocol::AttachSemanticRequest {
                    meta: Some(meta("subject-driver", "request-replay")),
                    session: stable_session.clone(),
                    semantic_epoch: restored.semantic_epoch.clone(),
                    since_seq: 2,
                    grade: "delta".into(),
                }))
                .await
                .expect("replay response")
                .into_inner();
            let items = replay.collect::<Vec<_>>().await;
            if items.len() == 2 {
                let operations = items
                    .into_iter()
                    .map(|item| match item.expect("replay item").item {
                        Some(protocol::semantic_stream_item::Item::Event(event)) => {
                            (event.op, event.seq, event.append_offset_utf8_bytes)
                        }
                        _ => panic!("unexpected replay error"),
                    })
                    .collect::<Vec<_>>();
                assert_eq!(
                    operations,
                    vec![("text_append".into(), 3, 2), ("run_completed".into(), 4, 0)]
                );
                replayed = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(
            replayed,
            "disconnected stream did not retain its terminal result"
        );
    }
}
