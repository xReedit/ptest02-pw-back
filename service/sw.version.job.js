// Service worker del POS: cada minuto sella <raiz>/sw-version.txt con el mayor ctime de los estaticos
// (tras 2 min de calma) o le hace un latido (utimes) para que el SW sepa que el job vive.
// APAGADO sin SW_VERSION_RAIZ en el entorno. Apagar el SW en todas las sedes: touch sw-apagado (escribe OFF).
// ponytail: un solo proceso (pm2 instances:1); la escritura es atomica (tmp + rename), nunca queda vacio.
const fs = require('fs').promises;
const path = require('path');
const cron = require('node-cron');
const logger = require('../utilitarios/logger');

const QUIETO_SEG = 120;
// mismas extensiones que guarda el SW (restobar/plan/SW-INTERNET-LENTO-PLAN.md)
const EXT_GUARDABLES = new Set(['.html', '.js', '.css', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.ico', '.woff', '.woff2', '.ttf', '.json']);
// el SW nunca guarda lo que hay aqui: subidas de usuarios, impresion, php
const CARPETAS_SALTADAS = new Set(['repositorio', 'file', 'print', 'bdphp', '.git', 'node_modules']);

// un cambio que espera la calma mas de 30 min: un estatico reescrito mas seguido que cada 2 min congela la version
const SIN_CALMA_AVISO_SEG = 30 * 60;

let job = null;
// episodio de un cambio sin sellar: { desde, avisado }; null si no hay nada esperando la calma
let sinCalma = null;

// OFF, HTML de portal o vacio cuentan como 0
const versionSellada = (contenido) => {
	const texto = contenido === null ? '' : contenido.trim();
	return /^\d+$/.test(texto) ? Number(texto) : 0;
};

const decidir = ({ contenido, maxCtime, ahora, apagado, quietoSeg }) => {
	if (apagado) { return contenido === 'OFF' ? { accion: 'latido' } : { accion: 'off' }; }
	const sellada = versionSellada(contenido);
	if (maxCtime > sellada && ahora - maxCtime >= quietoSeg) { return { accion: 'sellar', version: String(maxCtime) }; }
	if (contenido === null) { return { accion: 'nada' }; }
	return { accion: 'latido' };
};

// un logger.error por episodio (no cada minuto); el episodio termina al sellar, apagar o quedar sin cambios
const vigilarSinCalma = ({ esperando, ahora, archivo }) => {
	if (!esperando) { sinCalma = null; return; }
	if (!sinCalma) { sinCalma = { desde: ahora, avisado: false }; }
	if (sinCalma.avisado || ahora - sinCalma.desde <= SIN_CALMA_AVISO_SEG) { return; }
	sinCalma = { ...sinCalma, avisado: true };
	logger.error({ archivo, minutos: Math.floor((ahora - sinCalma.desde) / 60) },
		'sw-version: un estatico cambia sin calma de 2 min y la version del SW no se sella');
};

// no sigue enlaces: el Dirent de readdir viene de lstat, un symlink no es isFile() ni isDirectory()
// la raiz se lee fuera del try: si no existe, la pasada se rechaza
const mayorCtime = async (raiz) => {
	let mayor = { ctime: 0, archivo: null };
	const recorrer = async (dir) => {
		for (const e of await fs.readdir(dir, { withFileTypes: true })) {
			const ruta = path.join(dir, e.name);
			try {
				if (e.isDirectory()) {
					if (!CARPETAS_SALTADAS.has(e.name)) { await recorrer(ruta); }
				} else if (e.isFile() && EXT_GUARDABLES.has(path.extname(e.name).toLowerCase())) {
					const ctime = Math.floor((await fs.stat(ruta)).ctimeMs / 1000);
					if (ctime > mayor.ctime) { mayor = { ctime, archivo: ruta }; }
				}
			} catch (err) {
				// solo ENOENT (borrado en pleno deploy) se salta; EACCES/EPERM u otro rechaza a proposito: sin latido el SW deja de usar la cache (como hoy) y logger.error avisa cada minuto
				if (err.code !== 'ENOENT') { throw err; }
			}
		}
	};
	await recorrer(raiz);
	return mayor;
};

const leerSiExiste = (archivo) => fs.readFile(archivo, 'utf8').catch((err) => {
	if (err.code === 'ENOENT') { return null; }
	throw err;
});

const revisar = async ({ raiz, apagadoPath, logPath, quietoSeg = QUIETO_SEG, ahora = Math.floor(Date.now() / 1000) }) => {
	const archivo = path.join(raiz, 'sw-version.txt');
	const [contenido, apagado, mayor] = await Promise.all([
		leerSiExiste(archivo),
		fs.access(apagadoPath).then(() => true, () => false),
		mayorCtime(raiz),
	]);
	const d = decidir({ contenido, maxCtime: mayor.ctime, ahora, apagado, quietoSeg });
	const esperando = !apagado && mayor.ctime > versionSellada(contenido) && d.accion !== 'sellar';
	vigilarSinCalma({ esperando, ahora, archivo: mayor.archivo });
	if (d.accion === 'sellar' || d.accion === 'off') {
		const version = d.accion === 'off' ? 'OFF' : d.version;
		await fs.writeFile(archivo + '.tmp', version);
		await fs.rename(archivo + '.tmp', archivo);
		// archivo propio: en produccion LOG_LEVEL=error y un logger.info no se veria
		await fs.mkdir(path.dirname(logPath), { recursive: true });
		await fs.appendFile(logPath, `${new Date(ahora * 1000).toISOString()} ${version} ${mayor.archivo}\n`);
	} else if (d.accion === 'latido') {
		await fs.utimes(archivo, ahora, ahora); // nginx lo entrega como Last-Modified
	}
	return { ...d, archivo: mayor.archivo };
};

const iniciarJob = () => {
	const raiz = process.env.SW_VERSION_RAIZ;
	if (job || !raiz) { return job; }
	const apagadoPath = path.join(__dirname, '..', 'sw-apagado');
	const logPath = path.join(__dirname, '..', 'logs', 'sw-version.log');
	const tarea = async () => {
		try {
			await revisar({ raiz, apagadoPath, logPath });
		} catch (err) {
			logger.error({ err: err.message }, 'sw-version: no se pudo revisar la raiz web');
		}
	};
	job = cron.schedule('* * * * *', tarea, { noOverlap: true });
	return job;
};

module.exports = { iniciarJob, revisar, decidir, mayorCtime };
