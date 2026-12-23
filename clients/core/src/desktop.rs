//! Private launcher control pipe. EOF always requests a stop, and an action
//! confirmation must match the identifier currently waiting for the user.

use std::io::{self, BufRead};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
    mpsc::{self, Receiver, Sender},
};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::json;

use crate::protocol::ConfirmRequest;
use crate::typed::without_typed_text;

#[derive(Deserialize)]
struct Reply {
    confirm_id: String,
    approved: bool,
}

pub struct DesktopPipe {
    stop: Arc<AtomicBool>,
    replies: Receiver<Reply>,
}

impl DesktopPipe {
    pub fn start() -> Self {
        let (tx, replies) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let reader_stop = stop.clone();
        std::thread::spawn(move || read_commands(io::stdin().lock(), &tx, &reader_stop));
        Self { stop, replies }
    }

    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }

    pub fn ask(&self, request: &ConfirmRequest) -> bool {
        if self.stop.load(Ordering::SeqCst) {
            return false;
        }
        println!(
            "desktop.confirm: {}",
            json!({
                "confirm_id": request.confirm_id,
                "summary": without_typed_text(&request.summary),
                "seconds": request.countdown_s,
            })
        );
        // Leave time for the reply to travel back before the brain's timeout.
        let timeout = request.countdown_s.clamp(0.0, 55.0);
        self.wait_reply(&request.confirm_id, Duration::from_secs_f64(timeout))
    }

    fn wait_reply(&self, id: &str, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while !self.stop.load(Ordering::SeqCst) && Instant::now() < deadline {
            if let Ok(reply) = self.replies.recv_timeout(Duration::from_millis(80))
                && reply.confirm_id == id
            {
                return reply.approved && !self.stop.load(Ordering::SeqCst);
            }
        }
        false
    }
}

fn read_commands(reader: impl BufRead, replies: &Sender<Reply>, stop: &AtomicBool) {
    for line in reader.lines() {
        let Ok(line) = line else { break };
        if let Ok(reply) = serde_json::from_str::<Reply>(&line) {
            let _ = replies.send(reply);
        }
    }
    stop.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn confirmation_matches_only_the_current_id_and_stop_wins() {
        let (tx, replies) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let pipe = DesktopPipe {
            stop: stop.clone(),
            replies,
        };
        tx.send(Reply {
            confirm_id: "old".into(),
            approved: true,
        })
        .unwrap();
        tx.send(Reply {
            confirm_id: "current".into(),
            approved: false,
        })
        .unwrap();
        assert!(!pipe.wait_reply("current", Duration::from_secs(1)));
        tx.send(Reply {
            confirm_id: "next".into(),
            approved: true,
        })
        .unwrap();
        assert!(pipe.wait_reply("next", Duration::from_secs(1)));
        stop.store(true, Ordering::SeqCst);
        tx.send(Reply {
            confirm_id: "cancelled".into(),
            approved: true,
        })
        .unwrap();
        assert!(!pipe.wait_reply("cancelled", Duration::from_secs(1)));
    }

    #[test]
    fn closing_the_launcher_pipe_requests_stop() {
        let (tx, _) = mpsc::channel();
        let stopped = AtomicBool::new(false);
        read_commands(io::Cursor::new(b""), &tx, &stopped);
        assert!(stopped.load(Ordering::SeqCst));
    }
}
