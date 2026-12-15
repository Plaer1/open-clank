//! Current-user, local-only named pipes for the framed host bus.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::ptr::null_mut;
use std::sync::Arc;

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::task::JoinSet;
use windows_sys::Win32::Foundation::{LocalFree, ERROR_INSUFFICIENT_BUFFER};
use windows_sys::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows_sys::Win32::Security::{
    GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

use crate::host_bus::{connection, MAX_HANDLES};
use crate::server::{shutdown_signal, HealthOnlyService};

const PIPE_PREFIX: &str = r"\\.\pipe\openclank-supervisor-";

pub fn valid_pipe_name(pipe: &str) -> bool {
    pipe.strip_prefix(PIPE_PREFIX).is_some_and(|suffix| {
        suffix.len() == 32
            && suffix
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub async fn serve(pipe: &str, binding: &str, service: HealthOnlyService) -> io::Result<()> {
    if !valid_pipe_name(pipe) || binding.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid local supervisor pipe or binding",
        ));
    }
    let acl = current_user_acl()?;
    let mut incoming = create_pipe(pipe, &acl, true)?;
    let binding: Arc<str> = Arc::from(binding);
    let mut handles = JoinSet::new();
    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);
    loop {
        tokio::select! {
            _ = &mut shutdown => {
                handles.shutdown().await;
                return Ok(());
            },
            _ = handles.join_next(), if !handles.is_empty() => continue,
            accepted = incoming.connect(), if handles.len() < MAX_HANDLES => accepted?,
        }
        let stream = std::mem::replace(&mut incoming, create_pipe(pipe, &acl, false)?);
        let service = service.clone();
        let binding = binding.clone();
        handles.spawn(async move {
            let (reader, writer) = tokio::io::split(stream);
            let _ = connection(reader, writer, &binding, &service).await;
        });
    }
}

pub(crate) fn create_pipe(
    pipe: &str,
    acl: &LocalAllocation,
    first: bool,
) -> io::Result<NamedPipeServer> {
    let mut attributes = SECURITY_ATTRIBUTES {
        nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: acl.0,
        bInheritHandle: 0,
    };
    // CreateNamedPipe consumes SECURITY_ATTRIBUTES during this call.
    unsafe {
        ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(
                pipe,
                (&mut attributes as *mut SECURITY_ATTRIBUTES).cast(),
            )
    }
}

pub(crate) struct LocalAllocation(*mut c_void);

impl Drop for LocalAllocation {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

pub(crate) fn current_user_acl() -> io::Result<LocalAllocation> {
    user_acl(false)
}

fn user_acl(inheritable: bool) -> io::Result<LocalAllocation> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let _token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut length = 0;
    let initial = unsafe { GetTokenInformation(token, TokenUser, null_mut(), 0, &mut length) };
    if initial != 0 || (length as usize) < std::mem::size_of::<TOKEN_USER>() {
        return Err(io::Error::last_os_error());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) {
        return Err(error);
    }
    // TOKEN_USER and its SID live inside this pointer-aligned buffer.
    let mut storage = vec![0usize; (length as usize).div_ceil(std::mem::size_of::<usize>())];
    if unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            storage.as_mut_ptr().cast(),
            length,
            &mut length,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    let user = unsafe { &*storage.as_ptr().cast::<TOKEN_USER>() };
    let mut sid_text = null_mut();
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut sid_text) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let _sid = LocalAllocation(sid_text.cast());
    let mut sid_length = 0;
    // ConvertSidToStringSidW returns a NUL-terminated wide string.
    while unsafe { *sid_text.add(sid_length) } != 0 {
        sid_length += 1;
    }
    let sid = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(sid_text, sid_length) });
    let flags = if inheritable { "OICI" } else { "" };
    let sddl: Vec<u16> = format!("D:P(A;{flags};GA;;;{sid})")
        .encode_utf16()
        .chain([0])
        .collect();
    let mut descriptor = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            sddl.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(LocalAllocation(descriptor))
}

pub(crate) fn protect_profile_directory(path: &std::path::Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Security::{
        SetFileSecurityW, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
    };
    const REPARSE_POINT: u32 = 0x400;
    for ancestor in path.ancestors().filter(|path| !path.as_os_str().is_empty()) {
        let metadata = std::fs::symlink_metadata(ancestor)?;
        if !metadata.is_dir() || metadata.file_attributes() & REPARSE_POINT != 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "unsafe profile directory",
            ));
        }
    }
    let security = user_acl(true)?;
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    if unsafe {
        SetFileSecurityW(
            name.as_ptr(),
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            security.0,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use prost::Message;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::windows::named_pipe::ClientOptions;

    use crate::protocol::host_bus_reply::Outcome;
    use crate::protocol::host_bus_request::Operation;
    use crate::protocol::{HealthRequest, HostBusReply, HostBusRequest};

    #[tokio::test]
    async fn current_user_pipe_carries_authenticated_health() {
        let name = format!("{PIPE_PREFIX}{:032x}", std::process::id());
        let local_acl = current_user_acl().unwrap();
        let pipe = create_pipe(&name, &local_acl, true).unwrap();
        let mut client = ClientOptions::new().open(&name).unwrap();
        pipe.connect().await.unwrap();
        let server = tokio::spawn(async move {
            let (reader, writer) = tokio::io::split(pipe);
            connection(
                reader,
                writer,
                "fixture-binding",
                &HealthOnlyService::default(),
            )
            .await
        });

        let mut preface = [0; 4];
        client.read_exact(&mut preface).await.unwrap();
        assert_eq!(&preface, b"OCB1");
        for (call_id, binding) in [(1, "fixture-binding"), (2, "wrong-binding")] {
            let request = HostBusRequest {
                version: 1,
                call_id,
                session_binding: binding.into(),
                operation: Some(Operation::Health(HealthRequest {})),
            }
            .encode_to_vec();
            client.write_u32(request.len() as u32).await.unwrap();
            client.write_all(&request).await.unwrap();
            let length = client.read_u32().await.unwrap();
            let mut frame = vec![0; length as usize];
            client.read_exact(&mut frame).await.unwrap();
            let reply = HostBusReply::decode(frame.as_slice()).unwrap();
            assert!(reply.terminal);
            assert_eq!(reply.call_id, call_id);
            if call_id == 1 {
                assert!(matches!(reply.outcome, Some(Outcome::Health(_))));
            } else {
                assert!(
                    matches!(reply.outcome, Some(Outcome::Error(error)) if error.code == "unauthenticated")
                );
            }
        }
        server.await.unwrap().unwrap();
    }
}
