// Serializa el payload del pedido para procedure_pwa_pedido_guardar(?, ?, ?, ?).
// El parametro va por replacement: Sequelize ya escapa el string, NO escapar a mano
// (el viejo .replace(/'/g, "\\'") metia un \' literal y MySQL respondia "Invalid JSON text").

// ponytail: el SP arma INSERT dinamicos pegando texto entre comillas
// (CONCAT("'", objPrinter, "'"), CONCAT(", '", objSubItems, "'"), CONCAT('"', @desItem, '"')).
// Un ' " o \ en nombre/direccion/item rompe ese SQL a mitad del SP (pedido insertado sin detalle ni comanda).
// Se cambian por ` y / (ASCII, imprimen en cualquier ticketera). Se puede quitar cuando el SP use QUOTE().
const sinControl = (value) => value
    .replace(/[\u0000-\u001F]/g, '') // control (incluye \n \r \t \f), igual que antes
    .replace(/[\u007F-\u009F]/g, '') // control adicionales
    .replace(/[​-‍﻿]/g, ''); // ancho cero

// Un string que es JSON (objeto/array) no se toca en " ni \: cambiarlos lo romperia.
const esJsonTexto = (value) => {
    if (!/^\s*[[{]/.test(value)) return false;
    try { JSON.parse(value); return true; } catch { return false; }
};

const limpiarTexto = (value) => {
    const limpio = sinControl(value).replace(/'/g, '`'); // ' nunca es estructural en JSON: siempre se cambia
    return esJsonTexto(limpio) ? limpio : limpio.replace(/"/g, '`').replace(/\\/g, '/');
};

const serializarPedido = (dataPedido) =>
    JSON.stringify(dataPedido, (key, value) => (typeof value === 'string' ? limpiarTexto(value) : value));

module.exports = { serializarPedido, limpiarTexto };
