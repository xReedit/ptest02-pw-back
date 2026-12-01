/**
 * receta.service.js
 * 
 * Servicio para obtener recetas de items
 * Principio SOLID:
 *   - Single Responsibility: Solo obtención de recetas
 *   - Dependency Inversion: Abstrae la dependencia de StockPorcionService
 */

const logger = require('../../utilitarios/logger');
const ReservaRepository = require('./reserva.repository');
const PlatoExpander = require('../combo/plato.expander');

// Lazy load de StockPorcionService para evitar dependencias circulares
let StockPorcionService = null;

const getStockPorcionService = () => {
    if (!StockPorcionService) {
        try {
            StockPorcionService = require('../stock.porcion.service');
        } catch (e) {
            logger.warn('StockPorcionService no disponible');
        }
    }
    return StockPorcionService;
};

class RecetaService {

    /**
     * Obtener receta de un item (porciones y productos)
     * @param {number} iditem 
     * @returns {Promise<Array>} Lista de ingredientes con {idporcion, idproducto_stock, cantidad_receta}
     */
    static async obtenerRecetaItem(iditem) {
        try {
            const service = getStockPorcionService();
            if (!service) {
                logger.warn({ iditem }, '⚠️ [RecetaService] StockPorcionService no disponible');
                return [];
            }

            const receta = await service._obtenerRecetaItem(iditem, null);
            return receta || [];
        } catch (error) {
            logger.error({ error: error.message, iditem }, '❌ [RecetaService] Error obteniendo receta');
            return [];
        }
    }

    /**
     * Obtener ingredientes de una subreceta
     * @param {number} idsubreceta 
     * @returns {Promise<Array>}
     */
    static async obtenerIngredientesSubreceta(idsubreceta) {
        return ReservaRepository.getIngredientesSubreceta(idsubreceta);
    }

    /**
     * Partes fijas tipo plato de carta (combos, item_ingrediente viene_de='4').
     * Almacén no tiene receta de carta: su iditem no es un item de carta.
     * @returns {Promise<Array<{iditem_ref:number, cantidad:number}>>}
     */
    static async obtenerPlatosReceta(itemInfo) {
        if (itemInfo.esAlmacen) return [];
        return PlatoExpander.obtenerPlatosReceta(itemInfo.iditem);
    }

    /**
     * Expande un item a sus componentes de stock (receta + subitems)
     * @param {Object} itemInfo - Información analizada del item
     * @param {Array} subitems - Subitems extraídos
     * @param {Object} [ctx] - {platos}: partes plato ya consultadas (evita repetir la consulta)
     * @returns {Promise<Array>} Lista de {tipo, id, cantidad, descripcion}
     */
    static async expandirAComponentes(itemInfo, subitems, ctx = {}) {
        const componentes = [];

        // Combos: el idcarta del combo se resuelve una sola vez y solo si hay un plato que abrir
        let idcarta;
        const abrirPlato = async (iditemRef, cantidad) => {
            if (idcarta === undefined) idcarta = await PlatoExpander.obtenerIdcarta(itemInfo.idcarta_lista);
            return PlatoExpander.expandirPlato({ iditemRef, idcarta, cantidad });
        };

        // Partes fijas tipo plato (combo): se consultan antes para marcar la receta propia del combo
        const platos = ctx.platos || await this.obtenerPlatosReceta(itemInfo);
        // recetaCombo: porción/producto de la receta propia de un combo SP; _getStockDisponiblePrincipal
        // la cuenta en el stock del combo (como fn_stock_combo) y la distingue de las opciones. Sin partes
        // plato no se agrega: componentes de siempre.
        const marcaReceta = platos.length ? { recetaCombo: true } : {};

        // 1. Si es SP → expandir receta
        if (itemInfo.isSP) {
            const iditem = itemInfo.iditem;
            const receta = await this.obtenerRecetaItem(iditem);
            
            for (const ing of receta) {
                const cantidadReceta = parseFloat(ing.cantidad_receta || 1);
                const cantidadIng = cantidadReceta * itemInfo.cantidad;

                if (ing.idporcion && ing.idporcion > 0) {
                    componentes.push({
                        tipo: 'porcion',
                        id: ing.idporcion,
                        cantidad: cantidadIng,
                        cantidadReceta: cantidadReceta, // Para calcular stock disponible
                        descripcion: ing.porcion_descripcion || '',
                        ...marcaReceta
                    });
                }

                if (ing.idproducto_stock && ing.idproducto_stock > 0) {
                    componentes.push({
                        tipo: 'producto',
                        id: ing.idproducto_stock,
                        cantidad: cantidadIng,
                        cantidadReceta: cantidadReceta,
                        descripcion: '',
                        ...marcaReceta
                    });
                }
            }
        }

        // 2. Expandir subitems
        for (const subitem of subitems) {
            // const cantidadSubitem = itemInfo.cantidad * subitem.cantidad_selected;
            const cantidadSubitem = subitem.cantidadAbsoluta
            ? subitem.cantidad_selected
            : itemInfo.cantidad * subitem.cantidad_selected;

            // Para subitems, cantidadReceta es cantidad_selected (descuenta)
            const cantidadRecetaSubitem = subitem.cantidad_selected || 1;

            if (subitem.idporcion > 0) {
                componentes.push({
                    tipo: 'porcion',
                    id: subitem.idporcion,
                    cantidad: cantidadSubitem,
                    cantidadReceta: cantidadRecetaSubitem,
                    descripcion: subitem.des
                });
            }

            if (subitem.idproducto > 0) {
                componentes.push({
                    tipo: 'producto',
                    id: subitem.idproducto,
                    cantidad: cantidadSubitem,
                    cantidadReceta: cantidadRecetaSubitem,
                    descripcion: subitem.des
                });
            }

            // Opción que es un plato de carta (combo): misma cantidad que una opción porción
            if (subitem.iditem_ref > 0) {
                componentes.push(...await abrirPlato(subitem.iditem_ref, cantidadSubitem));
            }

            // Expandir subreceta
            if (subitem.idsubreceta > 0) {
                const ingredientes = await this.obtenerIngredientesSubreceta(subitem.idsubreceta);
                
                for (const ing of ingredientes) {
                    const cantidadRecetaIng = parseFloat(ing.cantidad || 1);
                    const cantidadIng = cantidadRecetaIng * cantidadSubitem;

                    if (ing.idporcion && ing.idporcion > 0) {
                        componentes.push({
                            tipo: 'porcion',
                            id: ing.idporcion,
                            cantidad: cantidadIng,
                            cantidadReceta: cantidadRecetaIng * cantidadRecetaSubitem,
                            descripcion: ing.descripcion || '',
                            subreceta: subitem.idsubreceta
                        });
                    }

                    if (ing.idproducto_stock && ing.idproducto_stock > 0) {
                        componentes.push({
                            tipo: 'producto',
                            id: ing.idproducto_stock,
                            cantidad: cantidadIng,
                            cantidadReceta: cantidadRecetaIng * cantidadRecetaSubitem,
                            descripcion: '',
                            subreceta: subitem.idsubreceta
                        });
                    }
                }
            }
        }

        // 3. Si es ALMACÉN → idcarta_lista ES el idproducto_stock
        if (itemInfo.esAlmacen && itemInfo.idcarta_lista) {
            componentes.push({
                tipo: 'producto_almacen',
                id: itemInfo.idcarta_lista, // En almacén, idcarta_lista = idproducto_stock
                cantidad: itemInfo.cantidad,
                cantidadReceta: 1,
                descripcion: 'Producto almacén'
            });
            logger.debug({
                tipo: 'producto_almacen',
                idproducto_stock: itemInfo.idcarta_lista,
                cantidad: itemInfo.cantidad
            }, '📦 [RecetaService] Componente producto almacén');
            return componentes;
        }

        // 4. Si NO es SP y NO es ND → agregar carta_lista
        // carta_lista se descuenta siempre que tenga cantidad numérica (no ND)
        // Los subitems se procesan ADEMÁS de carta_lista, no en vez de
        if (!itemInfo.isSP && !itemInfo.isND && itemInfo.idcarta_lista) {
            componentes.push({
                tipo: 'carta_lista',
                id: itemInfo.idcarta_lista,
                cantidad: itemInfo.cantidad,
                cantidadReceta: 1,
                descripcion: ''
            });
        }

        // 5. Partes fijas tipo plato (combo): se abren SIEMPRE, sea el combo SP, ND o numérico.
        // Van al final para no cambiar el componente principal de stock de los combos numéricos.
        for (const parte of platos) {
            const comps = await abrirPlato(parte.iditem_ref, itemInfo.cantidad * parte.cantidad);
            // cantidadReceta por unidad del combo (stock vendible = disponible / cantidadReceta).
            // parteFija: _getStockDisponiblePrincipal la distingue de una opción plato.
            componentes.push(...comps.map(c => ({ ...c, cantidadReceta: c.cantidadReceta * parte.cantidad, parteFija: true })));
        }

        return componentes;
    }
}

module.exports = RecetaService;
