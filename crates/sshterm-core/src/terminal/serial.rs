use super::*;
use crate::transport::{Flow, Parity, SerialSettings};
use std::{
    io::{ErrorKind, Read, Write},
    time::Duration,
};

fn failure(error: serialport::Error) -> Error {
    use serialport::ErrorKind as Kind;
    match error.kind {
        Kind::Io(ErrorKind::PermissionDenied) if cfg!(target_os = "linux") => Error::coded(
            "serialPermissionLinux",
            "serial port permission denied; run sudo usermod -aG dialout \"$USER\", then log out and back in",
            [("command", r#"sudo usermod -aG dialout "$USER""#.to_owned())],
        ),
        Kind::Io(ErrorKind::PermissionDenied) => Error::coded(
            "serialPermission",
            "serial port access denied; check permissions or close the application using the port",
            [],
        ),
        Kind::NoDevice | Kind::Io(ErrorKind::WouldBlock) => {
            Error::coded("serialBusy", "serial port is busy or disconnected", [])
        }
        _ => Error::coded(
            "serialFailed",
            "serial port operation failed",
            [("reason", error.to_string())],
        ),
    }
}
pub fn ports() -> Result<Vec<String>> {
    let mut ports: Vec<_> = serialport::available_ports()
        .map_err(failure)?
        .into_iter()
        .map(|port| port.port_name)
        .collect();
    ports.sort();
    ports.dedup();
    Ok(ports)
}
pub(super) async fn open(
    manager: &Arc<TerminalManager>,
    path: String,
    settings: SerialSettings,
    size: TerminalSize,
    sink: TerminalSink,
    folder: Option<PathBuf>,
) -> Result<TerminalId> {
    settings.validate()?;
    let mut port = tokio::task::spawn_blocking(move || {
        serialport::new(path, settings.baud)
            .timeout(Duration::from_millis(20))
            .data_bits(match settings.data_bits {
                5 => serialport::DataBits::Five,
                6 => serialport::DataBits::Six,
                7 => serialport::DataBits::Seven,
                _ => serialport::DataBits::Eight,
            })
            .parity(match settings.parity {
                Parity::None => serialport::Parity::None,
                Parity::Odd => serialport::Parity::Odd,
                Parity::Even => serialport::Parity::Even,
            })
            .stop_bits(if settings.stop_bits == 2 {
                serialport::StopBits::Two
            } else {
                serialport::StopBits::One
            })
            .flow_control(match settings.flow {
                Flow::None => serialport::FlowControl::None,
                Flow::Software => serialport::FlowControl::Software,
                Flow::Hardware => serialport::FlowControl::Hardware,
            })
            .open()
    })
    .await
    .map_err(|_| Error::Cancelled)?
    .map_err(failure)?;
    let (id, mut commands) = manager.register_plain(folder, size)?;
    let manager = manager.clone();
    tokio::task::spawn_blocking(move || {
        let result = (|| {
            let mut buf = [0; 4096];
            loop {
                while let Ok(command) = commands.try_recv() {
                    match command {
                        Command::Input(bytes) => port.write_all(&bytes)?,
                        Command::Break => {
                            port.set_break().map_err(failure)?;
                            std::thread::sleep(Duration::from_millis(250));
                            port.clear_break().map_err(failure)?;
                        }
                        Command::Close => return Ok(()),
                        Command::Resize(_) => {}
                    }
                }
                match port.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => manager.received(id, &buf[..n], &sink),
                    Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                    Err(e) => return Err(e.into()),
                }
            }
            Ok(())
        })();
        manager.ended(id, result, &sink);
    });
    Ok(id)
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    #[tokio::test]
    async fn socat_pty_roundtrip() {
        let dir = std::env::temp_dir().join(Id::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let a = dir.join("a");
        let b = dir.join("b");
        let child = tokio::process::Command::new("socat")
            .args([
                format!("pty,raw,echo=0,link={}", a.display()),
                format!("pty,raw,echo=0,link={}", b.display()),
            ])
            .kill_on_drop(true)
            .spawn();
        if child
            .as_ref()
            .is_err_and(|e| e.kind() == ErrorKind::NotFound)
            && std::env::var_os("CI").is_none()
        {
            std::fs::remove_dir(dir).unwrap();
            return;
        }
        let mut child = child.unwrap();
        for _ in 0..100 {
            if b.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let mut peer = serialport::new(b.to_str().unwrap(), 115200)
            .timeout(Duration::from_secs(3))
            .open()
            .unwrap();
        let manager = Arc::new(TerminalManager::default());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let id = open(
            &manager,
            a.display().to_string(),
            SerialSettings {
                baud: 115200,
                data_bits: 8,
                parity: Parity::None,
                stop_bits: 1,
                flow: Flow::None,
            },
            TerminalSize { cols: 80, rows: 24 },
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            None,
        )
        .await
        .unwrap();
        manager.write(id, b"tx".to_vec()).unwrap();
        let mut bytes = [0; 2];
        peer.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"tx");
        peer.write_all(b"r").unwrap();
        assert!(
            matches!(tokio::time::timeout(Duration::from_secs(3),rx.recv()).await.unwrap(),Some(TerminalEvent::Output(bytes)) if bytes==b"r")
        );
        manager.send_break(id).unwrap();
        manager.close(id);
        assert!(manager.wait_closed(Duration::from_secs(3)).await);
        child.kill().await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
