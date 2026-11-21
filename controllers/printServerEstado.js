// GET /v3/print-server/conectado/:idorg/:idsede
// Dice si la sede tiene servidor de impresion conectado al socket (nuevo = isServerPrintV2, anterior = Laragon).
// Lo usa el panel web (m_panel "Servidor de impresion") porque desde https Chrome no deja consultar localhost.
const { ReE, ReS } = require('../service/uitl.service');
const socketManager = require('../service/socket.manager');
const logger = require('../utilitarios/logger');

// cuenta por tipo los print servers de la sede entre los sockets de la sala
function contarPrintServers(sockets, idsede) {
	const conteo = { nuevo: 0, anterior: 0 };
	sockets.forEach((s) => {
		const q = (s.handshake && s.handshake.query) || {};
		// la sala 'room'+idorg+idsede es ambigua ((1,23) = (12,3)): confirmar la sede del socket
		if (String(q.isServerPrint) !== '1' || String(q.idsede) !== String(idsede)) { return; }
		if (String(q.isServerPrintV2) === '1') { conteo.nuevo++; } else { conteo.anterior++; }
	});
	return conteo;
}

async function conectado(req, res) {
	const idorg = parseInt(req.params.idorg, 10);
	const idsede = parseInt(req.params.idsede, 10);
	if (!(idorg > 0) || !(idsede > 0)) { return ReE(res, 'idorg/idsede invalidos', 400); }
	try {
		const sockets = await socketManager.getIO().in('room' + idorg + idsede).fetchSockets();
		return ReS(res, { data: contarPrintServers(sockets, idsede) }, 200);
	} catch (err) {
		logger.error({ error: err.message, idsede }, '[print-server/conectado] error');
		return ReE(res, 'error consultando conexion', 500);
	}
}

module.exports = { conectado, contarPrintServers };
