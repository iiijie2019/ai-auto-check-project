const { spawn, execFile } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const installDir = __dirname;
const dataDir = path.join(process.env.LOCALAPPDATA, 'VideoReview');
const configFile = path.join(dataDir, '.env');
const stateFile = path.join(dataDir, 'port');
const tokenFile = path.join(dataDir, 'launcher-token');
const logFile = path.join(dataDir, 'startup.log');
const tempDir = path.join(dataDir, 'temp');
const pipe = '\\\\.\\pipe\\VideoReview-' + createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0, 32);
const ports = Array.from({ length: 11 }, (_, index) => 3030 + index);
const system32 = path.join(process.env.SystemRoot, 'System32');

function initialize() {
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    fs.writeFileSync(configFile, 'DEEPSEEK_API_KEY=\r\nVIDEO_REVIEW_CONCURRENCY=3\r\n', { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  try {
    fs.writeFileSync(tokenFile, randomBytes(32).toString('hex'), { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function request(command) {
  return new Promise((resolve) => {
    const socket = net.connect(pipe);
    socket.setEncoding('utf8');
    socket.setTimeout(command === 'stop' ? 12000 : 750);
    socket.once('connect', () => socket.write(command + ' ' + fs.readFileSync(tokenFile, 'utf8') + '\n'));
    socket.on('data', (reply) => {
      resolve(reply.trim());
      socket.destroy();
    });
    socket.once('error', () => resolve(''));
    socket.once('close', () => resolve(''));
    socket.once('timeout', () => socket.destroy());
  });
}

async function freePort() {
  const preferred = fs.existsSync(stateFile) ? Number(fs.readFileSync(stateFile, 'utf8')) : 0;
  for (const port of [...new Set([preferred, ...ports])].filter((candidate) => ports.includes(candidate))) {
    const available = await new Promise((resolve) => {
      const tester = net.createServer();
      tester.once('error', () => resolve(false));
      tester.listen(port, '127.0.0.1', () => tester.close(() => resolve(true)));
    });
    if (available) return port;
  }
  throw new Error('No free loopback port for Video Review.');
}

function spawnWithLog(program, args, options) {
  const log = fs.openSync(logFile, 'a');
  try {
    return spawn(program, args, { windowsHide: true, stdio: ['ignore', log, log], ...options });
  } finally {
    fs.closeSync(log);
  }
}

async function supervise() {
  let port = 0;
  let child;
  let stopping = false;
  const token = fs.readFileSync(tokenFile, 'utf8');
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    socket.setTimeout(15000, () => socket.destroy());
    let message = '';
    socket.on('data', (chunk) => {
      message += chunk;
      if (message.length > 100) return socket.destroy();
      if (!message.endsWith('\n')) return;
      if (message.trim() === 'stop ' + token) {
        stopping = true;
        if (child?.pid) {
          execFile(path.join(system32, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
            socket.end('stopped\n');
            server.close();
          });
        } else {
          socket.end('stopped\n');
          server.close();
        }
      } else {
        socket.end(message.trim() === 'status ' + token ? String(port) + '\n' : '');
      }
    });
  });
  const listening = await new Promise((resolve, reject) => {
    server.once('error', (error) => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    server.listen(pipe, () => resolve(true));
  });
  if (!listening) return;
  try {
    port = await freePort();
    if (stopping) return;
    child = spawnWithLog(process.execPath, [path.join(installDir, 'app', 'dist', 'main.js')], {
      cwd: dataDir,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_DIR: path.join(dataDir, 'logs'),
        WORKBENCH_DATA_FILE: path.join(dataDir, 'data', 'prompt-workbench.json'),
        VIDEO_FFMPEG_PATH: path.join(installDir, 'ffmpeg', 'ffmpeg.exe'),
        VIDEO_FFPROBE_PATH: path.join(installDir, 'ffmpeg', 'ffprobe.exe'),
        TEMP: tempDir,
        TMP: tempDir,
      },
    });
    child.once('error', (error) => {
      fs.appendFileSync(logFile, String(error) + '\n');
      server.close();
    });
    child.once('exit', () => {
      if (!stopping) server.close();
    });
    fs.writeFileSync(stateFile, String(port));
  } catch (error) {
    server.close();
    throw error;
  }
}

function open(program, args) {
  const child = spawn(path.join(system32, program), args, {
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
  });
  child.unref();
}

async function ready() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const port = Number(await request('status'));
    if (ports.includes(port)) {
      const url = 'http://127.0.0.1:' + port;
      try {
        const response = await fetch(url + '/api/video-review/config', { signal: AbortSignal.timeout(1500) });
        const result = await response.json();
        if (response.ok && result.code === 0) return { url, config: result.data };
      } catch {
        // The HTTP server may still be starting.
      }
    }
    await delay(300);
  }
  throw new Error('The local review service did not start.');
}

async function main() {
  const command = process.argv[2];
  if (command === '--stop' && !fs.existsSync(tokenFile)) return;
  initialize();
  if (command === '--serve') return supervise();
  if (command === '--stop' || command === '--restart') {
    const status = await request('status');
    if (status && await request('stop') !== 'stopped') throw new Error('Could not stop Video Review.');
    if (command === '--stop') return;
    for (let attempt = 0; attempt < 20 && await request('status'); attempt++) await delay(100);
  }
  if (command === '--settings') {
    open('notepad.exe', [configFile]);
    return;
  }
  if (!(await request('status'))) {
    const child = spawnWithLog(process.execPath, [__filename, '--serve'], { detached: true });
    child.unref();
  }
  const { url, config } = await ready();
  open('explorer.exe', [url + '/video-review/']);
  if (!config.visionEnabled) open('notepad.exe', [configFile]);
}

main().catch((error) => {
  if (fs.existsSync(dataDir)) fs.appendFileSync(logFile, String(error) + '\n');
  process.exitCode = 1;
});
