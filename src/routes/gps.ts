import { Router } from "express";
import { HORAS_MAX_TRAYECTO, gps } from "../gps";

/**
 * GPS de la flota con Satrack (ver src/gps.ts). Montado en /api/gps con
 * sesion y el area RNDC (todos los roles la tienen: todos ven todos los
 * vehiculos en lo operativo).
 */
export const gpsRouter = Router();

/** GET /api/gps/flota: los carros en el mapa y el estado de la conexion con Satrack. */
gpsRouter.get("/flota", async (_req, res) => {
  res.json(await gps.flota());
});

/** GET /api/gps/vehiculos/:id: la ultima posicion de un vehiculo y cada cuanto reporta. */
gpsRouter.get("/vehiculos/:id", async (req, res) => {
  res.json(await gps.vehiculo(Number(req.params.id)));
});

/**
 * GET /api/gps/vehiculos/:id/trayecto?desde=ISO&hasta=ISO&minimo=10: el
 * recorrido y las paradas (del historial de SOFI, no consulta a Satrack).
 * Por defecto las ultimas 24 horas; maximo HORAS_MAX_TRAYECTO.
 */
gpsRouter.get("/vehiculos/:id/trayecto", async (req, res) => {
  const hasta = req.query.hasta ? new Date(String(req.query.hasta)) : new Date();
  const desde = req.query.desde ? new Date(String(req.query.desde)) : new Date(hasta.getTime() - 24 * 3_600_000);
  const minimo = Math.max(1, Math.min(240, Number(req.query.minimo ?? 10) || 10));
  if (Number.isNaN(desde.getTime()) || Number.isNaN(hasta.getTime()) || desde >= hasta) {
    res.status(400).json({ error: "Rango de fechas no valido." });
    return;
  }
  if (hasta.getTime() - desde.getTime() > HORAS_MAX_TRAYECTO * 3_600_000) {
    res.status(400).json({ error: `El rango maximo es de ${HORAS_MAX_TRAYECTO / 24} dias.` });
    return;
  }
  const t = await gps.trayecto(Number(req.params.id), desde, hasta, minimo);
  if (!t) {
    res.status(404).json({ error: "Este vehiculo no tiene GPS de Satrack (o es un tercero sin viaje en curso)." });
    return;
  }
  res.json(t);
});

/**
 * POST /api/gps/vehiculos/:id/actualizar: "Actualizar ahora" (una consulta a
 * Satrack de esa placa, maximo una cada 30 segundos). Devuelve la posicion y
 * un aviso si Satrack no respondio.
 */
gpsRouter.post("/vehiculos/:id/actualizar", async (req, res) => {
  const id = Number(req.params.id);
  const { aviso } = await gps.actualizar(id);
  res.json({ ...(await gps.vehiculo(id)), aviso });
});
