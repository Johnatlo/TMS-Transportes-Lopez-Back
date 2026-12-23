/**
 * Contrato de transporte con los terceros: en cada cargue de un vehiculo de un
 * tercero, la oficina le manda a su propietario (el titular del manifiesto) el
 * contrato de ese viaje por WhatsApp, cuando lo decida (desde el despacho o
 * desde los documentos del viaje). No bloquea nada: el manifiesto se imprime
 * igual.
 *
 * - Plantilla: el texto del contrato con marcadores ({propietario}, {placa},
 *   {manifiesto}...), por versiones. Se edita en Configuracion > Empresa; cada
 *   contrato recuerda la version con que se lleno.
 * - Contrato del viaje: todo sale del viaje (nada se escribe al mandarlo) y la
 *   orden de viaje (documento aparte, informativo). El enlace lleva un codigo
 *   al azar; se guarda solo su hash, vence a los DIAS_ENLACE dias y al mandar
 *   otro el anterior queda anulado.
 * - Firma: el propietario abre el enlace, lee el contrato, marca "acepto" y
 *   firma con el dedo en la pantalla. Queda la imagen de la firma y la
 *   constancia: fecha y hora, IP, navegador y la huella (SHA-256) del texto,
 *   la orden y la firma.
 * - Si despues de firmar cambian el flete, el anticipo, el vehiculo, el
 *   titular o la ruta, la pantalla avisa que la firma ya no corresponde.
 */
import { createHash, randomBytes } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";

/** Dias que sirve un enlace de firma. */
export const DIAS_ENLACE = 7;

/** Marcadores que se pueden usar en la plantilla del contrato. */
export const MARCADORES: Array<[string, string]> = [
  ["propietario", "Nombre del propietario o tenedor (titular del manifiesto)"],
  ["tipo_documento", "Tipo de documento del propietario (cedula de ciudadania, NIT...)"],
  ["documento", "Numero de documento del propietario"],
  ["placa", "Placa del vehiculo"],
  ["marca", "Marca del vehiculo"],
  ["configuracion", "Configuracion del vehiculo"],
  ["remolque", "Placa del remolque"],
  ["conductor", "Nombre del conductor"],
  ["manifiesto", "Numero del manifiesto de carga"],
  ["fecha_cargue", "Fecha de cargue (dd/mm/aaaa)"],
  ["origen", "Municipio de origen"],
  ["destino", "Municipio de destino"],
  ["flete", "Flete pactado del viaje"],
  ["anticipo", "Anticipo del viaje"],
  ["dias_pago", "Dias para pagar el saldo (de la fecha de cargue a la de pago)"],
  ["ciudad", "Ciudad donde se firma (la de la empresa)"],
  ["dia", "Dia de la firma"],
  ["mes", "Mes de la firma (en letras)"],
  ["anio", "Año de la firma"],
];

/** Valores con que se llena un contrato (clave del marcador -> texto). */
export type ValoresContrato = Record<string, string>;

/** Orden de viaje: las condiciones del viaje, en un documento aparte (no se firma). */
export interface OrdenViaje {
  manifiesto: string;
  radicado: string | null;
  fechaExpedicion: string;
  placa: string;
  remolque: string | null;
  conductor: { nombre: string; cedula: string };
  titular: { nombre: string; id: string };
  origen: string;
  destino: string;
  remesas: Array<{
    consecutivo: string;
    producto: string | null;
    remitente: string;
    destinatario: string;
    kilos: number | null;
    citaCargue: string | null;
    citaDescargue: string | null;
  }>;
  valores: {
    flete: number;
    retencionFuente: number;
    retencionIca: number;
    otrasRetenciones: number;
    anticipo: number;
    saldo: number;
    fechaPagoSaldo: string | null;
    lugarPago: string | null;
  };
  observaciones: string | null;
}

/** Lo que define las condiciones del viaje: si cambia despues de firmar, la firma ya no vale. */
export interface CondicionesViaje {
  flete: number;
  anticipo: number;
  placa: string;
  documento: string;
  origen: string;
  destino: string;
}

const NOMBRES_CONDICION: Record<keyof CondicionesViaje, string> = {
  flete: "el flete",
  anticipo: "el anticipo",
  placa: "el vehiculo",
  documento: "el titular",
  origen: "el origen",
  destino: "el destino",
};

/** Las condiciones de una orden de viaje. */
export function condicionesDe(orden: OrdenViaje): CondicionesViaje {
  return {
    flete: Math.round(orden.valores.flete),
    anticipo: Math.round(orden.valores.anticipo),
    placa: orden.placa.toUpperCase().replace(/[^A-Z0-9]/g, ""),
    documento: soloDigitos(orden.titular.id),
    origen: orden.origen.trim().toUpperCase(),
    destino: orden.destino.trim().toUpperCase(),
  };
}

/** Que cambio entre las condiciones firmadas y las de ahora (vacio = nada). Ej.: ["el flete", "el anticipo"]. */
export function cambiosDesdeFirma(firmadas: CondicionesViaje, ahora: CondicionesViaje): string[] {
  return (Object.keys(NOMBRES_CONDICION) as Array<keyof CondicionesViaje>).filter((k) => firmadas[k] !== ahora[k]).map((k) => NOMBRES_CONDICION[k]);
}

/** Solo los digitos de un texto. */
const soloDigitos = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** Dia, mes (en letras) y año de una fecha AAAA-MM-DD, para los marcadores de la firma. */
export function fechaEnLetras(fecha: string): { dia: string; mes: string; anio: string } {
  const [a, m, d] = fecha.split("-").map(Number);
  return { dia: String(d), mes: MESES[m - 1] ?? "", anio: String(a) };
}

/** Nombre del tipo de documento (codigo del RNDC). */
export function tipoDocumento(codigo: string | null | undefined): string {
  const c = String(codigo ?? "").toUpperCase();
  if (c === "N") return "NIT";
  if (c === "E") return "cédula de extranjería";
  if (c === "P") return "pasaporte";
  return "cédula de ciudadanía";
}

/**
 * Llena la plantilla: cambia cada {marcador} por su valor. Los marcadores sin
 * valor quedan como "________" y se devuelven en `faltan` para avisar.
 * Ej.: "Placa: {placa}" con { placa: "SWK973" } -> "Placa: SWK973".
 */
export function llenarContrato(plantilla: string, valores: ValoresContrato): { texto: string; faltan: string[] } {
  const faltan = new Set<string>();
  const texto = plantilla.replace(/\{([a-z_]+)\}/g, (todo, clave: string) => {
    const v = valores[clave];
    if (v !== undefined && String(v).trim() !== "") return String(v).trim();
    faltan.add(clave);
    return "________";
  });
  return { texto, faltan: [...faltan] };
}

/** Huella (SHA-256) de lo que se firmo: el texto del contrato, la orden de viaje y la imagen de la firma. */
export function huellaContrato(texto: string, orden: OrdenViaje, firma: string): string {
  return createHash("sha256").update(JSON.stringify({ texto, orden, firma })).digest("hex");
}

/** Dias entre dos fechas AAAA-MM-DD (o DD/MM/AAAA); null si falta alguna. Ej.: ("2026-12-01", "2026-12-31") -> 30. */
export function diasEntre(desde: string | null | undefined, hasta: string | null | undefined): number | null {
  const iso = (x: string | null | undefined) => {
    const t = String(x ?? "").trim();
    const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(t);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : t.slice(0, 10);
  };
  const a = Date.parse(`${iso(desde)}T12:00:00Z`);
  const b = Date.parse(`${iso(hasta)}T12:00:00Z`);
  return Number.isNaN(a) || Number.isNaN(b) ? null : Math.round((b - a) / 86_400_000);
}

/** Un codigo nuevo para el enlace y su hash (solo el hash se guarda). */
export function nuevoToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashToken(token) };
}

/** Hash (SHA-256) del codigo de un enlace. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Pesos con puntos de miles: 1800000 -> "$ 1.800.000". */
export const pesos = (v: number) => `$ ${Math.round(v).toLocaleString("es-CO")}`;

/** Celular colombiano para WhatsApp: 10 digitos que empiezan por 3, con el 57 adelante; null si no sirve. */
export function celularWhatsapp(celular: string | null | undefined): string | null {
  let d = soloDigitos(celular);
  if (d.length === 12 && d.startsWith("57")) d = d.slice(2);
  return /^3\d{9}$/.test(d) ? `57${d}` : null;
}

/** Mensaje de WhatsApp con el enlace de firma. */
export function mensajeWhatsapp(valores: ValoresContrato, enlace: string): string {
  return [
    `Hola ${valores.propietario || ""}. Le escribimos de ${valores.empresa || "la empresa"}.`.replace(/\s+\./, "."),
    `Para el viaje del vehículo ${valores.placa || ""} (manifiesto ${valores.manifiesto || ""}, ${valores.origen || ""} - ${valores.destino || ""}) necesitamos que firme el contrato de transporte en este enlace:`,
    enlace,
    `El enlace sirve ${DIAS_ENLACE} días. Para firmar solo tiene que leerlo y hacer su firma con el dedo en la pantalla.`,
  ].join("\n\n");
}

// ---------- Paginas (HTML simple, sin la aplicacion) ----------

/** Texto seguro dentro de HTML. */
export const esc = (s: unknown) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const ESTILO = `*{box-sizing:border-box}
body{font-family:Georgia,"Times New Roman",serif;margin:0;background:#e9ebef;color:#1f2937;line-height:1.55;font-size:16px}
main{max-width:820px;margin:0 auto;background:#fff;min-height:100vh;padding:1.4rem 1.2rem 2rem}
@media(min-width:860px){main{margin:1.5rem auto;min-height:0;padding:2.6rem 3.2rem;box-shadow:0 2px 14px rgba(0,0,0,.08);border-radius:4px}}
.ui,.ui *{font-family:Arial,Helvetica,sans-serif}
.membrete{display:flex;align-items:center;gap:1rem;border-bottom:3px solid #1e3a8a;padding-bottom:.8rem;margin-bottom:1.2rem}
.membrete img{height:62px;width:auto}
.membrete .empresa{font-family:Arial,Helvetica,sans-serif;font-size:.82rem;color:#4b5563;line-height:1.35}
.membrete .empresa strong{display:block;font-size:1rem;color:#111827}
h1{font-size:1.3rem;text-align:center;margin:.6rem 0 .2rem;letter-spacing:.02em;text-transform:uppercase}
.subtitulo{text-align:center;color:#4b5563;font-family:Arial,Helvetica,sans-serif;font-size:.9rem;margin:0 0 1.2rem}
h2{font-family:Arial,Helvetica,sans-serif;font-size:1rem;margin:1.6rem 0 .5rem;color:#1e3a8a}
p{margin:.55rem 0;text-align:justify}
.clausula{font-weight:bold;margin:1.3rem 0 .3rem;text-align:left;font-family:Arial,Helvetica,sans-serif;font-size:.95rem;color:#111827}
.resumen{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.1rem .9rem;border:1px solid #cbd5e1;border-radius:6px;padding:.7rem .9rem;background:#f8fafc;margin:0 0 1.4rem;font-family:Arial,Helvetica,sans-serif}
.resumen div{padding:.3rem 0;border-bottom:1px dashed #e2e8f0;min-width:0;overflow-wrap:anywhere}
@media(max-width:560px){.resumen{grid-template-columns:1fr 1fr}.resumen b{font-size:.85rem}}
.resumen span{display:block;font-size:.72rem;text-transform:uppercase;letter-spacing:.04em;color:#64748b}
.resumen b{font-size:.95rem;color:#0f172a}
.firmas{display:grid;grid-template-columns:1fr 1fr;gap:1.6rem;margin:2.2rem 0 1rem;font-family:Arial,Helvetica,sans-serif;font-size:.85rem;break-inside:avoid}
@media(max-width:560px){.firmas{grid-template-columns:1fr}}
.firmas .espacio{height:96px;display:flex;align-items:flex-end;justify-content:center;border-bottom:1px solid #111827}
.firmas .espacio img{max-height:92px;max-width:100%}
.firmas .espacio em{color:#9ca3af;font-size:.8rem;padding-bottom:.3rem}
.firmas .quien{margin-top:.35rem;line-height:1.35}
.firmas .rol{font-weight:bold;letter-spacing:.03em}
.constancia{font-family:Arial,Helvetica,sans-serif;font-size:.74rem;color:#4b5563;border-top:1px solid #e5e7eb;margin-top:1.2rem;padding-top:.6rem;overflow-wrap:anywhere}
.caja{font-family:Arial,Helvetica,sans-serif;border:1px solid #d1d5db;border-radius:10px;padding:.9rem 1rem;margin:1rem 0;background:#fafafa;overflow-wrap:anywhere}
.ok{border-color:#16a34a;background:#f0fdf4}.mal{border-color:#dc2626;background:#fef2f2}
.firmar{border:2px solid #1e3a8a;background:#f8faff}
.firmar h2{margin-top:0}
.lienzo{position:relative;border:1px dashed #64748b;border-radius:8px;background:#fff;touch-action:none;margin:.6rem 0}
.lienzo canvas{display:block;width:100%;height:190px;border-radius:8px}
.lienzo .guia{position:absolute;left:8%;right:8%;bottom:42px;border-bottom:1px solid #cbd5e1;pointer-events:none}
.lienzo .ayuda{position:absolute;left:0;right:0;top:40%;text-align:center;color:#94a3b8;pointer-events:none;font-size:.95rem}
label{display:flex;gap:.6rem;align-items:flex-start;margin:.8rem 0;font-size:1rem}
label input{width:1.3rem;height:1.3rem;margin-top:.15rem;flex:none}
button{font-family:Arial,Helvetica,sans-serif;font-size:1.05rem;padding:.85rem 1.2rem;border:0;border-radius:8px;background:#1e3a8a;color:#fff;width:100%;margin-top:.4rem;cursor:pointer}
button.sec{background:#fff;color:#1e3a8a;border:1px solid #1e3a8a;width:auto;padding:.45rem .9rem;font-size:.9rem}
button:disabled{opacity:.5}
.acciones{display:flex;gap:.6rem;flex-wrap:wrap;justify-content:center;margin:1.2rem 0 0}
.acciones a,.acciones button{width:auto}
a{color:#1e3a8a}
table{border-collapse:collapse;width:100%;font-size:.92rem;font-family:Arial,Helvetica,sans-serif}td,th{border-bottom:1px solid #e5e7eb;padding:.4rem .35rem;text-align:left;vertical-align:top}
th{color:#475569;font-weight:600}td.n{text-align:right;white-space:nowrap}.sec{color:#6b7280;font-size:.85rem}.ancha{overflow-x:auto}
@page{margin:16mm 14mm}
@media print{body{background:#fff;font-size:12pt}main{max-width:none;padding:0;margin:0;box-shadow:none}.no-imprimir{display:none!important}}`;

/** Una pagina completa. Sin scripts, salvo el que se pase con su nonce (la CSP solo deja correr ese). */
export function pagina(titulo: string, cuerpo: string, script?: { nonce: string; codigo: string }): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(
    titulo,
  )}</title><style>${ESTILO}</style></head><body><main>${cuerpo}</main>${script ? `<script nonce="${esc(script.nonce)}">${script.codigo}</script>` : ""}</body></html>`;
}

/** El texto del contrato en parrafos; las lineas que empiezan por "CLAUSULA" son titulos. */
export function textoContratoHtml(texto: string): string {
  return texto
    .split(/\n\s*\n|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^CL[AÁ]USULA\b/i.test(l) ? `<p class="clausula">${esc(l)}</p>` : `<p>${esc(l)}</p>`))
    .join("");
}

/** Datos de la empresa para el membrete y el bloque de firmas. */
export interface EmpresaContrato {
  nombre: string;
  nit: string;
  direccion: string;
  telefono: string;
  municipio: string;
}

/** La firma del propietario, cuando ya firmo. */
export interface FirmaContrato {
  imagen: string | null;
  firmadoEn: Date;
  ip: string | null;
  agente: string | null;
  huella: string;
}

/**
 * El contrato como documento: membrete, cuadro con los datos del viaje,
 * clausulas y el bloque de firmas (empresa y transportador) con la firma del
 * propietario si ya firmo y su constancia.
 */
export function documentoContratoHtml(d: {
  texto: string;
  valores: ValoresContrato;
  orden: OrdenViaje;
  empresa: EmpresaContrato;
  logo: string | null;
  firma: FirmaContrato | null;
}): string {
  const { valores: v, orden: o, empresa: e } = d;
  const dato = (t: string, x: string | null | undefined) => (x ? `<div><span>${esc(t)}</span><b>${esc(x)}</b></div>` : "");
  const contacto = [e.nit ? `NIT ${e.nit}` : "", e.direccion, e.municipio, e.telefono ? `Tel. ${e.telefono}` : ""].filter(Boolean).map(esc).join(" · ");
  const membrete = `<div class="membrete">${d.logo ? `<img src="${esc(d.logo)}" alt="">` : ""}<div class="empresa"><strong>${esc(e.nombre)}</strong>${contacto}</div></div>`;
  const resumen = `<div class="resumen">${dato("Manifiesto", o.manifiesto)}${dato("Fecha de cargue", v.fecha_cargue)}${dato("Origen", o.origen)}${dato("Destino", o.destino)}${dato(
    "Vehículo",
    `${o.placa}${o.remolque ? ` · remolque ${o.remolque}` : ""}`,
  )}${dato("Conductor", o.conductor.nombre)}${dato("Flete", pesos(o.valores.flete))}${dato("Anticipo", pesos(o.valores.anticipo))}${dato(
    "Saldo a pagar",
    pesos(o.valores.saldo),
  )}${dato("Pago del saldo", o.valores.fechaPagoSaldo)}</div>`;
  const f = d.firma;
  const firmas = `<div class="firmas"><div><div class="espacio"></div><div class="quien"><div class="rol">LA EMPRESA</div>${esc(e.nombre)}${
    e.nit ? `<br>NIT ${esc(e.nit)}` : ""
  }<br>Representante legal</div></div><div><div class="espacio">${
    f?.imagen ? `<img src="${esc(f.imagen)}" alt="Firma de ${esc(v.propietario)}">` : "<em>Pendiente de firma</em>"
  }</div><div class="quien"><div class="rol">EL TRANSPORTADOR CONTRATISTA</div>${esc(v.propietario)}<br>${esc(v.tipo_documento ?? "Documento")} ${esc(v.documento)}</div></div></div>`;
  const constancia = f
    ? `<div class="constancia">Firmado electrónicamente por ${esc(v.propietario)} (${esc(v.tipo_documento ?? "documento")} ${esc(v.documento)}) el ${esc(
        f.firmadoEn.toLocaleString("es-CO", { timeZone: "America/Bogota" }),
      )}, con su firma trazada en la pantalla desde el enlace personal que le envió la empresa. IP ${esc(f.ip ?? "")}. Navegador: ${esc(
        f.agente ?? "",
      )}. Huella del documento (SHA-256): ${esc(f.huella)}. Firma electrónica según la Ley 527 de 1999 y el Decreto 2364 de 2012.</div>`
    : "";
  return `${membrete}<h1>Contrato de transporte de carga</h1><p class="subtitulo">Manifiesto de carga No. ${esc(o.manifiesto)}</p>${resumen}${textoContratoHtml(
    d.texto,
  )}${firmas}${constancia}`;
}

/** La orden de viaje en HTML. */
export function ordenHtml(o: OrdenViaje): string {
  const fila = (t: string, v: string) => `<tr><th>${esc(t)}</th><td>${v}</td></tr>`;
  const remesas = o.remesas
    .map(
      (r) =>
        `<tr><td>${esc(r.consecutivo)}</td><td>${esc(r.producto ?? "")}<div class="sec">${esc(r.remitente)} → ${esc(r.destinatario)}</div></td><td class="n">${
          r.kilos === null ? "" : `${Math.round(r.kilos).toLocaleString("es-CO")} kg`
        }</td><td>${esc(r.citaCargue ?? "")}</td><td>${esc(r.citaDescargue ?? "")}</td></tr>`,
    )
    .join("");
  const v = o.valores;
  return `<table>${fila("Manifiesto", `${esc(o.manifiesto)}${o.radicado ? ` <span class="sec">radicado ${esc(o.radicado)}</span>` : ""}`)}${fila("Expedido", esc(o.fechaExpedicion))}${fila(
    "Ruta",
    `${esc(o.origen)} → ${esc(o.destino)}`,
  )}${fila("Vehículo", `${esc(o.placa)}${o.remolque ? ` · remolque ${esc(o.remolque)}` : ""}`)}${fila("Conductor", `${esc(o.conductor.nombre)} · ${esc(o.conductor.cedula)}`)}${fila(
    "Titular",
    `${esc(o.titular.nombre)} · ${esc(o.titular.id)}`,
  )}</table>
<h2>Carga y citas</h2><div class="ancha"><table><tr><th>Remesa</th><th>Producto</th><th>Peso</th><th>Cita de cargue</th><th>Cita de descargue</th></tr>${remesas}</table></div>
<h2>Valores</h2><table>${fila("Flete pactado", `<span>${pesos(v.flete)}</span>`)}${fila("Retención en la fuente", pesos(v.retencionFuente))}${fila("Retención ICA", pesos(v.retencionIca))}${
    v.otrasRetenciones ? fila("FOPAT", pesos(v.otrasRetenciones)) : ""
  }${fila("Anticipo", pesos(v.anticipo))}${fila("Saldo a pagar", `<strong>${pesos(v.saldo)}</strong>`)}${fila(
    "Pago del saldo",
    `${esc(v.fechaPagoSaldo ?? "")}${v.lugarPago ? ` en ${esc(v.lugarPago)}` : ""}`,
  )}</table>${o.observaciones ? `<p class="sec">Observaciones: ${esc(o.observaciones)}</p>` : ""}`;
}

/** Tope de la imagen de la firma (data URL). */
export const MAX_FIRMA = 300_000;

/** true si es la imagen de una firma: PNG en data URL, de un tamano razonable (ni vacia ni enorme). */
export function firmaValida(dataUrl: unknown): dataUrl is string {
  if (typeof dataUrl !== "string" || dataUrl.length > MAX_FIRMA || dataUrl.length < 600) return false;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!m) return false;
  const png = Buffer.from(m[1], "base64");
  return png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
}

/**
 * Script de la pagina de firma: dibujar con el dedo (o el mouse) en el
 * recuadro, borrar, y al enviar pone la imagen (PNG reducido) en el campo
 * oculto. Tambien el boton de imprimir.
 */
export const SCRIPT_FIRMA = `(function(){
var imp=document.getElementById("imprimir");if(imp)imp.addEventListener("click",function(){window.print()});
var c=document.getElementById("lienzo");if(!c)return;
var f=document.getElementById("formulario"),campo=document.getElementById("firma"),ayuda=document.getElementById("ayuda"),boton=document.getElementById("firmar"),acepto=document.getElementById("acepto");
var x=c.getContext("2d"),trazos=0,dibujando=false,ultimo=null;
function medir(){var r=c.getBoundingClientRect(),d=window.devicePixelRatio||1,copia=trazos?c.toDataURL():null;c.width=r.width*d;c.height=r.height*d;x.setTransform(d,0,0,d,0,0);x.lineWidth=2.6;x.lineCap="round";x.lineJoin="round";x.strokeStyle="#0f172a";if(copia){var i=new Image();i.onload=function(){x.setTransform(1,0,0,1,0,0);x.drawImage(i,0,0,c.width,c.height);x.setTransform(d,0,0,d,0,0)};i.src=copia}}
function punto(e){var r=c.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top}}
function estado(){boton.disabled=!(trazos&&acepto.checked);ayuda.style.display=trazos?"none":"block"}
c.addEventListener("pointerdown",function(e){e.preventDefault();c.setPointerCapture(e.pointerId);dibujando=true;ultimo=punto(e);x.beginPath();x.arc(ultimo.x,ultimo.y,1.2,0,7);x.fillStyle="#0f172a";x.fill()});
c.addEventListener("pointermove",function(e){if(!dibujando)return;e.preventDefault();var p=punto(e);x.beginPath();x.moveTo(ultimo.x,ultimo.y);x.lineTo(p.x,p.y);x.stroke();ultimo=p});
function fin(){if(dibujando){dibujando=false;trazos++;estado()}}
c.addEventListener("pointerup",fin);c.addEventListener("pointercancel",fin);c.addEventListener("pointerleave",fin);
document.getElementById("borrar").addEventListener("click",function(){x.clearRect(0,0,c.width,c.height);trazos=0;estado()});
acepto.addEventListener("change",estado);
f.addEventListener("submit",function(e){if(!trazos||!acepto.checked){e.preventDefault();return}var s=document.createElement("canvas"),k=Math.min(1,600/c.width);s.width=Math.round(c.width*k);s.height=Math.round(c.height*k);s.getContext("2d").drawImage(c,0,0,s.width,s.height);campo.value=s.toDataURL("image/png");boton.disabled=true;boton.textContent="Firmando..."});
window.addEventListener("resize",medir);medir();estado();
})();`;

// ---------- Base de datos ----------

/** Un contrato de viaje guardado. */
export interface ContratoViaje {
  id: number;
  viajeId: number;
  versionId: number;
  venceEn: Date;
  valores: ValoresContrato;
  orden: OrdenViaje;
  celular: string | null;
  estado: "PENDIENTE" | "FIRMADO" | "ANULADO";
  intentos: number;
  huella: string | null;
  firmadoEn: Date | null;
  firmaIp: string | null;
  firmaAgente: string | null;
  /** Imagen de la firma (PNG en data URL). */
  firmaImagen: string | null;
  creadoEn: Date;
}

/** Un JSON de MySQL (puede llegar como texto o ya leido). */
const json = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));

/** Fila de contratos_viaje -> ContratoViaje. */
const aContrato = (r: RowDataPacket): ContratoViaje => ({
  id: r.id,
  viajeId: r.viajeId,
  versionId: r.versionId,
  venceEn: new Date(r.venceEn),
  valores: json<ValoresContrato>(r.valores),
  orden: json<OrdenViaje>(r.orden),
  celular: r.celular ?? null,
  estado: r.estado,
  intentos: Number(r.intentos),
  huella: r.huella ?? null,
  firmadoEn: r.firmadoEn ? new Date(r.firmadoEn) : null,
  firmaIp: r.firmaIp ?? null,
  firmaAgente: r.firmaAgente ?? null,
  firmaImagen: r.firmaImagen ?? null,
  creadoEn: new Date(r.creadoEn),
});

/** Repositorio de la plantilla y de los contratos de viaje. */
export const contratosTerceros = {
  /** La plantilla vigente (la ultima version) y desde cuando se pide firma (la primera). */
  async plantilla(): Promise<{ id: number; texto: string; creadoEn: Date; desde: Date } | null> {
    const [filas] = await pool.query<RowDataPacket[]>(
      "SELECT id, texto, creadoEn, (SELECT MIN(creadoEn) FROM contrato_terceros_versiones) AS desde FROM contrato_terceros_versiones ORDER BY id DESC LIMIT 1",
    );
    const f = filas[0];
    return f ? { id: f.id, texto: f.texto, creadoEn: new Date(f.creadoEn), desde: new Date(f.desde) } : null;
  },

  /** Guarda una version nueva de la plantilla (si cambio). */
  async guardarPlantilla(texto: string, usuarioId: number | null): Promise<void> {
    const limpio = texto.replace(/\r\n/g, "\n").trim();
    if (limpio.length < 50) throw new ErrorCuadro("Escribe el texto del contrato.");
    const actual = await this.plantilla();
    if (actual && actual.texto === limpio) return;
    await pool.query("INSERT INTO contrato_terceros_versiones (texto, creadoPorId) VALUES (?, ?)", [limpio, usuarioId]);
  },

  /** Texto de una version. */
  async version(id: number): Promise<string | null> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT texto FROM contrato_terceros_versiones WHERE id = ?", [id]);
    return filas[0]?.texto ?? null;
  },

  /** El ultimo contrato del viaje que no se anulo (null si no hay). */
  async delViaje(viajeId: number): Promise<ContratoViaje | null> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT * FROM contratos_viaje WHERE viajeId = ? AND estado <> 'ANULADO' ORDER BY id DESC LIMIT 1", [
      viajeId,
    ]);
    return filas[0] ? aContrato(filas[0]) : null;
  },

  /** El ultimo contrato con esa placa o con ese titular (para sugerir el celular). */
  async anteriorDe(placa: string, documento: string): Promise<ContratoViaje | null> {
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM contratos_viaje
        WHERE JSON_UNQUOTE(JSON_EXTRACT(valores, '$.placa')) = ? OR JSON_UNQUOTE(JSON_EXTRACT(valores, '$.documento')) = ?
        ORDER BY id DESC LIMIT 1`,
      [placa, documento],
    );
    return filas[0] ? aContrato(filas[0]) : null;
  },

  /** Crea el contrato del viaje (anula los anteriores sin firmar o firmados con otras condiciones) y devuelve el codigo del enlace. */
  async crear(d: {
    viajeId: number;
    versionId: number;
    valores: ValoresContrato;
    orden: OrdenViaje;
    celular: string | null;
    usuarioId: number | null;
  }): Promise<string> {
    const { token, hash } = nuevoToken();
    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();
      await conexion.query("UPDATE contratos_viaje SET estado = 'ANULADO' WHERE viajeId = ? AND estado <> 'ANULADO'", [d.viajeId]);
      await conexion.query<ResultSetHeader>(
        `INSERT INTO contratos_viaje (viajeId, versionId, tokenHash, venceEn, valores, orden, celular, creadoPorId)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?, ?, ?, ?)`,
        [d.viajeId, d.versionId, hash, DIAS_ENLACE, JSON.stringify(d.valores), JSON.stringify(d.orden), d.celular, d.usuarioId],
      );
      await conexion.commit();
    } catch (exc) {
      await conexion.rollback();
      throw exc;
    } finally {
      conexion.release();
    }
    return token;
  },

  /** El contrato de un enlace (por el hash de su codigo). */
  async porToken(token: string): Promise<ContratoViaje | null> {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const [filas] = await pool.query<RowDataPacket[]>("SELECT * FROM contratos_viaje WHERE tokenHash = ?", [hashToken(token)]);
    return filas[0] ? aContrato(filas[0]) : null;
  },

  /** Deja firmado el contrato (solo si sigue pendiente). */
  async firmar(id: number, f: { huella: string; imagen: string; ip: string | null; agente: string | null }): Promise<boolean> {
    const [r] = await pool.query<ResultSetHeader>(
      "UPDATE contratos_viaje SET estado = 'FIRMADO', huella = ?, firmaImagen = ?, firmadoEn = NOW(), firmaIp = ?, firmaAgente = ? WHERE id = ? AND estado = 'PENDIENTE' AND venceEn > NOW()",
      [f.huella, f.imagen, f.ip?.slice(0, 60) ?? null, f.agente?.slice(0, 300) ?? null, id],
    );
    return r.affectedRows === 1;
  },

  /** Celular del tercero con ese documento (de Clientes / terceros), si lo tiene. */
  async celularDe(documento: string): Promise<{ terceroId: number | null; celular: string | null }> {
    const d = soloDigitos(documento);
    if (!d) return { terceroId: null, celular: null };
    const [filas] = await pool.query<RowDataPacket[]>(
      "SELECT id, telefono FROM terceros WHERE REGEXP_REPLACE(nit, '[^0-9]', '') = ? OR (LENGTH(?) >= 9 AND LEFT(REGEXP_REPLACE(nit, '[^0-9]', ''), 9) = LEFT(?, 9)) ORDER BY id LIMIT 1",
      [d, d, d],
    );
    return { terceroId: filas[0]?.id ?? null, celular: filas[0]?.telefono ?? null };
  },

  /** Guarda el celular en la ficha del tercero. */
  async guardarCelular(terceroId: number, celular: string): Promise<void> {
    await pool.query("UPDATE terceros SET telefono = ? WHERE id = ?", [celular.slice(0, 30), terceroId]);
  },
};
