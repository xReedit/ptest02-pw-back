// /v3/print-server — estado del servidor de impresion de la sede (sin auth: solo dice si hay uno conectado)
const express = require('express');
const rateLimit = require('../service/rate-limit');
const api = require('../controllers/printServerEstado');

const router = express.Router();
router.get('/conectado/:idorg/:idsede', rateLimit(60, 60000), api.conectado);

module.exports = router;
