use super::{
    hex_bytes, native_driver_environment, request_meta, runtime_binding, runtime_key, safe_error,
    schema_sha256, DriverLaunchSpec, HealthOnlyService, OwnerRef, RuntimeBinding,
};
use crate::driver_process::{DirectDriverProcess, DriverIdentity, DriverProcessError};
use crate::process::SpawnSpec;
use crate::protocol::{PrepareWarmDriverRequest, RetireWarmDriverRequest, WarmDriverResponse};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, Metadata};
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tonic::{Request, Response, Status};

const IDLE_TTL: Duration = Duration::from_secs(20);
const HELLO_TIMEOUT: Duration = Duration::from_secs(8);
const PRESSURE_INTERVAL: Duration = Duration::from_secs(1);

#[derive(PartialEq, Eq)]
struct LaunchIdentity {
    program: (u64, u64, u64, i64, i64),
    root: (u64, u64, u32, u32),
    profile: Option<(u64, u64, u32, u32)>,
}

impl LaunchIdentity {
    fn read(program: &str, root: &Path, profile: &Path) -> std::io::Result<Self> {
        let id = |meta: Metadata| (meta.dev(), meta.ino(), meta.mode(), meta.uid());
        let program = fs::metadata(program)?;
        let profile = match fs::symlink_metadata(profile) {
            Ok(meta) => Some(id(meta)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        Ok(Self {
            program: (
                program.dev(),
                program.ino(),
                program.len(),
                program.mtime(),
                program.mtime_nsec(),
            ),
            root: id(fs::symlink_metadata(root)?),
            profile,
        })
    }
}

struct LaunchSnapshot {
    program: String,
    root: PathBuf,
    profile: PathBuf,
    identity: LaunchIdentity,
}

impl LaunchSnapshot {
    fn capture(program: &str, root: &Path, profile: &Path) -> std::io::Result<Self> {
        if !native_executable(program) {
            return Err(std::io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            program: program.to_owned(),
            root: root.to_owned(),
            profile: profile.to_owned(),
            identity: LaunchIdentity::read(program, root, profile)?,
        })
    }

    fn is_current(&self) -> bool {
        LaunchIdentity::read(&self.program, &self.root, &self.profile)
            .is_ok_and(|identity| identity == self.identity)
    }
}

struct Reservation {
    owner: OwnerRef,
    key: String,
    launch: LaunchSnapshot,
    deadline: Instant,
    canceled: bool,
    process: Option<DirectDriverProcess>,
}

#[derive(Clone, Default)]
pub(super) struct WarmSlot {
    current: Arc<Mutex<Option<Reservation>>>,
}

impl WarmSlot {
    fn prepare(
        &self,
        owner: OwnerRef,
        key: String,
        launch: LaunchSnapshot,
        start: impl FnOnce() -> Result<DirectDriverProcess, DriverProcessError> + Send + 'static,
    ) -> bool {
        if memory_pressure() {
            return false;
        }
        let deadline = Instant::now() + IDLE_TTL;
        {
            let Ok(mut current) = self.current.lock() else {
                return false;
            };
            if current.is_some() {
                return false;
            }
            *current = Some(Reservation {
                owner,
                key,
                launch,
                deadline,
                canceled: false,
                process: None,
            });
        }

        let weak = Arc::downgrade(&self.current);
        tokio::spawn(async move {
            let launch_slot = weak.clone();
            let mut started = tokio::task::spawn_blocking(move || {
                let current = launch_slot.upgrade()?;
                let can_start = current.lock().ok()?.as_ref().is_some_and(|reservation| {
                    !reservation.canceled && Instant::now() < reservation.deadline
                });
                drop(current);
                can_start.then(start)?.ok()
            })
            .await
            .ok()
            .flatten();
            let Some(current) = weak.upgrade() else {
                return;
            };
            {
                let Ok(mut slot) = current.lock() else { return };
                let Some(reservation) = slot.as_mut() else {
                    return;
                };
                if reservation.canceled
                    || started.is_none()
                    || Instant::now() >= deadline
                    || memory_pressure()
                    || !reservation.launch.is_current()
                {
                    drop(started.take());
                    slot.take();
                    return;
                }
                reservation.process = started;
            }
            drop(current);
            loop {
                tokio::time::sleep(
                    PRESSURE_INTERVAL.min(deadline.saturating_duration_since(Instant::now())),
                )
                .await;
                let Some(current) = weak.upgrade() else {
                    return;
                };
                let Ok(mut slot) = current.lock() else { return };
                let Some(reservation) = slot
                    .as_ref()
                    .filter(|reservation| reservation.deadline == deadline)
                else {
                    return;
                };
                if Instant::now() >= deadline
                    || memory_pressure()
                    || !reservation.launch.is_current()
                {
                    slot.take();
                    return;
                }
            }
        });
        true
    }

    fn retire(&self, owner: &OwnerRef) -> bool {
        let Ok(mut current) = self.current.lock() else {
            return false;
        };
        let Some(reservation) = current.as_mut() else {
            return false;
        };
        if reservation.owner.subject_id != owner.subject_id
            || reservation.owner.auth_generation != owner.auth_generation
        {
            return false;
        }
        if reservation.process.is_none() {
            reservation.canceled = true;
            return true;
        }
        current.take();
        true
    }

    fn claim(&self, owner: &OwnerRef, key: &str) -> Option<DirectDriverProcess> {
        let mut current = self.current.lock().ok()?;
        let reservation = current.as_mut()?;
        if reservation.owner.subject_id != owner.subject_id {
            return None;
        }
        if reservation.process.is_none() {
            reservation.canceled = true;
            return None;
        }
        let reservation = current.take()?;
        let mut process = reservation.process?;
        if reservation.key != key
            || !reservation.launch.is_current()
            || Instant::now() >= reservation.deadline
            || memory_pressure()
            || !process.is_warm_driver_running()
        {
            return None;
        }
        Some(process)
    }
}

#[cfg(target_os = "linux")]
fn memory_pressure() -> bool {
    const MIN_AVAILABLE_KIB: u64 = 512 * 1024;
    fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|info| {
            info.lines().find_map(|line| {
                line.strip_prefix("MemAvailable:")?
                    .split_ascii_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()
            })
        })
        .is_none_or(|available| available < MIN_AVAILABLE_KIB)
        || fs::read_to_string("/proc/self/cgroup").is_ok_and(|membership| {
            membership
                .lines()
                .find_map(|line| line.strip_prefix("0::"))
                .is_some_and(|group| {
                    let root = Path::new("/sys/fs/cgroup");
                    let relative = group.trim_start_matches('/');
                    relative.split('/').any(|part| part == "..")
                        || cgroup_memory_pressure(
                            root,
                            &root.join(relative),
                            MIN_AVAILABLE_KIB * 1024,
                        )
                })
        })
}

#[cfg(target_os = "linux")]
fn cgroup_memory_pressure(root: &Path, group: &Path, reserve: u64) -> bool {
    // A parent may impose the effective limit on an otherwise unlimited leaf.
    group
        .ancestors()
        .take_while(|dir| dir.starts_with(root))
        .any(|dir| {
            let Ok(limit) = fs::read_to_string(dir.join("memory.max")) else {
                return false;
            };
            if limit.trim() == "max" {
                return false;
            }
            let Some(limit) = limit.trim().parse::<u64>().ok() else {
                return true;
            };
            fs::read_to_string(dir.join("memory.current"))
                .ok()
                .and_then(|used| used.trim().parse::<u64>().ok())
                .is_none_or(|used| limit.saturating_sub(used) < reserve)
        })
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn warm_reserve_respects_an_ancestor_memory_limit() {
    let root = tempfile::tempdir().unwrap();
    let leaf = root.path().join("leaf");
    fs::create_dir(&leaf).unwrap();
    fs::write(leaf.join("memory.max"), "max").unwrap();
    fs::write(root.path().join("memory.max"), "1000").unwrap();
    fs::write(root.path().join("memory.current"), "900").unwrap();
    assert!(cgroup_memory_pressure(root.path(), &leaf, 101));
    assert!(!cgroup_memory_pressure(root.path(), &leaf, 100));
}

#[cfg(not(target_os = "linux"))]
fn memory_pressure() -> bool {
    true
}

fn native_executable(program: &str) -> bool {
    let mut header = [0; 4];
    Path::new(program).is_absolute()
        && fs::File::open(program)
            .and_then(|mut file| file.read_exact(&mut header))
            .is_ok()
        && header == *b"\x7fELF"
}

pub(super) fn start_driver(
    launch: &DriverLaunchSpec,
    environment: BTreeMap<String, String>,
    binding: &RuntimeBinding,
    owner: &OwnerRef,
    request_id: &str,
    timeout: Option<Duration>,
) -> Result<DirectDriverProcess, DriverProcessError> {
    let mut digest = Sha256::new();
    digest.update(binding.runtime_id.as_bytes());
    digest.update(request_id.as_bytes());
    DirectDriverProcess::spawn_with_hello_timeout(
        &SpawnSpec {
            program: launch.program.clone(),
            args: launch.args.clone(),
            cwd: launch.cwd.clone(),
            environment,
        },
        &[
            "OPENCLANK_NATIVE_DRIVER",
            "OPENCLANK_HOME",
            "OPEN_CLANK_AGENT_NATIVE_MANAGED",
            "OPEN_CLANK_MANAGED",
        ],
        DriverIdentity {
            owner_subject_id: owner.subject_id.clone(),
            session_id: "owner-runtime".into(),
            runtime_id: binding.runtime_id.clone(),
            runtime_epoch: hex_bytes(&binding.epoch),
            runtime_generation: binding.generation,
        },
        schema_sha256(),
        hex_bytes(&digest.finalize()),
        timeout,
    )
}

impl HealthOnlyService {
    pub fn with_warm_driver(mut self) -> Self {
        if cfg!(target_os = "linux")
            && self
                .driver_launch
                .as_ref()
                .is_some_and(|spec| native_executable(&spec.program))
            && self.native_profile_root.is_some()
        {
            self.warm_slot = Some(WarmSlot::default());
        }
        self
    }

    pub(crate) async fn prepare_warm_driver(
        &self,
        request: Request<PrepareWarmDriverRequest>,
    ) -> Result<Response<WarmDriverResponse>, Status> {
        let Some(admission) = request.into_inner().admission else {
            return Ok(Response::new(WarmDriverResponse::default()));
        };
        let (owner, request_id) = match request_meta(admission.meta.as_ref()) {
            Ok(value) => value,
            Err(error) => {
                return Ok(Response::new(WarmDriverResponse {
                    accepted: false,
                    error: Some(error),
                }))
            }
        };
        if admission.adapter_id.is_empty()
            || admission.adapter_id.len() > 128
            || admission.projection_fingerprint.len() != 32
        {
            return Ok(Response::new(WarmDriverResponse {
                accepted: false,
                error: Some(safe_error(
                    request_id,
                    "malformed_request",
                    "warm admission is malformed",
                    "authority",
                    false,
                )),
            }));
        }
        let (Some(slot), Some(spec), Some(root)) = (
            &self.warm_slot,
            &self.driver_launch,
            &self.native_profile_root,
        ) else {
            return Ok(Response::new(WarmDriverResponse::default()));
        };
        let Ok(environment) = native_driver_environment(root, owner, false) else {
            return Ok(Response::new(WarmDriverResponse::default()));
        };
        let profile = Path::new(&environment["OPENCLANK_HOME"]);
        let Ok(launch) = LaunchSnapshot::capture(&spec.program, root, profile) else {
            return Ok(Response::new(WarmDriverResponse::default()));
        };
        let key = runtime_key(
            owner,
            &admission.adapter_id,
            admission.expected_generation,
            &admission.projection_fingerprint,
        );
        let binding = runtime_binding(
            owner,
            &admission.adapter_id,
            admission.expected_generation,
            &admission.projection_fingerprint,
            &key,
            &super::fresh_epoch(),
        );
        let runtimes = self
            .runtimes
            .lock()
            .map_err(|_| Status::internal("runtime registry unavailable"))?;
        if runtimes.values().any(|entry| {
            entry
                .binding
                .owner
                .as_ref()
                .is_some_and(|bound| bound.subject_id == owner.subject_id)
        }) {
            return Ok(Response::new(WarmDriverResponse::default()));
        }
        let spec = Arc::clone(spec);
        let owner = owner.clone();
        let accepted = slot.prepare(owner.clone(), key, launch, move || {
            start_driver(
                &spec,
                environment,
                &binding,
                &owner,
                &request_id,
                Some(HELLO_TIMEOUT),
            )
        });
        Ok(Response::new(WarmDriverResponse {
            accepted,
            error: None,
        }))
    }

    pub(crate) async fn retire_warm_driver(
        &self,
        request: Request<RetireWarmDriverRequest>,
    ) -> Result<Response<WarmDriverResponse>, Status> {
        let request = request.into_inner();
        let owner = match request_meta(request.meta.as_ref()) {
            Ok((owner, _)) => owner,
            Err(error) => {
                return Ok(Response::new(WarmDriverResponse {
                    accepted: false,
                    error: Some(error),
                }))
            }
        };
        let accepted = self
            .warm_slot
            .as_ref()
            .is_some_and(|slot| slot.retire(owner));
        Ok(Response::new(WarmDriverResponse {
            accepted,
            error: None,
        }))
    }

    pub(super) fn claim_warm_driver(
        &self,
        owner: &OwnerRef,
        key: &str,
    ) -> Option<DirectDriverProcess> {
        self.warm_slot.as_ref()?.claim(owner, key)
    }
}
