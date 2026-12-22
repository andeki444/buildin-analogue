import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseEnv } from 'node:util'

const postgres = 'C:/Program Files/PostgreSQL/18/bin/pg_ctl.exe'
const data = join(process.cwd(), '.runtime', 'dev-postgres')
const services = []
let ownsDatabase = false
let stopping = false

function run(file, args) {
  const result = spawnSync(file, args, { stdio: 'inherit', windowsHide: true })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error('Ошибка запуска ' + file)
}

function busy(port) {
  return new Promise(resolve => {
    const socket = createConnection(port, '127.0.0.1')
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => resolve(false))
  })
}

function launch(args) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', windowsHide: true })
  services.push(child)
  child.once('exit', () => { if (!stopping) stop(1) })
}

function stop(code) {
  if (stopping) return
  stopping = true
  for (const child of services) if (child.exitCode === null) child.kill()
  if (ownsDatabase) run(postgres, ['-D', data, '-m', 'fast', '-w', 'stop'])
  process.exitCode = code
}

async function start() {
  if (await busy(3000) || await busy(3001)) throw new Error('Порт 3000 или 3001 занят. Проверьте, открыт ли уже Дубль.')
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/dev-db.ps1', '-InitializeOnly'])
  const { DATABASE_URL } = parseEnv(readFileSync('.env.local', 'utf8'))
  const url = new URL(DATABASE_URL)
  if (url.host !== '127.0.0.1:55434' || url.pathname !== '/postgres' || url.username !== 'dubl' || url.search) {
    throw new Error('Локальный запуск требует базу Дубля по адресу 127.0.0.1:55434. Проверьте .env.local.')
  }
  Object.assign(process.env, {
    DATABASE_URL, APP_ORIGIN: 'http://localhost:3000', COOKIE_SECURE: 'false', TRUST_PROXY_IP: 'false',
    COLLAB_HOST: '127.0.0.1', COLLAB_PORT: '3001', PUBLIC_COLLAB_URL: 'ws://localhost:3001/collab',
    NEXT_TELEMETRY_DISABLED: '1',
  })
  if (await busy(55434)) run(postgres, ['-D', data, 'status'])
  else {
    run(postgres, ['-D', data, '-l', join(process.cwd(), '.runtime', 'local-db.log'), '-o', '-h 127.0.0.1 -p 55434', '-w', 'start'])
    ownsDatabase = true
  }
  run(process.execPath, ['--import', 'tsx', 'src/server/migrate.ts'])
  launch(['--import', 'tsx', 'src/server/collab.ts'])
  launch(['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '3000'])
  for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
    const ready = await Promise.all(['3001/health', '3000/api/health'].map(async path => {
      try {
        const response = await fetch('http://127.0.0.1:' + path, { signal: AbortSignal.timeout(4000) })
        return response.ok && (await response.json()).ok
      } catch { return false }
    }))
    if (ready.every(Boolean)) {
      console.log('Дубль запущен · http://localhost:3000 · Ctrl+C для остановки')
      if (process.argv.includes('--check')) stop(0)
      else {
        const browser = spawn('explorer.exe', ['http://localhost:3000'], { stdio: 'ignore', windowsHide: true })
        browser.on('error', () => console.log('Откройте http://localhost:3000 в браузере.'))
        browser.unref()
      }
      return
    }
    await delay(1000)
  }
  throw new Error('Не удалось запустить все службы Дубля.')
}

process.once('SIGINT', () => stop(0))
process.once('SIGTERM', () => stop(0))
start().catch(error => { console.error(error.message); stop(1) })
