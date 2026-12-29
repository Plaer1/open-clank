//! Private duplex control pipe for one launched Windows driver.

use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::{Child, Command, Stdio};
use std::ptr::null_mut;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use tokio::net::windows::named_pipe::NamedPipeServer;
use tokio::runtime::{Builder, Runtime};
use windows_sys::Win32::Security::Cryptography::{
    BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::GetNamedPipeClientProcessId;
use windows_sys::Win32::System::SystemInformation::GetWindowsDirectoryW;

use crate::driver_control::DriverControlError;
use crate::process::SpawnSpec;
use crate::windows_host_pipe::{create_pipe, current_user_acl};

const CONTROL_TIMEOUT: Duration = Duration::from_secs(10);
static IO_RUNTIME: OnceLock<io::Result<Runtime>> = OnceLock::new();

fn driver_io_runtime() -> io::Result<&'static Runtime> {
    IO_RUNTIME
        .get_or_init(|| {
            Builder::new_multi_thread()
                .worker_threads(1)
                .enable_all()
                .build()
        })
        .as_ref()
        .map_err(|error| io::Error::other(error.to_string()))
}

pub(crate) fn random_binding() -> io::Result<String> {
    let mut random = [0u8; 32];
    let status = unsafe {
        BCryptGenRandom(
            null_mut(),
            random.as_mut_ptr(),
            random.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status < 0 {
        return Err(io::Error::other("Windows system random source unavailable"));
    }
    Ok(hex::encode(random))
}

pub(crate) struct WindowsControlProcess {
    pub child: Child,
    pub control: WindowsDriverPipe,
    job: Option<OwnedHandle>,
}

impl WindowsControlProcess {
    pub(crate) fn spawn(
        spec: &SpawnSpec,
        allowed_environment: &[&str],
        binding: &str,
    ) -> Result<Self, DriverControlError> {
        spec.validate(allowed_environment)
            .map_err(|error| DriverControlError::Spawn(error.to_string()))?;
        let random = random_binding()?;
        let pipe_name = format!(r"\\.\pipe\openclank-driver-{}", &random[..32]);
        let runtime = driver_io_runtime()?;
        let pipe = {
            let _guard = runtime.enter();
            create_pipe(&pipe_name, &current_user_acl()?, true)?
        };
        let job = new_job()?;
        let mut command = Command::new(&spec.program);
        command
            .args(&spec.args)
            .args(["--control-pipe", &pipe_name])
            .current_dir(&spec.cwd)
            .env_clear()
            .envs(&spec.environment)
            // Windows socket providers locate their system DLLs through SystemRoot.
            .env("SystemRoot", windows_directory()?)
            .env("OPENCLANK_DRIVER_CONTROL_BINDING", binding)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = command.spawn()?;
        let admitted = || {
            if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0
            {
                return Err(io::Error::last_os_error());
            }
            runtime.block_on(async {
                // Cold Windows process creation can outlast a normal pipe exchange.
            tokio::time::timeout(Duration::from_secs(30), async {
                    loop {
                        pipe.connect().await?;
                        let mut pid = 0;
                        if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) }
                            != 0
                            && pid == child.id()
                        {
                            return Ok(());
                        }
                        pipe.disconnect()?;
                    }
                })
                .await
                .map_err(io::Error::other)?
            })
        };
        if let Err(error) = admitted() {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error.into());
        }
        Ok(Self {
            child,
            control: WindowsDriverPipe {
                pipe: Arc::new(pipe),
                runtime,
                read_timeout: Some(CONTROL_TIMEOUT),
                write_timeout: Some(CONTROL_TIMEOUT),
            },
            job: Some(job),
        })
    }

    pub(crate) fn kill_group(&mut self) -> io::Result<()> {
        self.job.take();
        Ok(())
    }

    pub(crate) fn wait(&mut self) -> io::Result<()> {
        let deadline = Instant::now() + Duration::from_secs(3);
        while self.child.try_wait()?.is_none() {
            if Instant::now() >= deadline {
                self.kill_group()?;
                return self.child.wait().map(|_| ());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        Ok(())
    }
}

fn windows_directory() -> io::Result<std::ffi::OsString> {
    let mut path = vec![0u16; 32_768];
    let length = unsafe { GetWindowsDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    if length >= path.len() {
        return Err(io::Error::other(
            "Windows directory path exceeds the OS bound",
        ));
    }
    Ok(std::ffi::OsString::from_wide(&path[..length]))
}

fn new_job() -> io::Result<OwnedHandle> {
    let handle = unsafe { CreateJobObjectW(null_mut(), null_mut()) };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    let job = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

#[derive(Clone)]
pub(crate) struct WindowsDriverPipe {
    pipe: Arc<NamedPipeServer>,
    runtime: &'static Runtime,
    read_timeout: Option<Duration>,
    write_timeout: Option<Duration>,
}

impl WindowsDriverPipe {
    pub(crate) fn try_clone(&self) -> io::Result<Self> {
        Ok(self.clone())
    }
    pub(crate) fn read_timeout(&self) -> io::Result<Option<Duration>> {
        Ok(self.read_timeout)
    }
    pub(crate) fn set_read_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
        self.read_timeout = timeout;
        Ok(())
    }
    pub(crate) fn set_write_timeout(&mut self, timeout: Option<Duration>) -> io::Result<()> {
        self.write_timeout = timeout;
        Ok(())
    }
    pub(crate) fn disconnect(&self) -> io::Result<()> {
        self.pipe.disconnect()
    }
}

impl Read for WindowsDriverPipe {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.runtime.block_on(async {
            let read = async {
                loop {
                    self.pipe.readable().await?;
                    match self.pipe.try_read(buffer) {
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => continue,
                        result => return result,
                    }
                }
            };
            if let Some(limit) = self.read_timeout {
                tokio::time::timeout(limit, read)
                    .await
                    .map_err(io::Error::other)?
            } else {
                read.await
            }
        })
    }
}

impl Write for WindowsDriverPipe {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.runtime.block_on(async {
            let write = async {
                loop {
                    self.pipe.writable().await?;
                    match self.pipe.try_write(buffer) {
                        Err(error) if error.kind() == io::ErrorKind::WouldBlock => continue,
                        result => return result,
                    }
                }
            };
            if let Some(limit) = self.write_timeout {
                tokio::time::timeout(limit, write)
                    .await
                    .map_err(io::Error::other)?
            } else {
                write.await
            }
        })
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
