/**
 * Combos con plato de carta en el flujo DIRECTO (sede.use_reservas_stock = 0), spec 5.2.
 * Abre el plato con PlatoExpander y descuenta (signo -1) o devuelve (signo +1) sus componentes
 * en el stock real, con las mismas consultas que ya usa el flujo directo para cada tipo.
 */
const { sequelize, Sequelize } = require('../../config/database');
const { QueryTypes } = Sequelize;
const QueryServiceV1 = require('../query.service.v1');
const StockPorcionService = require('../stock.porcion.service');
const { registrarMovimientoProducto } = require('../producto.movements.service');
const { derivarTipoMovimiento, conStockCtx } = require('../carta.stock.ctx');
const PlatoExpander = require('./plato.expander');

/** Delta con signo, igual que procedure_stock_*: reset suma cantidad_reset; si no, cantidadSumar. */
const deltaDe = (x) => ((x.cantidad_reset || 0) > 0 ? parseFloat(x.cantidad_reset) : parseFloat(x.cantidadSumar)) || 0;

class PlatoDirecto {
    /**
     * @param {Array} componentes - Componente[] de PlatoExpander (cantidad ya total, positiva)
     * @param {number} signo - -1 venta, 1 devolución/reset
     * @param {Object} metadata - {idpedido, idusuario, iditem, tipo?} (tipo: historial de carta)
     */
    static async aplicarComponentesDirecto(componentes, idsede, signo, tx, metadata = {}) {
        const { idpedido = null, idusuario = null, iditem = 0 } = metadata;
        for (const c of componentes) {
            const delta = signo * c.cantidad;
            if (!delta) continue;

            if (c.tipo === 'carta_lista') {
                await conStockCtx(
                    { tipo: metadata.tipo || (signo < 0 ? 'VENTA' : 'DEVOLUCION'), idpedido, idusuario },
                    tx,
                    () => sequelize.query(
                        `UPDATE carta_lista SET cantidad = GREATEST(0, cantidad + (?)) WHERE idcarta_lista = ? AND cantidad NOT IN ('ND','SP')`,
                        { replacements: [delta, c.id], type: QueryTypes.UPDATE, transaction: tx })
                );
            } else if (c.tipo === 'porcion') {
                await StockPorcionService.procesarMovimientoPorcion(
                    c.id, delta, signo < 0 ? 'VENTA' : 'VENTA_DEVOLUCION',
                    { idsede, idusuario: idusuario || 1, idpedido, iditem }, tx);
            } else if (c.tipo === 'producto') {
                // mismo UPDATE que procedure_stock_all_subitems (CASO producto)
                await sequelize.query('UPDATE producto_stock SET stock = GREATEST(0, stock + ?) WHERE idproducto_stock = ?',
                    { replacements: [delta, c.id], type: QueryTypes.UPDATE, transaction: tx });
                await registrarMovimientoProducto({ idproductoStock: c.id, cantidad: delta, idsede, idusuario, idpedido }, tx);
            }
        }
    }

    /**
     * Abre y aplica platos de un ítem del pedido en una sola transacción.
     * @param {Object} item - ítem saneado (handle.stock.v1)
     * @param {Array<{iditemRef:number, delta:number}>} platos - delta con signo por plato
     */
    static async aplicarPlatos(item, platos, idsede) {
        const pendientes = platos.filter(p => p.delta);
        if (!pendientes.length) return;

        const metadata = {
            idpedido: item.idpedido || null,
            idusuario: item.idusuario || null,
            iditem: item.iditem || 0
        };
        await QueryServiceV1.ejecutarTransaccion(async (tx) => {
            // la carta donde se vendió el combo (spec 5.2 punto 1), una sola vez por ítem
            const idcarta = await PlatoExpander.obtenerIdcarta(item.idcarta_lista, tx);
            for (const p of pendientes) {
                const comps = await PlatoExpander.expandirPlato({ iditemRef: p.iditemRef, idcarta, cantidad: Math.abs(p.delta) }, tx);
                const tipo = derivarTipoMovimiento({ esReset: (item.cantidad_reset || 0) > 0, delta: p.delta, op: item.op });
                await PlatoDirecto.aplicarComponentesDirecto(comps, idsede, Math.sign(p.delta), tx, { ...metadata, tipo });
            }
        });
    }

    /**
     * Partes fijas tipo plato (viene_de='4'): se abren SIEMPRE (combo SP, ND o numérico),
     * cantidad = delta del ítem × parte.cantidad. Ítems sin partes: una sola consulta y nada más.
     */
    static async aplicarPartesFijas(item, idsede) {
        const delta = deltaDe(item);
        if (!delta) return;
        // mismo iditem que procedure_stock_item_porcion cuando no llegó idcarta_lista
        const iditem = item.iditem == item.idcarta_lista ? item.iditem2 : item.iditem;
        const partes = await PlatoExpander.obtenerPlatosReceta(iditem);
        if (!partes.length) return;
        await PlatoDirecto.aplicarPlatos(item,
            partes.map(p => ({ iditemRef: p.iditem_ref, delta: delta * p.cantidad })), idsede);
    }
}

PlatoDirecto.deltaDe = deltaDe;

module.exports = PlatoDirecto;
