//! RFC 854 stream framing. Keep state across TCP reads and retain only the
//! first two bytes of a subnegotiation (all TTYPE SEND needs).
use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};
const IAC: u8 = 255;
const WILL: u8 = 251;
const WONT: u8 = 252;
const DO: u8 = 253;
const DONT: u8 = 254;
const SB: u8 = 250;
const SE: u8 = 240;
const ECHO: u8 = 1;
const SGA: u8 = 3;
const TTYPE: u8 = 24;
const NAWS: u8 = 31;
#[derive(Default)]
enum State {
    #[default]
    Data,
    Command,
    Negotiate(u8),
    Sub,
    SubCommand,
}
#[derive(Default)]
struct Codec {
    state: State,
    sub: Vec<u8>,
    local: std::collections::BTreeSet<u8>,
    peer: std::collections::BTreeSet<u8>,
}
fn escaped(out: &mut Vec<u8>, bytes: &[u8]) {
    for &byte in bytes {
        out.push(byte);
        if byte == IAC {
            out.push(IAC);
        }
    }
}
fn window(out: &mut Vec<u8>, size: TerminalSize) {
    out.extend([IAC, SB, NAWS]);
    escaped(out, &size.cols.to_be_bytes());
    escaped(out, &size.rows.to_be_bytes());
    out.extend([IAC, SE]);
}
impl Codec {
    fn negotiate(&mut self, command: u8, opt: u8, size: TerminalSize, reply: &mut Vec<u8>) {
        match command {
            DO if matches!(opt, SGA | NAWS | TTYPE) => {
                if self.local.insert(opt) {
                    reply.extend([IAC, WILL, opt]);
                    if opt == NAWS {
                        window(reply, size);
                    }
                }
            }
            DO => reply.extend([IAC, WONT, opt]),
            DONT => {
                if self.local.remove(&opt) {
                    reply.extend([IAC, WONT, opt]);
                }
            }
            WILL if matches!(opt, SGA | ECHO) => {
                if self.peer.insert(opt) {
                    reply.extend([IAC, DO, opt]);
                }
            }
            WILL => reply.extend([IAC, DONT, opt]),
            WONT if self.peer.remove(&opt) => reply.extend([IAC, DONT, opt]),
            _ => {}
        }
    }
    fn receive(&mut self, bytes: &[u8], size: TerminalSize) -> (Vec<u8>, Vec<u8>) {
        let mut data = Vec::new();
        let mut reply = Vec::new();
        for &b in bytes {
            self.state = match self.state {
                State::Data if b == IAC => State::Command,
                State::Data => {
                    data.push(b);
                    State::Data
                }
                State::Command => match b {
                    IAC => {
                        data.push(b);
                        State::Data
                    }
                    WILL | WONT | DO | DONT => State::Negotiate(b),
                    SB => {
                        self.sub.clear();
                        State::Sub
                    }
                    _ => State::Data,
                },
                State::Negotiate(command) => {
                    self.negotiate(command, b, size, &mut reply);
                    State::Data
                }
                State::Sub if b == IAC => State::SubCommand,
                State::Sub => {
                    if self.sub.len() < 3 {
                        self.sub.push(b);
                    }
                    State::Sub
                }
                State::SubCommand if b == SE => {
                    if self.local.contains(&TTYPE) && self.sub == [TTYPE, 1] {
                        reply.extend([IAC, SB, TTYPE, 0]);
                        reply.extend(b"xterm-256color");
                        reply.extend([IAC, SE]);
                    }
                    State::Data
                }
                State::SubCommand => {
                    if self.sub.len() < 3 {
                        self.sub.push(b);
                    }
                    State::Sub
                }
            };
        }
        (data, reply)
    }
}
pub(super) async fn open(
    manager: &Arc<TerminalManager>,
    address: &str,
    port: u16,
    mut size: TerminalSize,
    sink: TerminalSink,
    folder: Option<PathBuf>,
) -> Result<TerminalId> {
    let stream = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        TcpStream::connect((address, port)),
    )
    .await
    .map_err(|_| Error::Timeout(format!("{address}:{port}")))??;
    let (mut reader, mut writer) = stream.into_split();
    let (id, mut commands) = manager.register_plain(folder, size)?;
    let manager = manager.clone();
    tokio::spawn(async move {
        let mut codec = Codec::default();
        let mut buf = [0; 8192];
        let result = async {
            loop {
                tokio::select! {
                    read = reader.read(&mut buf) => {
                        let count = read?;
                        if count == 0 { break; }
                        let (data, reply) = codec.receive(&buf[..count], size);
                        if !data.is_empty() { manager.received(id, &data, &sink); }
                        writer.write_all(&reply).await?;
                    }
                    command = commands.recv() => match command {
                        Some(Command::Input(bytes)) => {
                            let mut data = Vec::new();
                            escaped(&mut data, &bytes);
                            writer.write_all(&data).await?;
                            if !codec.peer.contains(&ECHO) { manager.received(id, &bytes, &sink); }
                        }
                        Some(Command::Resize(new)) => {
                            size = new;
                            if codec.local.contains(&NAWS) {
                                let mut reply = Vec::new();
                                window(&mut reply, size);
                                writer.write_all(&reply).await?;
                            }
                        }
                        Some(Command::Break) => writer.write_all(&[IAC,243]).await?,
                        Some(Command::Close) | None => break,
                    }
                }
            }
            Ok(())
        }
        .await;
        manager.ended(id, result, &sink);
    });
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn local_server_negotiates_and_receives_typed_data() {
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        let manager = Arc::new(TerminalManager::default());
        let (tx, mut rx) = mpsc::unbounded_channel();
        let sink = Arc::new(move |event| {
            let _ = tx.send(event);
        });
        let size = TerminalSize {
            cols: 255,
            rows: 24,
        };
        let id = open(&manager, "127.0.0.1", port, size, sink, None)
            .await
            .unwrap();
        let (mut socket, _) = server.accept().await.unwrap();
        let offers = [
            IAC, WILL, ECHO, IAC, WILL, SGA, IAC, DO, NAWS, IAC, DO, TTYPE, IAC, SB, TTYPE, 1, IAC,
            SE, b'x',
        ];
        for b in offers {
            socket.write_all(&[b]).await.unwrap();
        }
        let mut expected = vec![IAC, DO, ECHO, IAC, DO, SGA, IAC, WILL, NAWS];
        window(&mut expected, size);
        expected.extend([IAC, WILL, TTYPE, IAC, SB, TTYPE, 0]);
        expected.extend(b"xterm-256color");
        expected.extend([IAC, SE]);
        let mut response = vec![0; expected.len()];
        tokio::time::timeout(
            std::time::Duration::from_secs(3),
            socket.read_exact(&mut response),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response, expected);
        assert!(matches!(rx.recv().await,Some(TerminalEvent::Output(bytes)) if bytes==b"x"));
        manager.write(id, vec![IAC]).unwrap();
        let mut bytes = [0; 2];
        socket.read_exact(&mut bytes).await.unwrap();
        assert_eq!(bytes, [IAC, IAC]);
        manager.close(id);
    }
}
