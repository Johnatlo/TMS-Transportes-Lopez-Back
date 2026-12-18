import { Router } from "express";
import { gps } from "../gps";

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
 * POST /api/gps/vehiculos/:id/actualizar: "Actualizar ahora" (una consulta a
 * Satrack de esa placa, maximo una cada 30 segundos). Devuelve la posicion y
 * un aviso si Satrack no respondio.
 */
gpsRouter.post("/vehiculos/:id/actualizar", async (req, res) => {
  const id = Number(req.params.id);
  const { aviso } = await gps.actualizar(id);
  res.json({ ...(await gps.vehiculo(id)), aviso });
});
