/**
 * Pagina publica de firma del contrato de transporte (ver contratosTerceros.ts).
 *
 * Es lo unico de SOFI que se publica a internet (por Tailscale Funnel, en un
 * puerto aparte que solo deja pasar /f/*): el propietario abre el enlace en
 * el celular, lee el contrato y firma con los ultimos 4 digitos de su
 * documento. HTML simple, sin scripts ni la aplicacion, y sin sesion: el
 * codigo largo del enlace es la llave.
 *
 * - GET  /f/:codigo         el contrato y el formulario (o la constancia si ya firmo).
 * - POST /f/:codigo         firma: { documento, acepto }.
 * - GET  /f/:codigo/orden   la orden de viaje (informativa).
 *
 * Limite de pedidos por IP y MAX_INTENTOS con el documento por enlace.
 */
import express, { Router } from "express";
import type { Request, Response } from "express";
import {
  constanciaHtml,
  contratosTerceros,
  documentoCorrecto,
  esc,
  huellaContrato,
  llenarContrato,
  MAX_INTENTOS,
  ordenHtml,
  pagina,
  textoContratoHtml,
} from "../contratosTerceros";
import type { ContratoViaje } from "../contratosTerceros";

export const firmaRouter = Router();

firmaRouter.use(express.urlencoded({ extended: false, limit: "10kb" }));

// Encabezados: sin cache, sin indexar, sin mandar el enlace a otros sitios, sin scripts.
firmaRouter.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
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

/** Enlace a la orden de viaje desde el contrato. */
const enlaceOrden = (req: Request) =>
  `<p class="no-imprimir"><a href="${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}/orden">Ver la orden de viaje</a></p>`;

/** El contrato con el formulario de firma (o con la constancia). */
function paginaContrato(req: Request, c: ContratoViaje, texto: string, error: string | null): string {
  const tituloTexto = `Contrato de transporte · manifiesto ${c.valores.manifiesto ?? ""}`;
  const titulo = esc(tituloTexto);
  const contrato = textoContratoHtml(texto);
  if (c.estado === "FIRMADO" && c.firmadoEn && c.huella) {
    return pagina(
      tituloTexto,
      `<div class="caja ok no-imprimir"><strong>Contrato firmado.</strong> Gracias. Puede guardar o imprimir esta página.</div><h1>${titulo}</h1>${contrato}${constanciaHtml(
        {
          propietario: c.valores.propietario,
          documento: c.valores.documento,
          firmadoEn: c.firmadoEn,
          ip: c.firmaIp,
          agente: c.firmaAgente,
          huella: c.huella,
        },
      )}${enlaceOrden(req)}`,
    );
  }
  const vencido = c.venceEn.getTime() < Date.now();
  const bloqueado = c.intentos >= MAX_INTENTOS;
  const aviso = vencido
    ? `<div class="caja mal">Este enlace venció. Pida a la empresa que le envíe uno nuevo.</div>`
    : bloqueado
      ? `<div class="caja mal">Se agotaron los intentos con el documento. Pida a la empresa que le envíe un enlace nuevo.</div>`
      : "";
  const formulario =
    vencido || bloqueado
      ? ""
      : `<form method="post" class="caja">
<p><strong>Firma del contrato</strong><br>${esc(c.valores.propietario ?? "")}, para firmar escriba los últimos 4 dígitos de su documento.</p>
${error ? `<div class="caja mal">${error}</div>` : ""}
<label><input type="checkbox" name="acepto" value="si" required> He leído el contrato y lo acepto.</label>
<label>Últimos 4 dígitos de su documento<br><input type="text" name="documento" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
<button type="submit">Firmar contrato</button>
</form>`;
  return pagina(tituloTexto, `<h1>${titulo}</h1>${aviso}${contrato}${formulario}${enlaceOrden(req)}`);
}

/** GET /f/:codigo: el contrato con el formulario de firma (o la constancia si ya firmo). */
firmaRouter.get("/:codigo", async (req, res) => {
  const d = await contratoDe(req, res);
  if (d) res.type("html").send(paginaContrato(req, d.c, d.texto, null));
});

/** POST /f/:codigo { acepto, documento }: firma el contrato con los ultimos 4 digitos del documento. */
firmaRouter.post("/:codigo", async (req, res) => {
  const d = await contratoDe(req, res);
  if (!d) return;
  const { c, texto } = d;
  if (c.estado !== "PENDIENTE" || c.venceEn.getTime() < Date.now() || c.intentos >= MAX_INTENTOS) {
    return res.type("html").send(paginaContrato(req, c, texto, null));
  }
  if (req.body?.acepto !== "si") return res.type("html").send(paginaContrato(req, c, texto, "Marque la casilla para aceptar el contrato."));
  if (!documentoCorrecto(c.valores.documento ?? "", String(req.body?.documento ?? ""))) {
    await contratosTerceros.intentoFallido(c.id);
    const quedan = MAX_INTENTOS - c.intentos - 1;
    const actualizado = { ...c, intentos: c.intentos + 1 };
    return res
      .status(400)
      .type("html")
      .send(
        paginaContrato(
          req,
          actualizado,
          texto,
          quedan > 0 ? `Los dígitos no coinciden con el documento. Le quedan ${quedan} intento(s).` : "Los dígitos no coinciden.",
        ),
      );
  }
  const huella = huellaContrato(texto, c.orden);
  await contratosTerceros.firmar(c.id, { huella, ip: req.ip ?? null, agente: req.get("user-agent") ?? null });
  const firmado = await contratosTerceros.porToken(String(req.params.codigo));
  res.type("html").send(paginaContrato(req, firmado ?? c, texto, null));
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
        `<h1>Orden de viaje · manifiesto ${esc(d.c.orden.manifiesto)}</h1>${ordenHtml(d.c.orden)}<p class="no-imprimir"><a href="${req.baseUrl}/${encodeURIComponent(String(req.params.codigo))}">Volver al contrato</a></p>`,
      ),
    );
});
