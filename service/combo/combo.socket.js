/**
 * Combos con plato de carta, spec 5.3 "En vivo": cuando cambia el stock de un plato se emite por socket
 * el stock de los combos que lo usan (fn_stock_combo) y del plato mismo (fn_stock_plato), para que el
 * combo se vea AGOTADO en vivo (en sedes con reservas: real - reservado). Sin `subitems` en el payload: solo cambia `cantidad` en las apps.
 * Fire-and-forget: nunca lanza; un error queda en logger.warn y la venta sigue.
 */
const { sequelize, Sequelize } = require('../../config/database');
const socketManager = require('../socket.manager');
const ItemAnalyzer = require('../stock-reserva/item.analyzer');
const logger = require('../../utilitarios/logger');

const ENTERO = /^-?[0-9]+$/;

const select = (sql, replacements) => sequelize.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT });

const idsValidos = (ids) => [...new Set((ids || []).map(Number).filter(n => Number.isInteger(n) && n > 0))];

// Mismos filtros de carta/categoria/seccion que porcedure_pwa_pedido_carta: una fila que la app no cargo
// hace que findItemCarta devuelva undefined y el handler de las apps Angular lance (RxJS 6 desuscribe).
// visible_cliente = filtros de la rama xiscliente=1 del mismo SP: solo esas filas van con -pwa a la sala de
// la sede (la app cliente la comparte); las ocultas van a la sala del personal (mozo), que carga la carta completa.
// cantidad = stock real; en sedes con reservas se reemplaza por real - reservado (stockVendibleCarta).
// Filas: combos que usan los platos, los platos que son parte fija y los que son opcion de un combo.
const SQL_FILAS = `
    SELECT cl.idcarta_lista, cl.iditem, c.idorg, cl.cantidad AS cantidad_carta,
           COALESCE(fn_stock_combo(cl.iditem, cl.idcarta), fn_stock_plato(cl.iditem, cl.idcarta)) AS cantidad,
           (cat.visible_cliente = 1 AND cl.is_visible_cliente = 0 AND s.is_visible_cliente = 0) AS visible_cliente
    FROM (
        SELECT iditem FROM item_ingrediente
        WHERE iditem_ref IN (:platos) AND viene_de = '4' AND estado = 0
        UNION
        SELECT iditem_ref FROM item_ingrediente
        WHERE iditem_ref IN (:platos) AND viene_de = '4' AND estado = 0
        UNION
        SELECT iditem_ref FROM item_subitem
        WHERE iditem_ref IN (:platos) AND estado = 0
    ) x
    JOIN carta_lista cl ON cl.iditem = x.iditem
    JOIN carta c ON c.idcarta = cl.idcarta
    JOIN categoria cat ON cat.idcategoria = c.idcategoria
    JOIN seccion s ON s.idseccion = cl.idseccion
    WHERE c.idsede = :idsede AND c.estado = 0 AND cat.estado = 0 AND s.estado = 0`;

class ComboSocket {
    /** Sala del personal de la sede (sockets que no se declaran cliente: POS, app mozo). Ver sockets.js. */
    static salaPersonal(room) {
        return room + ':personal';
    }

    /**
     * Sedes con reservas (combos BUG-R1/R2): agregar/quitar/resetear solo mueven reservas, pero lo vendible
     * de los platos y combos relacionados sí cambia: se emite real - reservado (el mismo número que el eco
     * de reservar ese ítem). Sin esto otras terminales veían el combo con stock y reservaban de más.
     * @param {number} idsede
     * @param {number[]} iditemsPlatos - ítems cuyo stock cambió; si alguno es combo, se suman sus partes plato
     * @returns {Promise<number>} cantidad de emisiones
     */
    static async emitirStockCombos(idsede, iditemsPlatos) {
        try {
            const ids = idsValidos(iditemsPlatos);
            if (!ids.length) return 0;
            // require tardio: el indice de stock-reserva arrastra repositorios que no hacen falta al cargar
            const { sedeUsaReservas, StockReservaService } = require('../stock-reserva');
            const conReservas = await sedeUsaReservas(idsede);

            // partes fijas tipo plato de los ítems recibidos (un combo vendido mueve sus platos)
            const partes = await select(
                `SELECT DISTINCT iditem_ref FROM item_ingrediente
                 WHERE iditem IN (:ids) AND viene_de = '4' AND estado = 0 AND iditem_ref > 0`, { ids });
            const platos = idsValidos([...ids, ...partes.map(p => p.iditem_ref)]);

            const filas = await select(SQL_FILAS, { platos, idsede });
            let n = 0;
            for (const f of filas) {
                // 'ND' no se emite: las apps Angular hacen parseInt -> NaN; el cliente ya tiene ese ND del loader
                if (!ENTERO.test(String(f.cantidad))) continue;
                const vendible = conReservas
                    ? await StockReservaService.stockVendibleCarta(
                        { iditem: f.iditem, idcarta_lista: f.idcarta_lista, cantidadCarta: f.cantidad_carta }, idsede)
                        .catch(error => {
                            logger.warn({ error: error.message, idcarta_lista: f.idcarta_lista }, '[combo] vendible con reservas: se emite el real');
                            return null;
                        })
                    : null;
                const cantidad = vendible === null || vendible === undefined ? Number(f.cantidad) : vendible;
                const room = 'room' + f.idorg + idsede;
                socketManager.emitToRoom(room, 'itemModificado',
                    { idcarta_lista: f.idcarta_lista, iditem: f.iditem, cantidad, isporcion: 'SP' });
                n++;
                // fila oculta al cliente: la app cliente no la tiene y su listener moriria; la app mozo si (BUG-F1)
                const salaPwa = Number(f.visible_cliente) === 1 ? room : ComboSocket.salaPersonal(room);
                socketManager.emitToRoom(salaPwa, 'itemModificado-pwa',
                    { item: { idcarta_lista: f.idcarta_lista, iditem: f.iditem, cantidad } });
                n++;
            }
            return n;
        } catch (error) {
            logger.warn({ error: error.message, idsede, iditemsPlatos }, '[combo] no se pudo emitir el stock de combos');
            return 0;
        }
    }

    /**
     * Copia del payload de un evento '-pwa' sin las opciones que son plato de carta (iditem_ref > 0).
     * Las apps Angular (setCantidadItemModificadoPwa) copian la cantidad de cada opción emitida a todas las
     * opciones de otros platos con la misma clave idproducto+idporcion; la opción plato tiene ids en 0
     * (clave "00", la misma de las opciones Libre/Subreceta) y les pisaría el contador con el stock del plato.
     * Sin la opción plato, la app se comporta como con un plato que no la tiene. No muta `payload`: el POS
     * (evento sin '-pwa') sigue recibiendo el ítem completo. Acepta { item, listSubItems } o el ítem suelto.
     */
    static sinOpcionesPlato(payload) {
        if (!payload || typeof payload !== 'object') return payload;
        const esPlato = (o) => Number(o && o.iditem_ref) > 0;
        const filtrarItem = (item) => {
            if (!item || !Array.isArray(item.subitems)) return item;
            return {
                ...item,
                subitems: item.subitems.map(g => (g && Array.isArray(g.opciones))
                    ? { ...g, opciones: g.opciones.filter(o => !esPlato(o)) }
                    : g)
            };
        };
        if (!('item' in payload)) return filtrarItem(payload);
        const copia = { ...payload, item: filtrarItem(payload.item) };
        if (Array.isArray(payload.listSubItems)) copia.listSubItems = payload.listSubItems.filter(o => !esPlato(o));
        return copia;
    }

    /** iditem de cada ítem (iditem2 si vino idcarta_lista, como plato.directo) + iditem_ref de sus opciones. */
    static platosDeItems(items) {
        const ids = [];
        for (const item of items || []) {
            if (!item || item.isalmacen == 1) continue; // almacen: iditem es un idproducto
            ids.push(item.iditem == item.idcarta_lista && item.iditem2 ? item.iditem2 : item.iditem);
            try {
                const view = typeof item.subitems_view === 'string' ? JSON.parse(item.subitems_view) : item.subitems_view;
                for (const s of ItemAnalyzer.extraerSubitemsCompletos({ ...item, subitems_view: view })) ids.push(s.iditem_ref);
            } catch (e) {
                logger.debug({ iditem: item.iditem, error: e.message }, '[combo] opciones ilegibles: solo el iditem');
            }
        }
        return idsValidos(ids);
    }
}

module.exports = ComboSocket;
