/**
 * Pagina publica del preoperacional del conductor (ver preopConductor.ts).
 * Va dentro de la salida publica de la firma (/f/p/:codigo): mismos
 * encabezados, la misma CSP con nonce y el mismo limite de pedidos por IP
 * (los pone routes/firma.ts antes de montar este router).
 *
 * - GET  /f/p/:codigo  las tarjetas de la revision (o "ya esta hecha").
 * - POST /f/p/:codigo  guarda la revision: { salud, descanso, problemas, nota_* }.
 *
 * La pagina no dice nada de la oficina: el conductor tiene que llenarla.
 */
import { Router } from "express";
import type { Request, Response } from "express";
import type { RowDataPacket } from "mysql2";
import { pool } from "../db";
import { hoyColombia } from "../cuadro";
import { preoperacional } from "../preoperacional";
import {
  cabezaConductor,
  enlacesPreop,
  formularioConductor,
  leerEleccion,
  paginaConductor,
  preopDelViaje,
  respuestasDelConductor,
  SCRIPT_CONDUCTOR,
} from "../preopConductor";
import type { EnlacePreop } from "../preopConductor";
import { esc } from "../contratosTerceros";

export const preopPublicoRouter = Router();

/** Datos del viaje que se muestran al conductor. */
async function datosViaje(viajeId: number) {
  const [[v]] = await pool.query<RowDataPacket[]>(
    `SELECT v.id, v.estado, v.vehiculoId, v.consecutivoManifiesto, COALESCE(ve.placa, v.placaRndc) AS placa, COALESCE(c.nombre, v.conductorRndc) AS conductor
       FROM viajes v LEFT JOIN vehiculos ve ON ve.id = v.vehiculoId LEFT JOIN conductores c ON c.id = v.conductorId WHERE v.id = ?`,
    [viajeId],
  );
  return v ?? null;
}

/** Pagina con un solo mensaje grande. */
function mensaje(res: Response, estado: number, icono: string, titulo: string, texto: string, cabeza = "") {
  res
    .status(estado)
    .type("html")
    .send(
      paginaConductor(
        titulo,
        `${cabeza}<div class="caja ${estado < 400 ? "ok" : "mal"}"><div class="grande">${icono}</div><h1>${esc(titulo)}</h1><p>${esc(texto)}</p></div>`,
      ),
    );
}

/** El enlace si se puede usar, con el viaje; si no, responde y devuelve null. */
async function enlaceDe(req: Request, res: Response): Promise<{ e: EnlacePreop; v: RowDataPacket; cabeza: string } | null> {
  const e = await enlacesPreop.porToken(String(req.params.codigo ?? ""));
  if (!e) {
    mensaje(res, 404, "⚠️", "Enlace no válido", "Revise que abrió el enlace completo que le llegó por WhatsApp.");
    return null;
  }
  const v = await datosViaje(e.viajeId);
  if (!v || v.estado === "ANULADO") {
    mensaje(res, 410, "⚠️", "Este viaje ya no está vigente", "Si le enviaron otro enlace, use ese.");
    return null;
  }
  const cabeza = cabezaConductor({
    logo: `${req.baseUrl.replace(/\/p$/, "")}/logo.png`,
    conductor: String(v.conductor ?? ""),
    placa: String(v.placa ?? ""),
    manifiesto: v.consecutivoManifiesto ?? null,
  });
  if (e.anulado) {
    mensaje(res, 410, "⚠️", "Este enlace ya no sirve", "Le enviaron un enlace más reciente para este viaje. Use el último que le llegó.", cabeza);
    return null;
  }
  return { e, v, cabeza };
}

/** Pagina de "ya esta hecha". */
const hecha = (res: Response, cabeza: string) => mensaje(res, 200, "✅", "Revisión enviada", "Gracias. Ya puede recibir su manifiesto. ¡Buen viaje!", cabeza);

/** GET /f/p/:codigo: las tarjetas de la revision. */
preopPublicoRouter.get("/:codigo", async (req, res) => {
  const d = await enlaceDe(req, res);
  if (!d) return;
  if (await preopDelViaje(d.v.id)) return hecha(res, d.cabeza);
  if (d.e.venceEn.getTime() < Date.now()) return mensaje(res, 410, "⏰", "Este enlace venció", "Pida a la empresa que le envíe uno nuevo.", d.cabeza);
  res.type("html").send(
    paginaConductor(`Revisión del vehículo ${d.v.placa ?? ""}`, `${d.cabeza}${formularioConductor()}`, {
      nonce: String(res.locals.nonce),
      codigo: SCRIPT_CONDUCTOR,
    }),
  );
});

/** POST /f/p/:codigo: guarda la revision del conductor. */
preopPublicoRouter.post("/:codigo", async (req, res) => {
  const d = await enlaceDe(req, res);
  if (!d) return;
  if (await preopDelViaje(d.v.id)) return res.redirect(303, `${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}`);
  if (d.e.venceEn.getTime() < Date.now()) return mensaje(res, 410, "⏰", "Este enlace venció", "Pida a la empresa que le envíe uno nuevo.", d.cabeza);
  const eleccion = leerEleccion(req.body ?? {});
  if (!eleccion) return mensaje(res, 400, "⚠️", "Falta contestar", "Vuelva a abrir el enlace y conteste su salud y su descanso.", d.cabeza);
  const sugeridas = await preoperacional.sugerido({ viajeId: d.v.id });
  let km: number | null = null;
  if (d.v.vehiculoId) {
    const [[g]] = await pool.query<RowDataPacket[]>("SELECT odometroKm FROM gps_ultima WHERE vehiculoId = ? AND odometroKm IS NOT NULL LIMIT 1", [
      d.v.vehiculoId,
    ]);
    km = g ? Number(g.odometroKm) : null;
  }
  const respuestas = respuestasDelConductor(sugeridas, eleccion, { kilometraje: km, ahora: hoyColombia() });
  const p = await preoperacional.guardar({ viajeId: d.v.id, respuestas }, null);
  await pool.query("UPDATE preoperacionales SET origen = 'CONDUCTOR', enlaceIp = ?, enlaceAgente = ? WHERE id = ?", [
    (req.ip ?? "").slice(0, 60) || null,
    (req.get("user-agent") ?? "").slice(0, 300) || null,
    p.id,
  ]);
  // Despues de guardar se vuelve a pedir la pagina (si recarga, no reenvia).
  res.redirect(303, `${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}`);
});
