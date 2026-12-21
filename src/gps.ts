/**
 * GPS de la flota con Satrack (fase 1: ver donde esta cada carro).
 *
 * - Cada SATRACK_MINUTOS (5 por defecto) se pide a Satrack la ultima ubicacion
 *   de toda la flota en una sola consulta y se guarda en gps_ultima.
 * - Cada evento nuevo (una fecha de generacion que no se tenia) va tambien a
 *   gps_posiciones, el historial propio (Satrack solo guarda 5 dias). Se
 *   borra lo de mas de GPS_DIAS_HISTORIAL dias.
 * - "Actualizar ahora": consulta una sola placa, maximo una vez cada 30
 *   segundos por placa; si varios la piden a la vez, va una sola consulta.
 * - El recorrido (trayecto) de los ultimos dias se pide a Satrack con byDate
 *   (todos los eventos, mas o menos cada 2 minutos) solo cuando alguien lo
 *   abre, guardado HISTORIAL_CACHE_MS en memoria. Si Satrack no tiene
 *   historial de esa placa (no todas lo tienen activo) o el rango es de hace
 *   mas de DIAS_SATRACK dias, sale de gps_posiciones (cada 5 minutos).
 * - gps_consultas cuenta las consultas del dia (automaticas, manuales e historial).
 *
 * Las credenciales van solo en el .env del servidor (SATRACK_CLIENT_ID,
 * SATRACK_CLIENT_SECRET, SATRACK_GRANT_TYPE). Sin ellas, o con
 * SATRACK_SIMULAR=true, se simulan posiciones (para el equipo local). Ojo: si
 * el token falla, Satrack devuelve el secreto en el cuerpo del error; por eso
 * nunca se registra ni se muestra ese cuerpo, solo el codigo HTTP.
 *
 * Los terceros solo se muestran mientras tienen un viaje en curso con la
 * empresa (ver VENTANA_VIAJE_HORAS).
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { placaClave } from "./roles";

const URL_TOKEN = "https://externalsecurityapi.satrack.com/api/v1/Keycloak/authenticate";
const URL_UBICACION = "https://locationintegrationapi.satrack.com/api/location";

/** Campos que se piden a Satrack (solo los que se usan). */
const CAMPOS =
  "serviceCode,latitude,longitude,address,town,state,direction,generationDateEpochGMT,unifiedEventCode,description,speed,odometer,ignition,vehicleStatus,locationStatus,samePlaceMinutes,customerPointName";

/** Minimo entre dos "Actualizar ahora" de la misma placa. */
export const ESPERA_MANUAL_MS = 30_000;
/** Sin reportar hace mas de esto: en rojo. */
export const HORAS_SIN_REPORTE = 2;
/** Dias que se guardan en gps_posiciones. */
export const DIAS_HISTORIAL = Number(process.env.GPS_DIAS_HISTORIAL ?? 90);
/** Un viaje esta "en curso" desde estas horas antes de la cita de cargue hasta estas despues de la de descargue. */
export const VENTANA_VIAJE_HORAS = 12;
/** Distancia (metros) hasta la que un carro esta "en" uno de nuestros sitios. */
export const METROS_CERCA = 1500;
/** Velocidad (km/h) desde la que el carro se cuenta en movimiento. */
const VELOCIDAD_MOVIMIENTO = 5;

/** Credenciales y opciones de Satrack del .env (se leen en cada uso: no se guardan en el modulo). */
const leerConfig = () => {
  const clientId = process.env.SATRACK_CLIENT_ID ?? "";
  const clientSecret = process.env.SATRACK_CLIENT_SECRET ?? "";
  const grantType = process.env.SATRACK_GRANT_TYPE || "client_credentials";
  const sinCredenciales = !clientId || !clientSecret;
  return {
    clientId,
    clientSecret,
    grantType,
    simular: (process.env.SATRACK_SIMULAR ?? "").toLowerCase() === "true" || sinCredenciales,
    minutos: Math.max(1, Number(process.env.SATRACK_MINUTOS ?? 5) || 5),
  };
};

/** Una lectura de Satrack ya traducida (fechas en UTC). */
export interface LecturaGps {
  placa: string;
  latitud: number;
  longitud: number;
  direccion: string | null;
  ciudad: string | null;
  departamento: string | null;
  sentido: string | null;
  /** Cuando el equipo genero el evento ("AAAA-MM-DD HH:MM:SS" en UTC). */
  fechaEvento: string;
  codigoEvento: string | null;
  evento: string | null;
  velocidad: number | null;
  odometroKm: number | null;
  encendido: boolean | null;
  estadoVehiculo: string | null;
  estadoUnidad: string | null;
  minutosMismoSitio: number | null;
  /** Punto cliente de Satrack donde esta (si la cuenta los tiene definidos). */
  puntoSatrack: string | null;
}

/** Estado del carro para el color del mapa. */
export type EstadoGps = "MOVIMIENTO" | "DETENIDO" | "APAGADO" | "SIN_REPORTE";

/** Fecha UTC en el formato de MySQL. */
const fechaSql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Una fecha de la base (el pool la entrega como Date en UTC) en "AAAA-MM-DD HH:MM:SS" UTC. */
const fechaDeBase = (f: unknown): string =>
  f instanceof Date
    ? fechaSql(f.getTime())
    : String(f ?? "")
        .replace("T", " ")
        .slice(0, 19);

/** "AAAA-MM-DD" de hoy en Colombia (el dia de los contadores). */
const hoyColombia = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());

/** Numero o null (vacio o no numerico). */
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Texto recortado a max caracteres, o null si viene vacio. */
const texto = (v: unknown, max = 250): string | null => {
  const t = String(v ?? "").trim();
  return t ? t.slice(0, max) : null;
};

/**
 * Traduce una unidad de la respuesta de Satrack. Descarta las que no traen
 * placa, coordenadas validas o fecha. La placa queda sin guion; la unidad de
 * video de un carro ("SZX826_VIDEO") conserva el sufijo y no casa con ningun
 * vehiculo.
 */
export function leerUnidad(u: Record<string, unknown>): LecturaGps | null {
  const placa = String(u.serviceCode ?? "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, "");
  const latitud = num(u.latitude);
  const longitud = num(u.longitude);
  const epoch = num(u.generationDateEpochGMT);
  if (!placa || latitud === null || longitud === null || epoch === null || epoch <= 0) return null;
  if (Math.abs(latitud) > 90 || Math.abs(longitud) > 180 || (latitud === 0 && longitud === 0)) return null;
  const ignicion = num(u.ignition);
  return {
    placa,
    latitud,
    longitud,
    direccion: texto(u.address),
    ciudad: texto(u.town, 100),
    departamento: texto(u.state, 100),
    sentido: texto(u.direction, 40),
    fechaEvento: fechaSql(epoch * 1000),
    codigoEvento: texto(u.unifiedEventCode, 10),
    evento: texto(u.description, 150),
    velocidad: num(u.speed),
    odometroKm: num(u.odometer),
    encendido: ignicion === null ? null : ignicion === 1,
    estadoVehiculo: texto(u.vehicleStatus, 40),
    estadoUnidad: texto(u.locationStatus, 40),
    minutosMismoSitio: num(u.samePlaceMinutes),
    puntoSatrack: texto(u.customerPointName, 150),
  };
}

/**
 * Color del carro: sin reportar (mas de HORAS_SIN_REPORTE horas o la unidad
 * dice que no reporta), en movimiento, detenido con el motor encendido o
 * apagado.
 */
export function estadoGps(l: Pick<LecturaGps, "fechaEvento" | "velocidad" | "encendido" | "estadoUnidad">, ahora: Date): EstadoGps {
  const edad = ahora.getTime() - Date.parse(`${l.fechaEvento.replace(" ", "T")}Z`);
  if (!(edad <= HORAS_SIN_REPORTE * 3_600_000) || /sin\s*reporte/i.test(l.estadoUnidad ?? "")) return "SIN_REPORTE";
  if ((l.velocidad ?? 0) > VELOCIDAD_MOVIMIENTO) return "MOVIMIENTO";
  return l.encendido ? "DETENIDO" : "APAGADO";
}

/** Rumbo en grados (0 = norte, sentido del reloj) del "sentido" de Satrack ("Sur-Occidente"); null si no se reconoce. */
export function rumboDe(sentido: string | null | undefined): number | null {
  const s = String(sentido ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  const r: Record<string, number> = {
    norte: 0,
    nororiente: 45,
    noreste: 45,
    oriente: 90,
    este: 90,
    suroriente: 135,
    sureste: 135,
    sur: 180,
    suroccidente: 225,
    suroeste: 225,
    occidente: 270,
    oeste: 270,
    noroccidente: 315,
    noroeste: 315,
  };
  return s in r ? r[s] : null;
}

/** Metros entre dos puntos (haversine). */
export function metrosEntre(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Un sitio nuestro (remitente o destinatario con coordenadas). */
export interface SitioGps {
  id: number;
  nombre: string;
  ciudad: string | null;
  latitud: number;
  longitud: number;
}

/**
 * El sitio nuestro mas cercano a menos de METROS_CERCA. Si el carro tiene
 * viaje en curso y esta en su remitente o su destinatario, gana ese (y se
 * marca cargue o descargue).
 */
export function sitioCercano(
  pos: [number, number],
  sitios: SitioGps[],
  viaje: { remitenteId: number | null; destinatarioId: number | null } | null,
): UnidadGps["cerca"] {
  let mejor: { s: SitioGps; m: number; papel: "CARGUE" | "DESCARGUE" | null } | null = null;
  for (const s of sitios) {
    const m = metrosEntre(pos, [s.latitud, s.longitud]);
    if (m > METROS_CERCA) continue;
    const papel = viaje?.remitenteId === s.id ? "CARGUE" : viaje?.destinatarioId === s.id ? "DESCARGUE" : null;
    // Gana el del viaje; entre iguales, el mas cercano.
    if (!mejor || (papel && !mejor.papel) || (!!papel === !!mejor.papel && m < mejor.m)) mejor = { s, m, papel };
  }
  return mejor ? { nombre: mejor.s.nombre, metros: Math.round(mejor.m), papel: mejor.papel } : null;
}

// ---------------------------------------------------------------- Trayecto

/** Metros dentro de los que varias lecturas quietas cuentan como la misma parada. */
export const RADIO_PARADA_M = 300;
/** Mas de esto entre dos lecturas seguidas es un salto del odometro, no recorrido. */
const KM_MAX_ENTRE_LECTURAS = 300;
/** Rango maximo (horas) que se puede pedir de trayecto. */
export const HORAS_MAX_TRAYECTO = 24 * 7;

/** Una posicion del historial, para el trayecto. */
export interface PuntoGps {
  latitud: number;
  longitud: number;
  fecha: string;
  velocidad: number | null;
  encendido: boolean | null;
  minutosMismoSitio: number | null;
  odometroKm: number | null;
  ciudad: string | null;
  direccion: string | null;
}

/**
 * Una parada del trayecto. Satrack reporta cada 5 minutos o mas (y menos con
 * el motor apagado), asi que el arranque se da como una ventana: entre la
 * ultima lectura quieta y la primera en movimiento.
 */
export interface ParadaGps {
  latitud: number;
  longitud: number;
  ciudad: string | null;
  direccion: string | null;
  /** Desde cuando estaba ahi (con los minutos en el mismo sitio de Satrack si los hay; si no, la primera lectura quieta). */
  llegada: string;
  /** Si la llegada sale de los minutos en el mismo sitio de Satrack (precisa) o de la primera lectura quieta. */
  llegadaPrecisa: boolean;
  /** Ultima lectura quieta: arranco despues de esta hora. */
  arranqueDesde: string;
  /** Primera lectura en movimiento: arranco antes de esta hora (null si sigue ahi). */
  arranqueHasta: string | null;
  /** Minutos detenido (de la llegada a la ultima lectura quieta). */
  minutos: number;
  /** Si apago el motor en algun momento de la parada. */
  apagado: boolean;
  /** Uno de nuestros sitios a menos de METROS_CERCA. */
  cerca: UnidadGps["cerca"];
}

/** Si la lectura es de un carro quieto. */
const estaQuieto = (p: PuntoGps) => (p.velocidad ?? 0) <= VELOCIDAD_MOVIMIENTO;

/**
 * Las paradas de un trayecto (puntos en orden de fecha): lecturas quietas
 * seguidas a menos de RADIO_PARADA_M de la primera, de al menos minimoMin
 * minutos. La que no tiene lectura en movimiento despues sigue en curso.
 */
export function paradasDe(puntos: PuntoGps[], minimoMin: number, sitios: SitioGps[] = [], viaje: Parameters<typeof sitioCercano>[2] = null): ParadaGps[] {
  const r: ParadaGps[] = [];
  let i = 0;
  while (i < puntos.length) {
    if (!estaQuieto(puntos[i])) {
      i++;
      continue;
    }
    const primero = puntos[i];
    let j = i;
    while (
      j + 1 < puntos.length &&
      estaQuieto(puntos[j + 1]) &&
      metrosEntre([primero.latitud, primero.longitud], [puntos[j + 1].latitud, puntos[j + 1].longitud]) <= RADIO_PARADA_M
    )
      j++;
    const ultimo = puntos[j];
    const antes = i > 0 ? puntos[i - 1] : null;
    const despues = j + 1 < puntos.length ? puntos[j + 1] : null;
    // Llegada: lo que diga Satrack del tiempo en el mismo sitio, sin pasar de la lectura anterior en movimiento.
    let llegada = Date.parse(primero.fecha);
    let precisa = false;
    if (primero.minutosMismoSitio !== null && primero.minutosMismoSitio > 0) {
      llegada -= primero.minutosMismoSitio * 60_000;
      precisa = true;
      if (antes && llegada < Date.parse(antes.fecha)) llegada = Date.parse(antes.fecha);
    }
    const minutos = Math.round((Date.parse(ultimo.fecha) - llegada) / 60_000);
    if (minutos >= minimoMin) {
      const tramo = puntos.slice(i, j + 1);
      r.push({
        latitud: primero.latitud,
        longitud: primero.longitud,
        ciudad: tramo.find((p) => p.ciudad)?.ciudad ?? null,
        direccion: tramo.find((p) => p.direccion)?.direccion ?? null,
        llegada: new Date(llegada).toISOString(),
        llegadaPrecisa: precisa,
        arranqueDesde: ultimo.fecha,
        arranqueHasta: despues?.fecha ?? null,
        minutos,
        apagado: tramo.some((p) => p.encendido === false),
        cerca: sitioCercano([primero.latitud, primero.longitud], sitios, viaje),
      });
    }
    i = j + 1;
  }
  return r;
}

/** Que hacia el carro en un tramo del recorrido (como lo muestra Satrack). */
export type TipoTramo = "MOVIMIENTO" | "RALENTI" | "APAGADO";

/**
 * Un tramo del recorrido: lecturas seguidas del mismo tipo. Va desde su
 * primera lectura hasta la primera del tramo siguiente (asi los tramos no
 * dejan huecos); el ultimo, o el que sigue de un rato sin reportes
 * (HUECO_MS), hasta su ultima lectura.
 */
export interface TramoGps {
  tipo: TipoTramo;
  desde: string;
  hasta: string;
  segundos: number;
  /** El ultimo del rango: puede seguir asi. */
  enCurso: boolean;
  /** Km recorridos (solo en movimiento): odometro, o la distancia entre lecturas si no hay. */
  km: number | null;
  /** Velocidad maxima (solo en movimiento). */
  velMax: number | null;
  /** Donde empezo (en una detencion, donde estuvo). */
  latitud: number;
  longitud: number;
  ciudad: string | null;
  direccion: string | null;
  cerca: UnidadGps["cerca"];
  /** Posiciones del tramo en los puntos del trayecto (de inicio a fin, incluido), para dibujarlo. */
  inicio: number;
  fin: number;
}

/** Totales del recorrido (la cabecera de Satrack). */
export interface ResumenRecorrido {
  /** Primera vez que encendio el motor en el rango (null si ya venia encendido o no encendio). */
  primerEncendido: string | null;
  km: number | null;
  velMax: number | null;
  segundosMovimiento: number;
  segundosRalenti: number;
  segundosApagado: number;
}

/** Mas de esto sin reportes es un hueco (sin senal): corta el tramo y no cuenta como ningun tipo (apagado reporta cada 30 min). */
const HUECO_MS = 65 * 60_000;

/** Si entre dos lecturas seguidas hay un hueco sin reportes. */
const hayHueco = (a: PuntoGps, b: PuntoGps) => Date.parse(b.fecha) - Date.parse(a.fecha) > HUECO_MS;

/** Tipo de tramo de una lectura: andando, quieto con el motor prendido (o sin dato) o apagado. */
const tipoDe = (p: PuntoGps): TipoTramo => (!estaQuieto(p) ? "MOVIMIENTO" : p.encendido === false ? "APAGADO" : "RALENTI");

/** Km del odometro entre dos lecturas; null si falta o es un salto raro. */
function kmEntre(a: PuntoGps, b: PuntoGps): number | null {
  if (!a.odometroKm || !b.odometroKm) return null;
  const paso = b.odometroKm - a.odometroKm;
  return paso >= 0 && paso <= KM_MAX_ENTRE_LECTURAS ? paso : null;
}

/** Los tramos del recorrido (puntos en orden de fecha). */
export function tramosDe(puntos: PuntoGps[], sitios: SitioGps[] = [], viaje: Parameters<typeof sitioCercano>[2] = null): TramoGps[] {
  const r: TramoGps[] = [];
  let i = 0;
  while (i < puntos.length) {
    const tipo = tipoDe(puntos[i]);
    let j = i;
    while (j + 1 < puntos.length && tipoDe(puntos[j + 1]) === tipo && !hayHueco(puntos[j], puntos[j + 1])) j++;
    // Va hasta la primera lectura del siguiente, salvo que en medio haya un hueco sin reportes.
    const ultimo = j + 1 < puntos.length && !hayHueco(puntos[j], puntos[j + 1]) ? j + 1 : j;
    const p = puntos[i];
    let km: number | null = null;
    let velMax: number | null = null;
    if (tipo === "MOVIMIENTO") {
      km = kmEntre(p, puntos[ultimo]);
      if (km === null) {
        km = 0;
        for (let k = i + 1; k <= ultimo; k++)
          km += metrosEntre([puntos[k - 1].latitud, puntos[k - 1].longitud], [puntos[k].latitud, puntos[k].longitud]) / 1000;
      }
      km = Math.round(km * 10) / 10;
      velMax = Math.max(...puntos.slice(i, j + 1).map((x) => x.velocidad ?? 0));
    }
    const tramo = puntos.slice(i, j + 1);
    r.push({
      tipo,
      desde: p.fecha,
      hasta: puntos[ultimo].fecha,
      segundos: Math.round((Date.parse(puntos[ultimo].fecha) - Date.parse(p.fecha)) / 1000),
      enCurso: j + 1 >= puntos.length,
      km,
      velMax,
      latitud: p.latitud,
      longitud: p.longitud,
      ciudad: tramo.find((x) => x.ciudad)?.ciudad ?? null,
      direccion: tramo.find((x) => x.direccion)?.direccion ?? null,
      cerca: tipo === "MOVIMIENTO" ? null : sitioCercano([p.latitud, p.longitud], sitios, viaje),
      inicio: i,
      fin: ultimo,
    });
    i = j + 1;
  }
  return r;
}

/** Los totales del recorrido a partir de sus tramos. */
export function resumenDe(puntos: PuntoGps[], tramos: TramoGps[]): ResumenRecorrido {
  const suma = (t: TipoTramo) => tramos.filter((x) => x.tipo === t).reduce((s, x) => s + x.segundos, 0);
  let primerEncendido: string | null = null;
  for (let i = 1; i < puntos.length && !primerEncendido; i++) if (puntos[i - 1].encendido === false && puntos[i].encendido) primerEncendido = puntos[i].fecha;
  const enMovimiento = tramos.filter((x) => x.tipo === "MOVIMIENTO");
  return {
    primerEncendido,
    km: enMovimiento.length ? Math.round(enMovimiento.reduce((s, x) => s + (x.km ?? 0), 0) * 10) / 10 : puntos.length > 1 ? 0 : null,
    velMax: enMovimiento.length ? Math.max(...enMovimiento.map((x) => x.velMax ?? 0)) : null,
    segundosMovimiento: suma("MOVIMIENTO"),
    segundosRalenti: suma("RALENTI"),
    segundosApagado: suma("APAGADO"),
  };
}

/** Consulta GraphQL de la ultima ubicacion (placas vacio = toda la flota). */
export function consultaUltima(placas: string[]): string {
  return `{last(serviceCodes:${JSON.stringify(placas)}){${CAMPOS}}}`;
}

// ---------------------------------------------------------------- Satrack

let token: { valor: string; vence: number } | null = null;

/** Error de Satrack sin el cuerpo de la respuesta (puede traer el secreto). */
class ErrorSatrack extends Error {}

/** Token de Satrack: el guardado mientras no venza, o uno nuevo. */
async function pedirToken(): Promise<string> {
  if (token && token.vence > Date.now()) return token.valor;
  const c = leerConfig();
  const r = await fetch(URL_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: c.grantType }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    throw new ErrorSatrack(`Satrack no entrego el token (HTTP ${r.status}).`);
  }
  const d = (await r.json()) as { access_token?: string; expires_in?: number };
  if (!d.access_token) throw new ErrorSatrack("Satrack no entrego el token.");
  // Se renueva 5 minutos antes de que venza (dura 2 horas).
  token = { valor: d.access_token, vence: Date.now() + Math.max(60, (d.expires_in ?? 7200) - 300) * 1000 };
  return token.valor;
}

/** Ultima ubicacion de esas placas (vacio = toda la flota); con un 401 pide token nuevo y reintenta una vez. */
async function consultarSatrack(placas: string[], reintento = true): Promise<LecturaGps[]> {
  const r = await fetch(URL_UBICACION, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await pedirToken()}` },
    body: JSON.stringify({ query: consultaUltima(placas) }),
    signal: AbortSignal.timeout(60_000),
  });
  if (r.status === 401 && reintento) {
    await r.body?.cancel().catch(() => undefined);
    token = null;
    return consultarSatrack(placas, false);
  }
  if (!r.ok) {
    await r.body?.cancel().catch(() => undefined);
    throw new ErrorSatrack(
      r.status === 400 ? "Satrack dice que esa placa no pertenece a la cuenta (HTTP 400)." : `Satrack no respondio la ubicacion (HTTP ${r.status}).`,
    );
  }
  const d = (await r.json()) as { data?: { last?: Array<Record<string, unknown>> }; errors?: unknown[] };
  if (!d.data?.last) throw new ErrorSatrack(d.errors?.length ? "Satrack respondio con errores a la consulta." : "Satrack no devolvio ubicaciones.");
  return d.data.last.map(leerUnidad).filter((x): x is LecturaGps => !!x);
}

/** Dias de historial que guarda Satrack (lo mas viejo sale de gps_posiciones). */
const DIAS_SATRACK = 5;
/** Cuanto se guarda en memoria un recorrido pedido a Satrack. */
const HISTORIAL_CACHE_MS = 60_000;
/** Eventos por pagina de byDate (un carro hace unos 500 al dia). */
const EVENTOS_POR_PAGINA = 5000;
const historiales = new Map<string, { vence: number; puntos: Promise<PuntoGps[] | null> }>();

/** Fecha para byDate: hora de Colombia (UTC-5) en "AAAA/MM/DD HH:MM:SS". */
const fechaSatrack = (d: Date) => new Date(d.getTime() - 5 * 3_600_000).toISOString().slice(0, 19).replace("T", " ").replace(/-/g, "/");

/** Una lectura de Satrack como punto del trayecto. */
const puntoDe = (l: LecturaGps): PuntoGps => ({
  latitud: l.latitud,
  longitud: l.longitud,
  fecha: `${l.fechaEvento.replace(" ", "T")}Z`,
  velocidad: l.velocidad,
  encendido: l.encendido,
  minutosMismoSitio: l.minutosMismoSitio,
  odometroKm: l.odometroKm,
  ciudad: l.ciudad,
  direccion: l.direccion,
});

/**
 * Todos los eventos de una placa entre dos fechas segun Satrack (byDate), en
 * orden. null si no hay (placa sin historial activo, rango de hace mas de
 * DIAS_SATRACK dias, simulacion o error: el trayecto usa entonces lo que
 * guardo SOFI). El mismo pedido en el ultimo minuto no se repite.
 */
async function historialSatrack(placa: string, desde: Date, hasta: Date): Promise<PuntoGps[] | null> {
  if (leerConfig().simular || desde.getTime() < Date.now() - DIAS_SATRACK * 86_400_000) return null;
  const clave = `${placa}|${Math.floor(desde.getTime() / 60_000)}|${Math.floor(hasta.getTime() / 60_000)}`;
  const ahora = Date.now();
  for (const [k, v] of historiales) if (v.vence < ahora) historiales.delete(k);
  const guardado = historiales.get(clave);
  if (guardado) return guardado.puntos;
  const puntos = pedirHistorial(placa, desde, hasta);
  historiales.set(clave, { vence: ahora + HISTORIAL_CACHE_MS, puntos });
  return puntos;
}

/** Pide a Satrack el historial (hasta 4 paginas); con un 401 pide token nuevo y reintenta una vez. Nunca registra el cuerpo de un error. */
async function pedirHistorial(placa: string, desde: Date, hasta: Date, reintento = true): Promise<PuntoGps[] | null> {
  try {
    const eventos: Array<Record<string, unknown>> = [];
    for (let pagina = 1; pagina <= 4; pagina++) {
      const consulta = `{byDate(serviceCodes:${JSON.stringify([placa])},currentPage:${pagina},itemsPerPage:${EVENTOS_POR_PAGINA},initialDate:"${fechaSatrack(desde)}",endDate:"${fechaSatrack(hasta)}"){events{${CAMPOS}}}}`;
      const r = await fetch(URL_UBICACION, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await pedirToken()}` },
        body: JSON.stringify({ query: consulta }),
        signal: AbortSignal.timeout(60_000),
      });
      if (r.status === 401 && reintento) {
        await r.body?.cancel().catch(() => undefined);
        token = null;
        return pedirHistorial(placa, desde, hasta, false);
      }
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined);
        throw new ErrorSatrack(`Satrack no respondio el historial (HTTP ${r.status}).`);
      }
      const d = (await r.json()) as { data?: { byDate?: { events?: Array<Record<string, unknown>> } } };
      const lote = d.data?.byDate?.events ?? [];
      eventos.push(...lote);
      if (lote.length < EVENTOS_POR_PAGINA) break;
    }
    await contar("HISTORIAL", false);
    // En byDate la fecha viene en milisegundos (en last, en segundos).
    const puntos = eventos
      .map((e) => leerUnidad({ ...e, generationDateEpochGMT: Number(e.generationDateEpochGMT) / 1000 }))
      .filter((x): x is LecturaGps => !!x)
      .map(puntoDe)
      .sort((a, b) => a.fecha.localeCompare(b.fecha));
    return puntos.length ? puntos : null;
  } catch (err) {
    await contar("HISTORIAL", true).catch(() => undefined);
    console.warn(`GPS: historial de ${placa} no disponible: ${err instanceof ErrorSatrack ? err.message : "error de conexion"}`);
    return null;
  }
}

// ---------------------------------------------------------------- Simulacion

/** Ciudades de la operacion, para repartir los carros simulados. */
const CIUDADES: Array<[string, string, number, number]> = [
  ["Itagui", "Antioquia", 6.172, -75.611],
  ["Yumbo", "Valle del Cauca", 3.585, -76.495],
  ["Bogota", "Cundinamarca", 4.65, -74.1],
  ["Buga", "Valle del Cauca", 3.9, -76.3],
  ["La Tebaida", "Quindio", 4.452, -75.787],
  ["Ibague", "Tolima", 4.438, -75.232],
  ["Mosquera", "Cundinamarca", 4.706, -74.23],
];

/** Posiciones simuladas de los vehiculos registrados (se mueven un poco en cada lectura). */
async function simular(placas: string[]): Promise<LecturaGps[]> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT placa FROM vehiculos WHERE eliminado = 0 ORDER BY id");
  const ahora = Date.now();
  const lista = filas.map((f) => placaClave(f.placa)).filter((p) => !placas.length || placas.includes(p));
  return lista.map((placa, i) => {
    const [ciudad, departamento, lat, lon] = CIUDADES[i % CIUDADES.length];
    const fase = ahora / 600_000 + i;
    const enMovimiento = i % 3 === 0;
    const sinReporte = i % 7 === 6;
    return {
      placa,
      latitud: lat + (enMovimiento ? Math.sin(fase) * 0.2 : 0.01 * (i % 5)),
      longitud: lon + (enMovimiento ? Math.cos(fase) * 0.2 : 0.01 * (i % 4)),
      direccion: enMovimiento ? "Via simulada Km 12" : "Calle simulada # 10-20",
      ciudad,
      departamento,
      sentido: enMovimiento ? "Sur-Occidente" : null,
      fechaEvento: fechaSql(sinReporte ? ahora - 5 * 3_600_000 : ahora - (i % 4) * 60_000),
      codigoEvento: "21",
      evento: enMovimiento ? "Tiempo vehiculo encendido (simulado)" : "Tiempo vehiculo apagado (simulado)",
      velocidad: enMovimiento ? 55 + (i % 20) : 0,
      odometroKm: 150_000 + i * 10_000 + (Math.round(ahora / 60_000) % 1000),
      encendido: enMovimiento || i % 3 === 1,
      estadoVehiculo: enMovimiento ? "Movimiento" : "Apagado",
      estadoUnidad: "Report",
      minutosMismoSitio: enMovimiento ? 0 : 30 + i * 7,
      puntoSatrack: null,
    };
  });
}

// ---------------------------------------------------------------- Guardar

/** Guarda las lecturas: la ultima de cada placa y los eventos nuevos en el historial. */
async function guardar(lecturas: LecturaGps[]): Promise<void> {
  if (!lecturas.length) return;
  const [vehiculos] = await pool.query<RowDataPacket[]>("SELECT id, placa FROM vehiculos WHERE eliminado = 0");
  const idDe = new Map(vehiculos.map((v) => [placaClave(v.placa), Number(v.id)]));
  const leidoEn = fechaSql(Date.now());
  const filas = lecturas.map((l) => [
    l.placa,
    idDe.get(l.placa) ?? null,
    l.latitud,
    l.longitud,
    l.direccion,
    l.ciudad,
    l.departamento,
    l.sentido,
    l.fechaEvento,
    l.codigoEvento,
    l.evento,
    l.velocidad,
    l.odometroKm,
    l.encendido === null ? null : l.encendido ? 1 : 0,
    l.estadoVehiculo,
    l.estadoUnidad,
    l.minutosMismoSitio,
    leidoEn,
    l.puntoSatrack,
  ]);
  await pool.query(
    `INSERT INTO gps_ultima (placa, vehiculoId, latitud, longitud, direccion, ciudad, departamento, sentido, fechaEvento, codigoEvento, evento,
       velocidad, odometroKm, encendido, estadoVehiculo, estadoUnidad, minutosMismoSitio, leidoEn, puntoSatrack) VALUES ?
     ON DUPLICATE KEY UPDATE vehiculoId = VALUES(vehiculoId), latitud = VALUES(latitud), longitud = VALUES(longitud), direccion = VALUES(direccion),
       ciudad = VALUES(ciudad), departamento = VALUES(departamento), sentido = VALUES(sentido), fechaEvento = VALUES(fechaEvento),
       codigoEvento = VALUES(codigoEvento), evento = VALUES(evento), velocidad = VALUES(velocidad), odometroKm = VALUES(odometroKm),
       encendido = VALUES(encendido), estadoVehiculo = VALUES(estadoVehiculo), estadoUnidad = VALUES(estadoUnidad),
       minutosMismoSitio = VALUES(minutosMismoSitio), leidoEn = VALUES(leidoEn), puntoSatrack = VALUES(puntoSatrack)`,
    [filas],
  );
  // Historial: solo los eventos que no se tenian (misma placa y fecha = el mismo evento).
  await pool.query(
    `INSERT IGNORE INTO gps_posiciones (placa, vehiculoId, latitud, longitud, ciudad, departamento, fechaEvento, codigoEvento, evento, velocidad, odometroKm,
       encendido, direccion, minutosMismoSitio) VALUES ?`,
    [filas.map((f) => [f[0], f[1], f[2], f[3], f[5], f[6], f[8], f[9], f[10], f[11], f[12], f[13], f[4], f[16]])],
  );
}

/** Suma una consulta (automatica o manual, y si fallo) al contador del dia en Colombia. */
async function contar(tipo: "AUTO" | "MANUAL" | "HISTORIAL", fallida: boolean): Promise<void> {
  await pool.query(
    `INSERT INTO gps_consultas (dia, tipo, consultas, fallidas) VALUES (?, ?, 1, ?)
     ON DUPLICATE KEY UPDATE consultas = consultas + 1, fallidas = fallidas + VALUES(fallidas)`,
    [hoyColombia(), tipo, fallida ? 1 : 0],
  );
}

/** Ultima lectura (buena o mala) de Satrack, para el aviso de la pantalla. */
const estado: { ultimaLectura: string | null; ultimoError: string | null; errorDesde: string | null } = {
  ultimaLectura: null,
  ultimoError: null,
  errorDesde: null,
};

/** Lee de Satrack (o simula), guarda y cuenta la consulta. Devuelve las lecturas. */
async function leer(placas: string[], tipo: "AUTO" | "MANUAL"): Promise<LecturaGps[]> {
  const c = leerConfig();
  try {
    const lecturas = c.simular ? await simular(placas) : await consultarSatrack(placas);
    await guardar(lecturas);
    await contar(tipo, false);
    estado.ultimaLectura = new Date().toISOString();
    estado.ultimoError = null;
    estado.errorDesde = null;
    return lecturas;
  } catch (err) {
    await contar(tipo, true).catch(() => undefined);
    // Sin internet (fetch failed), tiempo agotado o un error propio: nunca el cuerpo de Satrack.
    const msg =
      err instanceof ErrorSatrack
        ? err.message
        : /timeout|abort/i.test(String((err as Error)?.name) + String((err as Error)?.message))
          ? "Satrack no respondio a tiempo."
          : "No hay conexion con Satrack.";
    estado.ultimoError = msg;
    estado.errorDesde ??= new Date().toISOString();
    throw new ErrorSatrack(msg);
  }
}

// ---------------------------------------------------------------- Consultas para la pantalla

/** Un carro en el mapa. */
export interface UnidadGps {
  placa: string;
  vehiculoId: number | null;
  /** LOPEZ, MYC o TERCERO (null si la placa no esta en la flota). */
  flota: string | null;
  tercero: boolean;
  latitud: number;
  longitud: number;
  direccion: string | null;
  ciudad: string | null;
  departamento: string | null;
  sentido: string | null;
  /** ISO en UTC. */
  fechaEvento: string;
  evento: string | null;
  velocidad: number | null;
  odometroKm: number | null;
  encendido: boolean | null;
  minutosMismoSitio: number | null;
  estado: EstadoGps;
  /** ISO en UTC: cuando SOFI la pidio a Satrack. */
  leidoEn: string;
  /** El viaje en curso del carro, si tiene. */
  viaje: { id: number; manifiesto: string | null; ruta: string | null; cliente: string | null; conductor: string | null } | null;
  /** Rumbo en grados (0 = norte), del sentido de Satrack. */
  rumbo: number | null;
  /** Uno de nuestros sitios a menos de METROS_CERCA (cargue o descargue si es el de su viaje). */
  cerca: { nombre: string; metros: number; papel: "CARGUE" | "DESCARGUE" | null } | null;
  /** Punto cliente de Satrack, si la cuenta los tiene. */
  puntoSatrack: string | null;
}

/** Estado de la conexion con Satrack para la pantalla. */
export interface EstadoConexionGps {
  simulado: boolean;
  minutos: number;
  ultimaLectura: string | null;
  ultimoError: string | null;
  errorDesde: string | null;
  consultasHoy: { automaticas: number; manuales: number; historial: number; fallidas: number };
}

/** Fecha de la base en ISO UTC ("...Z"), o vacio. */
const iso = (f: unknown) => (f ? `${fechaDeBase(f).replace(" ", "T")}Z` : "");

/** El viaje en curso con su remitente y destinatario (para saber si el carro esta en su cargue o descargue). */
type ViajeEnCurso = NonNullable<UnidadGps["viaje"]> & { remitenteId: number | null; destinatarioId: number | null; cargue: Date | null };

/**
 * Viaje en curso de cada vehiculo: manifiesto confirmado entre
 * VENTANA_VIAJE_HORAS antes de la cita de cargue y despues de la de
 * descargue (el mas reciente si hay varios).
 */
async function viajesEnCurso(vehiculoIds: number[]): Promise<Map<number, ViajeEnCurso>> {
  const r = new Map<number, ViajeEnCurso>();
  if (!vehiculoIds.length) return r;
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT v.id, v.vehiculoId, v.consecutivoManifiesto, v.numeroManifiestoRndc, p.remitenteId, p.destinatarioId, v.fechaHoraCargue,
            rem.ciudad AS origen, des.ciudad AS destino, con.nombre AS cliente, c.nombre AS conductor
       FROM viajes v
       JOIN plantillas_viaje p ON p.id = v.plantillaId
       LEFT JOIN terceros rem ON rem.id = p.remitenteId
       LEFT JOIN terceros des ON des.id = p.destinatarioId
       LEFT JOIN terceros con ON con.id = p.contratanteId
       LEFT JOIN conductores c ON c.id = v.conductorId
      WHERE v.vehiculoId IN (?) AND v.estado = 'CONFIRMADO'
        AND v.fechaHoraCargue <= UTC_TIMESTAMP() + INTERVAL ? HOUR
        AND COALESCE(v.fechaHoraDescargue, v.fechaHoraCargue) >= UTC_TIMESTAMP() - INTERVAL ? HOUR
      ORDER BY v.fechaHoraCargue`,
    [vehiculoIds, VENTANA_VIAJE_HORAS, VENTANA_VIAJE_HORAS],
  );
  for (const f of filas)
    r.set(Number(f.vehiculoId), {
      id: Number(f.id),
      manifiesto: f.consecutivoManifiesto ?? f.numeroManifiestoRndc ?? null,
      ruta: f.origen || f.destino ? `${f.origen ?? "?"} - ${f.destino ?? "?"}` : null,
      cliente: f.cliente ?? null,
      conductor: f.conductor ?? null,
      remitenteId: f.remitenteId ?? null,
      destinatarioId: f.destinatarioId ?? null,
      cargue: f.fechaHoraCargue ? new Date(`${fechaDeBase(f.fechaHoraCargue).replace(" ", "T")}Z`) : null,
    });
  return r;
}

/**
 * Nuestros sitios con coordenadas: los remitentes y destinatarios de las
 * plantillas (descarta coordenadas fuera de Colombia, como las de relleno).
 */
async function sitios(): Promise<SitioGps[]> {
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT t.id, t.nombre, t.ciudad, t.latitud, t.longitud FROM terceros t
      WHERE t.latitud IS NOT NULL AND t.longitud IS NOT NULL
        AND t.id IN (SELECT remitenteId FROM plantillas_viaje UNION SELECT destinatarioId FROM plantillas_viaje)`,
  );
  return filas
    .map((f) => ({ id: Number(f.id), nombre: String(f.nombre), ciudad: f.ciudad ?? null, latitud: Number(f.latitud), longitud: Number(f.longitud) }))
    .filter((s) => s.latitud > -5 && s.latitud < 14 && s.longitud > -80 && s.longitud < -66);
}

/**
 * Los carros con su ultima posicion: los propios siempre; los terceros solo
 * con un viaje en curso. Las unidades que no casan con ningun vehiculo (como
 * la de video) no salen.
 */
async function unidades(vehiculoId?: number): Promise<UnidadGps[]> {
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT g.*, ve.flota FROM gps_ultima g JOIN vehiculos ve ON ve.id = g.vehiculoId AND ve.eliminado = 0
      ${vehiculoId ? "WHERE g.vehiculoId = ?" : ""} ORDER BY g.placa`,
    vehiculoId ? [vehiculoId] : [],
  );
  const viajes = await viajesEnCurso(filas.map((f) => Number(f.vehiculoId)));
  const lugares = await sitios();
  const ahora = new Date();
  return filas.flatMap((f): UnidadGps[] => {
    const tercero = String(f.flota ?? "").toUpperCase() === "TERCERO";
    const enCurso = viajes.get(Number(f.vehiculoId)) ?? null;
    if (tercero && !enCurso) return [];
    const viaje = enCurso && { id: enCurso.id, manifiesto: enCurso.manifiesto, ruta: enCurso.ruta, cliente: enCurso.cliente, conductor: enCurso.conductor };
    const l = {
      fechaEvento: fechaDeBase(f.fechaEvento),
      velocidad: num(f.velocidad),
      encendido: f.encendido === null ? null : !!f.encendido,
      estadoUnidad: f.estadoUnidad ?? null,
    };
    return [
      {
        placa: f.placa,
        vehiculoId: Number(f.vehiculoId),
        flota: f.flota ?? null,
        tercero,
        latitud: Number(f.latitud),
        longitud: Number(f.longitud),
        direccion: f.direccion ?? null,
        ciudad: f.ciudad ?? null,
        departamento: f.departamento ?? null,
        sentido: f.sentido ?? null,
        fechaEvento: iso(f.fechaEvento),
        evento: f.evento ?? null,
        velocidad: l.velocidad,
        odometroKm: num(f.odometroKm),
        encendido: l.encendido,
        minutosMismoSitio: num(f.minutosMismoSitio),
        estado: estadoGps(l, ahora),
        leidoEn: iso(f.leidoEn),
        viaje,
        rumbo: rumboDe(f.sentido),
        cerca: sitioCercano([Number(f.latitud), Number(f.longitud)], lugares, enCurso),
        puntoSatrack: f.puntoSatrack ?? null,
      },
    ];
  });
}

/** Si se simula, la ultima lectura o error y las consultas de hoy. */
async function estadoConexion(): Promise<EstadoConexionGps> {
  const c = leerConfig();
  const [filas] = await pool.query<RowDataPacket[]>("SELECT tipo, consultas, fallidas FROM gps_consultas WHERE dia = ?", [hoyColombia()]);
  const de = (t: string) => filas.find((f) => f.tipo === t);
  // La ultima lectura buena sale de la base (sobrevive a un reinicio del servidor).
  const [[ultima]] = await pool.query<RowDataPacket[]>("SELECT MAX(leidoEn) AS leidoEn FROM gps_ultima");
  return {
    simulado: c.simular,
    minutos: c.minutos,
    ...estado,
    ultimaLectura: ultima?.leidoEn ? iso(ultima.leidoEn) : estado.ultimaLectura,
    consultasHoy: {
      automaticas: Number(de("AUTO")?.consultas ?? 0),
      manuales: Number(de("MANUAL")?.consultas ?? 0),
      historial: Number(de("HISTORIAL")?.consultas ?? 0),
      fallidas: filas.reduce((s, f) => s + Number(f.fallidas), 0),
    },
  };
}

/** "Actualizar ahora" en curso o reciente, por placa. */
const manuales = new Map<string, { cuando: number; promesa: Promise<void> }>();

/** Cada cuanto reporta el carro: la mediana de minutos entre sus eventos de las ultimas 24 horas. */
async function frecuencia(placa: string): Promise<number | null> {
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT TIMESTAMPDIFF(SECOND, LAG(fechaEvento) OVER (ORDER BY fechaEvento), fechaEvento) AS s
       FROM gps_posiciones WHERE placa = ? AND fechaEvento >= UTC_TIMESTAMP() - INTERVAL 1 DAY`,
    [placa],
  );
  const s = filas
    .map((f) => Number(f.s))
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  return s.length >= 3 ? Math.round(s[Math.floor(s.length / 2)] / 60) : null;
}

/** El GPS para las rutas (/api/gps) y el temporizador. */
export const gps = {
  /** La flota en el mapa y el estado de la conexion. */
  async flota(): Promise<{ conexion: EstadoConexionGps; unidades: UnidadGps[]; sitios: SitioGps[] }> {
    return { conexion: await estadoConexion(), unidades: await unidades(), sitios: await sitios() };
  },

  /** Un vehiculo (null si no tiene GPS de Satrack o es un tercero sin viaje en curso). */
  async vehiculo(vehiculoId: number): Promise<{ conexion: EstadoConexionGps; unidad: UnidadGps | null; reportaCadaMin: number | null }> {
    const [u] = await unidades(vehiculoId);
    return { conexion: await estadoConexion(), unidad: u ?? null, reportaCadaMin: u ? await frecuencia(u.placa) : null };
  },

  /**
   * "Actualizar ahora" de un vehiculo: consulta solo su placa, maximo una vez
   * cada ESPERA_MANUAL_MS; si ya hay una consulta reciente o en curso, se
   * espera esa. Los errores de Satrack se devuelven como aviso (la ultima
   * posicion guardada sigue sirviendo).
   */
  async actualizar(vehiculoId: number): Promise<{ aviso: string | null }> {
    const [[v]] = await pool.query<RowDataPacket[]>("SELECT placa FROM vehiculos WHERE id = ? AND eliminado = 0", [vehiculoId]);
    if (!v) return { aviso: "El vehiculo no existe." };
    const placa = placaClave(v.placa);
    const previa = manuales.get(placa);
    let promesa = previa && Date.now() - previa.cuando < ESPERA_MANUAL_MS ? previa.promesa : null;
    if (!promesa) {
      promesa = leer([placa], "MANUAL").then(() => undefined);
      manuales.set(placa, { cuando: Date.now(), promesa });
    }
    try {
      await promesa;
      return { aviso: null };
    } catch (err) {
      return { aviso: (err as Error).message };
    }
  },

  /**
   * El trayecto de un vehiculo entre dos fechas (de Satrack si tiene el
   * historial, si no de lo que guarda SOFI) con sus tramos (en movimiento,
   * detenido, apagado), los totales y las paradas de al menos minimoMin
   * minutos. null si el vehiculo no se puede ver (sin GPS, o tercero sin
   * viaje en curso).
   */
  async trayecto(
    vehiculoId: number,
    desde: Date,
    hasta: Date,
    minimoMin: number,
  ): Promise<{
    placa: string;
    desde: string;
    hasta: string;
    /** SATRACK: todos los eventos (unos cada 2 minutos); SOFI: lo guardado cada 5 minutos. */
    fuente: "SATRACK" | "SOFI";
    puntos: PuntoGps[];
    paradas: ParadaGps[];
    tramos: TramoGps[];
    resumen: ResumenRecorrido;
    km: number | null;
  } | null> {
    const [u] = await unidades(vehiculoId);
    if (!u) return null;
    const [viaje] = [...(await viajesEnCurso([vehiculoId])).values()];
    // De un tercero solo se ve el recorrido de su viaje con nosotros.
    if (u.tercero && viaje?.cargue) {
      const inicio = new Date(viaje.cargue.getTime() - VENTANA_VIAJE_HORAS * 3_600_000);
      if (desde < inicio) desde = inicio;
      if (desde >= hasta)
        return {
          placa: u.placa,
          desde: desde.toISOString(),
          hasta: hasta.toISOString(),
          fuente: "SOFI",
          puntos: [],
          paradas: [],
          tramos: [],
          resumen: resumenDe([], []),
          km: null,
        };
    }
    const deSatrack = await historialSatrack(u.placa, desde, hasta);
    const [filas] = deSatrack
      ? [[] as RowDataPacket[]]
      : await pool.query<RowDataPacket[]>(
          `SELECT latitud, longitud, fechaEvento, velocidad, encendido, minutosMismoSitio, odometroKm, ciudad, direccion FROM gps_posiciones
        WHERE placa = ? AND fechaEvento BETWEEN ? AND ? ORDER BY fechaEvento`,
          [u.placa, fechaSql(desde.getTime()), fechaSql(hasta.getTime())],
        );
    const puntos: PuntoGps[] =
      deSatrack ??
      filas.map((f) => ({
        latitud: Number(f.latitud),
        longitud: Number(f.longitud),
        fecha: iso(f.fechaEvento),
        velocidad: num(f.velocidad),
        encendido: f.encendido === null ? null : !!f.encendido,
        minutosMismoSitio: num(f.minutosMismoSitio),
        odometroKm: num(f.odometroKm),
        ciudad: f.ciudad ?? null,
        direccion: f.direccion ?? null,
      }));
    const odometros = puntos.map((p) => p.odometroKm).filter((k): k is number => k !== null && k > 0);
    // Km recorridos: la suma de los avances del odometro entre lecturas seguidas (sin saltos raros, como un cambio de equipo).
    let km = 0;
    for (let i = 1; i < odometros.length; i++) {
      const paso = odometros[i] - odometros[i - 1];
      if (paso >= 0 && paso <= KM_MAX_ENTRE_LECTURAS) km += paso;
    }
    const lugares = await sitios();
    const tramos = tramosDe(puntos, lugares, viaje ?? null);
    return {
      placa: u.placa,
      desde: desde.toISOString(),
      hasta: hasta.toISOString(),
      fuente: deSatrack ? "SATRACK" : "SOFI",
      puntos,
      paradas: paradasDe(puntos, minimoMin, lugares, viaje ?? null),
      tramos,
      resumen: resumenDe(puntos, tramos),
      km: odometros.length > 1 ? Math.round(km) : null,
    };
  },

  /** Una lectura automatica de toda la flota (la llama el temporizador). */
  async leerFlota(): Promise<number> {
    return (await leer([], "AUTO")).length;
  },

  /** Borra el historial viejo y los contadores de mas de un ano. */
  async limpiar(): Promise<number> {
    const [r] = await pool.query<ResultSetHeader>("DELETE FROM gps_posiciones WHERE fechaEvento < UTC_TIMESTAMP() - INTERVAL ? DAY", [DIAS_HISTORIAL]);
    await pool.query("DELETE FROM gps_consultas WHERE dia < ? - INTERVAL 1 YEAR", [hoyColombia()]);
    return r.affectedRows;
  },
};

/**
 * Arranca la lectura automatica: la primera al minuto de arrancar y luego
 * cada SATRACK_MINUTOS; la limpieza del historial, una vez al dia. Un error
 * (sin internet, Satrack caido) solo se anota: la siguiente vuelta reintenta.
 */
export function iniciarLecturaGps(): void {
  const c = leerConfig();
  let ultimoAviso = "";
  const correr = () =>
    gps
      .leerFlota()
      .then(() => {
        if (ultimoAviso) console.log("GPS Satrack: conexion recuperada.");
        ultimoAviso = "";
      })
      .catch((err) => {
        // Se avisa una vez por cada error distinto, no en cada vuelta.
        const msg = (err as Error).message;
        if (msg !== ultimoAviso) console.warn("GPS Satrack:", msg);
        ultimoAviso = msg;
      });
  setTimeout(correr, 60_000);
  setInterval(correr, c.minutos * 60_000);
  const limpiar = () => gps.limpiar().catch((err) => console.warn("GPS: no se pudo limpiar el historial:", (err as Error).message));
  setTimeout(limpiar, 5 * 60_000);
  setInterval(limpiar, 24 * 3_600_000);
  console.log(`GPS Satrack: ${c.simular ? "SIMULADO (sin credenciales o SATRACK_SIMULAR=true)" : "real"}, cada ${c.minutos} minutos.`);
}
