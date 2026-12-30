/**
 * API de las ordenes de carga (ver src/ordenesCarga.ts). Los mismos que
 * despachan. El documento publico (para el conductor y el cliente) va en
 * /f/o/:codigo (routes/firma.ts).
 */
import { Router } from "express";
import { config } from "../config";
import { ErrorCuadro } from "../cuadro";
import { celularWhatsapp, pagina } from "../contratosTerceros";
import { pool } from "../db";
import { documentoOrdenHtml, HORAS_PREOP_ORDEN, mensajeOrdenConductor, ordenesCarga } from "../ordenesCarga";
import { enlacesPreop, preopDeOrden } from "../preopConductor";
import { logoComoDataUri } from "../rndc/estampado";
import { responder } from "./cuadro";

export const ordenesCargaRouter = Router();

/** Datos de la empresa para el membrete. */
export const empresaOrden = () => ({
  nombre: config.empresa.nombre,
  nit: config.rndc.empresaNit,
  direccion: config.empresa.direccion,
  telefono: config.empresa.telefono,
  municipio: config.empresa.municipio,
});

/** Base de los enlaces publicos (la de la firma de contratos). */
const baseEnlaces = (req: { protocol: string; get: (h: string) => string | undefined }) =>
  (config.firma.urlBase || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");

/** GET /api/ordenes-carga: las ultimas ordenes (con su preoperacional y su manifiesto). */
ordenesCargaRouter.get("/", async (_req, res) => {
  res.json(await ordenesCarga.listar());
});

/** GET /api/ordenes-carga/pendientes: las que aun no tienen manifiesto (para el despacho). */
ordenesCargaRouter.get("/pendientes", async (_req, res) => {
  res.json(await ordenesCarga.pendientes());
});

/** POST /api/ordenes-carga { vehiculoId, conductorId, remolqueId?, plantillaId, citaCargue, observaciones? }: crea la orden. */
ordenesCargaRouter.post("/", async (req, res) => {
  await responder(res, async () => {
    const id = await ordenesCarga.crear(req.body ?? {}, req.usuario?.id ?? null);
    return ordenesCarga.porId(id);
  });
});

/** PUT /api/ordenes-carga/:id: corrige una orden pendiente (mismos campos). Devuelve la orden y si hay que volver a mandarla. */
ordenesCargaRouter.put("/:id", async (req, res) => {
  await responder(res, async () => {
    const r = await ordenesCarga.editar(Number(req.params.id), req.body ?? {});
    return { orden: await ordenesCarga.porId(Number(req.params.id)), volverAMandar: r.volverAMandar };
  });
});

/**
 * POST /api/ordenes-carga/:id/enviar { celular }: arma el mensaje para el
 * conductor con su orden y el enlace del preoperacional (uno nuevo, salvo que
 * ya lo haya llenado). Guarda el celular en la ficha del conductor.
 */
ordenesCargaRouter.post("/:id/enviar", async (req, res) => {
  await responder(res, async () => {
    const o = await ordenesCarga.porId(Number(req.params.id));
    if (!o) throw new ErrorCuadro("Esa orden no existe.");
    if (o.estado === "ANULADA") throw new ErrorCuadro("Esa orden esta anulada.");
    const celular = String(req.body?.celular ?? "").trim();
    const whatsapp = celularWhatsapp(celular);
    if (celular && !whatsapp) throw new ErrorCuadro("El celular debe tener 10 digitos y empezar por 3.");
    const base = baseEnlaces(req);
    const enlaceOrden = `${base}/f/o/${await ordenesCarga.codigoPublico(o.id)}`;
    // Ya lo lleno desde la orden en las ultimas 24 horas: no se le pide otra vez (si es mas viejo, enlace nuevo).
    const previo = await preopDeOrden(o.id);
    const hecho = !!previo && Date.now() - previo.creadoEn.getTime() < HORAS_PREOP_ORDEN * 3_600_000;
    const enlacePreop = hecho ? null : `${base}/f/p/${await enlacesPreop.crearParaOrden(o.id, celular || null, req.usuario?.id ?? null)}`;
    if (whatsapp) await pool.query("UPDATE conductores SET celular = ? WHERE id = ?", [celular, o.conductorId]);
    const mensaje = mensajeOrdenConductor({ o, empresa: config.empresa.nombre, enlaceOrden, enlacePreop });
    return { enlaceOrden, enlacePreop, mensaje, whatsapp: whatsapp ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(mensaje)}` : null };
  });
});

/** GET /api/ordenes-carga/:id/enlace: el enlace publico de la orden (para pasarselo al cliente). */
ordenesCargaRouter.get("/:id/enlace", async (req, res) => {
  await responder(res, async () => ({ enlace: `${baseEnlaces(req)}/f/o/${await ordenesCarga.codigoPublico(Number(req.params.id))}` }));
});

/** POST /api/ordenes-carga/:id/anular: anula una orden pendiente. */
ordenesCargaRouter.post("/:id/anular", async (req, res) => {
  await responder(res, async () => {
    await ordenesCarga.anular(Number(req.params.id));
    return ordenesCarga.porId(Number(req.params.id));
  });
});

/** GET /api/ordenes-carga/:id/documento: la orden para leer o imprimir. */
ordenesCargaRouter.get("/:id/documento", async (req, res) => {
  const o = await ordenesCarga.porId(Number(req.params.id));
  if (!o) return res.status(404).type("html").send(pagina("Orden de carga", "<p>Esa orden no existe.</p>"));
  res.type("html").send(pagina(`Orden de carga ${o.codigo}`, documentoOrdenHtml(o, empresaOrden(), logoComoDataUri())));
});
