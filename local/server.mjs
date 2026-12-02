// =====================================================================
//  Mi Edificio — servidor local
//  Un solo programa que sirve la app (carpeta web/), guarda la base de datos en una carpeta
//  (Postgres embebido, PGlite) y hace lo que en la nube hace Supabase: cuentas, permisos,
//  archivos, avisos de cambios, tareas programadas, notificaciones push y respaldos.
//
//  La seguridad sigue en supabase/schema.sql: cada petición se ejecuta con el rol
//  "authenticated" y el usuario de la sesión, así que rigen las mismas políticas RLS.
//
//  Uso:  npm install && npm start          (dentro de local/)
//  Variables: PUERTO (8080) · MI_EDIFICIO_DATOS (local/datos) · MI_EDIFICIO_CONTACTO (mailto:…)
//  El correo saliente (SMTP) se configura en la app: Administración → Correo.
// =====================================================================
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const WEB = path.join(RAIZ, 'web');
const DATOS = path.resolve(process.env.MI_EDIFICIO_DATOS || path.join(AQUI, 'datos'));
const PUERTO = Number(process.env.PUERTO || process.env.PORT || 8080);
const DIR = { db: path.join(DATOS, 'db'), archivos: path.join(DATOS, 'archivos'), respaldos: path.join(DATOS, 'respaldos') };
const SESION_DIAS = 30, MAX_JSON = 2 * 1024 * 1024, MAX_ARCHIVO = 15 * 1024 * 1024;
const log = (...a) => console.log(new Date().toISOString().slice(0, 19).replace('T', ' '), ...a);

// ---------------------------------------------------------------------
// Arranque: carpetas, configuración local, base de datos y esquema
// ---------------------------------------------------------------------
for (const d of Object.values(DIR)) fs.mkdirSync(d, { recursive: true });

const restaurar = process.argv.includes('--restaurar') ? process.argv[process.argv.indexOf('--restaurar') + 1] : null;
let opcionesDb = { extensions: { pgcrypto } };
if (restaurar) {
  if (fs.readdirSync(DIR.db).length) { console.error(`Para restaurar, la carpeta ${DIR.db} debe estar vacía (muévela primero).`); process.exit(1); }
  opcionesDb.loadDataDir = new Blob([fs.readFileSync(restaurar)]);
  log('Restaurando la base de datos desde', restaurar);
}

// --- Respaldo cifrado: formato y restauración ------------------------------------------
// Archivo = "MEB1" + sal(16) + iv(12) + AES-256-GCM(contenido) + etiqueta(16). La llave sale de la
// contraseña del respaldo (scrypt), así que para restaurar basta la carpeta y esa contraseña.
const MAGIA = Buffer.from('MEB1');
const derivar = (clave, sal) => crypto.scryptSync(clave, sal, 32);
function sellar(llave, sal, buf) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', llave, iv); const x = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([MAGIA, sal, iv, x, c.getAuthTag()]); }
const llaves = new Map();
function abrirSellado(clave, buf) {
  if (buf.length < 48 || !buf.subarray(0, 4).equals(MAGIA)) throw new Error('No es un respaldo de Mi Edificio');
  const sal = buf.subarray(4, 20), k = sal.toString('hex'); if (!llaves.has(k)) llaves.set(k, derivar(clave, sal));
  const d = crypto.createDecipheriv('aes-256-gcm', llaves.get(k), buf.subarray(20, 32)); d.setAuthTag(buf.subarray(buf.length - 16));
  try { return Buffer.concat([d.update(buf.subarray(32, buf.length - 16)), d.final()]); } catch { throw new Error('La contraseña del respaldo no es correcta, o el archivo está dañado'); }
}
const recorrer = (dir, rel = '') => !fs.existsSync(dir) ? [] : fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? recorrer(path.join(dir, e.name), rel + e.name + '/') : [rel + e.name]);

const iNube = process.argv.indexOf('--restaurar-nube');
if (iNube > 0) {
  const carpeta = path.resolve(process.argv[iNube + 1] || '');
  if (fs.readdirSync(DIR.db).length) { console.error(`Para restaurar, la carpeta ${DIR.db} debe estar vacía (muévela primero).`); process.exit(1); }
  const bases = recorrer(path.join(carpeta, 'base')).filter(x => x.endsWith('.meb')).sort();
  if (!bases.length) { console.error(`No hay respaldos en ${path.join(carpeta, 'base')}`); process.exit(1); }
  let clave = process.env.MI_EDIFICIO_CLAVE_RESPALDO;
  if (!clave) { const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout }); clave = await rl.question('Contraseña del respaldo: '); rl.close(); }
  try {
    const j = JSON.parse(abrirSellado(clave, fs.readFileSync(path.join(carpeta, 'base', bases.at(-1)))).toString('utf8'));
    opcionesDb.loadDataDir = new Blob([Buffer.from(j.db, 'base64')]);
    fs.writeFileSync(path.join(DATOS, 'config.json'), JSON.stringify(j.config, null, 2), { mode: 0o600 });
    const arch = recorrer(path.join(carpeta, 'archivos')).filter(x => x.endsWith('.enc'));
    for (const a of arch) { const dest = path.join(DIR.archivos, ...a.slice(0, -4).split('/')); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, abrirSellado(clave, fs.readFileSync(path.join(carpeta, 'archivos', a)))); }
    log(`Restaurado el respaldo ${bases.at(-1)} con ${arch.length} archivos. Vuelve a configurar el respaldo en Administración → Edificio.`);
  } catch (e) { console.error('No se pudo restaurar:', e.message); process.exit(1); }
}

const db = await PGlite.create({ dataDir: DIR.db, ...opcionesDb });

// ---------------------------------------------------------------------
// Actualización segura de la base de datos
//  1. La base recuerda qué versión del programa la dejó como está (sistema.instalacion).
//  2. Antes de que una versión distinta la toque, se guarda una copia completa.
//  3. El esquema se aplica dentro de una sola transacción: o queda todo, o no cambia nada.
//  4. Si falla, o si el programa es más antiguo que la base, el servidor NO atiende la app:
//     muestra una página de mantención con qué hacer. Nunca corre código nuevo sobre datos a medio migrar.
// (MI_EDIFICIO_VERSION y MI_EDIFICIO_ESQUEMA existen para las pruebas.)
// ---------------------------------------------------------------------
const leer = f => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const VERSION_APP = process.env.MI_EDIFICIO_VERSION || leer(path.join(RAIZ, 'VERSION')) || leer(path.join(RAIZ, 'instalado.txt')) || '0.0.0';
const REPO = process.env.MI_EDIFICIO_REPO || 'jlfernandezo/mi-edificio';
const cmpVersion = (a, b) => { const x = String(a).split('.').map(n => parseInt(n, 10) || 0), y = String(b).split('.').map(n => parseInt(n, 10) || 0); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1; return 0; };
const tablaExiste = async t => (await db.query(`select to_regclass($1) is not null as ok`, [t])).rows[0].ok;
const versionDb = await tablaExiste('sistema.instalacion') ? ((await db.query(`select version from sistema.instalacion where id = 1`)).rows[0]?.version || null) : null;
const baseConDatos = await tablaExiste('public.usuarios');
let MANTENCION = null, copiaPrevia = '';
if (versionDb && cmpVersion(versionDb, VERSION_APP) > 0 && !process.env.MI_EDIFICIO_PERMITIR_RETROCESO) {
  MANTENCION = { motivo: 'retroceso', de: versionDb, a: VERSION_APP };
} else {
  if (baseConDatos && versionDb !== VERSION_APP) {
    copiaPrevia = `antes-de-actualizar-${versionDb || 'anterior'}-a-${VERSION_APP}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.tar.gz`;
    fs.writeFileSync(path.join(DIR.respaldos, copiaPrevia), Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()));
    fs.readdirSync(DIR.respaldos).filter(x => x.startsWith('antes-de-actualizar-')).sort((a, b) => a.slice(-26) < b.slice(-26) ? -1 : 1).slice(0, -5).forEach(x => fs.rmSync(path.join(DIR.respaldos, x), { force: true }));
    log(`Actualizando la base de datos de ${versionDb || 'una versión anterior'} a ${VERSION_APP}. Copia previa: ${copiaPrevia}`);
  }
  try {
    await db.transaction(async tx => {
      await tx.exec(fs.readFileSync(path.join(AQUI, 'base.sql'), 'utf8'));
      await tx.exec(fs.readFileSync(process.env.MI_EDIFICIO_ESQUEMA || path.join(RAIZ, 'supabase', 'schema.sql'), 'utf8'));
      await tx.exec(`update public.plataforma set push_url = 'local' where coalesce(push_url, '') = '';
        create schema if not exists sistema;
        create table if not exists sistema.instalacion (id int primary key default 1 check (id = 1), version text not null, actualizado timestamptz default now(), historial jsonb not null default '[]'::jsonb);
        create or replace function auth.cerrar_si_baja() returns trigger language plpgsql security definer as $f$
        begin
          if tg_op = 'DELETE' then delete from auth.sesiones where user_id = old.id; return old; end if;
          if new.estado is distinct from 'activo' and old.estado = 'activo' then delete from auth.sesiones where user_id = new.id; end if;
          return new;
        end $f$;
        drop trigger if exists cerrar_sesiones_baja on public.usuarios;
        create trigger cerrar_sesiones_baja after update of estado or delete on public.usuarios for each row execute function auth.cerrar_si_baja();`);
      if (versionDb !== VERSION_APP) await tx.query(`insert into sistema.instalacion (id, version, historial) values (1, $1, jsonb_build_array(jsonb_build_object('de', $2::text, 'a', $1::text, 'fecha', now())))
        on conflict (id) do update set version = excluded.version, actualizado = now(), historial = sistema.instalacion.historial || excluded.historial`, [VERSION_APP, versionDb]);
    });
    if (baseConDatos && versionDb !== VERSION_APP) log(`Base de datos actualizada a ${VERSION_APP}.`);
  } catch (e) {
    MANTENCION = { motivo: 'fallo', de: versionDb, a: VERSION_APP, detalle: e.message, copia: copiaPrevia };
    log(`LA ACTUALIZACIÓN A ${VERSION_APP} FALLÓ y se deshizo completa; los datos no cambiaron. Error: ${e.message}`);
  }
}
if (MANTENCION) await modoMantencion(MANTENCION);   // no retorna: el resto del servidor no se inicia

// Servidor mínimo para cuando no es seguro atender la app. Explica qué pasó y cómo volver a funcionar.
function modoMantencion(m) {
  const enlace = v => `https://github.com/${REPO}/releases/tag/v${v}`, h = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cuerpo = m.motivo === 'retroceso'
    ? `<p>Los datos de este edificio fueron actualizados por la versión <b>${h(m.de)}</b> de Mi Edificio, pero el programa instalado es la <b>${h(m.a)}</b>, que es más antigua y podría dañarlos.</p>
       <h2>Qué hacer</h2><p>Instala la versión ${h(m.de)} o una más nueva: <a href="${enlace(m.de)}">${enlace(m.de)}</a>. Los datos están intactos.</p>`
    : `<p>La actualización a la versión <b>${h(m.a)}</b> no se pudo aplicar. <b>Los datos del edificio no se modificaron</b>: el cambio se deshizo completo${m.copia ? ' y además quedó una copia previa en la carpeta de respaldos' : ''}.</p>
       <h2>Qué hacer</h2><ol>${m.de ? `<li>Vuelve a instalar la versión anterior (${h(m.de)}): <a href="${enlace(m.de)}">${enlace(m.de)}</a>. La app funcionará como antes.</li>` : '<li>Vuelve a instalar la versión que usabas antes. La app funcionará como antes.</li>'}
       <li>Avisa del problema en <a href="https://github.com/${REPO}/issues">github.com/${REPO}/issues</a>, con el detalle de más abajo, para que se corrija.</li></ol>`;
  const pagina = local => `<!DOCTYPE html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mi Edificio · En mantención</title>
    <body style="font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#141a26"><h1>Mi Edificio está en mantención</h1>
    ${local ? cuerpo + (m.detalle ? `<h2>Detalle técnico</h2><pre style="white-space:pre-wrap;background:#f4f6fa;padding:12px;border-radius:8px;font-size:13px">${h(m.detalle)}</pre>` : '') + (m.copia ? `<p style="color:#6b7280;font-size:14px">Copia previa: ${h(m.copia)}</p>` : '')
            : '<p>La administración está actualizando el sistema. Tus datos están a salvo. Vuelve a intentarlo más tarde.</p>'}</body></html>`;
  // el detalle solo se muestra a quien abre la página en este mismo computador
  const esLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
  const srv = http.createServer((req, res) => {
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Mi Edificio está en mantención. Revísalo en el computador del edificio.'); }
    if (req.url.startsWith('/api/')) { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ data: null, error: 'Mi Edificio está en mantención.', mantencion: m.motivo })); }
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '600' }); res.end(pagina(esLocal(req)));
  });
  const salir = async () => { srv.close(); try { await db.close(); } catch {} fs.rmSync(path.join(DATOS, 'servidor.pid'), { force: true }); process.exit(0); };
  const bandera = path.join(DATOS, 'detener'); fs.rmSync(bandera, { force: true }); fs.writeFileSync(path.join(DATOS, 'servidor.pid'), String(process.pid));
  setInterval(() => { if (fs.existsSync(bandera)) { fs.rmSync(bandera, { force: true }); salir(); } }, 1500);
  process.on('SIGINT', salir); process.on('SIGTERM', salir);
  srv.listen(PUERTO, () => { log(`Mi Edificio está funcionando EN MANTENCIÓN (${m.motivo}). Abre http://localhost:${PUERTO} en este computador para ver qué hacer.`); });
  return new Promise(() => {});
}

// ---------------------------------------------------------------------
// Llave de la configuración: los secretos de config.json (contraseña del correo, token del túnel, llave del
// respaldo, clave privada de las notificaciones y el secreto de la instalación) se guardan cifrados con una
// llave que vive FUERA de la carpeta de datos. En Windows, además, la protege DPAPI con la cuenta de Windows:
// copiar la carpeta de datos, o el archivo de la llave, a otro equipo no permite leerlos.
// ---------------------------------------------------------------------
const RUTA_LLAVE = process.env.MI_EDIFICIO_LLAVE || (process.platform === 'win32'
  ? path.join(process.env.APPDATA || os.homedir(), 'MiEdificio', `llave-${crypto.createHash('sha256').update(DATOS.toLowerCase()).digest('hex').slice(0, 10)}.bin`)
  : path.join(os.homedir(), '.config', 'mi-edificio', `llave-${crypto.createHash('sha256').update(DATOS).digest('hex').slice(0, 10)}.bin`));
function dpapi(accion, b64) {   // ProtectedData de .NET por PowerShell (sin dependencias nativas)
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:ME_DATO); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${accion}($b,$null,'CurrentUser'))`],
    { env: { ...process.env, ME_DATO: b64 }, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.status !== 0 || !r.stdout.trim()) throw new Error((r.stderr || r.error?.message || 'DPAPI no respondió').trim().slice(0, 200));
  return r.stdout.trim();
}
const LLAVE = { buf: null, modo: '', error: '' };
function cargarLlave() {
  try {
    if (fs.existsSync(RUTA_LLAVE)) {
      const t = fs.readFileSync(RUTA_LLAVE, 'utf8').trim();
      if (t.startsWith('dpapi:')) { LLAVE.buf = Buffer.from(dpapi('Unprotect', t.slice(6)), 'base64'); LLAVE.modo = 'dpapi'; }
      else { LLAVE.buf = Buffer.from(t.replace(/^archivo:/, ''), 'base64'); LLAVE.modo = 'archivo'; }
      if (LLAVE.buf.length !== 32) throw new Error('Llave dañada');
      return;
    }
    const nueva = crypto.randomBytes(32); let texto = 'archivo:' + nueva.toString('base64'); LLAVE.modo = 'archivo';
    if (process.platform === 'win32') {
      try { const p = dpapi('Protect', nueva.toString('base64')); if (Buffer.from(dpapi('Unprotect', p), 'base64').equals(nueva)) { texto = 'dpapi:' + p; LLAVE.modo = 'dpapi'; } }
      catch (e) { log('DPAPI no disponible; la llave queda en un archivo aparte:', e.message); }
    }
    fs.mkdirSync(path.dirname(RUTA_LLAVE), { recursive: true });
    fs.writeFileSync(RUTA_LLAVE, texto, { mode: 0o600 });
    LLAVE.buf = nueva;
  } catch (e) {
    LLAVE.buf = null; LLAVE.error = e.message;
    log(`NO SE PUDO LEER LA LLAVE DE LA CONFIGURACIÓN (${RUTA_LLAVE}): ${e.message}. Los secretos cifrados no se pueden usar; vuelve a configurar el correo, el túnel y el respaldo, o restaura la llave.`);
  }
}
cargarLlave();
const SECRETOS = [['secreto'], ['vapid', 'privateKey'], ['correo', 'clave'], ['tunel', 'token'], ['respaldo', 'llave']];
const sellarCfg = v => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', LLAVE.buf, iv); const x = Buffer.concat([c.update(String(v), 'utf8'), c.final()]); return 'enc:v1:' + Buffer.concat([iv, x, c.getAuthTag()]).toString('base64'); };
const abrirCfg = v => { const b = Buffer.from(v.slice(7), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', LLAVE.buf, b.subarray(0, 12)); d.setAuthTag(b.subarray(b.length - 16)); return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString('utf8'); };
const enRuta = (o, r) => r.slice(0, -1).reduce((x, k) => (x && typeof x === 'object' ? x[k] : undefined), o);
const SIN_LLAVE = new Set();   // secretos que quedaron cifrados y no se pudieron abrir (no se pisan al guardar)
function leerCfg(texto) {
  const c = JSON.parse(texto);
  for (const r of SECRETOS) { const o = enRuta(c, r), k = r.at(-1); if (!o || typeof o[k] !== 'string' || !o[k].startsWith('enc:v1:')) continue;
    if (!LLAVE.buf) { SIN_LLAVE.add(r.join('.')); continue; }
    try { o[k] = abrirCfg(o[k]); } catch { SIN_LLAVE.add(r.join('.')); log(`No se pudo descifrar ${r.join('.')} de la configuración (¿llave de otro equipo?).`); } }
  return c;
}
const rutaCfg = path.join(DATOS, 'config.json');
let CFG = fs.existsSync(rutaCfg) ? leerCfg(fs.readFileSync(rutaCfg, 'utf8')) : {};
// Un secreto que no se pudo abrir no se puede usar: se descarta para que se vuelva a configurar (salvo el de la instalación)
for (const r of SIN_LLAVE) { const p = r.split('.'), o = enRuta(CFG, p); if (r !== 'secreto' && o) delete o[p.at(-1)]; }
if (SIN_LLAVE.has('secreto')) { log('El secreto de la instalación no se pudo abrir: se crea otro. Quien tenga la verificación en dos pasos deberá entrar con un código de respaldo y volver a activarla.'); delete CFG.secreto; }
let webpush = null;
try { webpush = (await import('web-push')).default; } catch { log('web-push no está instalado: sin notificaciones push'); }
let nodemailer = null;
try { nodemailer = (await import('nodemailer')).default; } catch { log('nodemailer no está instalado: sin envío de correos'); }
if (!CFG.secreto) CFG.secreto = crypto.randomBytes(32).toString('hex');
if (!CFG.vapid && webpush) CFG.vapid = webpush.generateVAPIDKeys();
const guardarCfg = () => {
  const c = structuredClone(CFG);
  if (LLAVE.buf) for (const r of SECRETOS) { const o = enRuta(c, r), k = r.at(-1); if (o && typeof o[k] === 'string' && o[k] && !o[k].startsWith('enc:v1:')) o[k] = sellarCfg(o[k]); }
  fs.writeFileSync(rutaCfg, JSON.stringify(c, null, 2), { mode: 0o600 });
};
guardarCfg();
if (webpush && CFG.vapid) webpush.setVapidDetails(process.env.MI_EDIFICIO_CONTACTO || 'mailto:admin@example.com', CFG.vapid.publicKey, CFG.vapid.privateKey);

// Catálogo: tablas, claves primarias y funciones que la app puede usar (las de "public")
const ident = s => { if (typeof s !== 'string' || !/^[a-z_][a-z0-9_]*$/.test(s)) throw new Fallo('Nombre no válido'); return '"' + s + '"'; };
const TABLAS = new Map(), FUNCIONES = new Map();
{
  const t = await db.query(`select c.relname t, coalesce((select array_agg(a.attname order by k.ord) from pg_index i
      join unnest(i.indkey) with ordinality k(attnum, ord) on true join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
      where i.indrelid = c.oid and i.indisprimary), '{}') pk
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'`);
  t.rows.forEach(r => TABLAS.set(r.t, { pk: r.pk }));
  const f = await db.query(`select p.proname n, p.proretset s, p.provolatile v, format_type(p.prorettype, null) r,
      coalesce(p.proargnames, '{}') nombres, array(select format_type(x, null) from unnest(p.proargtypes) x) tipos
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype`);
  f.rows.forEach(r => FUNCIONES.set(r.n, { set: r.s, volatil: r.v === 'v', ret: r.r, args: r.tipos.map((tipo, i) => ({ nombre: r.nombres[i], tipo })) }));
}

class Fallo extends Error { constructor(m, estado = 400, extra = null) { super(m); this.estado = estado; this.extra = extra; } }
// Ejecuta fn dentro de una transacción con los permisos del usuario (o del sistema si uid es null)
const como = (uid, fn) => db.transaction(async tx => {
  await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || '']);
  if (uid) await tx.exec('set local role authenticated');
  return fn(tx);
});

// ---------------------------------------------------------------------
// Cuentas y sesiones
// ---------------------------------------------------------------------
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (c, sal) => new Promise((ok, mal) => crypto.scrypt(c, sal, 64, (e, k) => e ? mal(e) : ok(k)));
const cifrar = async clave => { const sal = crypto.randomBytes(16); return sal.toString('hex') + ':' + (await scrypt(clave, sal)).toString('hex'); };
const FICTICIA = '00000000000000000000000000000000:' + '0'.repeat(128);   // para tardar lo mismo cuando el correo no existe
const coincide = async (clave, guardada) => { const [sal, h] = String(guardada || FICTICIA).split(':'); if (!sal || !h) return false; const x = await scrypt(clave, Buffer.from(sal, 'hex')); const y = Buffer.from(h, 'hex'); return x.length === y.length && crypto.timingSafeEqual(x, y) && guardada !== FICTICIA; };
// Bloqueo por cuenta: cada 10 fallos seguidos (contraseña o código), 15 minutos, que se duplican hasta 24 horas
async function fallo(uid) {
  await db.query(`update auth.users set fallos = fallos + 1, bloqueo_hasta = case when (fallos + 1) % 10 = 0 then now() + least(interval '24 hours', interval '15 minutes' * power(2, (fallos + 1) / 10 - 1)) else bloqueo_hasta end where id = $1`, [uid]);
}
const BLOQUEADA = 'Demasiados intentos para esta cuenta. Espera unos minutos o pide ayuda a la administración.';
const MIN_CLAVE = 12;
const validarClave = c => { if (typeof c !== 'string' || c.length < MIN_CLAVE || c.length > 200) throw new Fallo(`La contraseña debe tener al menos ${MIN_CLAVE} caracteres`); };
const galleta = req => (req.headers.cookie || '').split(';').map(x => x.trim().split('=')).find(x => x[0] === 'me_sesion')?.[1] || '';
const esHttps = req => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const ponerGalleta = (req, res, token, seg) => res.setHeader('Set-Cookie', `me_sesion=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seg}${esHttps(req) ? '; Secure' : ''}`);
async function sesionDe(req) {
  const tk = galleta(req); if (!tk) return null;
  const r = await db.query(`select u.id, u.email, u.clave_corta, u.clave_temporal from auth.sesiones s join auth.users u on u.id = s.user_id where s.token_hash = $1 and s.expira > now()`, [sha(tk)]);
  return r.rows[0] ? { user: { id: r.rows[0].id, email: r.rows[0].email, clave_corta: r.rows[0].clave_corta, clave_temporal: r.rows[0].clave_temporal } } : null;
}
async function abrirSesion(req, res, user) {
  const tk = crypto.randomBytes(32).toString('base64url');
  await db.query(`insert into auth.sesiones (token_hash, user_id, expira, confirmado_at) values ($1, $2, now() + make_interval(days => $3), now())`, [sha(tk), user.id, SESION_DIAS]);   // recién entró: cuenta como confirmación
  ponerGalleta(req, res, tk, SESION_DIAS * 86400);
  const f = (await db.query(`select clave_corta, clave_temporal from auth.users where id = $1`, [user.id])).rows[0] || {};
  return { user: { id: user.id, email: user.email, clave_corta: !!f.clave_corta, clave_temporal: !!f.clave_temporal } };
}
// ---------- Verificación en dos pasos (TOTP, RFC 6238: 30 s, 6 dígitos, SHA-1, compatible con cualquier app) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const aBase32 = buf => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; };
const deBase32 = s => { const bits = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '').split('').map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join(''); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
function totp(secreto, paso) {
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(paso));
  const h = crypto.createHmac('sha1', secreto).update(m).digest(), o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}
// El secreto se guarda cifrado con una llave derivada del secreto de la instalación (que viaja en el respaldo cifrado)
const llaveTotp = () => crypto.createHash('sha256').update('mi-edificio-totp|' + CFG.secreto).digest();
const cifrarT = buf => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', llaveTotp(), iv); const x = Buffer.concat([c.update(buf), c.final()]); return Buffer.concat([iv, x, c.getAuthTag()]).toString('base64'); };
const descifrarT = s => { const b = Buffer.from(s, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', llaveTotp(), b.subarray(0, 12)); d.setAuthTag(b.subarray(b.length - 16)); return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]); };
// Devuelve el intervalo que calza (±30 s), o 0
function pasoValido(secreto, codigo, ultimo) {
  const c = String(codigo || '').replace(/\D/g, ''); if (c.length !== 6) return 0;
  const ahora = Math.floor(Date.now() / 30000);
  for (const p of [ahora, ahora - 1, ahora + 1]) if (p > ultimo && crypto.timingSafeEqual(Buffer.from(totp(secreto, p)), Buffer.from(c))) return p;
  return 0;
}
const nuevosCodigos = () => Array.from({ length: 10 }, () => { const x = crypto.randomBytes(5).toString('hex').toUpperCase(); return x.slice(0, 5) + '-' + x.slice(5); });
const normCodigo = c => String(c || '').toUpperCase().replace(/[^0-9A-F]/g, '');
// Segundo paso pendiente: tras la contraseña correcta queda un desafío de 5 minutos y 5 intentos
const desafios = new Map();
setInterval(() => { const a = Date.now(); for (const [k, v] of desafios) if (v.expira < a) desafios.delete(k); }, 60000).unref();
async function verificarSegundo(uid, codigo) {
  const r = (await db.query(`select totp_secreto, totp_respaldo, totp_paso from auth.users where id = $1 and totp_activo`, [uid])).rows[0];
  if (!r) return false;
  const p = pasoValido(descifrarT(r.totp_secreto), codigo, Number(r.totp_paso));
  if (p) { await db.query(`update auth.users set totp_paso = $2 where id = $1`, [uid, p]); return true; }
  const h = sha(normCodigo(codigo));
  if (normCodigo(codigo).length === 10 && r.totp_respaldo.includes(h)) { await db.query(`update auth.users set totp_respaldo = array_remove(totp_respaldo, $2) where id = $1`, [uid, h]); return 'respaldo'; }
  return false;
}

// Cambios delicados (respaldo, túnel, correo, actualizar, contraseñas, verificación en dos pasos): piden volver a
// confirmar la identidad si no se hizo en los últimos 10 minutos, aunque haya una sesión abierta
const VENTANA_CONFIRMACION = Number(process.env.MI_EDIFICIO_CONFIRMAR_SEG) || 600;
async function exigirConfirmacion(req) {
  const r = await db.query(`select s.confirmado_at > now() - make_interval(secs => ${VENTANA_CONFIRMACION}) as ok, u.totp_activo from auth.sesiones s join auth.users u on u.id = s.user_id where s.token_hash = $1`, [sha(galleta(req))]);
  if (!r.rows[0]?.ok) throw new Fallo('Confirma tu identidad para hacer este cambio', 403, { reconfirmar: true, codigo: !!r.rows[0]?.totp_activo });
}

// Freno a los intentos de adivinar contraseñas: 8 fallos seguidos → 5 minutos de espera
const intentos = new Map();
const ipDe = req => (req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
function frenar(clave) { const x = intentos.get(clave); if (x && x.n >= 8 && x.hasta > Date.now()) throw new Fallo('Demasiados intentos. Espera unos minutos.', 429); }
function anotar(clave, ok) { if (ok) return intentos.delete(clave); const x = intentos.get(clave) || { n: 0 }; x.n++; x.hasta = Date.now() + 5 * 60000; intentos.set(clave, x); }
setInterval(() => { const a = Date.now(); for (const [k, v] of intentos) if (v.hasta < a) intentos.delete(k); }, 600000).unref();

const CORREO_RX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const INVITACION_DIAS = 7;
const ROLES_INVITABLES = ['residente', 'propietario', 'conserje', 'comite'];
const SIN_CLAVE = 'invitacion';   // sin ':': no coincide con ninguna contraseña hasta que la persona elija la suya
// Dirección de la app para el enlace: la del acceso desde internet si está activo; si no, la que usa la administración
function baseApp(req, sugerida) {
  const t = estadoTunel(); const fija = t.direccionFija || t.direccion;
  if (fija) return fija.replace(/\/?$/, '/');
  try { const u = new URL(String(sugerida || req.headers.origin || '')); if (hostPermitido(u.host)) return u.origin + u.pathname.replace(/[^/]*$/, ''); } catch {}
  return `http://localhost:${PUERTO}/`;
}
async function invitacionDe(token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const r = await db.query(`select a.id, a.email, u.nombre, u.depto, e.nombre as edificio from auth.users a join public.usuarios u on u.id = a.id join public.edificios e on e.id = u.edificio_id
    where a.invitacion = $1 and a.invitacion_expira > now()`, [sha(token)]);
  return r.rows[0] || null;
}
// El trabajador de correos cambia el marcador por el enlace vigente al enviar (si se reenvió, el antiguo ya no sirve)
async function ponerEnlaces(texto) {
  const m = [...texto.matchAll(/\[\[ACTIVAR:([0-9a-f-]{36})\]\]/g)]; if (!m.length) return texto;
  for (const [marca, uid] of m) {
    const r = (await db.query(`select invitacion_enlace, invitacion_expira > now() as vigente from auth.users where id = $1`, [uid])).rows[0];
    let enlace = '(este enlace ya no está vigente: si aún no eliges tu contraseña, pide otra invitación a la administración)';
    if (r?.invitacion_enlace && r.vigente) try { enlace = descifrarT(r.invitacion_enlace).toString('utf8'); } catch {}
    texto = texto.split(marca).join(enlace);
  }
  return texto;
}

const AUTH = {
  // La administración crea la cuenta de un residente (o del comité o conserjería) y le llega un correo para activarla
  async invitar(req, res, b, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const yo = (await como(ses.user.id, tx => tx.query(`select public.es_admin() as admin, public.mi_edificio() as ed`))).rows[0];
    if (!yo?.admin) throw new Fallo('Solo la administración puede invitar', 403);
    const email = String(b.email || '').trim().toLowerCase();
    if (!CORREO_RX.test(email) || email.length > 200) throw new Fallo('El correo no es válido');
    frenar('inv|' + ses.user.id); anotar('inv|' + ses.user.id, false);   // a lo más 8 por cada 5 minutos… salvo que salgan bien
    const ya = (await db.query(`select a.id, a.invitacion is not null as pendiente, u.edificio_id from auth.users a left join public.usuarios u on u.id = a.id where a.email = $1`, [email])).rows[0];
    let uid, reenviada = false;
    if (ya) {
      if (!ya.pendiente || ya.edificio_id !== yo.ed) throw new Fallo('Ese correo ya tiene una cuenta en Mi Edificio. Si es de este edificio, búscala en Usuarios.');
      uid = ya.id; reenviada = true;
    } else {
      const nombre = String(b.nombre || '').trim().slice(0, 120), depto = String(b.depto || '').trim().slice(0, 20);
      const rol = ROLES_INVITABLES.includes(b.rol) ? b.rol : 'residente';
      if (!nombre) throw new Fallo('Escribe el nombre de la persona');
      if (['residente', 'propietario'].includes(rol) && !depto) throw new Fallo('Indica el departamento');
      uid = (await db.query(`insert into auth.users (email, clave) values ($1, $2) returning id`, [email, SIN_CLAVE])).rows[0].id;
      try {
        await como(ses.user.id, async tx => {
          await tx.query(`insert into public.usuarios (id, edificio_id, nombre, depto, rol, estado) values ($1, public.mi_edificio(), $2, $3, $4, 'activo')`, [uid, nombre, depto, rol]);
          if (b.persona_id) await tx.query(`update public.registro_personas set uid = $1 where id = $2 and edificio_id = public.mi_edificio() and uid is null`, [uid, b.persona_id]);
        });
      } catch (e) { await db.query(`delete from auth.users where id = $1`, [uid]); throw e; }
    }
    const u = (await db.query(`select u.nombre, u.depto, u.rol, e.id as ed, e.nombre as edificio from public.usuarios u join public.edificios e on e.id = u.edificio_id where u.id = $1`, [uid])).rows[0];
    const base = baseApp(req, b.base), token = crypto.randomBytes(32).toString('base64url');
    await db.query(`update auth.users set invitacion = $2, invitacion_expira = now() + make_interval(days => $3), invitacion_enlace = $4 where id = $1`,
      [uid, sha(token), INVITACION_DIAS, cifrarT(Buffer.from(base + '#activar=' + token))]);
    const pila = (u.nombre.trim().split(/\s+/)[0] || '');
    const texto = `Hola ${pila}:\n\nLa administración de ${u.edificio} creó una cuenta a tu nombre en Mi Edificio, la app del edificio${u.depto ? ` (departamento ${u.depto})` : ''}.\n\n`
      + `Para entrar por primera vez, abre este enlace y elige tu contraseña (vale por ${INVITACION_DIAS} días):\n[[ACTIVAR:${uid}]]\n\n`
      + `Después entras con tu correo (${email}) y esa contraseña.\n\n`;
    const acceso = (await db.query(`select privado.texto_acceso($1, $2, $3) as t`, [u.ed, u.rol, base])).rows[0].t;
    await db.query(`select privado.encolar_correo($1, $2, $3, $4, $5, 'aviso', $6)`, [u.ed, email, u.nombre, 'Se creó tu cuenta en Mi Edificio · ' + u.edificio, texto + acceso, 'invitacion/' + uid]);
    anotar('inv|' + ses.user.id, true);
    setTimeout(() => despacharCorreos().catch(e => log('correo:', e.message)), 50);
    return { id: uid, reenviada, correo: !!CFG.correo && CFG.correo.activo !== false, enlace: base };
  },
  // Cuentas invitadas que aún no eligen su contraseña (para la lista de Usuarios)
  async invitaciones(req, res, b, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const yo = (await como(ses.user.id, tx => tx.query(`select public.es_admin() as admin, public.mi_edificio() as ed`))).rows[0];
    if (!yo?.admin) throw new Fallo('Solo la administración', 403);
    const r = await db.query(`select a.id, a.email, a.invitacion_expira as expira, a.invitacion_expira > now() as vigente from auth.users a join public.usuarios u on u.id = a.id
      where u.edificio_id = $1 and a.invitacion is not null order by a.creado`, [yo.ed]);
    return r.rows;
  },
  // Datos para la pantalla de activación (quién y en qué edificio), sin revelar nada si el enlace no sirve
  async invitacion(req, res, { token }) {
    const k = 'i|' + ipDe(req); frenar(k);
    const x = await invitacionDe(token); anotar(k, !!x);
    if (!x) throw new Fallo('El enlace no es válido o ya venció. Pide a la administración que te envíe otra invitación.');
    return { email: x.email, nombre: x.nombre, depto: x.depto, edificio: x.edificio };
  },
  async activar(req, res, { token, clave }) {
    const k = 'i|' + ipDe(req); frenar(k); validarClave(clave);
    const x = await invitacionDe(token); anotar(k, !!x);
    if (!x) throw new Fallo('El enlace no es válido o ya venció. Pide a la administración que te envíe otra invitación.');
    await db.query(`update auth.users set clave = $2, clave_corta = false, clave_temporal = false, invitacion = null, invitacion_expira = null, invitacion_enlace = null, fallos = 0, bloqueo_hasta = null where id = $1`, [x.id, await cifrar(clave)]);
    await db.query(`delete from auth.sesiones where user_id = $1`, [x.id]);
    return abrirSesion(req, res, { id: x.id, email: x.email });
  },
  async registro(req, res, { email, clave }) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new Fallo('El correo no es válido');
    validarClave(clave); frenar('r|' + ipDe(req)); anotar('r|' + ipDe(req), false);   // también limita la creación masiva de cuentas
    const ya = await db.query(`select 1 from auth.users where email = $1`, [email]);
    if (ya.rows.length) throw new Fallo('User already registered');
    const r = await db.query(`insert into auth.users (email, clave) values ($1, $2) returning id, email`, [email, await cifrar(clave)]);
    return abrirSesion(req, res, r.rows[0]);
  },
  async entrar(req, res, { email, clave }) {
    email = String(email || '').trim().toLowerCase(); const k = email + '|' + ipDe(req); frenar(k);
    const r = await db.query(`select id, email, clave, totp_activo, bloqueo_hasta > now() as bloqueada from auth.users where email = $1`, [email]);
    const ok = await coincide(String(clave || ''), r.rows[0]?.clave); anotar(k, ok);
    if (r.rows[0]?.bloqueada) throw new Fallo(BLOQUEADA, 429);
    if (!ok) { if (r.rows[0]) await fallo(r.rows[0].id); throw new Fallo('Invalid login credentials'); }
    if (!r.rows[0].totp_activo) await db.query(`update auth.users set fallos = 0, bloqueo_hasta = null where id = $1`, [r.rows[0].id]);
    await db.query(`update auth.users set clave_corta = $2 where id = $1`, [r.rows[0].id, String(clave).length < MIN_CLAVE]);
    if (r.rows[0].totp_activo) {   // falta el segundo paso: todavía no hay sesión
      const desafio = crypto.randomBytes(24).toString('base64url');
      desafios.set(desafio, { uid: r.rows[0].id, email: r.rows[0].email, expira: Date.now() + 5 * 60000, n: 0 });
      return { mfa: true, desafio };
    }
    return abrirSesion(req, res, r.rows[0]);
  },
  async verificar(req, res, { desafio, codigo }) {
    const k = 'm|' + ipDe(req); frenar(k);
    const d = desafios.get(String(desafio || ''));
    if (!d || d.expira < Date.now()) { desafios.delete(desafio); throw new Fallo('El inicio de sesión expiró. Vuelve a escribir tu contraseña.', 401); }
    if ((await db.query(`select bloqueo_hasta > now() as b from auth.users where id = $1`, [d.uid])).rows[0]?.b) { desafios.delete(desafio); throw new Fallo(BLOQUEADA, 429); }
    const ok = await verificarSegundo(d.uid, codigo); anotar(k, !!ok);
    if (!ok) { await fallo(d.uid); if (++d.n >= 5) desafios.delete(desafio); throw new Fallo('Código incorrecto'); }
    desafios.delete(desafio);
    await db.query(`update auth.users set fallos = 0, bloqueo_hasta = null where id = $1`, [d.uid]);
    const ses = await abrirSesion(req, res, { id: d.uid, email: d.email });
    if (ok === 'respaldo') ses.aviso = 'Usaste un código de respaldo: cada uno sirve una sola vez.';
    return ses;
  },
  async salir(req, res) { const tk = galleta(req); if (tk) await db.query(`delete from auth.sesiones where token_hash = $1`, [sha(tk)]); ponerGalleta(req, res, '', 0); return null; },
  async clave(req, res, { clave }, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401); validarClave(clave); await exigirConfirmacion(req);
    await db.query(`update auth.users set clave = $1, clave_corta = false, clave_temporal = false where id = $2`, [await cifrar(clave), ses.user.id]);
    await db.query(`delete from auth.sesiones where user_id = $1 and token_hash <> $2`, [ses.user.id, sha(galleta(req))]);
    return null;
  },
  async confirmar(req, res, { clave, codigo }, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const u = (await db.query(`select clave, totp_activo, bloqueo_hasta > now() as bloqueada from auth.users where id = $1`, [ses.user.id])).rows[0];
    if (u.bloqueada) throw new Fallo(BLOQUEADA, 429);
    let ok = await coincide(String(clave || ''), u.clave);
    if (ok && u.totp_activo) ok = await verificarSegundo(ses.user.id, codigo) === true;
    if (!ok) { await fallo(ses.user.id); throw new Fallo(u.totp_activo ? 'La contraseña o el código no son correctos' : 'La contraseña no es correcta', 400, { reconfirmar: true, codigo: u.totp_activo }); }
    await db.query(`update auth.sesiones set confirmado_at = now() where token_hash = $1`, [sha(galleta(req))]);
    await db.query(`update auth.users set fallos = 0 where id = $1`, [ses.user.id]);
    return { ok: true };
  },
  // Cerrar la sesión en todos los demás dispositivos
  async cerrar_otras(req, res, b, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const r = await db.query(`delete from auth.sesiones where user_id = $1 and token_hash <> $2`, [ses.user.id, sha(galleta(req))]);
    return { cerradas: r.affectedRows ?? 0 };
  },
  // La administración cierra todas las sesiones de una cuenta (teléfono perdido, cambio de conserje…)
  async cerrar_de(req, res, { uid }, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const ok = await como(ses.user.id, tx => tx.query(`select public.es_admin() and exists (select 1 from public.usuarios where id = $1 and edificio_id = public.mi_edificio()) as ok`, [uid]));
    if (!ok.rows[0]?.ok) throw new Fallo('Solo la administración puede cerrar sesiones de otros', 403);
    const r = await db.query(`delete from auth.sesiones where user_id = $1`, [uid]);
    return { cerradas: r.affectedRows ?? 0 };
  },
  // Sin correo no hay enlace de recuperación: la administración fija una contraseña nueva
  async restablecer(req, res, { uid, clave }, ses) {
    if (!ses) throw new Fallo('Debes iniciar sesión', 401); validarClave(clave);
    const ok = await como(ses.user.id, tx => tx.query(`select public.es_admin() and exists (select 1 from public.usuarios where id = $1 and edificio_id = public.mi_edificio()) as ok`, [uid]));
    if (!ok.rows[0]?.ok) throw new Fallo('Solo la administración puede restablecer contraseñas', 403);
    await exigirConfirmacion(req);
    await db.query(`update auth.users set clave = $1, clave_corta = false, clave_temporal = true, fallos = 0, bloqueo_hasta = null, invitacion = null, invitacion_expira = null, invitacion_enlace = null where id = $2`, [await cifrar(clave), uid]);
    await db.query(`delete from auth.sesiones where user_id = $1`, [uid]);
    return null;
  },
};

async function dosPasos(req, accion, d, ses) {
  const uid = ses.user.id;
  const yo = async () => (await db.query(`select email, clave, totp_activo, totp_pendiente, cardinality(totp_respaldo) as quedan from auth.users where id = $1`, [uid])).rows[0];
  const u = await yo();
  if (accion === 'estado') return { activo: u.totp_activo, quedan: u.totp_activo ? Number(u.quedan) : 0 };
  if (accion === 'iniciar') {
    if (u.totp_activo) throw new Fallo('Ya está activada');
    const s = crypto.randomBytes(20);
    await db.query(`update auth.users set totp_pendiente = $2 where id = $1`, [uid, cifrarT(s)]);
    const emisor = 'Mi Edificio', b = aBase32(s);
    return { secreto: b, uri: `otpauth://totp/${encodeURIComponent(emisor + ':' + u.email)}?secret=${b}&issuer=${encodeURIComponent(emisor)}&period=30&digits=6&algorithm=SHA1` };
  }
  if (accion === 'activar') {
    frenar('a|' + uid);
    if (u.totp_activo || !u.totp_pendiente) throw new Fallo('Primero genera el código QR');
    const p = pasoValido(descifrarT(u.totp_pendiente), d.codigo, 0); anotar('a|' + uid, !!p);
    if (!p) throw new Fallo('El código no coincide. Revisa que la hora del teléfono esté bien y prueba con el código nuevo.');
    const cods = nuevosCodigos();
    await db.query(`update auth.users set totp_secreto = totp_pendiente, totp_pendiente = null, totp_activo = true, totp_paso = $2, totp_respaldo = $3 where id = $1`, [uid, p, cods.map(c => sha(normCodigo(c)))]);
    await db.query(`delete from auth.sesiones where user_id = $1 and token_hash <> $2`, [uid, sha(galleta(req))]);   // las demás sesiones vuelven a entrar con el segundo paso
    return { activo: true, codigos: cods };
  }
  if (accion === 'codigos') {
    frenar('a|' + uid);
    const ok = u.totp_activo && await verificarSegundo(uid, d.codigo) === true; anotar('a|' + uid, ok);
    if (!ok) throw new Fallo('Código incorrecto');
    const cods = nuevosCodigos();
    await db.query(`update auth.users set totp_respaldo = $2 where id = $1`, [uid, cods.map(c => sha(normCodigo(c)))]);
    return { activo: true, codigos: cods };
  }
  if (accion === 'desactivar') {
    await exigirConfirmacion(req);
    await db.query(`update auth.users set totp_activo = false, totp_secreto = null, totp_pendiente = null, totp_respaldo = '{}', totp_paso = 0 where id = $1`, [uid]);
    return { activo: false };
  }
  if (accion === 'quitar') {   // la administración, a quien perdió el teléfono y sus códigos
    const ok = await como(uid, tx => tx.query(`select public.es_admin() and exists (select 1 from public.usuarios where id = $1 and edificio_id = public.mi_edificio()) as ok`, [d.uid]));
    if (!ok.rows[0]?.ok) throw new Fallo('Solo la administración puede quitar la verificación en dos pasos', 403);
    if (d.uid === uid) throw new Fallo('Para tu propia cuenta, desactívala en Mi cuenta');
    await exigirConfirmacion(req);
    await db.query(`update auth.users set totp_activo = false, totp_secreto = null, totp_pendiente = null, totp_respaldo = '{}', totp_paso = 0 where id = $1`, [d.uid]);
    await db.query(`delete from auth.sesiones where user_id = $1`, [d.uid]);
    await db.query(`insert into public.auditoria (edificio_id, uid, accion, tabla, registro, motivo) select edificio_id, $2, 'cambiar', 'usuarios', $1::text, 'Se quitó la verificación en dos pasos' from public.usuarios where id = $1`, [d.uid, uid]).catch(e => log('auditoría 2FA:', e.message));
    return { activo: false };
  }
  if (accion === 'lista') {   // qué cuentas del edificio la tienen activa (solo administración)
    const ok = await como(uid, tx => tx.query(`select public.es_admin() as ok`));
    if (!ok.rows[0]?.ok) throw new Fallo('Solo administración', 403);
    const r = await como(uid, tx => tx.query(`select id from public.usuarios where edificio_id = public.mi_edificio()`));
    const ids = r.rows.map(x => x.id);
    return (await db.query(`select id from auth.users where totp_activo and id = any($1::uuid[])`, [ids])).rows.map(x => x.id);
  }
  throw new Fallo('No encontrado', 404);
}

// Cifrado del disco donde están los datos (BitLocker o cifrado de dispositivo). Se consulta sin permisos de
// administrador con la propiedad que muestra el Explorador; si no se puede saber, se dice.
let discoCache = null;
async function cifradoDisco() {
  if (discoCache && discoCache.t > Date.now() - 600000) return discoCache.v;
  let v = 'desconocido';
  if (process.platform === 'win32') {
    const unidad = path.parse(DATOS).root.replace(/\\$/, '');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(New-Object -ComObject Shell.Application).NameSpace('${unidad}\\').Self.ExtendedProperty('System.Volume.BitLockerProtection')`], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
    const n = parseInt((r.stdout || '').trim(), 10);
    v = n === 1 || n === 3 || n === 5 ? 'cifrado' : n === 2 ? 'sin cifrar' : 'desconocido';
  }
  discoCache = { t: Date.now(), v }; return v;
}

// ---------------------------------------------------------------------
// Consultas de la app → SQL. Los valores viajan como JSON y Postgres los convierte al tipo
// de cada columna (jsonb_populate_record), igual que hace la API de Supabase.
// ---------------------------------------------------------------------
async function consultar(uid, q) {
  if (!TABLAS.has(q.t)) throw new Fallo('Tabla no válida');
  const T = 'public.' + ident(q.t), P = [], p = v => { P.push(JSON.stringify(v)); return '$' + P.length + '::jsonb'; };
  const filas = Array.isArray(q.p) ? q.p : q.p ? [q.p] : [];
  const cols = [...new Set(filas.flatMap(f => Object.keys(f || {})))];   // la unión de las columnas de todas las filas (como supabase-js)
  const filtros = (q.f || []).map(([k, op, v]) => {
    const c = ident(k), tip = x => `(jsonb_populate_record(null::${T}, ${p({ [k]: x })})).${c}`;
    if (op === 'is' || (op === 'eq' && v === null)) return v === null ? `${c} is null` : `${c} is ${v === true ? 'true' : v === false ? 'false' : 'null'}`;
    if (op === 'eq') return `${c} = ${tip(v)}`;
    const CMP = { gte: '>=', gt: '>', lte: '<=', lt: '<', neq: '<>' };
    if (CMP[op]) return `${c} ${CMP[op]} ${tip(v)}`;
    if (op === 'in') return `${c} in (select x.${c} from jsonb_populate_recordset(null::${T}, ${p((v || []).map(x => ({ [k]: x })))}) x)`;
    throw new Fallo('Filtro no válido');
  });
  const donde = filtros.length ? ' where ' + filtros.join(' and ') : '';
  const dev = q.ret ? ' returning to_jsonb(t) as r' : '';
  let sql;
  if (q.op === 'select') {
    sql = `select coalesce(jsonb_agg(to_jsonb(x)), '[]') as r from (select * from ${T}${donde}${q.ord ? ` order by ${ident(q.ord.k)} ${q.ord.asc ? 'asc' : 'desc'}` : ''}${q.lim ? ' limit ' + Math.max(1, Math.min(10000, Number(q.lim) | 0)) : ''}) x`;
  } else if (q.op === 'insert' || q.op === 'upsert') {
    if (!cols.length) throw new Fallo('Sin datos');
    // Filas con distintas columnas: cada grupo se guarda con las suyas, así lo que una fila no trae toma el valor por
    // defecto de la columna (no queda nulo). Todo en una sola transacción.
    const grupos = new Map();
    for (const f of filas) { const k = Object.keys(f || {}).sort().join('\u0000'); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(f); }
    const sentencias = [...grupos.values()].map(g => {
      const P2 = [], cs = Object.keys(g[0] || {});
      if (!cs.length) return g.map(() => [`insert into ${T} as t default values${dev}`, []]);
      const lista = cs.map(ident).join(', ');
      let s2 = `insert into ${T} as t (${lista}) select ${lista} from jsonb_populate_recordset(null::${T}, $1::jsonb)`; P2.push(JSON.stringify(g));
      if (q.op === 'upsert') { const pk = TABLAS.get(q.t).pk; const resto = cs.filter(c => !pk.includes(c)); s2 += ` on conflict (${pk.map(ident).join(', ')}) do ${resto.length ? 'update set ' + resto.map(c => `${ident(c)} = excluded.${ident(c)}`).join(', ') : 'nothing'}`; }
      return [[s2 + dev, P2]];
    }).flat();
    const r = await como(uid, async tx => { const filasR = []; for (const [s2, P2] of sentencias) filasR.push(...(await tx.query(s2, P2)).rows); return { rows: filasR }; });
    return q.ret ? r.rows.map(x => x.r) : null;
  } else if (q.op === 'update') {
    if (!cols.length || !filtros.length) throw new Fallo('Una actualización necesita datos y al menos un filtro');
    const j = p(filas[0]); sql = `update ${T} as t set ${cols.map(c => `${ident(c)} = (jsonb_populate_record(null::${T}, ${j})).${ident(c)}`).join(', ')}${donde}${dev}`;
  } else if (q.op === 'delete') {
    if (!filtros.length) throw new Fallo('Un borrado necesita al menos un filtro');
    sql = `delete from ${T} as t${donde}${dev}`;
  } else throw new Fallo('Operación no válida');
  const r = await como(uid, tx => tx.query(sql, P));
  if (q.op === 'select') { const filasR = r.rows[0].r; return q.one ? (filasR[0] ?? null) : filasR; }
  return q.ret ? r.rows.map(x => x.r) : null;
}

async function llamar(uid, nombre, args) {
  const f = FUNCIONES.get(nombre); if (!f) throw new Fallo('Función no válida');
  const dados = f.args.filter(a => a.nombre && Object.hasOwn(args || {}, a.nombre));
  const expr = dados.map(a => `${ident(a.nombre)} => ${a.tipo.endsWith('[]')
    ? `(select coalesce(array_agg(x), '{}') from jsonb_array_elements_text(($1::jsonb) -> '${a.nombre}') x)::${a.tipo}`
    : `(($1::jsonb) ->> '${a.nombre}')::${a.tipo}`}`).join(', ');
  const fn = `public.${ident(nombre)}(${expr})`, P = dados.length ? [JSON.stringify(args)] : [];
  const sql = f.set ? `select coalesce(jsonb_agg(to_jsonb(r)), '[]') as r from ${fn} r` : f.ret === 'void' ? `select ${fn}` : `select to_jsonb(${fn}) as r`;
  const r = await como(uid, tx => tx.query(sql, P));
  return { dato: f.ret === 'void' ? null : (r.rows[0]?.r ?? null), cambia: f.volatil };
}

// ---------------------------------------------------------------------
// Archivos: en disco, con las políticas de storage.objects de schema.sql
// ---------------------------------------------------------------------
const rutaValida = r => typeof r === 'string' && r.length <= 300 && /^[A-Za-z0-9_\-][A-Za-z0-9_\-./]*$/.test(r) && !r.includes('..') && !r.includes('//');
const enDisco = r => path.join(DIR.archivos, ...r.split('/'));
const firma = (r, exp) => crypto.createHmac('sha256', CFG.secreto).update(r + '|' + exp).digest('base64url');
const TIPOS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };

const RESERVADOS = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
async function subir(uid, ruta, cuerpo) {
  if (!rutaValida(ruta) || ruta.split('/').some(p => !p || /[. ]$/.test(p) || RESERVADOS.test(p))) throw new Fallo('Ruta no válida');
  if ((await db.query(`select 1 from storage.objects where lower(name) = lower($1)`, [ruta])).rows.length) throw new Fallo('Ya existe un archivo con ese nombre');
  await como(uid, async tx => {
    await tx.query(`insert into storage.objects (bucket_id, name) values ('fotos', $1)`, [ruta]);   // RLS decide si puede
    fs.mkdirSync(path.dirname(enDisco(ruta)), { recursive: true }); fs.writeFileSync(enDisco(ruta), cuerpo);
  });
  return { path: ruta };
}
async function firmar(uid, rutas, seg) {
  rutas = (Array.isArray(rutas) ? rutas : []).filter(rutaValida).slice(0, 500); seg = Math.max(60, Math.min(3600, Number(seg) || 3600));
  const r = await como(uid, tx => tx.query(`select name from storage.objects where bucket_id = 'fotos' and name = any($1::text[])`, [rutas]));
  const visibles = new Set(r.rows.map(x => x.name)), exp = Math.floor(Date.now() / 1000) + seg;
  return rutas.map(x => ({ path: x, signedUrl: visibles.has(x) ? `/api/archivos/f/${x.split('/').map(encodeURIComponent).join('/')}?e=${exp}&s=${firma(x, exp)}` : null }));
}
async function borrar(uid, rutas) {
  rutas = (Array.isArray(rutas) ? rutas : []).filter(rutaValida);
  const r = await como(uid, tx => tx.query(`delete from storage.objects where bucket_id = 'fotos' and name = any($1::text[]) returning name`, [rutas]));
  r.rows.forEach(x => fs.rmSync(enDisco(x.name), { force: true }));
  return r.rows.map(x => ({ name: x.name }));
}
function servirArchivo(req, res, url) {
  const ruta = decodeURIComponent(url.pathname.slice('/api/archivos/f/'.length)), exp = Number(url.searchParams.get('e')), s = url.searchParams.get('s') || '';
  const esperada = firma(ruta, exp);
  if (!rutaValida(ruta) || !(exp > Date.now() / 1000) || s.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(esperada)) || !fs.existsSync(enDisco(ruta))) { res.writeHead(404); return res.end(); }
  const tipo = TIPOS[ruta.split('.').pop().toLowerCase()];
  // Nunca se ejecuta lo subido: tipos conocidos en línea, el resto como descarga, y todo en "sandbox"
  res.writeHead(200, { 'Content-Type': tipo || 'application/octet-stream', 'Content-Disposition': tipo ? 'inline' : 'attachment', 'Content-Security-Policy': "sandbox; default-src 'none'", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=600' });
  fs.createReadStream(enDisco(ruta)).pipe(res);
}

// ---------------------------------------------------------------------
// Avisos de cambios (SSE), notificaciones push y tareas programadas
// ---------------------------------------------------------------------
const oyentes = new Set();
let difT = null;
const difundir = () => { clearTimeout(difT); difT = setTimeout(() => oyentes.forEach(r => r.write('data: cambio\n\n')), 80); };
setInterval(() => oyentes.forEach(r => r.write(': vivo\n\n')), 25000).unref();

const SERVICIOS_PUSH = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
let despachando = false;
async function despacharPush() {
  if (despachando) return; despachando = true;
  try {
    const cola = await db.query(`delete from net.cola returning body`);
    for (const { body } of cola.rows) {
      if (!webpush || !Array.isArray(body?.uids) || !body.uids.length) continue;
      const subs = await db.query(`select id, endpoint, p256dh, auth from public.push_subs where uid = any($1::uuid[])`, [body.uids]);
      const carga = JSON.stringify({ titulo: body.titulo, cuerpo: body.cuerpo, url: body.url });
      await Promise.all(subs.rows.map(async s => {
        let host = ''; try { const u = new URL(s.endpoint); host = u.protocol === 'https:' ? u.hostname : ''; } catch {}
        if (!SERVICIOS_PUSH.some(r => r.test(host))) return db.query(`delete from public.push_subs where id = $1`, [s.id]);
        try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, carga, { TTL: 86400 }); }
        catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await db.query(`delete from public.push_subs where id = $1`, [s.id]); else log('push:', e.statusCode || e.message); }
      }));
    }
  } catch (e) { log('push:', e.message); } finally { despachando = false; }
}
const trasCambio = () => { difundir(); despacharPush(); setTimeout(() => despacharCorreos().catch(e => log('correo:', e.message)), 500); };

async function respaldar() {
  const f = await db.dumpDataDir('gzip');
  const nombre = `mi-edificio-${new Date().toISOString().slice(0, 10)}.tar.gz`;
  fs.writeFileSync(path.join(DIR.respaldos, nombre), Buffer.from(await f.arrayBuffer()));
  const viejos = fs.readdirSync(DIR.respaldos).filter(x => /^mi-edificio-\d{4}-\d\d-\d\d\.tar\.gz$/.test(x)).sort().slice(0, -14);
  viejos.forEach(x => fs.rmSync(path.join(DIR.respaldos, x), { force: true }));
  return nombre;
}
// --- Respaldo completo y cifrado en una carpeta sincronizada con la nube ---------------------
// La app de OneDrive, Google Drive u otra, instalada en este computador, sube lo que dejamos ahí.
//   <carpeta>/base/mi-edificio-AAAA-MM-DD.meb   base de datos + claves de la instalación (últimos 14 días)
//   <carpeta>/archivos/…​.enc                    cada foto o documento, una sola vez (espejo de datos/archivos)
const RE_NUBE = /onedrive|google\s?drive|googledrive|my drive|mi unidad|dropbox|icloud|clouddocs|cloudstorage|nextcloud|pcloud|megasync|box sync|sync\.com/i;
const pareceNube = p => RE_NUBE.test(p || '');
function carpetasDeNube() {
  const h = os.homedir(), c = new Set();
  ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial'].forEach(v => process.env[v] && c.add(process.env[v]));
  ['OneDrive', 'Dropbox', 'Google Drive', 'GoogleDrive', 'iCloudDrive', 'Nextcloud', path.join('Library', 'Mobile Documents', 'com~apple~CloudDocs')].forEach(n => c.add(path.join(h, n)));
  try { fs.readdirSync(path.join(h, 'Library', 'CloudStorage')).forEach(n => c.add(path.join(h, 'Library', 'CloudStorage', n))); } catch {}
  if (process.platform === 'win32') for (const l of 'DEFGHIJKLMNOPQRSTUVWXYZ') ['My Drive', 'Mi unidad'].forEach(n => c.add(`${l}:\\${n}`));
  // modo servicio: las subcarpetas de nube de quien instaló, que el instalador habilitó para el servicio
  let nube = []; try { nube = JSON.parse(process.env.MI_EDIFICIO_NUBE || '[]'); } catch {}
  const ya = nube.filter(d => typeof d === 'string' && path.isAbsolute(d) && (() => { try { return fs.statSync(d).isDirectory(); } catch { return false; } })());
  return [...ya, ...[...c].filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }).map(d => path.join(d, 'Respaldo Mi Edificio')).filter(d => !ya.includes(d))];
}
// Hora (del reloj de este computador) en que corren el respaldo y las tareas diarias. Por defecto, 03:00.
const horaDiaria = () => Number.isInteger(CFG.respaldo?.hora) ? CFG.respaldo.hora : 3;
const estadoRespaldo = () => { const r = CFG.respaldo || {}; return { configurado: !!(r.carpeta && r.llave), carpeta: r.carpeta || '', pareceNube: pareceNube(r.carpeta), hora: horaDiaria(), ultimo: r.ultimo || null, sugerencias: carpetasDeNube() }; };
function configurarRespaldo({ carpeta, clave, hora }) {
  if (hora !== undefined && hora !== null && hora !== '' && !(Number.isInteger(Number(hora)) && Number(hora) >= 0 && Number(hora) <= 23)) throw new Fallo('La hora del respaldo debe estar entre 0 y 23');
  carpeta = String(carpeta || '').trim();
  if (!carpeta || !path.isAbsolute(carpeta)) throw new Fallo('Escribe la ruta completa de la carpeta, por ejemplo C:\\Users\\Conserjeria\\OneDrive\\Respaldo Mi Edificio');
  if (/^[\\/]{2}/.test(carpeta) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(carpeta))) throw new Fallo('El respaldo va a una carpeta de este computador (por ejemplo, la de OneDrive), no a una carpeta de red');
  carpeta = path.resolve(carpeta);
  if ((carpeta + path.sep).startsWith(DATOS + path.sep)) throw new Fallo('Elige una carpeta fuera de los datos de Mi Edificio');
  try { fs.mkdirSync(carpeta, { recursive: true }); fs.writeFileSync(path.join(carpeta, '.prueba'), 'ok'); fs.rmSync(path.join(carpeta, '.prueba')); } catch (e) { throw new Fallo('No se puede escribir en esa carpeta: ' + e.message); }
  const r = CFG.respaldo || {};
  if (clave) { if (typeof clave !== 'string' || clave.length < 8) throw new Fallo('La contraseña del respaldo debe tener al menos 8 caracteres'); const sal = crypto.randomBytes(16); r.sal = sal.toString('hex'); r.llave = derivar(clave, sal).toString('hex'); }
  else if (!r.llave) throw new Fallo('Define una contraseña para el respaldo');
  if (r.carpeta !== carpeta || clave) delete r.ultimo;
  r.carpeta = carpeta; if (hora !== undefined && hora !== null && hora !== '') r.hora = Number(hora); CFG.respaldo = r; guardarCfg();
}
let respaldandoNube = false;
async function respaldarNube() {
  const r = CFG.respaldo; if (!r?.carpeta || !r.llave || respaldandoNube) return null; respaldandoNube = true;
  try {
    const llave = Buffer.from(r.llave, 'hex'), sal = Buffer.from(r.sal, 'hex'), base = path.join(r.carpeta, 'base'), arch = path.join(r.carpeta, 'archivos'), marca = path.join(r.carpeta, '.clave');
    const escribir = (f, buf) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); };
    // si cambió la contraseña, lo anterior ya no se podría abrir con la nueva: se rehace
    const huella = sha(r.llave).slice(0, 16);
    if (fs.existsSync(marca) && fs.readFileSync(marca, 'utf8') !== huella) { fs.rmSync(base, { recursive: true, force: true }); fs.rmSync(arch, { recursive: true, force: true }); }
    escribir(marca, huella);
    escribir(path.join(r.carpeta, 'LEEME.txt'), 'Respaldo cifrado de Mi Edificio. No modifiques estos archivos.\nPara restaurar en un computador nuevo: instala Mi Edificio y ejecuta\n  iniciar --restaurar-nube "<esta carpeta>"\nTe pedirá la contraseña del respaldo. Sin esa contraseña no se puede recuperar.\n');
    const dump = Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer());
    escribir(path.join(base, `mi-edificio-${new Date().toISOString().slice(0, 10)}.meb`), sellar(llave, sal, Buffer.from(JSON.stringify({ v: 1, fecha: new Date().toISOString(), config: { secreto: CFG.secreto, vapid: CFG.vapid }, db: dump.toString('base64') }))));
    recorrer(base).filter(x => x.endsWith('.meb')).sort().slice(0, -14).forEach(x => fs.rmSync(path.join(base, x), { force: true }));
    const locales = recorrer(DIR.archivos), enNube = new Set(recorrer(arch)); let nuevos = 0;
    for (const a of locales) if (!enNube.has(a + '.enc')) { escribir(path.join(arch, ...(a + '.enc').split('/')), sellar(llave, sal, fs.readFileSync(path.join(DIR.archivos, ...a.split('/'))))); nuevos++; }
    const vivos = new Set(locales.map(a => a + '.enc')); for (const a of enNube) if (a.endsWith('.enc') && !vivos.has(a)) fs.rmSync(path.join(arch, ...a.split('/')), { force: true });
    r.ultimo = { fecha: new Date().toISOString(), ok: true, archivos: locales.length, nuevos };
  } catch (e) { r.ultimo = { fecha: new Date().toISOString(), ok: false, error: e.message }; log('respaldo en la nube:', e.message); }
  finally { respaldandoNube = false; guardarCfg(); }
  return r.ultimo;
}

// --- Versión y actualizaciones ------------------------------------------------------------------
// Una vez al día se consulta la última versión publicada. En Windows instalado con el instalador,
// la administración puede actualizar con un clic: se descarga el instalador de esa versión, se
// comprueba su suma y se ejecuta en silencio; él detiene el servidor, reemplaza el programa y lo
// vuelve a iniciar. Al arrancar, la versión nueva aplica la actualización segura de más arriba.
const INSTALADO_WIN = process.platform === 'win32' && fs.existsSync(path.join(RAIZ, 'instalado.txt'));
// Modo servicio (Windows): corre con la cuenta "Servicio local", que no puede instalar programas en la carpeta de la persona
const SERVICIO = process.env.MI_EDIFICIO_SERVICIO === '1';
const URL_ULTIMA = process.env.MI_EDIFICIO_ACTUALIZACIONES_URL || `https://api.github.com/repos/${REPO}/releases/latest`;
// las descargas solo se aceptan desde las publicaciones del repositorio (o del servidor de pruebas)
const ORIGEN_DESCARGAS = process.env.MI_EDIFICIO_ACTUALIZACIONES_URL ? new URL(URL_ULTIMA).origin + '/' : `https://github.com/${REPO}/releases/download/`;
const novedad = { ultima: null, revisado: null, error: '', enCurso: false };
// Descarga una URL siguiendo redirecciones (las publicaciones de GitHub redirigen), con tope de tamaño
function pedirUrl(url, { max = 5e6, ms = 30000, saltos = 5 } = {}) {
  return new Promise((ok, mal) => {
    let u; try { u = new URL(url); } catch { return mal(new Error('dirección no válida')); }
    const mod = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null; if (!mod) return mal(new Error('dirección no válida'));
    const r = mod.get(u, { headers: { 'User-Agent': 'mi-edificio', Accept: 'application/vnd.github+json, */*' }, timeout: ms }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && saltos > 0) {
        res.resume(); const sig = new URL(res.headers.location, u);
        if (sig.protocol !== 'https:' && !process.env.MI_EDIFICIO_ACTUALIZACIONES_URL) return mal(new Error('redirección no segura'));
        return ok(pedirUrl(sig.href, { max, ms, saltos: saltos - 1 })); }
      if (res.statusCode !== 200) { res.resume(); return mal(new Error('respondió ' + res.statusCode)); }
      const t = []; let n = 0;
      res.on('data', d => { n += d.length; if (n > max) { r.destroy(); mal(new Error('la descarga es más grande de lo esperado')); } else t.push(d); });
      res.on('end', () => ok(Buffer.concat(t))); res.on('error', mal);
    });
    r.on('timeout', () => r.destroy(new Error('sin respuesta'))); r.on('error', mal);
  });
}
async function buscarActualizacion() {
  if (process.env.MI_EDIFICIO_SIN_ACTUALIZACIONES) return;
  try {
    const j = JSON.parse((await pedirUrl(URL_ULTIMA)).toString('utf8')), activos = Array.isArray(j.assets) ? j.assets : [];
    novedad.ultima = { version: String(j.tag_name || '').replace(/^v/, ''), pagina: String(j.html_url || ''), notas: String(j.body || '').slice(0, 4000),
      exe: activos.find(a => /^MiEdificio-Instalar-[\w.]+\.exe$/.test(a.name))?.browser_download_url || '', suma: activos.find(a => /\.exe\.sha256$/.test(a.name))?.browser_download_url || '' };
    novedad.error = '';
  } catch (e) { novedad.error = 'No se pudo consultar si hay una versión nueva: ' + e.message; }
  novedad.revisado = new Date().toISOString();
}
async function estadoSistema() {
  const u = novedad.ultima, hayNueva = !!u?.version && cmpVersion(u.version, VERSION_APP) > 0;
  const h = await db.query(`select historial from sistema.instalacion where id = 1`);
  return { version: VERSION_APP, hayNueva, ultima: u ? { version: u.version, pagina: u.pagina, notas: u.notas } : null, revisado: novedad.revisado, error: novedad.error,
    autoinstalable: hayNueva && INSTALADO_WIN && !SERVICIO && !!u.exe && !!u.suma, servicio: SERVICIO, enCurso: novedad.enCurso, historial: (h.rows[0]?.historial || []).slice(-10) };
}
async function actualizarAhora() {
  const u = novedad.ultima;
  if (!u || cmpVersion(u.version, VERSION_APP) <= 0) throw new Fallo('No hay una versión más nueva');
  if (SERVICIO) throw new Fallo('En modo servicio, instala la versión nueva desde la cuenta de Windows de la administración: descarga el instalador y ábrelo. El servicio vuelve a iniciarse solo en unos minutos.');
  if (!INSTALADO_WIN) throw new Fallo('La actualización con un clic solo existe en Windows con el instalador. En este equipo, reemplaza los archivos por los de la versión nueva y reinicia.');
  if (!u.exe || !u.suma || !u.exe.startsWith(ORIGEN_DESCARGAS) || !u.suma.startsWith(ORIGEN_DESCARGAS)) throw new Fallo('La versión publicada no trae un instalador verificable');
  if (novedad.enCurso) throw new Fallo('Ya hay una actualización en curso');
  novedad.enCurso = true;
  try {
    const dir = path.join(DATOS, 'actualizaciones'); fs.mkdirSync(dir, { recursive: true });
    const bajar = (url, max) => pedirUrl(url, { max, ms: 120000 }).catch(e => { throw new Fallo('No se pudo descargar la actualización: ' + e.message); });
    const esperada = ((await bajar(u.suma, 1000)).toString('utf8').match(/[0-9a-f]{64}/i) || [''])[0].toLowerCase();
    const exe = await bajar(u.exe, 300 * 1024 * 1024);
    if (!esperada || crypto.createHash('sha256').update(exe).digest('hex') !== esperada) throw new Fallo('El instalador descargado no coincide con su suma de verificación. No se instaló.');
    fs.readdirSync(dir).forEach(x => fs.rmSync(path.join(dir, x), { force: true }));
    const destino = path.join(dir, `MiEdificio-Instalar-${u.version.replace(/[^\w.]/g, '')}.exe`); fs.writeFileSync(destino, exe);
    log(`Actualizando de ${VERSION_APP} a ${u.version} con ${destino}`);
    spawn(destino, ['/S'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();   // el instalador detiene este servidor y lo vuelve a iniciar
    return { version: u.version };
  } catch (e) { novedad.enCurso = false; throw e; }
}
setTimeout(buscarActualizacion, 60000).unref(); setInterval(buscarActualizacion, 24 * 3600000).unref();

// --- Acceso desde internet: túnel de Cloudflare ------------------------------------------------
// El servidor maneja el programa cloudflared, que publica este computador en una dirección HTTPS
// sin abrir puertos. El túnel se crea en la cuenta Cloudflare del edificio, con su dominio, y se
// conecta con un token. (No se ofrecen las direcciones temporales de Cloudflare: cambian en cada
// arranque y no tienen garantía de disponibilidad.)
const buscarCloudflared = () => [process.env.MI_EDIFICIO_CLOUDFLARED, path.join(RAIZ, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'), path.join(DATOS, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')].find(f => f && fs.existsSync(f)) || 'cloudflared';
const tunel = { proc: null, estado: 'apagado', direccion: '', error: '', reintento: null, espera: 15000 };
const estadoTunel = () => { const t = CFG.tunel || {}; return { modo: t.modo === 'fijo' ? 'fijo' : 'apagado', estado: tunel.estado, direccion: tunel.estado === 'conectado' ? tunel.direccion : '', direccionFija: t.direccion || '', tieneToken: !!t.token, error: tunel.error, puerto: PUERTO }; };
function detenerTunel() { clearTimeout(tunel.reintento); tunel.reintento = null; const p = tunel.proc; tunel.proc = null; if (p) { p.removeAllListeners('exit'); try { p.kill(); } catch {} } tunel.estado = 'apagado'; tunel.direccion = ''; tunel.error = ''; }
function iniciarTunel() {
  detenerTunel(); const t = CFG.tunel || {}; if (t.modo !== 'fijo' || !t.token) return;
  tunel.estado = 'iniciando';
  let p;
  try { p = spawn(buscarCloudflared(), ['tunnel', '--no-autoupdate', 'run'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TUNNEL_TOKEN: t.token } }); }   // el token va por variable de entorno, no en la línea de comandos
  catch (e) { tunel.estado = 'error'; tunel.error = e.message; return; }
  tunel.proc = p; let ultimoError = '';
  const leer = d => { for (const l of String(d).split(/\r?\n/)) {
    if (/Registered tunnel connection/.test(l)) { tunel.estado = 'conectado'; tunel.error = ''; tunel.espera = 15000; tunel.direccion = t.direccion || ''; log('Acceso desde internet conectado:', tunel.direccion || '(dirección definida en Cloudflare)'); }
    else if (/ ERR /.test(l) && !/Failed to fetch features|ICMP/.test(l)) ultimoError = l.replace(/^\S+ ERR\s+/, '').replace(/\s+event=\d+$/, '').slice(0, 300);
  } };
  p.stdout.on('data', leer); p.stderr.on('data', leer);
  p.on('error', e => { if (tunel.proc !== p) return; tunel.proc = null; tunel.estado = e.code === 'ENOENT' ? 'sin-programa' : 'error'; tunel.error = e.code === 'ENOENT' ? '' : e.message; });
  p.on('exit', () => { if (tunel.proc !== p) return; tunel.proc = null; tunel.estado = 'error'; tunel.direccion = '';
    tunel.error = /Unauthorized|Invalid tunnel secret|token/i.test(ultimoError) ? 'Cloudflare rechazó el token. Copia de nuevo el token del túnel.'
      : /no such host|lookup |dial tcp|network is unreachable|timeout/i.test(ultimoError) ? 'Este computador no logró comunicarse con Cloudflare. Revisa su conexión a internet.'
      : (ultimoError || 'El programa del túnel se cerró.');
    tunel.reintento = setTimeout(iniciarTunel, tunel.espera); tunel.reintento.unref(); tunel.espera = Math.min(tunel.espera * 2, 300000); });   // se reintenta solo: 15 s, 30 s… hasta cada 5 min
}
function configurarTunel({ modo, token, direccion }) {
  if (!['apagado', 'fijo'].includes(modo)) throw new Fallo('Modo no válido');
  const t = CFG.tunel || {};
  if (modo === 'fijo') {
    // la gente suele pegar el comando completo que muestra Cloudflare: se toma solo el token
    const tk = (String(token || '').match(/eyJ[A-Za-z0-9_\-=+\/]{40,}/) || [])[0]; if (tk) t.token = tk;
    if (!t.token) throw new Fallo('Pega el token del túnel (o el comando completo que muestra Cloudflare)');
    direccion = String(direccion || '').trim().replace(/\/+$/, ''); if (direccion && !/^https?:\/\//i.test(direccion)) direccion = 'https://' + direccion;
    let u; try { u = new URL(direccion); } catch { throw new Fallo('Escribe la dirección pública que definiste en Cloudflare, por ejemplo https://app.miedificio.cl'); }
    if (u.protocol !== 'https:' || !u.hostname.includes('.')) throw new Fallo('La dirección pública debe ser https://tu-dominio');
    t.direccion = u.origin;
  }
  t.modo = modo; CFG.tunel = t; guardarCfg(); tunel.espera = 15000; iniciarTunel();
}

// Cada 5 minutos: plazos de estacionamiento. Una vez al día, a la hora elegida: plazos de conservación
// y respaldos. Mientras se respalda, la base de datos no atiende otras consultas.
const diaLocal = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
async function tareas() {
  try {
    const r = await db.query(`select privado.revisar_estacionamientos() as n`); if (r.rows[0].n > 0) difundir();
    await db.query(`select privado.recordar_mantenciones()`);
    await db.query(`delete from auth.sesiones where expira < now()`);
    const hoy = new Date(); const dia = diaLocal(hoy);
    if (dia !== CFG.diarioHecho && hoy.getHours() >= horaDiaria()) {
      CFG.diarioHecho = dia; guardarCfg();   // se anota antes: si algo falla no se reintenta cada 5 minutos
      await db.query(`select privado.tareas_diarias()`);
      const pend = await db.query(`delete from public.archivos_por_borrar returning path`);
      for (const x of pend.rows) { if (rutaValida(x.path)) { fs.rmSync(enDisco(x.path), { force: true }); await db.query(`delete from storage.objects where name = $1`, [x.path]); } }
      log('Respaldo diario:', await respaldar());
      const n = await respaldarNube(); if (n) log('Respaldo en la carpeta de nube:', n.ok ? `listo (${n.archivos} archivos)` : 'FALLÓ: ' + n.error);
    }
    await despacharPush();
  } catch (e) { log('tareas:', e.message); }
}
setInterval(tareas, 5 * 60000).unref(); setTimeout(tareas, 15000).unref();

// ---------------------------------------------------------------------
// Correos: la base de datos encola (tabla correos) y aquí se envían por SMTP con la cuenta que configura la
// administración (Gmail u Outlook con contraseña de aplicación, o el correo del edificio). La contraseña queda
// solo en config.json de este computador y nunca vuelve al navegador.
// ---------------------------------------------------------------------
const SMTP_PRESETS = { gmail: { host: 'smtp.gmail.com', puerto: 465, seguridad: 'tls' }, outlook: { host: 'smtp-mail.outlook.com', puerto: 587, seguridad: 'starttls' } };
const correo = { error: '', ultimo: null, enviando: false, transporte: null };
const estadoCorreo = () => { const c = CFG.correo || {}; return { disponible: !!nodemailer, configurado: !!(c.host && c.remitente), activo: c.activo !== false, proveedor: c.proveedor || 'otro', host: c.host || '', puerto: c.puerto || 587, seguridad: c.seguridad || 'starttls', usuario: c.usuario || '', remitente: c.remitente || '', tieneClave: !!c.clave, error: correo.error, ultimo: correo.ultimo }; };
function transporte() {
  if (correo.transporte) return correo.transporte;
  const c = CFG.correo || {}; if (!nodemailer || !c.host || !c.remitente) return null;
  correo.transporte = nodemailer.createTransport({
    host: c.host, port: Number(c.puerto) || 587, secure: c.seguridad === 'tls', requireTLS: c.seguridad === 'starttls',
    ignoreTLS: c.seguridad === 'ninguna' && ['localhost', '127.0.0.1', '::1'].includes(c.host), tls: { minVersion: 'TLSv1.2' },
    auth: c.usuario ? { user: c.usuario, pass: c.clave || '' } : undefined,
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
  });
  return correo.transporte;
}
function configurarCorreo(d) {
  const c = { ...(CFG.correo || {}) };
  const proveedor = ['gmail', 'outlook', 'otro'].includes(d.proveedor) ? d.proveedor : 'otro';
  const p = SMTP_PRESETS[proveedor] || {};
  const host = String(p.host || d.host || '').trim(), remitente = String(d.remitente || '').trim().toLowerCase();
  const usuario = String(d.usuario ?? remitente).trim();
  const puerto = Number(p.puerto || d.puerto || 587), seguridad = p.seguridad || (['tls', 'starttls', 'ninguna'].includes(d.seguridad) ? d.seguridad : 'starttls');
  if (!host || !/^[a-z0-9.-]+$/i.test(host)) throw new Fallo('Indica el servidor SMTP');
  if (seguridad === 'ninguna' && !['localhost', '127.0.0.1', '::1'].includes(host)) throw new Fallo('El correo debe enviarse cifrado: elige TLS o STARTTLS');
  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) throw new Fallo('Puerto no válido');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(remitente)) throw new Fallo('Indica el correo desde el que se enviará');
  if (c.clave && (c.host !== host || Number(c.puerto) !== puerto || c.usuario !== usuario) && !d.clave) delete c.clave;
  Object.assign(c, { proveedor, host, puerto, seguridad, usuario, remitente, activo: d.activo !== false });
  if (d.clave) c.clave = String(d.clave).replace(/\s+/g, proveedor === 'gmail' ? '' : ' ');   // Gmail muestra la contraseña de aplicación en grupos de 4
  if (d.borrar) { delete CFG.correo; } else CFG.correo = c;
  guardarCfg(); correo.transporte = null; correo.error = '';
}
const pieCorreo = ed => `\n\n—\n${ed.nombre}${ed.email ? ` · ${ed.email}` : ''}\nEste correo lo envió Mi Edificio en nombre de la administración. Queda registro de la fecha de envío.`;
async function enviarUno(t, ed, x) {
  const c = CFG.correo;
  const r = await t.sendMail({
    from: { name: ed.nombre || 'Mi Edificio', address: c.remitente }, to: x.nombre ? { name: x.nombre, address: x.para } : x.para,
    replyTo: ed.email && ed.email.toLowerCase() !== c.remitente ? ed.email : undefined,
    subject: x.asunto, text: x.texto + pieCorreo(ed), headers: { 'Auto-Submitted': 'auto-generated' },
  });
  return r.messageId || '';
}
async function despacharCorreos() {
  const t = transporte(); if (!t || CFG.correo?.activo === false || correo.enviando) return 0;
  correo.enviando = true; let n = 0;
  try {
    const r = await db.query(`select * from privado.correos_reclamar(20)`);
    for (let k = 0; k < r.rows.length; k++) {
      const x = r.rows[k];
      try {
        const id = await enviarUno(t, { nombre: x.ed_nombre, email: x.ed_email }, { ...x, texto: await ponerEnlaces(x.texto) });
        await db.query(`select privado.correos_resultado($1, true, null, $2)`, [x.id, id]);
        n++; correo.ultimo = new Date().toISOString(); correo.error = '';
      } catch (e) {
        const msg = String(e.message || e).slice(0, 500);
        // Si el servidor rechaza la cuenta o no responde, se detiene la ronda sin contar el intento a cada correo
        const deCuenta = ['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED'].includes(e.code);
        correo.error = msg;
        if (deCuenta) {
          log('correo:', msg); correo.transporte = null;
          for (const y of r.rows.slice(k)) await db.query(`select privado.correos_resultado($1, false, $2, null, true)`, [y.id, msg]);
          break;
        }
        await db.query(`select privado.correos_resultado($1, false, $2)`, [x.id, msg]);
      }
    }
  } finally { correo.enviando = false; }
  if (n) difundir();
  return n;
}
async function probarCorreo(uid, para) {
  const t = transporte(); if (!t) throw new Fallo('Primero configura la cuenta de correo');
  const r = await db.query(`select a.email, e.nombre, e.email as ed_email from auth.users a join public.usuarios u on u.id = a.id left join public.edificios e on e.id = u.edificio_id where a.id = $1`, [uid]);
  const destino = String(para || r.rows[0]?.email || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(destino)) throw new Fallo('Indica un correo de destino');
  try { await t.verify(); await enviarUno(t, { nombre: r.rows[0]?.nombre || 'Mi Edificio', email: r.rows[0]?.ed_email || '' }, { para: destino, nombre: '', asunto: 'Prueba de correo de Mi Edificio', texto: 'Si recibiste este mensaje, el envío de correos está bien configurado.' }); }
  catch (e) { correo.transporte = null; correo.error = String(e.message || e).slice(0, 500); throw new Fallo('No se pudo enviar: ' + correo.error + (e.code === 'EAUTH' ? '. Revisa el usuario y la contraseña (en Gmail y Outlook se usa una contraseña de aplicación).' : '')); }
  correo.error = ''; correo.ultimo = new Date().toISOString();
  setTimeout(() => despacharCorreos().catch(e => log('correo:', e.message)), 100);
  return destino;
}
setInterval(() => despacharCorreos().catch(e => log('correo:', e.message)), 60000).unref();

// ---------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon' };
const SEG = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
// index.html para modo local: cliente propio en vez de supabase-js por CDN, y conexiones solo al propio servidor
const indice = () => fs.readFileSync(path.join(WEB, 'index.html'), 'utf8')
  .replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase[^>]*><\/script>/, '<script src="local-cliente.js"></script>')
  .replace("script-src 'self' https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/dist/umd/supabase.js", "script-src 'self'")
  .replace("connect-src 'self' https://*.supabase.co wss://*.supabase.co", "connect-src 'self'");
const configJs = () => `// Generado por el servidor local\nwindow.APP_CONFIG = ${JSON.stringify({ LOCAL: true, VAPID_PUBLIC_KEY: (webpush && CFG.vapid?.publicKey) || '' })};\n`;

function leerCuerpo(req, max) {
  return new Promise((ok, mal) => { const trozos = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > max) { mal(new Fallo('Demasiado grande', 413)); req.destroy(); } else trozos.push(c); });
    req.on('end', () => ok(Buffer.concat(trozos))); req.on('error', mal); });
}
const responder = (res, estado, cuerpo) => { res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SEG }); res.end(JSON.stringify(cuerpo)); };
// Las peticiones que cambian algo deben venir de la propia app (mismo origen)
function hostPermitido(h) {
  if (!h) return false; let n; try { n = new URL('http://' + h).hostname.toLowerCase(); } catch { return false; }
  if (['localhost', '127.0.0.1', '[::1]'].includes(n)) return true;
  const t = estadoTunel(); return [t.direccion, t.direccionFija].filter(Boolean).some(d => { try { return new URL(d).hostname.toLowerCase() === n; } catch { return false; } });
}
function mismoOrigen(req) {
  const o = req.headers.origin; if (!o) return true;
  try { return hostPermitido(new URL(o).host); } catch { return false; }
}

async function api(req, res, url) {
  const ruta = url.pathname;
  if (req.method === 'GET' && ruta === '/api/auth/sesion') return responder(res, 200, { data: await sesionDe(req) });
  if (req.method === 'GET' && ruta.startsWith('/api/archivos/f/')) return servirArchivo(req, res, url);
  if (req.method === 'GET' && ruta === '/api/eventos') {
    if (!await sesionDe(req)) { res.writeHead(401); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', ...SEG }); res.write(': conectado\n\n');
    oyentes.add(res); req.on('close', () => oyentes.delete(res)); return;
  }
  if (req.method !== 'POST') throw new Fallo('No encontrado', 404);
  if (!mismoOrigen(req)) throw new Fallo('Origen no permitido', 403);

  if (ruta === '/api/archivos/subir') {
    if (req.headers['x-mi-edificio'] !== '1') throw new Fallo('Petición no válida', 403);
    const ses = await sesionDe(req); if (!ses) throw new Fallo('Debes iniciar sesión', 401);
    const dato = await subir(ses.user.id, url.searchParams.get('ruta'), await leerCuerpo(req, MAX_ARCHIVO));
    return responder(res, 200, { data: dato });
  }
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw new Fallo('Petición no válida', 415);
  let cuerpo; try { cuerpo = JSON.parse((await leerCuerpo(req, MAX_JSON)).toString('utf8') || '{}'); } catch (e) { if (e instanceof Fallo) throw e; throw new Fallo('JSON no válido'); }

  if (ruta.startsWith('/api/auth/')) {
    const accion = AUTH[ruta.slice('/api/auth/'.length)]; if (!accion || ruta.endsWith('/sesion')) throw new Fallo('No encontrado', 404);
    return responder(res, 200, { data: await accion(req, res, cuerpo, await sesionDe(req)) });
  }
  const ses = await sesionDe(req); if (!ses) throw new Fallo('Debes iniciar sesión', 401);
  const uid = ses.user.id;
  if (ruta === '/api/db') { const dato = await consultar(uid, cuerpo); if (cuerpo.op !== 'select') trasCambio(); return responder(res, 200, { data: dato }); }
  if (ruta.startsWith('/api/rpc/')) { const r = await llamar(uid, decodeURIComponent(ruta.slice('/api/rpc/'.length)), cuerpo); if (r.cambia) trasCambio(); return responder(res, 200, { data: r.dato }); }
  if (ruta === '/api/archivos/firmar') return responder(res, 200, { data: await firmar(uid, cuerpo.rutas, cuerpo.seg) });
  if (ruta === '/api/archivos/borrar') return responder(res, 200, { data: await borrar(uid, cuerpo.rutas) });
  if (ruta.startsWith('/api/sistema/')) {   // solo administración
    const adm = await como(uid, tx => tx.query(`select public.es_admin() as ok`)); if (!adm.rows[0]?.ok) throw new Fallo('Solo la administración puede gestionar las actualizaciones', 403);
    if (ruta === '/api/sistema/buscar') await buscarActualizacion();
    else if (ruta === '/api/sistema/actualizar') { await exigirConfirmacion(req); await actualizarAhora(); }
    else if (ruta !== '/api/sistema/estado') throw new Fallo('No encontrado', 404);
    return responder(res, 200, { data: await estadoSistema() });
  }
  if (ruta.startsWith('/api/tunel/')) {   // solo administración
    const adm = await como(uid, tx => tx.query(`select public.es_admin() as ok`)); if (!adm.rows[0]?.ok) throw new Fallo('Solo la administración puede gestionar el acceso desde internet', 403);
    if (ruta === '/api/tunel/configurar') { await exigirConfirmacion(req); configurarTunel(cuerpo); }
    else if (ruta !== '/api/tunel/estado') throw new Fallo('No encontrado', 404);
    return responder(res, 200, { data: estadoTunel() });
  }
  if (ruta.startsWith('/api/respaldo/')) {   // solo administración
    const adm = await como(uid, tx => tx.query(`select public.es_admin() as ok`)); if (!adm.rows[0]?.ok) throw new Fallo('Solo la administración puede gestionar el respaldo', 403);
    if (ruta === '/api/respaldo/configurar') { await exigirConfirmacion(req); configurarRespaldo(cuerpo); }
    else if (ruta === '/api/respaldo/ahora') { if (!estadoRespaldo().configurado) throw new Fallo('Primero configura la carpeta y la contraseña del respaldo'); await respaldarNube(); }
    else if (ruta !== '/api/respaldo/estado') throw new Fallo('No encontrado', 404);
    return responder(res, 200, { data: estadoRespaldo() });
  }
  if (ruta.startsWith('/api/2fa/')) return responder(res, 200, { data: await dosPasos(req, ruta.slice('/api/2fa/'.length), cuerpo, ses) });
  if (ruta === '/api/seguridad/estado') {   // solo administración
    const adm = await como(uid, tx => tx.query(`select public.es_admin() as ok`)); if (!adm.rows[0]?.ok) throw new Fallo('Solo administración', 403);
    const r = await como(uid, tx => tx.query(`select id, rol from public.usuarios where edificio_id = public.mi_edificio() and estado = 'activo' and rol in ('admin','comite')`));
    const con2 = new Set((await db.query(`select id from auth.users where totp_activo and id = any($1::uuid[])`, [r.rows.map(x => x.id)])).rows.map(x => x.id));
    const t = estadoTunel(), rs = estadoRespaldo();
    return responder(res, 200, { data: {
      https: t.estado === 'conectado', tunel: t.modo, respaldo: rs.configurado, respaldoOk: !!rs.ultimo?.ok,
      admins: r.rows.filter(x => x.rol === 'admin').length, admins2: r.rows.filter(x => x.rol === 'admin' && con2.has(x.id)).length,
      comite: r.rows.filter(x => x.rol === 'comite').length, comite2: r.rows.filter(x => x.rol === 'comite' && con2.has(x.id)).length,
      llave: LLAVE.buf ? LLAVE.modo : 'error', llaveError: LLAVE.error, disco: await cifradoDisco(), sistema: process.platform, servicio: SERVICIO } });
  }
  if (ruta.startsWith('/api/correo/')) {   // solo administración
    const adm = await como(uid, tx => tx.query(`select public.es_admin() as ok`)); if (!adm.rows[0]?.ok) throw new Fallo('Solo la administración puede configurar el correo', 403);
    let enviado = null;
    if (ruta === '/api/correo/configurar') { await exigirConfirmacion(req); configurarCorreo(cuerpo); }
    else if (ruta === '/api/correo/probar') enviado = await probarCorreo(uid, cuerpo.para);
    else if (ruta === '/api/correo/enviar') await despacharCorreos();
    else if (ruta !== '/api/correo/estado') throw new Fallo('No encontrado', 404);
    return responder(res, 200, { data: { ...estadoCorreo(), enviado } });
  }
  throw new Fallo('No encontrado', 404);
}

function estatico(req, res, url) {
  let ruta = decodeURIComponent(url.pathname); if (ruta === '/') ruta = '/index.html';
  const cab = { 'Cache-Control': 'no-cache', ...SEG };
  if (ruta === '/index.html') { res.writeHead(200, { 'Content-Type': MIME['.html'], ...cab }); return res.end(indice()); }
  if (ruta === '/config.js') { res.writeHead(200, { 'Content-Type': MIME['.js'], ...cab }); return res.end(configJs()); }
  if (ruta === '/local-cliente.js') { res.writeHead(200, { 'Content-Type': MIME['.js'], ...cab }); return res.end(fs.readFileSync(path.join(AQUI, 'cliente.js'))); }
  const f = path.join(WEB, ruta);
  if (!f.startsWith(WEB + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404, cab); return res.end('No encontrado'); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', ...cab }); fs.createReadStream(f).pipe(res);
}

// Nada viaja sin cifrar por la red: la app se atiende solo a este mismo computador (la conexión no sale de él) y,
// desde cualquier otro equipo, por el túnel HTTPS (cloudflared corre aquí y también llega por esta vía). A quien
// entre por la red local sin cifrar solo se le explica cómo entrar: sin la app, sin sesión y sin datos.
const esEsteEquipo = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
function sinCifrar(res) {
  const t = estadoTunel(), dir = t.estado === 'conectado' && t.direccion ? t.direccion : '';
  const e = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...SEG });
  res.end(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mi Edificio · conexión segura</title>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 18px;color:#111;line-height:1.5"><h1 style="font-size:24px">🔒 Entra por la dirección segura</h1>
<p>Por seguridad, Mi Edificio no se usa por la red local sin cifrar: tu contraseña y los datos de la comunidad podrían verse desde otro equipo conectado a la misma red.</p>
${dir ? `<p><a href="${e(dir)}" style="display:inline-block;background:#1e5eff;color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none">Ir a ${e(dir)}</a></p>` : `<p>La administración debe activar el acceso seguro (HTTPS) en <b>Administración → Edificio → Acceso desde internet</b>, desde el computador del edificio. Mientras tanto, la app solo se puede usar en ese computador.</p>`}
</body></html>`);
}
const servidor = http.createServer(async (req, res) => {
  try {
    if (!esEsteEquipo(req)) return sinCifrar(res);
    if (!hostPermitido(req.headers.host)) { res.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Dirección no reconocida'); }
    const url = new URL(req.url, 'http://local');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') estatico(req, res, url);
    else { res.writeHead(405); res.end(); }
  } catch (e) {
    if (res.headersSent) return res.end();
    const estado = e instanceof Fallo ? e.estado : 400;   // los rechazos de la base de datos (permisos, validaciones) son errores de la petición
    if (!(e instanceof Fallo) && !e.message) log('error:', e);
    responder(res, estado, { error: e.message || 'Error interno', ...(e instanceof Fallo && e.extra ? e.extra : {}) });
  }
});
servidor.listen(PUERTO, () => {
  const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  log(`Mi Edificio ${VERSION_APP} está funcionando.`);
  console.log(`  En este computador:   http://localhost:${PUERTO}`);
  if (ips.length) console.log(`  Desde otros equipos: solo por la dirección segura (HTTPS) del acceso desde internet; la red local sin cifrar está bloqueada.`);
  console.log(`  Datos y respaldos en:  ${DATOS}`);
  console.log(`  Para que entren desde fuera: Administración → Edificio → Acceso desde internet.`);
  iniciarTunel();
});
// Al detenerlo deja un respaldo fresco de la base de datos
let cerrando = false;
const cerrar = async () => { if (cerrando) return; cerrando = true; detenerTunel(); servidor.close(); oyentes.forEach(r => r.end()); try { log('Respaldo al cerrar:', await respaldar()); await respaldarNube(); } catch (e) { log('respaldo:', e.message); } try { await db.close(); } catch {} fs.rmSync(path.join(DATOS, 'servidor.pid'), { force: true }); process.exit(0); };
process.on('SIGINT', cerrar); process.on('SIGTERM', cerrar);
// En Windows no llegan esas señales: "lanzar.mjs detener" deja un archivo "detener" en la carpeta de datos
const bandera = path.join(DATOS, 'detener'); fs.rmSync(bandera, { force: true });
fs.writeFileSync(path.join(DATOS, 'servidor.pid'), String(process.pid));   // lo borra al terminar de cerrarse
setInterval(() => { if (fs.existsSync(bandera)) { fs.rmSync(bandera, { force: true }); log('Detención solicitada.'); cerrar(); } }, 1500).unref();
