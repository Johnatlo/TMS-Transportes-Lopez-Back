/**
 * Pagina publica del preoperacional del conductor (ver preopConductor.ts).
 * Va dentro de la salida publica de la firma (/f/p/:codigo): mismos
 * encabezados, la misma CSP con nonce y el mismo limite de pedidos por IP
 * (los pone routes/firma.ts antes de montar este router).
 *
 * El enlace es de un viaje o, desde el 30/12/2026, de una orden de carga
 * (antes del manifiesto): asi el conductor hace la revision antes de salir y
 * al expedir queda como la del viaje (ordenesCarga.juntarConViaje).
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
  preopDeOrden,
  repartirPreopDelDia,
  respuestasDelConductor,
  SCRIPT_CONDUCTOR,
} from "../preopConductor";
import type { EnlacePreop } from "../preopConductor";
import { esc } from "../contratosTerceros";
import { ordenesCarga } from "../ordenesCarga";

export const preopPublicoRouter = Router();

/** A que pertenece el enlace: el viaje (si ya hay manifiesto) o la orden de carga (antes del manifiesto). */
interface Destino {
  viajeId: number | null;
  ordenId: number | null;
  vehiculoId: number | null;
  placa: string;
  conductor: string;
  cedula: string | null;
  manifiesto: string | null;
  /** "Orden de carga OC-0007" cuando aun no hay manifiesto. */
  documento: string | null;
  origenCodigo: string | null;
}

/** Datos del viaje o de la orden que se muestran al conductor (null si ya no esta vigente). */
async function destinoDe(e: EnlacePreop): Promise<Destino | null> {
  if (e.viajeId) {
    const [[v]] = await pool.query<RowDataPacket[]>(
      `SELECT v.id, v.estado, v.vehiculoId, v.consecutivoManifiesto, COALESCE(ve.placa, v.placaRndc) AS placa, COALESCE(c.nombre, v.conductorRndc) AS conductor
         FROM viajes v LEFT JOIN vehiculos ve ON ve.id = v.vehiculoId LEFT JOIN conductores c ON c.id = v.conductorId WHERE v.id = ?`,
      [e.viajeId],
    );
    if (!v || v.estado === "ANULADO") return null;
    return {
      viajeId: Number(v.id),
      ordenId: e.ordenCargaId,
      vehiculoId: v.vehiculoId === null ? null : Number(v.vehiculoId),
      placa: String(v.placa ?? ""),
      conductor: String(v.conductor ?? ""),
      cedula: null,
      manifiesto: v.consecutivoManifiesto ?? null,
      documento: null,
      origenCodigo: null,
    };
  }
  const o = e.ordenCargaId ? await ordenesCarga.porId(e.ordenCargaId) : null;
  if (!o || o.estado === "ANULADA") return null;
  return {
    viajeId: null,
    ordenId: o.id,
    vehiculoId: o.vehiculoId,
    placa: o.placa,
    conductor: o.conductor,
    cedula: o.cedula,
    manifiesto: null,
    documento: `Orden de carga ${o.codigo}`,
    origenCodigo: o.origenCodigo,
  };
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

/** El enlace si se puede usar, con su viaje u orden; si no, responde y devuelve null. */
async function enlaceDe(req: Request, res: Response): Promise<{ e: EnlacePreop; v: Destino; cabeza: string } | null> {
  const e = await enlacesPreop.porToken(String(req.params.codigo ?? ""));
  if (!e) {
    mensaje(res, 404, "⚠️", "Enlace no válido", "Revise que abrió el enlace completo que le llegó por WhatsApp.");
    return null;
  }
  const v = await destinoDe(e);
  if (!v) {
    mensaje(res, 410, "⚠️", "Este viaje ya no está vigente", "Si le enviaron otro enlace, use ese.");
    return null;
  }
  const cabeza = cabezaConductor({
    logo: `${req.baseUrl.replace(/\/p$/, "")}/logo.png`,
    conductor: v.conductor,
    placa: v.placa,
    manifiesto: v.manifiesto,
    documento: v.documento,
  });
  if (e.anulado) {
    mensaje(res, 410, "⚠️", "Este enlace ya no sirve", "Le enviaron un enlace más reciente para este viaje. Use el último que le llegó.", cabeza);
    return null;
  }
  return { e, v, cabeza };
}

/** Ya hay revision: la del viaje o, antes del manifiesto, la de la orden. */
const yaHecha = async (v: Destino) => !!(v.viajeId ? await preopDelViaje(v.viajeId) : v.ordenId ? await preopDeOrden(v.ordenId) : null);

/** Pagina de "ya esta hecha". */
const hecha = (res: Response, v: Destino, cabeza: string) =>
  mensaje(
    res,
    200,
    "✅",
    "Revisión enviada",
    v.viajeId ? "Gracias. Ya puede recibir su manifiesto. ¡Buen viaje!" : "Gracias. Ya puede ir a cargar. ¡Buen viaje!",
    cabeza,
  );

/** GET /f/p/:codigo: las tarjetas de la revision. */
preopPublicoRouter.get("/:codigo", async (req, res) => {
  const d = await enlaceDe(req, res);
  if (!d) return;
  if (await yaHecha(d.v)) return hecha(res, d.v, d.cabeza);
  if (d.e.venceEn.getTime() < Date.now()) return mensaje(res, 410, "⏰", "Este enlace venció", "Pida a la empresa que le envíe uno nuevo.", d.cabeza);
  res.type("html").send(
    paginaConductor(`Revisión del vehículo ${d.v.placa}`, `${d.cabeza}${formularioConductor()}`, {
      nonce: String(res.locals.nonce),
      codigo: SCRIPT_CONDUCTOR,
    }),
  );
});

/** POST /f/p/:codigo: guarda la revision del conductor (del viaje o, antes del manifiesto, de la orden de carga). */
preopPublicoRouter.post("/:codigo", async (req, res) => {
  const d = await enlaceDe(req, res);
  if (!d) return;
  if (await yaHecha(d.v)) return res.redirect(303, `${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}`);
  if (d.e.venceEn.getTime() < Date.now()) return mensaje(res, 410, "⏰", "Este enlace venció", "Pida a la empresa que le envíe uno nuevo.", d.cabeza);
  const eleccion = leerEleccion(req.body ?? {});
  if (!eleccion) return mensaje(res, 400, "⚠️", "Falta contestar", "Vuelva a abrir el enlace y conteste su salud y su descanso.", d.cabeza);
  const sugeridas = d.v.viajeId
    ? await preoperacional.sugerido({ viajeId: d.v.viajeId })
    : await preoperacional.sugerido({ placa: d.v.placa, conductor: d.v.conductor, cedula: d.v.cedula, origenCodigo: d.v.origenCodigo });
  let km: number | null = null;
  if (d.v.vehiculoId) {
    const [[g]] = await pool.query<RowDataPacket[]>("SELECT odometroKm FROM gps_ultima WHERE vehiculoId = ? AND odometroKm IS NOT NULL LIMIT 1", [
      d.v.vehiculoId,
    ]);
    km = g ? Number(g.odometroKm) : null;
  }
  const respuestas = respuestasDelConductor(sugeridas, eleccion, { kilometraje: km, ahora: hoyColombia() });
  const p = await preoperacional.guardar({ viajeId: d.v.viajeId, respuestas }, null);
  await pool.query("UPDATE preoperacionales SET origen = 'CONDUCTOR', ordenCargaId = COALESCE(?, ordenCargaId), enlaceIp = ?, enlaceAgente = ? WHERE id = ?", [
    d.v.ordenId,
    (req.ip ?? "").slice(0, 60) || null,
    (req.get("user-agent") ?? "").slice(0, 300) || null,
    p.id,
  ]);
  // La inspeccion es diaria: tambien desbloquea los demas manifiestos del dia del mismo vehiculo y conductor.
  await repartirPreopDelDia(p.id).catch((exc) => console.error(`Preoperacional del dia ${p.id}: ${(exc as Error).message}`));
  // Despues de guardar se vuelve a pedir la pagina (si recarga, no reenvia).
  res.redirect(303, `${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}`);
});
