//! Private framed host transport for the supervisor's typed operations.

use std::io;
#[cfg(unix)]
use std::os::unix::fs::{FileTypeExt, PermissionsExt};
#[cfg(unix)]
use std::path::Path;
#[cfg(unix)]
use std::sync::Arc;
use std::time::Duration;

use prost::Message;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
#[cfg(unix)]
use tokio::net::{UnixListener, UnixStream};
#[cfg(unix)]
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_stream::StreamExt;
use tonic::Request;

use crate::protocol::agent_supervisor_server::AgentSupervisor;
use crate::protocol::host_bus_reply::Outcome;
use crate::protocol::host_bus_request::Operation;
use crate::protocol::{HostBusReply, HostBusRequest, SupervisorError};
#[cfg(unix)]
use crate::server::shutdown_signal;
use crate::server::HealthOnlyService;

const VERSION: u32 = 1;
const PREFACE: &[u8; 4] = b"OCB1";
const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_HANDLES: usize = 64;
const FRAME_TIMEOUT: Duration = Duration::from_secs(10);

#[cfg(unix)]
pub async fn serve(
    socket_path: &Path,
    expected_session: &str,
    service: HealthOnlyService,
) -> io::Result<()> {
    if expected_session.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "missing session binding",
        ));
    }
    let parent = socket_path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "missing socket parent"))?;
    std::fs::create_dir_all(parent)?;
    std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700)).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("set supervisor runtime directory permissions: {e}"),
        )
    })?;
    match std::fs::symlink_metadata(socket_path) {
        Ok(metadata) if metadata.file_type().is_socket() => std::fs::remove_file(socket_path)?,
        Ok(_) => {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "non-socket endpoint",
            ))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }

    let listener = UnixListener::bind(socket_path)
        .map_err(|e| io::Error::new(e.kind(), format!("bind supervisor socket: {e}")))?;
    let result = async {
        std::fs::set_permissions(socket_path, std::fs::Permissions::from_mode(0o600)).map_err(
            |e| io::Error::new(e.kind(), format!("set supervisor socket permissions: {e}")),
        )?;
        let expected_uid = nix::unistd::geteuid().as_raw();
        let binding: Arc<str> = Arc::from(expected_session);
        let mut handles = JoinSet::new();
        let shutdown = shutdown_signal();
        tokio::pin!(shutdown);
        loop {
            let (stream, _) = tokio::select! {
                _ = &mut shutdown => {
                    handles.shutdown().await;
                    return Ok(());
                },
                _ = handles.join_next(), if !handles.is_empty() => continue,
                accepted = listener.accept() => accepted?,
            };
            if handles.len() == MAX_HANDLES
                || stream.peer_cred().map(|credential| credential.uid()).ok() != Some(expected_uid)
            {
                continue;
            }
            let service = service.clone();
            let binding = binding.clone();
            handles.spawn(async move {
                let _ = unix_connection(stream, &binding, &service).await;
            });
        }
    }
    .await;
    let _ = std::fs::remove_file(socket_path);
    result
}

#[cfg(unix)]
async fn unix_connection(
    socket: UnixStream,
    binding: &str,
    service: &HealthOnlyService,
) -> io::Result<()> {
    let (reader, writer) = socket.into_split();
    connection(reader, writer, binding, service).await
}

pub(crate) async fn connection(
    mut reader: impl AsyncRead + Unpin,
    mut writer: impl AsyncWrite + Unpin,
    binding: &str,
    service: &HealthOnlyService,
) -> io::Result<()> {
    timeout(FRAME_TIMEOUT, writer.write_all(PREFACE)).await??;
    let mut last_call = 0;
    loop {
        let first = if last_call == 0 {
            timeout(FRAME_TIMEOUT, reader.read_u8()).await??
        } else {
            match reader.read_u8().await {
                Ok(byte) => byte,
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(()),
                Err(error) => return Err(error),
            }
        };
        let request = timeout(FRAME_TIMEOUT, read_request(&mut reader, first)).await??;
        let id = request.call_id;
        let rejection = if request.session_binding != binding {
            Some(("unauthenticated", "invalid local session binding"))
        } else if request.version != VERSION {
            Some(("incompatible_peer", "unsupported host bus version"))
        } else if id <= last_call {
            Some(("invalid_call_id", "host bus call ID must increase"))
        } else if request.operation.is_none() {
            Some(("unsupported_operation", "unknown supervisor operation"))
        } else {
            None
        };
        if let Some((code, message)) = rejection {
            return write_reply(&mut writer, id, true, Some(bus_error(id, code, message))).await;
        }
        last_call = id;
        let operation = request.operation.expect("operation was checked");
        let streaming = matches!(
            operation,
            Operation::AttachSemantic(_) | Operation::RunTurn(_)
        );
        // Once a call starts the peer may close it to cancel. A second call
        // on a busy connection is invalid. Streaming calls own their handle.
        tokio::select! {
            biased;
            result = dispatch(service, &mut writer, id, operation) => result?,
            _ = reader.read_u8() => return Ok(()),
        }
        if streaming {
            return Ok(());
        }
    }
}

async fn read_request(
    reader: &mut (impl AsyncRead + Unpin),
    first: u8,
) -> io::Result<HostBusRequest> {
    let mut header = [first, 0, 0, 0];
    reader.read_exact(&mut header[1..]).await?;
    let size = u32::from_be_bytes(header) as usize;
    if !(1..=MAX_FRAME_BYTES).contains(&size) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid host bus length",
        ));
    }
    let mut frame = vec![0; size];
    reader.read_exact(&mut frame).await?;
    HostBusRequest::decode(frame.as_slice())
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))
}

fn bus_error(id: u64, code: &str, message: &str) -> Outcome {
    Outcome::Error(SupervisorError {
        code: code.into(),
        safe_message: message.into(),
        phase: "host_bus".into(),
        request_id: id.to_string(),
        retryable: false,
    })
}

async fn write_reply(
    writer: &mut (impl AsyncWrite + Unpin),
    id: u64,
    terminal: bool,
    outcome: Option<Outcome>,
) -> io::Result<()> {
    let reply = HostBusReply {
        version: VERSION,
        call_id: id,
        terminal,
        outcome,
    };
    let size = reply.encoded_len();
    if size > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "oversized host bus reply",
        ));
    }
    let mut frame = Vec::with_capacity(4 + size);
    frame.extend_from_slice(&(size as u32).to_be_bytes());
    reply.encode(&mut frame).map_err(io::Error::other)?;
    timeout(FRAME_TIMEOUT, writer.write_all(&frame)).await?
}

async fn dispatch(
    service: &HealthOnlyService,
    writer: &mut (impl AsyncWrite + Unpin),
    id: u64,
    operation: Operation,
) -> io::Result<()> {
    macro_rules! unary {
        ($method:ident, $request:ident, $response:ident) => {
            service
                .$method(Request::new($request))
                .await
                .map(|reply| Some(Outcome::$response(reply.into_inner())))
        };
    }

    macro_rules! stream {
        ($method:ident, $request:ident, $response:ident) => {{
            match service.$method(Request::new($request)).await {
                Ok(reply) => {
                    let mut items = reply.into_inner();
                    loop {
                        match items.next().await {
                            Some(Ok(item)) => {
                                write_reply(writer, id, false, Some(Outcome::$response(item)))
                                    .await?;
                            }
                            Some(Err(status)) => break Err(status),
                            None => break Ok(None),
                        }
                    }
                }
                Err(status) => Err(status),
            }
        }};
    }

    let result = match operation {
        Operation::Negotiate(request) => unary!(negotiate, request, Negotiate),
        Operation::Health(request) => unary!(health, request, Health),
        Operation::OpenOwnerRuntime(request) => {
            unary!(open_owner_runtime, request, OpenOwnerRuntime)
        }
        Operation::ActivateDriverCallback(request) => {
            unary!(activate_driver_callback, request, ActivateDriverCallback)
        }
        Operation::OpenSession(request) => unary!(open_session, request, OpenSession),
        Operation::CloseSession(request) => unary!(close_session, request, CloseSession),
        Operation::AttachSemantic(request) => stream!(attach_semantic, request, AttachSemantic),
        Operation::AckSemantic(request) => unary!(ack_semantic, request, AckSemantic),
        Operation::RunTurn(request) => stream!(run_turn, request, RunTurn),
        #[cfg(unix)]
        Operation::PrepareWarmDriver(request) => {
            unary!(prepare_warm_driver, request, PrepareWarmDriver)
        }
        #[cfg(unix)]
        Operation::RetireWarmDriver(request) => {
            unary!(retire_warm_driver, request, RetireWarmDriver)
        }
        #[cfg(not(unix))]
        Operation::PrepareWarmDriver(_) | Operation::RetireWarmDriver(_) => Err(
            tonic::Status::unimplemented("warm driver is unavailable on this platform"),
        ),
        Operation::CancelTurn(request) => unary!(cancel_turn, request, CancelTurn),
        Operation::ResolveNativeQuestion(request) => {
            unary!(resolve_native_question, request, ResolveNativeQuestion)
        }
        Operation::ResolveNativeFileRead(request) => {
            unary!(resolve_native_file_read, request, ResolveNativeFileRead)
        }
        Operation::ResolveNativePermission(request) => {
            unary!(resolve_native_permission, request, ResolveNativePermission)
        }
        Operation::ActorInput(request) => unary!(actor_input, request, ActorInput),
        Operation::ReadToolRoster(request) => unary!(read_tool_roster, request, ReadToolRoster),
        Operation::RetireOwnerRuntime(request) => {
            unary!(retire_owner_runtime, request, RetireOwnerRuntime)
        }
        Operation::ReadSessionMessages(request) => {
            unary!(read_session_messages, request, ReadSessionMessages)
        }
    };
    let outcome =
        result.unwrap_or_else(|status| Some(bus_error(id, "operation_failed", status.message())));
    write_reply(writer, id, true, outcome).await
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::protocol::{AttachSemanticRequest, HealthRequest};

    async fn call(
        stream: &mut UnixStream,
        version: u32,
        id: u64,
        binding: &str,
        operation: Operation,
    ) -> HostBusReply {
        let request = HostBusRequest {
            version,
            call_id: id,
            session_binding: binding.into(),
            operation: Some(operation),
        }
        .encode_to_vec();
        stream.write_u32(request.len() as u32).await.unwrap();
        stream.write_all(&request).await.unwrap();
        read_reply(stream).await
    }

    async fn read_reply(stream: &mut UnixStream) -> HostBusReply {
        let length = stream.read_u32().await.unwrap() as usize;
        let mut reply = vec![0; length];
        stream.read_exact(&mut reply).await.unwrap();
        HostBusReply::decode(reply.as_slice()).unwrap()
    }

    #[tokio::test]
    async fn control_handle_binds_version_identity_and_call_order() {
        let (server, mut client) = UnixStream::pair().unwrap();
        let server = tokio::spawn(async move {
            unix_connection(server, "fixture-binding", &HealthOnlyService::default()).await
        });
        let mut preface = [0; 4];
        client.read_exact(&mut preface).await.unwrap();
        assert_eq!(&preface, PREFACE);
        for id in [1, 2] {
            let reply = call(
                &mut client,
                VERSION,
                id,
                "fixture-binding",
                Operation::Health(HealthRequest {}),
            )
            .await;
            assert_eq!(
                (reply.version, reply.call_id, reply.terminal),
                (VERSION, id, true)
            );
            assert!(matches!(reply.outcome, Some(Outcome::Health(_))));
        }
        let reply = call(
            &mut client,
            VERSION + 1,
            3,
            "fixture-binding",
            Operation::Health(HealthRequest {}),
        )
        .await;
        assert!(
            matches!(reply.outcome, Some(Outcome::Error(error)) if error.code == "incompatible_peer")
        );
        assert!(reply.terminal);
        server.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn stream_handle_ends_with_a_single_terminal_frame() {
        let (server, mut client) = UnixStream::pair().unwrap();
        let server = tokio::spawn(async move {
            unix_connection(server, "fixture-binding", &HealthOnlyService::default()).await
        });
        let mut preface = [0; 4];
        client.read_exact(&mut preface).await.unwrap();
        assert_eq!(&preface, PREFACE);
        let reply = call(
            &mut client,
            VERSION,
            1,
            "fixture-binding",
            Operation::AttachSemantic(AttachSemanticRequest::default()),
        )
        .await;
        assert!(
            matches!(reply.outcome, Some(Outcome::AttachSemantic(item)) if matches!(item.item, Some(crate::protocol::semantic_stream_item::Item::Error(_))))
        );
        assert!(!reply.terminal);
        let terminal = read_reply(&mut client).await;
        assert_eq!(
            (terminal.version, terminal.call_id, terminal.terminal),
            (VERSION, 1, true)
        );
        assert!(terminal.outcome.is_none());
        assert!(client.read_u8().await.is_err());
        server.await.unwrap().unwrap();
    }
}
