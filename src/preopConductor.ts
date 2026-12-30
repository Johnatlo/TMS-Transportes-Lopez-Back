/**
 * Preoperacional que llena el conductor desde el celular (pedido de la
 * gerencia, 23/12/2026).
 *
 * Al expedir el manifiesto, la oficina le manda al conductor (flota propia y
 * terceros) un enlace por WhatsApp. El conductor no inicia sesion ni escribe:
 * ve su nombre y la placa, y revisa el vehiculo en tarjetas grandes con dos
 * botones ("Esta bien" / "Hay un problema"). Lo demas del formulario
 * (Resolucion 40595) lo llena SOFI con lo que ya sabe (ver
 * preoperacional.sugerido): placa, conductor, ciudad, ARL, EPS, vencimientos,
 * el kilometraje del GPS... y cada tarjeta llena las preguntas que le tocan.
 *
 * Hasta que el preoperacional del viaje exista, el manifiesto no se entrega
 * (no se imprime ni se descarga): se transmite al RNDC normal. Si el conductor
 * marca un problema, el manifiesto se entrega igual y la oficina recibe el
 * aviso en "Sofi te cuenta" para revisarlo. La oficina tambien lo puede llenar
 * (desde Preoperacional); la pagina del conductor no lo menciona.
 *
 * La pagina publica va por la misma salida de la firma de contratos
 * (/f/p/:codigo, Tailscale Funnel). Las tarjetas y el armado de las respuestas
 * no tienen base de datos: se prueban aparte (preopConductor.test.ts).
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { esc, hashToken, nuevoToken } from "./contratosTerceros";
import type { Respuestas } from "./preoperacional";
import { mismoConductor } from "./preoperacional";
import { dia as diaDe } from "./cuadro";
import { config } from "./config";

/** Dias que sirve el enlace del conductor. */
export const DIAS_ENLACE_PREOP = 3;

/** Una cosa que se revisa en una tarjeta: la pregunta del formulario y su respuesta mala. */
export interface ItemTarjeta {
  clave: string;
  nombre: string;
  /** Respuesta buena y mala de la pregunta ("Cumple" / "No cumple", "Si" / "No"). */
  bien: string;
  mal: string;
}

/** Una tarjeta de la revision del conductor. */
export interface Tarjeta {
  id: string;
  icono: string;
  titulo: string;
  pregunta: string;
  /** "revision": bien / problema. "salud": si / no. "descanso": las horas. */
  tipo: "revision" | "salud" | "descanso";
  items: ItemTarjeta[];
}

const CUMPLE = { bien: "Cumple", mal: "No cumple" };
const SI = { bien: "Sí", mal: "No" };

/** Las tarjetas, en el orden en que se le muestran al conductor. */
export const TARJETAS: Tarjeta[] = [
  {
    id: "salud",
    icono: "🙂",
    titulo: "Su salud",
    pregunta: "¿Se siente bien para manejar hoy?",
    tipo: "salud",
    items: [{ clave: "saludOptima", nombre: "Salud para conducir", ...SI }],
  },
  { id: "descanso", icono: "🛏️", titulo: "Su descanso", pregunta: "¿Cuántas horas descansó antes de salir?", tipo: "descanso", items: [] },
  {
    id: "luces",
    icono: "💡",
    titulo: "Luces",
    pregunta: "¿Prenden todas las luces y las direccionales?",
    tipo: "revision",
    items: [
      { clave: "luces", nombre: "Luces", ...CUMPLE },
      { clave: "direccionales", nombre: "Direccionales", ...SI },
    ],
  },
  {
    id: "llantas",
    icono: "🛞",
    titulo: "Llantas",
    pregunta: "¿Las llantas están bien y con aire?",
    tipo: "revision",
    items: [
      { clave: "llantas", nombre: "Llantas", ...CUMPLE },
      { clave: "presionLlantas", nombre: "Aire de las llantas", ...CUMPLE },
    ],
  },
  {
    id: "frenos",
    icono: "🛑",
    titulo: "Frenos",
    pregunta: "¿Los frenos funcionan bien?",
    tipo: "revision",
    items: [{ clave: "frenos", nombre: "Frenos", ...CUMPLE }],
  },
  {
    id: "espejos",
    icono: "🪞",
    titulo: "Espejos y vidrio",
    pregunta: "¿Los espejos están bien y el limpiabrisas funciona?",
    tipo: "revision",
    items: [
      { clave: "espejos", nombre: "Espejos", ...CUMPLE },
      { clave: "limpiabrisas", nombre: "Limpiabrisas", ...CUMPLE },
    ],
  },
  {
    id: "cabina",
    icono: "💺",
    titulo: "Cabina",
    pregunta: "¿La cabina está bien y el cinturón de seguridad sirve?",
    tipo: "revision",
    items: [
      { clave: "cabina", nombre: "Cabina", ...SI },
      { clave: "cinturon", nombre: "Cinturón de seguridad", ...SI },
    ],
  },
  {
    id: "carroceria",
    icono: "🚛",
    titulo: "El vehículo por fuera",
    pregunta: "¿El chasis, el tanque, el piso, las puertas y el parachoques están bien?",
    tipo: "revision",
    items: [
      { clave: "bastidores", nombre: "Chasis (bastidores)", ...CUMPLE },
      { clave: "tanque", nombre: "Tanque de combustible", ...CUMPLE },
      { clave: "paredesPisos", nombre: "Paredes y piso", ...CUMPLE },
      { clave: "puertas", nombre: "Puertas", ...CUMPLE },
      { clave: "parachoques", nombre: "Parachoques", ...CUMPLE },
    ],
  },
  {
    id: "equipo",
    icono: "🧯",
    titulo: "Equipo",
    pregunta: "¿Lleva extintor, botiquín, equipo de carretera y sus elementos de protección?",
    tipo: "revision",
    items: [
      { clave: "extintor", nombre: "Extintor", ...SI },
      { clave: "botiquin", nombre: "Botiquín", ...SI },
      { clave: "equipoCarretera", nombre: "Equipo de carretera", ...CUMPLE },
      { clave: "epp", nombre: "Elementos de protección", ...SI },
    ],
  },
];

/** Opciones del descanso (las mismas del formulario). */
export const DESCANSO = ["MAS DE 7 HORAS", "DE 3 A 6 HORAS", "DE 1 A 3 HORAS", "NO DESCANSO"];
/** Como se le muestra cada opcion del descanso al conductor. */
export const DESCANSO_TEXTO: Record<string, string> = {
  "MAS DE 7 HORAS": "Más de 7 horas",
  "DE 3 A 6 HORAS": "De 3 a 6 horas",
  "DE 1 A 3 HORAS": "De 1 a 3 horas",
  "NO DESCANSO": "No descansé",
};

/** Codigo DANE (5 digitos) -> ciudad del formulario (las mismas del frontend). */
const CODIGOS_CIUDAD: Record<string, string> = {
  "25754": "SOACHA",
  "08001": "BARRANQUILLA",
  "76109": "BUENAVENTURA",
  "68001": "BUCARAMANGA",
  "13001": "CARTAGENA",
  "76001": "CALI",
  "05001": "MEDELLIN",
  "73001": "IBAGUE",
  "25899": "ZIPAQUIRA",
  "23001": "MONTERIA",
  "11001": "BOGOTA",
};

/** Lo que eligio el conductor. */
export interface EleccionConductor {
  /** "si" o "no". */
  salud: string;
  descanso: string;
  /** Claves de las preguntas con problema. */
  problemas: string[];
  /** Lo que escribio en cada tarjeta (opcional), por id de tarjeta. */
  notas: Record<string, string>;
}

/** Lee lo que llega del formulario del conductor (lo que no se reconoce se ignora). */
export function leerEleccion(body: Record<string, unknown>): EleccionConductor | null {
  const salud = String(body.salud ?? "");
  const descanso = String(body.descanso ?? "");
  if (!["si", "no"].includes(salud) || !DESCANSO.includes(descanso)) return null;
  const validas = new Set(TARJETAS.flatMap((t) => (t.tipo === "revision" ? t.items.map((i) => i.clave) : [])));
  const problemas = String(body.problemas ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => validas.has(s));
  const notas: Record<string, string> = {};
  for (const t of TARJETAS) {
    const n = String(body[`nota_${t.id}`] ?? "")
      .trim()
      .slice(0, 300);
    if (n) notas[t.id] = n;
  }
  return { salud, descanso, problemas: [...new Set(problemas)], notas };
}

/**
 * Respuestas completas del formulario a partir de las sugeridas (lo que SOFI
 * sabe del viaje) y lo que eligio el conductor. Todo lo de opcion arranca en
 * la respuesta buena y sin novedades (como un preoperacional nuevo en la
 * oficina); encima va lo del conductor. Aprobo "No" si reporto algo.
 */
export function respuestasDelConductor(sugeridas: Respuestas, e: EleccionConductor, extra: { kilometraje?: number | null; ahora: string }): Respuestas {
  const r: Respuestas = {};
  for (const [k, v] of Object.entries(sugeridas)) {
    if (k === "ciudadOrigenViaje" || k === "ciudadOrigenCodigo" || k.endsWith("Novedad") || k === "otrasNovedades") continue;
    r[k] = v;
  }
  const ciudad = CODIGOS_CIUDAD[(sugeridas.ciudadOrigenCodigo ?? "").slice(0, 5)];
  if (ciudad) r.ciudadOrigen = ciudad;
  if (!r.gps) r.gps = "Sí";
  for (const t of TARJETAS) for (const i of t.items) r[i.clave] = i.bien;
  r.saludOptima = e.salud === "si" ? "Sí" : "No";
  r.descanso = e.descanso;
  const problemas = new Set(e.problemas);
  for (const t of TARJETAS) {
    if (t.tipo !== "revision") continue;
    const malos = t.items.filter((i) => problemas.has(i.clave));
    for (const i of malos) {
      r[i.clave] = i.mal;
      // La novedad: lo que escribio o, si no escribio, que lo reporto el conductor.
      r[`${i.clave}Novedad`] = e.notas[t.id] || SIN_NOTA;
    }
  }
  const otras = [e.notas.salud, e.notas.descanso].filter(Boolean);
  if (otras.length) r.otrasNovedades = otras.join(" · ");
  if (extra.kilometraje) r.kilometraje = String(Math.round(extra.kilometraje));
  if (r.conductor) r.responsable = r.conductor;
  r.fechaInspeccion = extra.ahora;
  const malo = problemas.size > 0 || e.salud !== "si" || e.descanso === "NO DESCANSO";
  r.aprobo = malo ? "No" : "Sí";
  return r;
}

/** Novedad de un item malo cuando el conductor no escribio nada. */
const SIN_NOTA = "Reportado por el conductor";

/** Lo que reporto el conductor, en palabras (para la oficina). */
export function resumenProblemas(r: Respuestas): string[] {
  const out: string[] = [];
  if (r.saludOptima === "No") out.push("No se siente bien para manejar");
  if (r.descanso && r.descanso !== "MAS DE 7 HORAS") out.push(`Descanso: ${DESCANSO_TEXTO[r.descanso] ?? r.descanso}`);
  for (const t of TARJETAS)
    for (const i of t.items)
      if (t.tipo === "revision" && r[i.clave] === i.mal) {
        const n = r[`${i.clave}Novedad`];
        out.push(i.nombre + (n && n !== SIN_NOTA ? ` (${n})` : ""));
      }
  return out;
}

/** Mensaje de WhatsApp para el conductor. */
export function mensajeConductor(d: { conductor: string; placa: string; empresa: string; enlace: string }): string {
  return [
    `Hola ${d.conductor}. Le escribimos de ${d.empresa}.`,
    `Antes de salir con el vehículo ${d.placa}, haga la revisión del vehículo (preoperacional) en este enlace. Son unos pocos toques:`,
    d.enlace,
    "Cuando termine, le entregamos el manifiesto.",
  ].join("\n\n");
}

/** Un enlace del preoperacional del conductor. */
export interface EnlacePreop {
  id: number;
  /** null mientras la orden de carga no se junte con su manifiesto. */
  viajeId: number | null;
  /** La orden de carga que lo disparo (null si se mando desde el viaje). */
  ordenCargaId: number | null;
  celular: string | null;
  creadoEn: Date;
  venceEn: Date;
  anulado: boolean;
}

/** Lectura y escritura de los enlaces del conductor. */
export const enlacesPreop = {
  /** Crea el enlace de un viaje (anula los anteriores). Devuelve el codigo para la URL. */
  async crear(viajeId: number, celular: string | null, usuarioId: number | null): Promise<string> {
    const { token, hash } = nuevoToken();
    await pool.query("UPDATE preoperacional_enlaces SET anulado = 1 WHERE viajeId = ? AND anulado = 0", [viajeId]);
    await pool.query<ResultSetHeader>(
      "INSERT INTO preoperacional_enlaces (viajeId, tokenHash, celular, creadoEn, venceEn, creadoPorId) VALUES (?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY), ?)",
      [viajeId, hash, celular, DIAS_ENLACE_PREOP, usuarioId],
    );
    return token;
  },

  /**
   * Crea el enlace de una orden de carga, antes del manifiesto (anula los
   * anteriores de la orden). Al expedir, ordenesCarga.juntarConViaje lo pasa
   * al viaje. Devuelve el codigo para la URL.
   */
  async crearParaOrden(ordenCargaId: number, celular: string | null, usuarioId: number | null): Promise<string> {
    const { token, hash } = nuevoToken();
    await pool.query("UPDATE preoperacional_enlaces SET anulado = 1 WHERE ordenCargaId = ? AND anulado = 0", [ordenCargaId]);
    await pool.query<ResultSetHeader>(
      "INSERT INTO preoperacional_enlaces (ordenCargaId, tokenHash, celular, creadoEn, venceEn, creadoPorId) VALUES (?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY), ?)",
      [ordenCargaId, hash, celular, DIAS_ENLACE_PREOP, usuarioId],
    );
    return token;
  },

  /** El ultimo enlace de una orden de carga (null si nunca se mando). */
  async deOrden(ordenCargaId: number): Promise<EnlacePreop | null> {
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT * FROM preoperacional_enlaces WHERE ordenCargaId = ? ORDER BY id DESC LIMIT 1", [ordenCargaId]);
    return f ? aEnlace(f) : null;
  },

  /** El enlace por su codigo (null si no existe). */
  async porToken(token: string): Promise<EnlacePreop | null> {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT * FROM preoperacional_enlaces WHERE tokenHash = ?", [hashToken(token)]);
    return f ? aEnlace(f) : null;
  },

  /** El ultimo enlace del viaje (null si nunca se mando). */
  async delViaje(viajeId: number): Promise<EnlacePreop | null> {
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT * FROM preoperacional_enlaces WHERE viajeId = ? ORDER BY id DESC LIMIT 1", [viajeId]);
    return f ? aEnlace(f) : null;
  },
};

/** Fila -> enlace. */
const aEnlace = (f: RowDataPacket): EnlacePreop => ({
  id: Number(f.id),
  viajeId: f.viajeId === null ? null : Number(f.viajeId),
  ordenCargaId: f.ordenCargaId === null || f.ordenCargaId === undefined ? null : Number(f.ordenCargaId),
  celular: f.celular ?? null,
  creadoEn: new Date(f.creadoEn),
  venceEn: new Date(f.venceEn),
  anulado: !!f.anulado,
});

/** Lo que importa de un viaje para el preoperacional. */
export interface ViajePreop {
  id: number;
  origen?: string | null;
  estado: string;
  fechaCreacion: Date;
}

/** El viaje necesita preoperacional para entregar el manifiesto: despachado en SOFI, no anulado y desde la fecha de arranque. */
export function aplicaPreop(v: ViajePreop, desde: string = config.preoperacional.obligatorioDesde): boolean {
  if (v.origen === "PORTAL" || v.estado === "ANULADO") return false;
  const d = Date.parse(desde);
  return Number.isNaN(d) || new Date(v.fechaCreacion).getTime() >= d;
}

/** El preoperacional guardado del viaje (null si no tiene). */
export async function preopDelViaje(viajeId: number): Promise<{ id: number; origen: string; aprobo: boolean; creadoEn: Date; respuestas: string } | null> {
  const [[f]] = await pool.query<RowDataPacket[]>(
    "SELECT id, origen, aprobo, creadoEn, respuestas FROM preoperacionales WHERE viajeId = ? ORDER BY id DESC LIMIT 1",
    [viajeId],
  );
  return f
    ? { id: Number(f.id), origen: String(f.origen ?? "OFICINA"), aprobo: !!f.aprobo, creadoEn: new Date(f.creadoEn), respuestas: String(f.respuestas ?? "{}") }
    : null;
}

/** El preoperacional que lleno el conductor desde una orden de carga (null si no tiene). */
export async function preopDeOrden(ordenCargaId: number): Promise<{ id: number; creadoEn: Date } | null> {
  const [[f]] = await pool.query<RowDataPacket[]>("SELECT id, creadoEn FROM preoperacionales WHERE ordenCargaId = ? ORDER BY id DESC LIMIT 1", [ordenCargaId]);
  return f ? { id: Number(f.id), creadoEn: new Date(f.creadoEn) } : null;
}

/** "AAAA-MM-DD" en Colombia de un momento. */
const diaColombia = (d: Date) => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);

/** Copia un preoperacional a un viaje (mismo dia, mismo vehiculo y conductor): no es otra inspeccion, copiaDeId dice cual es la original. */
async function copiarPreop(origenId: number, viajeId: number): Promise<void> {
  await pool.query(
    `INSERT INTO preoperacionales (viajeId, fecha, placa, conductor, aprobo, respuestas, creadoPorId, origen, enlaceIp, enlaceAgente, revisadoEn, revisadoPorId, copiaDeId)
     SELECT ?, fecha, placa, conductor, aprobo, respuestas, creadoPorId, origen, enlaceIp, enlaceAgente, revisadoEn, revisadoPorId, id
       FROM preoperacionales WHERE id = ? AND NOT EXISTS (SELECT 1 FROM (SELECT viajeId FROM preoperacionales WHERE viajeId = ?) x)`,
    [viajeId, origenId, viajeId],
  );
}

/**
 * Viajes del mismo dia (30/12/2026): la inspeccion es diaria, asi que si el
 * viaje no tiene preoperacional y su vehiculo y conductor ya hicieron uno ese
 * dia (en otro viaje o desde una orden de carga), se le copia. Devuelve true
 * si el viaje quedo con preoperacional.
 */
export async function asegurarPreopDelDia(viajeId: number): Promise<boolean> {
  if (await preopDelViaje(viajeId)) return true;
  const [[v]] = await pool.query<RowDataPacket[]>(
    `SELECT v.fechaCreacion, v.estado, COALESCE(ve.placa, v.placaRndc) AS placa, COALESCE(c.nombre, v.conductorRndc) AS conductor
       FROM viajes v LEFT JOIN vehiculos ve ON ve.id = v.vehiculoId LEFT JOIN conductores c ON c.id = v.conductorId WHERE v.id = ?`,
    [viajeId],
  );
  if (!v || v.estado === "ANULADO" || !v.placa) return false;
  const [f] = await pool.query<RowDataPacket[]>(
    "SELECT id, conductor FROM preoperacionales WHERE REPLACE(placa, '-', '') = ? AND fecha = ? AND copiaDeId IS NULL ORDER BY id DESC LIMIT 10",
    [String(v.placa).replace(/-/g, "").toUpperCase(), diaColombia(new Date(v.fechaCreacion))],
  );
  const origen = f.find((p) => mismoConductor(p.conductor, v.conductor));
  if (!origen) return false;
  await copiarPreop(Number(origen.id), viajeId);
  return !!(await preopDelViaje(viajeId));
}

/**
 * Al llenar un preoperacional: se copia a los demas viajes de ese dia del
 * mismo vehiculo y conductor que aun no tienen (asi se desbloquean todos sus
 * manifiestos con una sola revision).
 */
export async function repartirPreopDelDia(preopId: number): Promise<void> {
  const [[p]] = await pool.query<RowDataPacket[]>("SELECT id, fecha, placa, conductor, viajeId FROM preoperacionales WHERE id = ? AND copiaDeId IS NULL", [
    preopId,
  ]);
  if (!p) return;
  const dia = diaDe(p.fecha) ?? "";
  if (!dia) return;
  const [vs] = await pool.query<RowDataPacket[]>(
    `SELECT v.id, v.fechaCreacion, COALESCE(c.nombre, v.conductorRndc) AS conductor FROM viajes v
       LEFT JOIN vehiculos ve ON ve.id = v.vehiculoId LEFT JOIN conductores c ON c.id = v.conductorId
      WHERE REPLACE(COALESCE(ve.placa, v.placaRndc), '-', '') = ? AND v.estado <> 'ANULADO' AND v.id <> COALESCE(?, 0)
        AND v.fechaCreacion >= DATE_SUB(?, INTERVAL 1 DAY) AND v.fechaCreacion < DATE_ADD(?, INTERVAL 2 DAY)
        AND NOT EXISTS (SELECT 1 FROM preoperacionales x WHERE x.viajeId = v.id)`,
    [String(p.placa).replace(/-/g, "").toUpperCase(), p.viajeId, dia, dia],
  );
  for (const v of vs)
    if (diaColombia(new Date(v.fechaCreacion)) === dia && mismoConductor(v.conductor, p.conductor)) await copiarPreop(Number(p.id), Number(v.id));
}

/** Mensaje si el manifiesto del viaje no se puede entregar todavia (null si si). */
export async function bloqueoManifiesto(v: ViajePreop): Promise<string | null> {
  if (!aplicaPreop(v)) return null;
  // La revision del dia del mismo vehiculo y conductor tambien sirve.
  if (await asegurarPreopDelDia(v.id)) return null;
  return "El conductor aun no ha llenado el preoperacional de este viaje: el manifiesto se entrega cuando lo llene. Mandale el enlace por WhatsApp.";
}

/** Preoperacionales con problema que reportaron los conductores y la oficina no ha revisado (ultimos 30 dias). */
export async function novedadesSinRevisar(): Promise<Array<{ id: number; placa: string; conductor: string; fecha: string; problemas: string[] }>> {
  const [f] = await pool.query<RowDataPacket[]>(
    `SELECT id, placa, conductor, fecha, respuestas FROM preoperacionales
      WHERE origen = 'CONDUCTOR' AND aprobo = 0 AND revisadoEn IS NULL AND copiaDeId IS NULL AND fecha >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
      ORDER BY fecha DESC, id DESC LIMIT 50`,
  );
  return f.map((r) => {
    let resp: Respuestas = {};
    try {
      resp = JSON.parse(String(r.respuestas ?? "{}"));
    } catch {
      resp = {};
    }
    return {
      id: Number(r.id),
      placa: String(r.placa),
      conductor: String(r.conductor),
      fecha: new Date(r.fecha).toISOString().slice(0, 10),
      problemas: resumenProblemas(resp),
    };
  });
}

// ---------- Pagina del conductor (HTML simple, letra grande) ----------

const ESTILO = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{font-family:Arial,Helvetica,sans-serif;margin:0;background:#f1f5f9;color:#0f172a;font-size:20px;line-height:1.4}
main{max-width:560px;margin:0 auto;padding:1rem 1rem 2rem;min-height:100vh;background:#fff}
.cabeza{text-align:center;border-bottom:2px solid #e2e8f0;padding-bottom:.8rem;margin-bottom:1rem}
.cabeza img{height:54px;width:auto}
.hola{font-size:1.25rem;font-weight:bold;margin:.4rem 0 .1rem}
.placa{display:inline-block;background:#facc15;color:#111;font-weight:bold;font-size:1.5rem;letter-spacing:.12em;padding:.2rem .9rem;border:3px solid #111;border-radius:8px;margin:.3rem 0}
.sub{color:#475569;font-size:1rem;margin:.2rem 0}
.avance{color:#475569;font-size:1rem;text-align:center;margin:.3rem 0 .6rem}
.barra{height:12px;background:#e2e8f0;border-radius:6px;overflow:hidden;margin-bottom:1rem}
.barra i{display:block;height:100%;background:#16a34a;width:0}
.paso{display:none;text-align:center}
.paso.visible{display:block}
.icono{font-size:4.2rem;line-height:1.1;margin:.4rem 0}
h1{font-size:1.6rem;margin:.2rem 0 .4rem}
.pregunta{font-size:1.3rem;margin:.2rem 0 1.2rem}
button{font-family:inherit;display:block;width:100%;border:0;border-radius:16px;font-size:1.45rem;font-weight:bold;padding:1.15rem 1rem;margin:.75rem 0;cursor:pointer;color:#fff;min-height:84px}
.bien{background:#16a34a}
.malo{background:#dc2626}
.opcion{background:#1e3a8a}
.cual{background:#fff;color:#0f172a;border:3px solid #94a3b8;font-size:1.25rem;min-height:70px}
.cual.elegido{border-color:#dc2626;background:#fee2e2}
.seguir{background:#1e3a8a}
.atras{background:#fff;color:#475569;border:2px solid #cbd5e1;font-size:1.05rem;min-height:56px;padding:.7rem}
textarea{width:100%;font-family:inherit;font-size:1.15rem;border:2px solid #94a3b8;border-radius:12px;padding:.7rem;min-height:5rem;margin:.4rem 0}
.detalle{display:none;text-align:left}
.detalle.visible{display:block}
.detalle p{text-align:center}
.lista{text-align:left;font-size:1.15rem;margin:.6rem 0 1rem;padding-left:1.2rem}
.caja{border-radius:14px;padding:1.1rem;margin:1rem 0;text-align:center;font-size:1.25rem}
.ok{background:#dcfce7;border:3px solid #16a34a}
.mal{background:#fee2e2;border:3px solid #dc2626}
.grande{font-size:5rem;line-height:1}
noscript .caja{background:#fef3c7}`;

/** Pagina completa del conductor (script solo con su nonce). */
export function paginaConductor(titulo: string, cuerpo: string, script?: { nonce: string; codigo: string }): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(
    titulo,
  )}</title><style>${ESTILO}</style></head><body><main>${cuerpo}</main>${script ? `<script nonce="${esc(script.nonce)}">${script.codigo}</script>` : ""}</body></html>`;
}

/** Encabezado con el logo, el saludo y la placa. */
export function cabezaConductor(d: { logo: string; conductor: string; placa: string; manifiesto: string | null; documento?: string | null }): string {
  const nombre = d.conductor.split(" ").slice(0, 2).join(" ");
  return `<div class="cabeza"><img src="${esc(d.logo)}" alt=""><div class="hola">Hola, ${esc(nombre)}</div><div class="placa">${esc(d.placa)}</div>${
    d.manifiesto ? `<div class="sub">Manifiesto ${esc(d.manifiesto)}</div>` : d.documento ? `<div class="sub">${esc(d.documento)}</div>` : ""
  }</div>`;
}

/** Las tarjetas y el envio (un paso por pantalla; el script las va mostrando). */
export function formularioConductor(): string {
  const pasos = TARJETAS.map((t) => {
    let cuerpo = "";
    if (t.tipo === "salud") {
      cuerpo = `<button type="button" class="bien" data-salud="si">Sí, me siento bien</button><button type="button" class="malo" data-salud="no">No me siento bien</button>
<div class="detalle" data-detalle><textarea name="nota_salud" placeholder="Si quiere, cuéntenos qué le pasa (no es obligatorio)"></textarea><button type="button" class="seguir" data-seguir>Seguir</button></div>`;
    } else if (t.tipo === "descanso") {
      cuerpo = DESCANSO.map((d) => `<button type="button" class="opcion" data-descanso="${esc(d)}">${esc(DESCANSO_TEXTO[d])}</button>`).join("");
    } else {
      const varios = t.items.length > 1;
      cuerpo = `<button type="button" class="bien" data-bien>✓ Está bien</button><button type="button" class="malo" data-malo>✗ Hay un problema</button>
<div class="detalle" data-detalle>${
        varios
          ? `<p>Toque lo que tiene problema:</p>${t.items.map((i) => `<button type="button" class="cual" data-cual="${esc(i.clave)}">${esc(i.nombre)}</button>`).join("")}`
          : `<input type="hidden" data-unico="${esc(t.items[0].clave)}">`
      }<textarea name="nota_${esc(t.id)}" placeholder="Si quiere, cuéntenos qué pasa (no es obligatorio)"></textarea><button type="button" class="seguir" data-seguir>Seguir</button></div>`;
    }
    return `<section class="paso" data-paso="${esc(t.id)}"><div class="icono">${t.icono}</div><h1>${esc(t.titulo)}</h1><p class="pregunta">${esc(t.pregunta)}</p>${cuerpo}<button type="button" class="atras" data-atras>← Volver</button></section>`;
  }).join("");
  const final = `<section class="paso" data-paso="fin"><div class="icono">📋</div><h1>Ya casi termina</h1><div id="resumen"></div><button type="submit" class="bien" id="enviar">Enviar revisión</button><button type="button" class="atras" data-atras>← Volver</button></section>`;
  return `<form method="post" id="formulario"><div class="avance" id="avance"></div><div class="barra"><i id="barra"></i></div>${pasos}${final}
<input type="hidden" name="salud" id="salud"><input type="hidden" name="descanso" id="descanso"><input type="hidden" name="problemas" id="problemas">
<noscript><div class="caja">Para hacer la revisión, active JavaScript en el navegador.</div></noscript></form>`;
}

/** Script de los pasos (sin dependencias; guarda el avance en el celular por si cierra la pagina). */
export const SCRIPT_CONDUCTOR = `(function(){
var f=document.getElementById('formulario');if(!f)return;
var pasos=[].slice.call(document.querySelectorAll('.paso'));var i=0;var clave='sofi-preop-'+location.pathname;
var st={salud:'',descanso:'',prob:{},hecho:{},notas:{}};
try{var g=JSON.parse(localStorage.getItem(clave)||'null');if(g&&g.hecho){st=g;st.notas=st.notas||{};}}catch(e){}
function guardar(){try{localStorage.setItem(clave,JSON.stringify(st));}catch(e){}}
var nombres={};[].slice.call(document.querySelectorAll('[data-cual]')).forEach(function(b){nombres[b.getAttribute('data-cual')]=b.textContent;});
function ver(n){i=Math.max(0,Math.min(n,pasos.length-1));pasos.forEach(function(p,k){p.classList.toggle('visible',k===i);});
document.getElementById('avance').textContent=i<pasos.length-1?('Paso '+(i+1)+' de '+(pasos.length-1)):'Último paso';
document.getElementById('barra').style.width=Math.round(100*i/(pasos.length-1))+'%';
if(pasos[i].getAttribute('data-paso')==='fin')resumen();window.scrollTo(0,0);}
function sig(){var id=pasos[i].getAttribute('data-paso');st.hecho[id]=1;guardar();ver(i+1);}
function resumen(){var malos=[];if(st.salud==='no')malos.push('No se siente bien');
Object.keys(st.prob).forEach(function(k){if(st.prob[k])malos.push(nombres[k]||document.querySelector('[data-unico="'+k+'"]').closest('.paso').querySelector('h1').textContent);});
var r=document.getElementById('resumen');
r.innerHTML=malos.length?'<div class="caja mal">Reportó:<ul class="lista">'+malos.map(function(m){return '<li>'+m.replace(/</g,'&lt;')+'</li>';}).join('')+'</ul>La empresa lo va a revisar.</div>':'<div class="caja ok"><div class="grande">✓</div>Todo está bien.</div>';
document.getElementById('salud').value=st.salud;document.getElementById('descanso').value=st.descanso;
document.getElementById('problemas').value=Object.keys(st.prob).filter(function(k){return st.prob[k];}).join(',');}
pasos.forEach(function(p){
var det=p.querySelector('[data-detalle]');
function limpiar(){[].slice.call(p.querySelectorAll('[data-cual]')).forEach(function(b){st.prob[b.getAttribute('data-cual')]=false;b.classList.remove('elegido');});var u=p.querySelector('[data-unico]');if(u)st.prob[u.getAttribute('data-unico')]=false;}
[].slice.call(p.querySelectorAll('[data-salud]')).forEach(function(b){b.onclick=function(){st.salud=b.getAttribute('data-salud');if(st.salud==='si'){if(det)det.classList.remove('visible');sig();}else{det.classList.add('visible');}};});
[].slice.call(p.querySelectorAll('[data-descanso]')).forEach(function(b){b.onclick=function(){st.descanso=b.getAttribute('data-descanso');sig();};});
var bien=p.querySelector('[data-bien]');if(bien)bien.onclick=function(){limpiar();if(det)det.classList.remove('visible');sig();};
var malo=p.querySelector('[data-malo]');if(malo)malo.onclick=function(){var u=p.querySelector('[data-unico]');if(u)st.prob[u.getAttribute('data-unico')]=true;det.classList.add('visible');det.scrollIntoView({behavior:'smooth'});};
[].slice.call(p.querySelectorAll('[data-cual]')).forEach(function(b){b.onclick=function(){var k=b.getAttribute('data-cual');st.prob[k]=!st.prob[k];b.classList.toggle('elegido',!!st.prob[k]);};});
var seg=p.querySelector('[data-seguir]');if(seg)seg.onclick=function(){if(p.querySelector('[data-cual]')&&!p.querySelector('.cual.elegido')){alert('Toque lo que tiene problema, o vuelva y toque "Está bien".');return;}sig();};
var at=p.querySelector('[data-atras]');if(at){if(p===pasos[0])at.style.display='none';at.onclick=function(){ver(i-1);};}
});
[].slice.call(document.querySelectorAll('[data-cual]')).forEach(function(b){if(st.prob[b.getAttribute('data-cual')])b.classList.add('elegido');});
[].slice.call(document.querySelectorAll('textarea')).forEach(function(t){if(st.notas[t.name]){t.value=st.notas[t.name];t.closest('[data-detalle]').classList.add('visible');}t.oninput=function(){st.notas[t.name]=t.value;guardar();};});
f.onsubmit=function(){resumen();if(!st.salud||!st.descanso){alert('Falta contestar su salud y su descanso.');ver(0);return false;}
document.getElementById('enviar').disabled=true;document.getElementById('enviar').textContent='Enviando...';try{localStorage.removeItem(clave);}catch(e){}return true;};
var n=0;while(n<pasos.length-1&&st.hecho[pasos[n].getAttribute('data-paso')])n++;ver(n);
})();`;
