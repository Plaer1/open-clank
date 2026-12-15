#[cfg(all(feature = "tonic-transport", any(unix, windows)))]
use openclank_agent_supervisor::server::DriverLaunchSpec;
#[cfg(all(feature = "tonic-transport", any(unix, windows)))]
use openclank_agent_supervisor::server::HealthOnlyService;
use openclank_agent_supervisor::{build_id, health_payload};
#[cfg(all(feature = "tonic-transport", any(unix, windows)))]
use openclank_agent_supervisor::{schema_sha256, validate_runtime_root, RuntimeRootGuard};
use std::env;
#[cfg(all(feature = "tonic-transport", any(unix, windows)))]
use std::path::PathBuf;

fn usage() {
    eprintln!("usage: openclank-agent-supervisor (--health|--version|serve [--runtime-root PATH] (--session-binding TOKEN|--session-binding-env) [--watch-host-stdin] [--driver-program PATH --driver-cwd PATH --driver-arg ARG ... --native-profile-root PATH [--warm-driver]])");
    #[cfg(windows)]
    eprintln!("Windows serve requires --host-pipe NAME. Its driver also requires --native-profile-root PATH.");
}

#[cfg(feature = "tonic-transport")]
#[tokio::main]
async fn main() -> std::process::ExitCode {
    let mut args = env::args().skip(1);
    match args.next().as_deref() {
        Some("--version") => println!("openclank-agent-supervisor {}", build_id()),
        Some("--health") => println!("{}", health_payload()),
        #[cfg(not(any(unix, windows)))]
        Some("serve") => {
            eprintln!(
                "supervisor serve error: private host transport is unavailable on this platform"
            );
            std::process::exit(1);
        }
        #[cfg(any(unix, windows))]
        Some("serve") => {
            let mut runtime_root = None;
            let mut session_binding = None;
            let mut session_binding_env = false;
            let mut watch_host_stdin = false;
            let mut driver_program = None;
            let mut driver_cwd = None;
            let mut driver_args = Vec::new();
            let mut native_profile_root = None;
            let mut warm_driver = false;
            #[cfg(windows)]
            let mut host_pipe = None;
            while let Some(arg) = args.next() {
                #[cfg(windows)]
                if arg == "--host-pipe" {
                    host_pipe = args.next();
                    continue;
                }
                if arg == "--runtime-root" {
                    runtime_root = args.next().map(PathBuf::from);
                } else if arg == "--session-binding" {
                    if session_binding.is_some() || session_binding_env {
                        usage();
                        std::process::exit(2);
                    }
                    session_binding = args.next();
                } else if arg == "--session-binding-env" {
                    if session_binding.is_some() || session_binding_env {
                        usage();
                        std::process::exit(2);
                    }
                    session_binding_env = true;
                } else if arg == "--watch-host-stdin" {
                    watch_host_stdin = true;
                } else if arg == "--driver-program" {
                    driver_program = args.next();
                } else if arg == "--driver-cwd" {
                    driver_cwd = args.next().map(PathBuf::from);
                } else if arg == "--native-profile-root" {
                    let Some(path) = args.next().map(PathBuf::from) else {
                        usage();
                        std::process::exit(2);
                    };
                    native_profile_root = Some(path);
                } else if arg == "--warm-driver" {
                    warm_driver = true;
                } else if arg == "--driver-arg" {
                    let Some(value) = args.next() else {
                        usage();
                        std::process::exit(2);
                    };
                    driver_args.push(value);
                } else {
                    usage();
                    std::process::exit(2);
                }
            }
            let root = runtime_root.unwrap_or_else(|| {
                env::temp_dir()
                    .join("openclank-agent-supervisor")
                    .join("runtime")
            });
            if native_profile_root
                .as_ref()
                .is_some_and(|path| !path.is_absolute() || driver_program.is_none())
            {
                eprintln!("supervisor configuration error: --native-profile-root requires an absolute path and --driver-program");
                std::process::exit(2);
            }
            if let Err(error) = validate_runtime_root(&root) {
                eprintln!("supervisor configuration error: {error}");
                std::process::exit(2);
            }
            #[cfg(windows)]
            let Some(host_pipe) = host_pipe.filter(|pipe| {
                openclank_agent_supervisor::windows_host_pipe::valid_pipe_name(pipe)
            }) else {
                eprintln!("supervisor configuration error: an Open Clank --host-pipe is required");
                std::process::exit(2);
            };
            #[cfg(windows)]
            if warm_driver || (driver_program.is_some() && native_profile_root.is_none()) {
                eprintln!(
                    "supervisor configuration error: Windows driver launch requires --native-profile-root and does not support --warm-driver"
                );
                std::process::exit(2);
            }
            let instance_id = format!("{}-{}", std::process::id(), build_id());
            let transport_kind = if cfg!(windows) {
                "windows_named_pipe"
            } else {
                "unix_uds"
            };
            let _guard = match RuntimeRootGuard::acquire(
                &root,
                instance_id,
                transport_kind,
                schema_sha256(),
            ) {
                Ok(guard) => guard,
                Err(error) => {
                    eprintln!("supervisor runtime-root error: {error}");
                    std::process::exit(1);
                }
            };
            if session_binding_env {
                session_binding = env::var("OPENCLANK_AGENT_SUPERVISOR_SESSION_BINDING").ok();
            }
            let Some(session_binding) = session_binding.filter(|binding| !binding.is_empty())
            else {
                eprintln!("supervisor configuration error: a session binding is required");
                return std::process::ExitCode::from(2);
            };
            let service = match driver_program {
                Some(program) => HealthOnlyService::with_driver_launch(DriverLaunchSpec {
                    program,
                    args: driver_args,
                    cwd: driver_cwd.unwrap_or_else(|| {
                        env::current_dir().expect("current directory must be readable")
                    }),
                }),
                None => HealthOnlyService::default(),
            };
            let service = if let Some(profile_root) = native_profile_root {
                service.with_native_profile(profile_root)
            } else {
                service
            };
            #[cfg(unix)]
            let service = if warm_driver {
                service.with_warm_driver()
            } else {
                service
            };
            #[cfg(unix)]
            let socket = root.join("supervisor.sock");
            #[cfg(unix)]
            let serve =
                openclank_agent_supervisor::host_bus::serve(&socket, &session_binding, service);
            #[cfg(windows)]
            let serve = openclank_agent_supervisor::windows_host_pipe::serve(
                &host_pipe,
                &session_binding,
                service,
            );
            let heartbeat = async {
                let mut interval = tokio::time::interval(std::time::Duration::from_secs(15));
                interval.tick().await;
                loop {
                    interval.tick().await;
                    _guard.heartbeat()?;
                }
                #[allow(unreachable_code)]
                Ok::<(), openclank_agent_supervisor::SupervisorError>(())
            };
            tokio::pin!(serve);
            tokio::pin!(heartbeat);
            let (_host_closed, mut host_lifetime) = tokio::sync::oneshot::channel::<()>();
            if watch_host_stdin {
                // The app owns the only writer. EOF also arrives on a host crash.
                std::thread::spawn(move || {
                    use std::io::Read;
                    let _ = std::io::stdin().read(&mut [0u8; 1]);
                    #[cfg(unix)]
                    let _ = nix::sys::signal::raise(nix::sys::signal::Signal::SIGTERM);
                    #[cfg(windows)]
                    let _ = _host_closed.send(());
                });
            }
            tokio::select! {
                _ = &mut host_lifetime, if cfg!(windows) && watch_host_stdin => {}
                result = &mut serve => {
                    if let Err(error) = result {
                        eprintln!("supervisor serve error: {error}");
                        return std::process::ExitCode::FAILURE;
                    }
                }
                result = &mut heartbeat => {
                    eprintln!("supervisor manifest heartbeat error: {result:?}");
                    return std::process::ExitCode::FAILURE;
                }
            }
        }
        _ => {
            usage();
            std::process::exit(2);
        }
    }
    std::process::ExitCode::SUCCESS
}

/// The no-default-features build is the transport-neutral/framed validation
/// artifact. It intentionally cannot start the Tonic daemon, but keeping the
/// binary buildable lets CI exercise the protocol/process surface without
/// pulling the optional server runtime into that target.
#[cfg(not(feature = "tonic-transport"))]
fn main() {
    match env::args().nth(1).as_deref() {
        Some("--version") => println!("openclank-agent-supervisor {}", build_id()),
        Some("--health") => println!("{}", health_payload()),
        _ => {
            usage();
            std::process::exit(2);
        }
    }
}
