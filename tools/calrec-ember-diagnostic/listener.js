'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const readline = require('node:readline');
const { performance } = require('node:perf_hooks');
const { Monitor } = require('./monitor');

function parseOptions(argv, baseDir) {
    const configPath = path.join(baseDir, 'config.json');
    const options = { host: '10.10.10.15', port: 62001, matrixPath: '1.1.2', gpoCount: 20 };
    if (fs.existsSync(configPath)) Object.assign(options, JSON.parse(fs.readFileSync(configPath, 'utf8')));
    const flags = { '--host': 'host', '--port': 'port', '--path': 'matrixPath', '--count': 'gpoCount',
        '--duration': 'duration', '--log-dir': 'logDir' };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--help' || argv[i] === '-h') { options.help = true; continue; }
        const key = flags[argv[i]];
        if (!key || argv[i + 1] === undefined) throw new Error(`Unknown option or missing value: ${argv[i]}`);
        options[key] = argv[++i];
    }
    options.port = Number(options.port);
    options.gpoCount = Number(options.gpoCount);
    if (typeof options.host !== 'string' || !options.host.trim() || /[\s/\\]/.test(options.host)) throw new Error('Invalid host/IP address.');
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) throw new Error('Port must be 1-65535.');
    if (!/^\d+\.\d+\.\d+$/.test(options.matrixPath)) throw new Error('Matrix path must contain three numbers, for example 1.1.2.');
    if (!Number.isInteger(options.gpoCount) || options.gpoCount < 1 || options.gpoCount > 256) throw new Error('GPO count must be 1-256.');
    if (options.duration !== undefined) {
        options.duration = Number(options.duration);
        if (!Number.isFinite(options.duration) || options.duration <= 0) throw new Error('Duration must be positive seconds.');
    }
    return options;
}

function formatEvent(event) {
    switch (event.type) {
        case 'initial_state': return `INITIAL GPO ${String(event.gpo).padStart(2)} = ${event.active ? 'ON' : 'OFF'} (first observation, not a trigger) [packet ${event.packetId}]`;
        case 'state_change': return `CHANGE  GPO ${String(event.gpo).padStart(2)} = ${event.active ? 'ON ' : 'OFF'} ${event.edge} [packet ${event.packetId}]`;
        case 'snapshot': return `SNAPSHOT (${event.reason}): ${event.states.map(s => `${s.gpo}:${s.active === null ? '?' : s.active ? 'ON' : 'off'}`).join(' ')}; matrix reports=${event.matrixReports}`;
        case 'connected': return `CONNECTED (session ${event.connectionId}) from ${event.localAddress}:${event.localPort}`;
        case 'connecting': return `CONNECTING to ${event.host}:${event.port} (session ${event.connectionId})`;
        case 'disconnected': return 'DISCONNECTED. Cached states are now UNKNOWN.';
        case 'retry_scheduled': return `Retry in ${event.delayMs / 1000} seconds.`;
        case 'marker': return `MARKER: ${event.note}`;
        case 'matrix_metadata': return `MATRIX ${event.field} = ${event.value}`;
        case 'socket_error': case 'decode_error': case 'warning': return `${event.type.toUpperCase()}: ${event.message}`;
        case 'session_start': return `DIAGNOSTIC STARTED: ${event.host}:${event.port}, matrix ${event.matrixPath}, GPOs 1-${event.gpoCount}`;
        case 'session_end': return `STOPPED: ${event.reason}. Connections=${event.stats.connections}, transitions=${event.stats.changes}, decode errors=${event.stats.decodeErrors}`;
        default: return null;
    }
}

function createLogger(directory) {
    fs.mkdirSync(directory, { recursive: true });
    const name = `calrec-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
    const jsonPath = path.join(directory, `${name}.jsonl`);
    const textPath = path.join(directory, `${name}.txt`);
    const jsonFd = fs.openSync(jsonPath, 'wx');
    let textFd;
    try { textFd = fs.openSync(textPath, 'wx'); } catch (error) { fs.closeSync(jsonFd); throw error; }
    const started = performance.now();
    let seq = 0;
    let detailBytes = 0;
    let detailLimitReported = false;
    let closed = false;
    const record = data => {
        if (closed) return;
        const event = { seq: ++seq, timestamp: new Date().toISOString(),
            elapsedMs: Number((performance.now() - started).toFixed(3)), ...data };
        const detailed = ['wire', 'decoded_packet', 'keepalive'].includes(event.type);
        // Keep state/event logging even if a long session exhausts the 25 MiB raw capture budget.
        if (detailed && detailBytes >= 25 * 1024 * 1024) {
            if (!detailLimitReported) {
                detailLimitReported = true;
                record({ type: 'warning', message: 'Raw/decoded capture reached 25 MiB; state and connection logging continue.' });
            }
            return;
        }
        const line = JSON.stringify(event, (key, value) => key === 'parent' ? undefined : value instanceof Error
            ? { name: value.name, message: value.message, stack: value.stack } : value) + '\n';
        fs.writeSync(jsonFd, line);
        if (detailed) detailBytes += Buffer.byteLength(line);
        const message = formatEvent(event);
        if (message) {
            const text = `[${event.timestamp}] ${message}\n`;
            fs.writeSync(textFd, text);
            process.stdout.write(text);
        }
    };
    return { record, jsonPath, textPath, close() {
        if (!closed) { closed = true; fs.closeSync(jsonFd); fs.closeSync(textFd); }
    } };
}

async function main() {
    const baseDir = __dirname;
    const options = parseOptions(process.argv.slice(2), baseDir);
    if (options.help) {
        console.log('Calrec Ember+ GPO diagnostic (read-only)\n' +
            'Options: --host IP --port 62001 --path 1.1.2 --count 20 --duration SECONDS --log-dir DIRECTORY\n' +
            'Interactive commands (press Enter): m NOTE = marker, s = cached states, f = request refresh, r = reconnect, q = quit.');
        return;
    }
    let logger;
    try { logger = createLogger(options.logDir || path.join(baseDir, 'logs')); }
    catch (error) {
        if (options.logDir) throw error;
        logger = createLogger(path.join(os.homedir(), 'Calrec-Ember-Diagnostic-Logs'));
    }
    console.log('\nCalrec Ember+ GPO Diagnostic 1.0.0\n' +
        'Reads output states only. No GPIO writes, no shortcuts, no mixer actions.\n' +
        'An INITIAL line is a baseline; only CHANGE lines are observed transitions.\n' +
        '? means UNKNOWN, not OFF. No background polling is performed.\n' +
        'Commands + Enter: m NOTE (mark a test), s (states), f (refresh), r (reconnect), q (quit).\n' +
        `Detailed log: ${logger.jsonPath}\nReadable log: ${logger.textPath}\n`);
    logger.record({ type: 'session_start', ...options, utilityVersion: '1.0.0',
        libraryVersion: 'emberplus-connection@0.3.2-0', nodeVersion: process.version,
        platform: process.platform, arch: process.arch, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        mode: 'read-only', initialStatePolicy: 'unreported targets remain unknown; first absolute reports establish baselines' });
    const monitor = new Monitor(options, logger.record);
    const input = readline.createInterface({ input: process.stdin, terminal: false });
    let stopped = false;
    let durationTimer;
    function stop(reason, exitCode = 0) {
        if (stopped) return;
        stopped = true;
        clearTimeout(durationTimer);
        monitor.stop();
        logger.record({ type: 'session_end', reason, stats: monitor.stats });
        input.close();
        // Let the socket close event be logged before closing files.
        setTimeout(() => { logger.close(); process.exitCode = exitCode; }, 50);
    }
    input.on('line', line => {
        const command = line.trim();
        if (command === 'q') stop('user quit');
        else if (command === 's') monitor.snapshot();
        else if (command === 'f') monitor.refresh();
        else if (command === 'r') monitor.reconnect();
        else if (command.startsWith('m ')) monitor.record('marker', { note: command.slice(2) });
        else if (command) console.log('Use m NOTE, s, f, r or q, then Enter.');
    });
    process.on('SIGINT', () => stop('Ctrl+C'));
    process.on('SIGTERM', () => stop('termination signal'));
    process.on('uncaughtException', error => {
        logger.record({ type: 'warning', message: `Unexpected error: ${error.stack || error.message}` });
        stop('unexpected error', 1);
    });
    process.on('unhandledRejection', error => {
        logger.record({ type: 'warning', message: `Unexpected rejection: ${String(error)}` });
        stop('unexpected rejection', 1);
    });
    if (options.duration) durationTimer = setTimeout(() => stop('duration completed'), options.duration * 1000);
    monitor.start();
}

if (require.main === module) main().catch(error => {
    console.error(`Cannot start diagnostic: ${error.message}`);
    process.exitCode = 1;
});

module.exports = { parseOptions, formatEvent, createLogger };

