use serde::Serialize;
use serialport::{available_ports, SerialPort, SerialPortType};
use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Debug, Clone, Serialize)]
pub struct SerialPortDetails {
    pub path: String,
    pub port_type: String, // "USB" | "Bluetooth" | "PCI" | "Unknown"
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub manufacturer: Option<String>,
    pub product: Option<String>,
    pub serial_number: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SerialDataEvent {
    pub path: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SerialDisconnectEvent {
    pub path: String,
    pub reason: String,
}

struct ActivePort {
    port: Arc<Mutex<Box<dyn SerialPort>>>,
    stop_flag: Arc<AtomicBool>,
    reader_handle: Option<JoinHandle<()>>,
}

impl ActivePort {
    fn shutdown(mut self) {
        self.stop_flag.store(true, Ordering::SeqCst);
        drop(self.port);
        if let Some(handle) = self.reader_handle.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Default)]
pub struct SerialManager {
    ports: Arc<Mutex<HashMap<String, ActivePort>>>,
}

impl Drop for SerialManager {
    fn drop(&mut self) {
        if let Ok(mut map) = self.ports.lock() {
            for (_, active) in map.drain() {
                active.stop_flag.store(true, Ordering::SeqCst);
            }
        }
    }
}

fn is_ignored_port(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.contains("bluetooth-incoming-port")
        || lower.contains("debug-console")
        || lower.contains("wlan-debug")
}

fn is_disconnect_io_error(err: &std::io::Error) -> bool {
    if matches!(
        err.kind(),
        ErrorKind::BrokenPipe
            | ErrorKind::NotFound
            | ErrorKind::UnexpectedEof
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::NotConnected
    ) {
        return true;
    }

    // Unix errno values commonly returned when a USB-serial adapter is unplugged:
    // EIO (5), ENXIO (6), EBADF (9), ENODEV (19)
    #[cfg(unix)]
    if matches!(err.raw_os_error(), Some(5 | 6 | 9 | 19)) {
        return true;
    }

    false
}

fn port_type_priority(port_type: &str) -> u8 {
    match port_type {
        "USB" => 0,
        "PCI" => 1,
        "Bluetooth" => 2,
        _ => 3,
    }
}

fn normalize_and_sort_ports(raw_ports: Vec<serialport::SerialPortInfo>) -> Vec<SerialPortDetails> {
    // On macOS, collect /dev/cu.* suffixes so we prefer /dev/cu.* over /dev/tty.*
    let cu_suffixes: HashSet<String> = raw_ports
        .iter()
        .filter_map(|p| p.port_name.strip_prefix("/dev/cu.").map(|s| s.to_string()))
        .collect();

    let mut results: Vec<SerialPortDetails> = raw_ports
        .into_iter()
        .filter(|p| {
            if is_ignored_port(&p.port_name) {
                return false;
            }
            if let Some(tty_suffix) = p.port_name.strip_prefix("/dev/tty.") {
                if cu_suffixes.contains(tty_suffix) {
                    return false;
                }
            }
            true
        })
        .map(|p| match p.port_type {
            SerialPortType::UsbPort(usb) => SerialPortDetails {
                path: p.port_name,
                port_type: "USB".to_string(),
                vid: Some(usb.vid),
                pid: Some(usb.pid),
                manufacturer: usb.manufacturer,
                product: usb.product,
                serial_number: usb.serial_number,
            },
            SerialPortType::BluetoothPort => SerialPortDetails {
                path: p.port_name,
                port_type: "Bluetooth".to_string(),
                vid: None,
                pid: None,
                manufacturer: None,
                product: None,
                serial_number: None,
            },
            SerialPortType::PciPort => SerialPortDetails {
                path: p.port_name,
                port_type: "PCI".to_string(),
                vid: None,
                pid: None,
                manufacturer: None,
                product: None,
                serial_number: None,
            },
            SerialPortType::Unknown => SerialPortDetails {
                path: p.port_name,
                port_type: "Unknown".to_string(),
                vid: None,
                pid: None,
                manufacturer: None,
                product: None,
                serial_number: None,
            },
        })
        .collect();

    results.sort_by(|a, b| {
        port_type_priority(&a.port_type)
            .cmp(&port_type_priority(&b.port_type))
            .then_with(|| a.path.cmp(&b.path))
    });

    results
}

#[tauri::command]
pub async fn serial_list_ports() -> Result<Vec<SerialPortDetails>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw_ports =
            available_ports().map_err(|e| format!("Failed to enumerate serial ports: {}", e))?;
        Ok(normalize_and_sort_ports(raw_ports))
    })
    .await
    .map_err(|e| format!("Serial port listing task failed: {}", e))?
}

#[tauri::command]
pub async fn serial_open(
    app: AppHandle,
    state: State<'_, SerialManager>,
    path: String,
    baud_rate: u32,
) -> Result<(), String> {
    let ports = Arc::clone(&state.ports);

    tauri::async_runtime::spawn_blocking(move || {
        // Cleanly close any existing handle for this path first
        let previous = {
            let mut map = ports
                .lock()
                .map_err(|_| "Serial manager lock poisoned".to_string())?;
            map.remove(&path)
        };
        if let Some(prev) = previous {
            prev.shutdown();
        }

        let mut port = serialport::new(&path, baud_rate)
            .timeout(Duration::from_millis(50))
            .open()
            .map_err(|e| format!("Failed to open serial port '{}': {}", path, e))?;

        // Assert DTR & RTS for USB-serial controllers (ignore unsupported errors)
        let _ = port.write_data_terminal_ready(true);
        let _ = port.write_request_to_send(true);

        let mut reader = port
            .try_clone()
            .map_err(|e| format!("Failed to clone serial port '{}' for reading: {}", path, e))?;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let reader_stop = Arc::clone(&stop_flag);
        let reader_ports = Arc::clone(&ports);
        let reader_path = path.clone();
        let reader_app = app.clone();

        let reader_handle = thread::Builder::new()
            .name(format!("serial-reader-{}", path))
            .spawn(move || {
                let mut buf = [0u8; 1024];

                while !reader_stop.load(Ordering::SeqCst) {
                    match reader.read(&mut buf) {
                        Ok(0) => {
                            if !reader_stop.load(Ordering::SeqCst) {
                                remove_if_same_session(&reader_ports, &reader_path, &reader_stop);
                                let _ = reader_app.emit(
                                    "serial:disconnect",
                                    SerialDisconnectEvent {
                                        path: reader_path.clone(),
                                        reason: "Device disconnected (EOF)".to_string(),
                                    },
                                );
                            }
                            break;
                        }
                        Ok(n) => {
                            let data = String::from_utf8_lossy(&buf[..n]).into_owned();
                            let _ = reader_app.emit(
                                "serial:data",
                                SerialDataEvent {
                                    path: reader_path.clone(),
                                    data,
                                },
                            );
                        }
                        Err(ref e)
                            if matches!(
                                e.kind(),
                                ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted
                            ) =>
                        {
                            continue;
                        }
                        Err(e) => {
                            if !reader_stop.load(Ordering::SeqCst) {
                                remove_if_same_session(&reader_ports, &reader_path, &reader_stop);
                                let _ = reader_app.emit(
                                    "serial:disconnect",
                                    SerialDisconnectEvent {
                                        path: reader_path.clone(),
                                        reason: format!("Serial read error: {}", e),
                                    },
                                );
                            }
                            break;
                        }
                    }
                }
            })
            .map_err(|e| format!("Failed to spawn serial reader thread: {}", e))?;

        let active = ActivePort {
            port: Arc::new(Mutex::new(port)),
            stop_flag,
            reader_handle: Some(reader_handle),
        };

        let mut map = ports
            .lock()
            .map_err(|_| "Serial manager lock poisoned".to_string())?;
        map.insert(path, active);

        Ok(())
    })
    .await
    .map_err(|e| format!("Serial open task failed: {}", e))?
}

fn remove_if_same_session(
    ports: &Arc<Mutex<HashMap<String, ActivePort>>>,
    path: &str,
    stop_flag: &Arc<AtomicBool>,
) {
    if let Ok(mut map) = ports.lock() {
        let should_remove = map
            .get(path)
            .map(|entry| Arc::ptr_eq(&entry.stop_flag, stop_flag))
            .unwrap_or(false);
        if should_remove {
            map.remove(path);
        }
    }
}

#[tauri::command]
pub async fn serial_close(state: State<'_, SerialManager>, path: String) -> Result<(), String> {
    let ports = Arc::clone(&state.ports);

    tauri::async_runtime::spawn_blocking(move || {
        let active = {
            let mut map = ports
                .lock()
                .map_err(|_| "Serial manager lock poisoned".to_string())?;
            map.remove(&path)
        };

        if let Some(active) = active {
            active.shutdown();
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("Serial close task failed: {}", e))?
}

#[tauri::command]
pub async fn serial_write(
    app: AppHandle,
    state: State<'_, SerialManager>,
    path: String,
    data: String,
) -> Result<usize, String> {
    let ports = Arc::clone(&state.ports);

    tauri::async_runtime::spawn_blocking(move || {
        let (port_arc, stop_flag) = {
            let map = ports
                .lock()
                .map_err(|_| "Serial manager lock poisoned".to_string())?;
            let active = map
                .get(&path)
                .ok_or_else(|| format!("Serial port '{}' is not open", path))?;
            (Arc::clone(&active.port), Arc::clone(&active.stop_flag))
        };

        let mut port = port_arc
            .lock()
            .map_err(|_| "Serial port lock poisoned".to_string())?;

        let bytes = data.as_bytes();
        let write_result = port.write_all(bytes).and_then(|_| port.flush());

        match write_result {
            Ok(()) => Ok(bytes.len()),
            Err(e) => {
                if is_disconnect_io_error(&e) && !stop_flag.swap(true, Ordering::SeqCst) {
                    remove_if_same_session(&ports, &path, &stop_flag);
                    let _ = app.emit(
                        "serial:disconnect",
                        SerialDisconnectEvent {
                            path: path.clone(),
                            reason: format!("Serial write error: {}", e),
                        },
                    );
                }
                Err(format!("Failed to write to serial port '{}': {}", path, e))
            }
        }
    })
    .await
    .map_err(|e| format!("Serial write task failed: {}", e))?
}

#[tauri::command]
pub async fn serial_set_control_lines(
    state: State<'_, SerialManager>,
    path: String,
    dtr: bool,
    rts: bool,
) -> Result<(), String> {
    let ports = Arc::clone(&state.ports);

    tauri::async_runtime::spawn_blocking(move || {
        let port_arc = {
            let map = ports
                .lock()
                .map_err(|_| "Serial manager lock poisoned".to_string())?;
            let active = map
                .get(&path)
                .ok_or_else(|| format!("Serial port '{}' is not open", path))?;
            Arc::clone(&active.port)
        };

        let mut port = port_arc
            .lock()
            .map_err(|_| "Serial port lock poisoned".to_string())?;

        port.write_data_terminal_ready(dtr)
            .map_err(|e| format!("Failed to set DTR on '{}': {}", path, e))?;
        port.write_request_to_send(rts)
            .map_err(|e| format!("Failed to set RTS on '{}': {}", path, e))?;

        Ok(())
    })
    .await
    .map_err(|e| format!("Serial control line task failed: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serialport::{SerialPortInfo, UsbPortInfo};

    #[test]
    fn prefers_cu_over_tty_filters_virtual_and_sorts_usb_first() {
        let usb = SerialPortType::UsbPort(UsbPortInfo {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: Some("12345".to_string()),
            manufacturer: Some("wch.cn".to_string()),
            product: Some("USB Serial".to_string()),
        });

        let raw = vec![
            SerialPortInfo {
                port_name: "/dev/cu.Bluetooth-Incoming-Port".to_string(),
                port_type: SerialPortType::BluetoothPort,
            },
            SerialPortInfo {
                port_name: "/dev/cu.debug-console".to_string(),
                port_type: SerialPortType::Unknown,
            },
            SerialPortInfo {
                port_name: "/dev/tty.usbserial-1410".to_string(),
                port_type: usb.clone(),
            },
            SerialPortInfo {
                port_name: "/dev/cu.usbserial-1410".to_string(),
                port_type: usb,
            },
            SerialPortInfo {
                port_name: "/dev/cu.other-serial".to_string(),
                port_type: SerialPortType::Unknown,
            },
        ];

        let out = normalize_and_sort_ports(raw);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].path, "/dev/cu.usbserial-1410");
        assert_eq!(out[0].port_type, "USB");
        assert_eq!(out[0].vid, Some(0x1A86));
        assert_eq!(out[0].pid, Some(0x7523));
        assert_eq!(out[1].path, "/dev/cu.other-serial");
        assert_eq!(out[1].port_type, "Unknown");
    }
}
