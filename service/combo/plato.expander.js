/**
 * Regla "abrir plato" (spec combos 5.2): un plato de carta usado como parte de un combo.
 * Misma regla que fn_stock_plato (migracion 093) para que stock mostrado y descontado coincidan:
 * fila del plato en la carta del combo -> numerico: carta_lista; 'SP' o sin fila: receta; otro ('ND'): nada.
 * Un nivel: _obtenerRecetaItem ya ignora los ingredientes viene_de='4' del plato.
 */
const { sequelize, Sequelize } = require('../../config/database');
const StockPorcionService = require('../stock.porcion.service');
const logger = require('../../utilitarios/logger');

const NUMERICO = /^-?[0-9]+([.][0-9]+)?$/;

const select = (sql, replacements, transaction) =>
    sequelize.query(sql, { replacements, type: Sequelize.QueryTypes.SELECT, transaction });

class PlatoExpander {
    static async obtenerIdcarta(idcarta_lista, tx) {
        const [row] = await select(
            'SELECT idcarta FROM carta_lista WHERE idcarta_lista = :idcarta_lista LIMIT 1', { idcarta_lista }, tx);
        return row ? Number(row.idcarta) : null;
    }

    /** iditem de una fila de carta_lista de la sede (PK); null si no existe. */
    static async obtenerIditemDeCartaLista(idcarta_lista, idsede) {
        const [row] = await select(
            `SELECT cl.iditem FROM carta_lista cl JOIN carta c ON c.idcarta = cl.idcarta
             WHERE cl.idcarta_lista = :idcarta_lista AND c.idsede = :idsede LIMIT 1`, { idcarta_lista, idsede });
        const iditem = row ? Number(row.iditem) : 0;
        return iditem > 0 ? iditem : null;
    }

    static async obtenerPlatosReceta(iditem, tx) {
        const rows = await select(
            `SELECT iditem_ref, cantidad FROM item_ingrediente
             WHERE iditem = :iditem AND viene_de = '4' AND estado = 0 AND iditem_ref > 0`, { iditem }, tx);
        return rows.map(r => ({ iditem_ref: Number(r.iditem_ref), cantidad: parseFloat(r.cantidad) }));
    }

    static async expandirPlato({ iditemRef, idcarta, cantidad }, tx) {
        if (idcarta) {
            const [fila] = await select(
                'SELECT idcarta_lista, cantidad FROM carta_lista WHERE idcarta = :idcarta AND iditem = :iditem LIMIT 1',
                { idcarta, iditem: iditemRef }, tx);
            const v = fila && fila.cantidad; // NULL = sin fila, como en fn_stock_plato
            if (v != null && NUMERICO.test(String(v))) {
                return [{ tipo: 'carta_lista', id: fila.idcarta_lista, cantidad, cantidadReceta: 1, descripcion: '', plato: iditemRef }];
            }
            if (v != null && String(v).trim().toUpperCase() !== 'SP') return [];
        }

        const anidados = await select(
            `SELECT 1 FROM item_ingrediente WHERE iditem = :iditem AND viene_de = '4' AND estado = 0 LIMIT 1`,
            { iditem: iditemRef }, tx);
        if (anidados.length) {
            logger.warn({ iditem: iditemRef }, '[combo] plato referenciado tiene partes plato (viene_de=4); se ignoran (un nivel)');
        }

        const componentes = [];
        for (const ing of await StockPorcionService._obtenerRecetaItem(iditemRef, tx)) {
            const cantidadReceta = parseFloat(ing.cantidad_receta || 1);
            const base = { cantidad: cantidadReceta * cantidad, cantidadReceta, plato: iditemRef };
            if (ing.idporcion > 0) componentes.push({ tipo: 'porcion', id: ing.idporcion, ...base, descripcion: ing.porcion_descripcion || '' });
            if (ing.idproducto_stock > 0) componentes.push({ tipo: 'producto', id: ing.idproducto_stock, ...base, descripcion: '' });
        }
        return componentes;
    }
}

module.exports = PlatoExpander;
