/**
 * Contrato de transporte con los terceros: cada vez que carga un vehiculo de
 * un tercero, su propietario (el titular del manifiesto) firma el contrato de
 * ese viaje por un enlace que se le manda por WhatsApp. Mientras no este
 * firmado, el manifiesto se transmite al RNDC normal pero no se imprime (no se
 * le entrega).
 *
 * - Plantilla: el texto del contrato con marcadores ({propietario}, {placa},
 *   {manifiesto}...), por versiones. Se edita en Configuracion > Empresa; cada
 *   contrato recuerda la version con que se lleno. Hasta que no hay plantilla,
 *   no se pide firma a nadie.
 * - Contrato del viaje: los valores con que se lleno (salen del viaje y se
 *   pueden corregir antes de mandarlo) y la orden de viaje (documento aparte,
 *   informativo). El enlace lleva un codigo al azar; se guarda solo su hash,
 *   vence a los DIAS_ENLACE dias y al mandar otro el anterior queda anulado.
 * - Firma: el propietario abre el enlace, lee el contrato y firma con los
 *   ultimos 4 digitos de su documento (MAX_INTENTOS intentos). Queda la
 *   constancia: fecha y hora, IP, navegador y la huella (SHA-256) del texto
 *   firmado y de la orden.
 * - Si despues de firmar cambian el flete, el anticipo, el vehiculo, el
 *   titular o la ruta, la firma ya no vale para el viaje: hay que mandar otro.
 * - Solo aplica a los viajes despachados desde SOFI despues de guardar la
 *   primera plantilla (los anteriores se imprimen como siempre).
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { ErrorCuadro } from "./cuadro";

/** Dias que sirve un enlace de firma. */
export const DIAS_ENLACE = 7;
/** Intentos con el documento antes de bloquear el enlace. */
export const MAX_INTENTOS = 5;

/** Marcadores que se pueden usar en la plantilla del contrato. */
export const MARCADORES: Array<[string, string]> = [
  ["propietario", "Nombre del propietario o tenedor (titular del manifiesto)"],
  ["tipo_documento", "Tipo de documento del propietario (cedula de ciudadania, NIT...)"],
  ["documento", "Numero de documento del propietario"],
  ["expedida_en", "Ciudad de expedicion del documento"],
  ["placa", "Placa del vehiculo"],
  ["marca", "Marca del vehiculo"],
  ["modelo", "Modelo del vehiculo"],
  ["configuracion", "Configuracion del vehiculo"],
  ["remolque", "Placa del remolque"],
  ["conductor", "Nombre del conductor"],
  ["manifiesto", "Numero del manifiesto de carga"],
  ["fecha_cargue", "Fecha de cargue (dd/mm/aaaa)"],
  ["origen", "Municipio de origen"],
  ["destino", "Municipio de destino"],
  ["flete", "Flete pactado del viaje"],
  ["anticipo", "Anticipo del viaje"],
  ["dias_pago", "Dias para pagar el saldo"],
  ["ciudad", "Ciudad donde se firma"],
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

/** Huella (SHA-256) de lo que se firmo: el texto del contrato y la orden de viaje. */
export function huellaContrato(texto: string, orden: OrdenViaje): string {
  return createHash("sha256").update(JSON.stringify({ texto, orden })).digest("hex");
}

/** Un codigo nuevo para el enlace y su hash (solo el hash se guarda). */
export function nuevoToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, hash: hashToken(token) };
}

/** Hash (SHA-256) del codigo de un enlace. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** true si lo escrito son los ultimos 4 digitos del documento. */
export function documentoCorrecto(documento: string, escrito: string): boolean {
  const esperado = soloDigitos(documento).slice(-4);
  const dado = soloDigitos(escrito);
  if (esperado.length < 4 || dado.length !== 4) return false;
  return timingSafeEqual(Buffer.from(esperado), Buffer.from(dado));
}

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
    `El enlace sirve ${DIAS_ENLACE} días. Para firmar le pediremos los últimos 4 dígitos de su documento.`,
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

const ESTILO = `body{font-family:Arial,Helvetica,sans-serif;margin:0;background:#f4f5f7;color:#1f2937;line-height:1.5}
main{max-width:760px;margin:0 auto;padding:1rem;background:#fff;min-height:100vh}
h1{font-size:1.25rem;margin:.2rem 0 1rem}h2{font-size:1.05rem;margin:1.4rem 0 .5rem}
p{margin:.5rem 0;text-align:justify}.clausula{font-weight:bold;margin-top:1rem}
.caja{border:1px solid #d1d5db;border-radius:8px;padding:.8rem 1rem;margin:1rem 0;background:#fafafa}
.ok{border-color:#16a34a;background:#f0fdf4}.mal{border-color:#dc2626;background:#fef2f2}
label{display:block;margin:.6rem 0}input[type=text]{font-size:1.3rem;letter-spacing:.3rem;width:7rem;padding:.4rem;text-align:center}
button{font-size:1.05rem;padding:.8rem 1.2rem;border:0;border-radius:8px;background:#1d4ed8;color:#fff;width:100%;margin-top:.6rem}
table{border-collapse:collapse;width:100%;font-size:.92rem}td,th{border-bottom:1px solid #e5e7eb;padding:.35rem .3rem;text-align:left;vertical-align:top}
td.n{text-align:right;white-space:nowrap}.sec{color:#6b7280;font-size:.88rem}
.caja{overflow-wrap:anywhere}.ancha{overflow-x:auto}
@media print{body{background:#fff}main{max-width:none}.no-imprimir{display:none}}`;

/** Una pagina completa (sin scripts). */
export function pagina(titulo: string, cuerpo: string): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(titulo)}</title><style>${ESTILO}</style></head><body><main>${cuerpo}</main></body></html>`;
}

/** El texto del contrato en parrafos; las lineas que empiezan por "CLAUSULA" van en negrilla. */
export function textoContratoHtml(texto: string): string {
  return texto
    .split(/\n\s*\n|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/^CL[AÁ]USULA\b/i.test(l) ? `<p class="clausula">${esc(l)}</p>` : `<p>${esc(l)}</p>`))
    .join("");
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

/** Constancia de la firma electronica, al final del contrato firmado. */
export function constanciaHtml(c: {
  propietario: string;
  documento: string;
  firmadoEn: Date;
  ip: string | null;
  agente: string | null;
  huella: string;
}): string {
  return `<div class="caja ok"><strong>Firmado electrónicamente</strong> por ${esc(c.propietario)} (documento ${esc(c.documento)}) el ${esc(
    c.firmadoEn.toLocaleString("es-CO", { timeZone: "America/Bogota" }),
  )}, verificando los últimos 4 dígitos de su documento, desde la IP ${esc(c.ip ?? "")}.<div class="sec">Navegador: ${esc(c.agente ?? "")}</div><div class="sec">Huella del documento (SHA-256): ${esc(
    c.huella,
  )}</div><div class="sec">Firma electrónica según la Ley 527 de 1999 y el Decreto 2364 de 2012.</div></div>`;
}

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

  /** El ultimo contrato con esa placa o con ese titular (para sugerir modelo, expedicion, dias de pago y celular). */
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

  /** Suma un intento fallido. */
  async intentoFallido(id: number): Promise<void> {
    await pool.query("UPDATE contratos_viaje SET intentos = intentos + 1 WHERE id = ?", [id]);
  },

  /** Deja firmado el contrato (solo si sigue pendiente). */
  async firmar(id: number, f: { huella: string; ip: string | null; agente: string | null }): Promise<boolean> {
    const [r] = await pool.query<ResultSetHeader>(
      "UPDATE contratos_viaje SET estado = 'FIRMADO', huella = ?, firmadoEn = NOW(), firmaIp = ?, firmaAgente = ? WHERE id = ? AND estado = 'PENDIENTE'",
      [f.huella, f.ip?.slice(0, 60) ?? null, f.agente?.slice(0, 300) ?? null, id],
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
