const { spawn, execFile } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const installDir = __dirname;
const entry = path.join(installDir, 'app', 'dist', 'main.js');
const dataDir = fs.existsSync(path.join(installDir, 'portable.flag'))
  ? path.join(installDir, 'userdata')
  : path.join(process.env.LOCALAPPDATA, 'VideoReview');
const configFile = path.join(dataDir, '.env');
const stateFile = path.join(dataDir, 'port');
const tokenFile = path.join(dataDir, 'launcher-token');
const logFile = path.join(dataDir, 'startup.log');
const tempDir = path.join(dataDir, 'temp');
const pipe = '\\\\.\\pipe\\VideoReview-' + createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0, 32);
const ports = Array.from({ length: 11 }, (_, index) => 3030 + index);

function isPort(value) {
  return Number.isInteger(value) && value >= 1024 && value <= 65535;
}

function log(message) {
  fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\r\n`);
}

function serviceEnv(port) {
  const env = { ...process.env };
  // The desktop user's saved key must take precedence over inherited variables.
  for (const name of Object.keys(env)) {
    if (name.toUpperCase() === 'DEEPSEEK_API_KEY') delete env[name];
  }
  return {
    ...env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    VIDEO_REVIEW_DESKTOP: '1',
    VIDEO_REVIEW_CONCURRENCY: '3',
    LOG_DIR: path.join(dataDir, 'logs'),
    WORKBENCH_DATA_FILE: path.join(dataDir, 'data', 'prompt-workbench.json'),
    VIDEO_FFMPEG_PATH: path.join(installDir, 'ffmpeg', 'ffmpeg.exe'),
    VIDEO_FFPROBE_PATH: path.join(installDir, 'ffmpeg', 'ffprobe.exe'),
    TEMP: tempDir,
    TMP: tempDir,
  };
}

function initialize() {
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    fs.writeFileSync(configFile, 'DEEPSEEK_API_KEY=\r\n', { flag: 'wx', mode: 0o600 });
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
  // Ask Windows for a free port if the entire preferred range is reserved.
  for (const port of new Set([...(isPort(preferred) ? [preferred] : []), ...ports, 0])) {
    const available = await new Promise((resolve) => {
      const tester = net.createServer();
      tester.once('error', () => resolve(0));
      tester.listen(port, '127.0.0.1', () => {
        const selected = tester.address().port;
        tester.close(() => resolve(selected));
      });
    });
    if (available) return available;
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

function startService(port, foreground = false) {
  const options = { cwd: dataDir, env: serviceEnv(port) };
  return foreground
    ? spawn(process.execPath, [entry], { ...options, stdio: 'inherit' })
    : spawnWithLog(process.execPath, [entry], options);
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
          execFile(path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {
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
    fs.writeFileSync(stateFile, String(port));
    log(`Starting ${entry} on 127.0.0.1:${port}`);
    child = startService(port);
    child.once('error', (error) => {
      log(error);
      server.close();
    });
    child.once('exit', (code, signal) => {
      if (stopping) return;
      log(`Service exited unexpectedly (code=${code}, signal=${signal})`);
      server.close();
    });
  } catch (error) {
    server.close();
    throw error;
  }
}

async function ready() {
  const deadline = Date.now() + 45000;
  let lastError = 'No response from the service supervisor';
  while (Date.now() < deadline) {
    const port = Number(await request('status'));
    if (isPort(port)) {
      const url = 'http://127.0.0.1:' + port;
      try {
        // The config endpoint checks both media executables with a 5 s timeout.
        const response = await fetch(url + '/api/video-review/config', { signal: AbortSignal.timeout(7000) });
        const result = await response.json();
        if (response.ok && result.code === 0) return port;
        lastError = `${url} returned HTTP ${response.status} (code=${result.code})`;
      } catch (error) {
        lastError = `${url} ${error.cause || error}`;
      }
    }
    await delay(300);
  }
  throw new Error('Service startup timed out. ' + lastError);
}

async function main() {
  const command = process.argv[2];
  process.chdir(installDir);
  if (command === '--stop' && !fs.existsSync(tokenFile)) return;
  initialize();
  if (command === '--serve') return supervise();
  // A foreground fallback, independent of NSIS, named pipes and detached processes.
  if (command === '--console') {
    const port = await freePort();
    console.log(`请在浏览器打开 http://127.0.0.1:${port}/video-review/\n请保持此窗口打开，按 Ctrl+C 停止服务。`);
    const [code] = await once(startService(port, true), 'exit');
    process.exitCode = code ?? 1;
    return;
  }
  if (command === '--stop' || command === '--restart') {
    const status = await request('status');
    if (status && await request('stop') !== 'stopped') throw new Error('Could not stop Video Review.');
    if (command === '--stop') return;
    for (let attempt = 0; attempt < 20 && await request('status'); attempt++) await delay(100);
  }
  fs.accessSync(entry, fs.constants.R_OK);
  log(`Launching from ${installDir} with ${process.execPath}`);
  if (!(await request('status'))) {
    const child = spawnWithLog(process.execPath, [__filename, '--serve'], { cwd: installDir, detached: true });
    await once(child, 'spawn');
    child.unref();
  }
  const port = await ready();
  log(`Ready at http://127.0.0.1:${port}/video-review/`);
  // launcher.nsi opens the URL via the Windows default HTTP handler.
  process.stdout.write(String(port));
}

main().catch((error) => {
  console.error(error.message);
  try {
    log(error.stack || error);
  } catch (logError) {
    console.error(logError.message);
  }
  process.exitCode = 1;
});
