/**
 * Pagina publica de firma del contrato de transporte (ver contratosTerceros.ts).
 *
 * Es lo unico de SOFI que se publica a internet (por Tailscale Funnel, en un
 * puerto aparte que solo deja pasar /f/*): el propietario abre el enlace en
 * el celular, lee el contrato, marca "acepto" y firma con el dedo. HTML
 * simple, sin la aplicacion y sin sesion: el codigo largo del enlace es la
 * llave. El unico script es el del recuadro de la firma (con nonce en la CSP).
 *
 * - GET  /f/logo.png        el logo del membrete.
 * - GET  /f/:codigo         el contrato y el recuadro de firma (o el contrato firmado).
 * - POST /f/:codigo         firma: { acepto, firma (PNG en data URL) }.
 * - GET  /f/:codigo/orden   la orden de viaje (informativa).
 * - /f/p/:codigo            el preoperacional del conductor (routes/preopPublico.ts).
 *
 * Limite de pedidos por IP.
 */
import { randomBytes } from "crypto";
import express, { Router } from "express";
import type { Request, Response } from "express";
import {
  contratosTerceros,
  documentoContratoHtml,
  esc,
  firmaValida,
  huellaContrato,
  llenarContrato,
  MAX_FIRMA,
  ordenHtml,
  pagina,
  SCRIPT_FIRMA,
} from "../contratosTerceros";
import type { ContratoViaje, EmpresaContrato } from "../contratosTerceros";
import { config } from "../config";
import { rutaLogo } from "../rndc/estampado";
import { preopPublicoRouter } from "./preopPublico";
import { documentoOrdenHtml, ordenesCarga } from "../ordenesCarga";
import { empresaOrden } from "./ordenesCarga";

export const firmaRouter = Router();

// La firma viaja como PNG en data URL (unos 20-60 KB).
firmaRouter.use(express.urlencoded({ extended: false, limit: MAX_FIRMA + 20_000 }));

// Encabezados: sin cache, sin indexar, sin mandar el enlace a otros sitios y
// solo el script de la firma (nonce nuevo en cada pagina).
firmaRouter.use((_req, res, next) => {
  const nonce = randomBytes(16).toString("base64");
  res.locals.nonce = nonce;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'nonce-${nonce}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  );
  next();
});

/** Pedidos por IP en la ventana (memoria del proceso; se reinicia al reiniciar). */
const pedidos = new Map<string, { desde: number; n: number }>();
const VENTANA_MS = 15 * 60_000;
const MAX_PEDIDOS = 60;

firmaRouter.use((req, res, next) => {
  const ip = req.ip ?? "?";
  const ahora = Date.now();
  const p = pedidos.get(ip);
  if (!p || ahora - p.desde > VENTANA_MS) pedidos.set(ip, { desde: ahora, n: 1 });
  else if (++p.n > MAX_PEDIDOS)
    return res.status(429).type("html").send(pagina("Espere un momento", "<p>Demasiados intentos. Espere unos minutos e intente otra vez.</p>"));
  if (pedidos.size > 5000) pedidos.clear();
  next();
});

/** Pagina con solo un mensaje (enlace no valido, anulado...). */
const mensaje = (res: Response, estado: number, titulo: string, texto: string) =>
  res
    .status(estado)
    .type("html")
    .send(pagina(titulo, `<h1>${esc(titulo)}</h1><p>${esc(texto)}</p>`));

/** El contrato del enlace si se puede usar; si no, responde con el mensaje y devuelve null. */
async function contratoDe(req: Request, res: Response): Promise<{ c: ContratoViaje; texto: string } | null> {
  const c = await contratosTerceros.porToken(String(req.params.codigo ?? ""));
  if (!c) {
    mensaje(res, 404, "Enlace no válido", "Revise que copió el enlace completo o pida uno nuevo a la empresa.");
    return null;
  }
  if (c.estado === "ANULADO") {
    mensaje(res, 410, "Este enlace ya no sirve", "La empresa le envió un contrato más reciente para este viaje. Use el último enlace que le llegó.");
    return null;
  }
  const texto = llenarContrato((await contratosTerceros.version(c.versionId)) ?? "", c.valores).texto;
  return { c, texto };
}

/** Datos de la empresa para el membrete. */
const empresa = (): EmpresaContrato => ({
  nombre: config.empresa.nombre,
  nit: config.rndc.empresaNit,
  direccion: config.empresa.direccion,
  telefono: config.empresa.telefono,
  municipio: config.empresa.municipio,
});

/** Ruta de una pagina del enlace (contrato u orden). */
const ruta = (req: Request, resto = "") => `${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}${resto}`;

/** El contrato con el recuadro de firma (o firmado, con su constancia). */
function paginaContrato(req: Request, res: Response, c: ContratoViaje, texto: string, error: string | null): string {
  const tituloTexto = `Contrato de transporte · manifiesto ${c.valores.manifiesto ?? ""}`;
  const firmado = c.estado === "FIRMADO" && c.firmadoEn && c.huella;
  const documento = documentoContratoHtml({
    texto,
    valores: c.valores,
    orden: c.orden,
    empresa: empresa(),
    logo: `${req.baseUrl}/logo.png`,
    firma: firmado ? { imagen: c.firmaImagen, firmadoEn: c.firmadoEn!, ip: c.firmaIp, agente: c.firmaAgente, huella: c.huella! } : null,
  });
  const acciones = `<div class="acciones no-imprimir ui"><button type="button" class="sec" id="imprimir">Descargar / imprimir</button><a href="${ruta(req, "/orden")}">Ver la orden de viaje</a></div>`;
  const script = { nonce: String(res.locals.nonce), codigo: SCRIPT_FIRMA };
  if (firmado) {
    return pagina(
      tituloTexto,
      `<div class="caja ok no-imprimir"><strong>Contrato firmado.</strong> Gracias. Puede descargarlo o imprimirlo para guardar su copia.</div>${documento}${acciones}`,
      script,
    );
  }
  const vencido = c.venceEn.getTime() < Date.now();
  const formulario = vencido
    ? `<div class="caja mal no-imprimir">Este enlace venció. Pida a la empresa que le envíe uno nuevo.</div>`
    : `<form method="post" class="caja firmar no-imprimir" id="formulario">
<h2>Firma del contrato</h2>
<p>${esc(c.valores.propietario ?? "")}, haga su firma con el dedo dentro del recuadro.</p>
${error ? `<div class="caja mal">${esc(error)}</div>` : ""}
<div class="lienzo"><canvas id="lienzo"></canvas><div class="guia"></div><div class="ayuda" id="ayuda">Firme aquí</div></div>
<button type="button" class="sec" id="borrar">Borrar y volver a firmar</button>
<label><input type="checkbox" name="acepto" value="si" id="acepto"> He leído el contrato y lo acepto.</label>
<input type="hidden" name="firma" id="firma">
<button type="submit" id="firmar" disabled>Firmar contrato</button>
<noscript><div class="caja mal">Para firmar, active JavaScript en el navegador.</div></noscript>
</form>`;
  return pagina(tituloTexto, `${documento}${formulario}${acciones}`, script);
}

// Preoperacional del conductor (/f/p/:codigo), con los mismos encabezados y limite.
firmaRouter.use("/p", preopPublicoRouter);

/**
 * GET /f/o/:codigo: la orden de carga (para el conductor y para que el cliente
 * verifique que el vehiculo lo envia la empresa). Solo lectura.
 */
firmaRouter.get("/o/:codigo", async (req, res) => {
  const o = await ordenesCarga.porToken(String(req.params.codigo ?? ""));
  if (!o)
    return res.status(404).type("html").send(pagina("Orden de carga", '<div class="caja mal">Enlace no válido: revise que abrió el enlace completo.</div>'));
  res.type("html").send(pagina(`Orden de carga ${o.codigo}`, documentoOrdenHtml(o, empresaOrden(), `${req.baseUrl}/logo.png`)));
});

/** GET /f/logo.png: el logo del membrete. */
firmaRouter.get("/logo.png", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.sendFile(rutaLogo(), (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

/** GET /f/:codigo: el contrato con el recuadro de firma (o el contrato firmado). */
firmaRouter.get("/:codigo", async (req, res) => {
  const d = await contratoDe(req, res);
  if (d) res.type("html").send(paginaContrato(req, res, d.c, d.texto, null));
});

/** POST /f/:codigo { acepto, firma }: firma el contrato con la firma hecha en la pantalla. */
firmaRouter.post("/:codigo", async (req, res) => {
  const d = await contratoDe(req, res);
  if (!d) return;
  const { c, texto } = d;
  if (c.estado !== "PENDIENTE" || c.venceEn.getTime() < Date.now()) return res.type("html").send(paginaContrato(req, res, c, texto, null));
  if (req.body?.acepto !== "si")
    return res
      .status(400)
      .type("html")
      .send(paginaContrato(req, res, c, texto, "Marque la casilla para aceptar el contrato."));
  const imagen = req.body?.firma;
  if (!firmaValida(imagen))
    return res
      .status(400)
      .type("html")
      .send(paginaContrato(req, res, c, texto, "Haga su firma dentro del recuadro."));
  const huella = huellaContrato(texto, c.orden, imagen);
  await contratosTerceros.firmar(c.id, { huella, imagen, ip: req.ip ?? null, agente: req.get("user-agent") ?? null });
  // Despues de firmar se vuelve a pedir la pagina (si recarga, no reenvia el formulario).
  res.redirect(303, ruta(req));
});

/** GET /f/:codigo/orden: la orden de viaje del contrato (informativa). */
firmaRouter.get("/:codigo/orden", async (req, res) => {
  const d = await contratoDe(req, res);
  if (!d) return;
  res
    .type("html")
    .send(
      pagina(
        `Orden de viaje ${d.c.orden.manifiesto}`,
        `<h1>Orden de viaje</h1><p class="subtitulo">Manifiesto de carga No. ${esc(d.c.orden.manifiesto)} · ${esc(config.empresa.nombre)}</p>${ordenHtml(d.c.orden)}<p class="no-imprimir ui"><a href="${ruta(req)}">Volver al contrato</a></p>`,
      ),
    );
});
