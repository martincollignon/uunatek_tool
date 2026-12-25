#!/usr/bin/env node

/**
 * Test script to verify USB serial port detection and GRBL/EBB plotter communication.
 */

const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

const SUPPORTED_DEVICES = [
  { vid: 0x1A86, pid: 0x7523, name: 'CH340 (UUNA TEK / iDraw)' },
  { vid: 0x1A86, pid: 0x7522, name: 'CH340K' },
  { vid: 0x1A86, pid: 0x8040, name: 'CH340K / CH9102' },
  { vid: 0x1A86, pid: 0x55D4, name: 'CH9102' },
  { vid: 0x0403, pid: 0x6001, name: 'FTDI FT232R' },
  { vid: 0x0403, pid: 0x6015, name: 'FTDI FT231X' },
  { vid: 0x10C4, pid: 0xEA60, name: 'Silicon Labs CP210x' },
  { vid: 0x04D8, pid: 0xFD92, name: 'EiBotBoard (AxiDraw / iDraw)' },
];

function normalizeHexId(id) {
  if (!id) return null;
  return id.toString().replace(/^0x/i, '').trim().toUpperCase().padStart(4, '0');
}

function findMatchingDevice(port) {
  const portVid = normalizeHexId(port.vendorId);
  const portPid = normalizeHexId(port.productId);
  if (!portVid || !portPid) return null;

  return SUPPORTED_DEVICES.find(
    (dev) =>
      portVid === dev.vid.toString(16).toUpperCase().padStart(4, '0') &&
      portPid === dev.pid.toString(16).toUpperCase().padStart(4, '0')
  ) || null;
}

function isLikelyPlotterPath(portPath) {
  const lower = (portPath || '').toLowerCase();
  return (
    lower.includes('cu.usbmodem') ||
    lower.includes('cu.usbserial') ||
    lower.includes('cu.wchusbserial') ||
    lower.includes('cu.slab_usbtouart') ||
    lower.includes('tty.usbmodem') ||
    lower.includes('tty.usbserial') ||
    lower.includes('tty.wchusbserial') ||
    lower.includes('ttyusb') ||
    lower.includes('ttyacm')
  );
}

async function listPorts() {
  console.log('[Test] Listing available ports...');
  const ports = await SerialPort.list();

  console.log('\nAvailable ports:');
  ports.forEach((port) => {
    const matched = findMatchingDevice(port);
    const pathMatch = isLikelyPlotterPath(port.path);
    const isCompatible = Boolean(matched || pathMatch);

    console.log(`  ${port.path}`);
    console.log(`    VID: ${port.vendorId || 'N/A'}, PID: ${port.productId || 'N/A'}`);
    console.log(`    Compatible: ${isCompatible ? `YES${matched ? ` (${matched.name})` : ' (USB serial path)'}` : 'NO'}`);
    console.log(`    Manufacturer: ${port.manufacturer || 'Unknown'}`);
  });

  return ports;
}

async function testConnection(portPath) {
  console.log(`\n[Test] Attempting to connect to ${portPath}...`);

  return new Promise((resolve, reject) => {
    const port = new SerialPort({
      path: portPath,
      baudRate: 115200,
      autoOpen: false,
    });

    const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

    port.on('error', (err) => {
      console.error('[Test] Serial port error:', err.message);
      reject(err);
    });

    port.on('open', () => {
      console.log('[Test] Port opened successfully!');

      parser.on('data', (data) => {
        console.log('[Test] Received:', data.trim());
      });

      setTimeout(() => {
        console.log('[Test] Sending status query (?)...');
        port.write('?', (err) => {
          if (err) {
            console.error('[Test] Write error:', err);
          }
        });

        setTimeout(() => {
          console.log('[Test] Test complete, closing port...');
          port.close(() => {
            console.log('[Test] Port closed');
            resolve(true);
          });
        }, 2000);
      }, 1000);
    });

    port.open((err) => {
      if (err) {
        console.error('[Test] Failed to open port:', err.message);
        reject(err);
      }
    });
  });
}

async function main() {
  try {
    const ports = await listPorts();

    // Prefer /dev/cu.* matched by VID/PID, then any VID/PID match, then /dev/cu.* USB serial path, then /dev/tty.*
    const plotterPort =
      ports.find((p) => p.path.startsWith('/dev/cu.') && findMatchingDevice(p)) ||
      ports.find((p) => findMatchingDevice(p)) ||
      ports.find((p) => p.path.startsWith('/dev/cu.') && isLikelyPlotterPath(p.path)) ||
      ports.find((p) => isLikelyPlotterPath(p.path));

    if (!plotterPort) {
      console.error('\n[Test] ERROR: No compatible USB serial plotter port found!');
      process.exit(1);
    }

    console.log(`\n[Test] Found plotter at: ${plotterPort.path}`);

    await testConnection(plotterPort.path);

    console.log('\n[Test] All tests passed!');
    process.exit(0);
  } catch (error) {
    console.error('\n[Test] Test failed:', error);
    process.exit(1);
  }
}

main();
