/**
 * Revision de anticipos: busca los tramos (ida / vuelta) que probablemente
 * estan en el viaje equivocado y propone el viaje correcto. No cambia nada
 * solo; la pantalla muestra cada caso con sus botones para arreglarlo
 * (asignar, mover, pasar a ida, borrar) o marcarlo "esta bien asi".
 *
 * Casos:
 * - VUELTA_PENDIENTE_VIEJA: vuelta sin viaje de un tanqueo de hace mas de
 *   DIAS_VIEJA dias. Muestra el viaje donde se registro la ida y los viajes
 *   de la placa despues de ella.
 * - VUELTA_LEJANA: vuelta asignada a un viaje de mas de DIAS_LEJOS dias
 *   despues de la ida (o de antes de la ida).
 * - VUELTA_SIN_IDA: vuelta cuyo tanqueo ya no tiene ida (se borro la ida).
 * - IDA_LEJANA: ida registrada en un viaje a mas de DIAS_LEJOS dias del tanqueo.
 * - VIAJE_ANULADO: tramo en un viaje anulado.
 * - VIAJE_CON_VARIOS: viaje con 3 o mas anticipos (2 es normal: la vuelta de
 *   otro tanqueo y el suyo, o dos tanqueos).
 * - POSIBLE_DUPLICADO: dos tanqueos de la placa del mismo dia con el mismo
 *   valor (casi siempre uno cargado del Excel y el mismo registrado a mano).
 *   No sale si los dos tienen su propio vale de la bomba (los cobro dos veces).
 *
 * La sugerencia de la vuelta (sugerirVuelta) tambien se usa en el cuadro:
 * solo viajes hasta DIAS_SUGERENCIA dias despues de la ida que no sean ya la
 * vuelta de otro tanqueo, prefiriendo los que no tienen anticipo.
 */
import type { RowDataPacket } from "mysql2";
import { pool } from "./db";
import { dia, ErrorCuadro, hoyColombia } from "./cuadro";

/** Dias desde el tanqueo para que una vuelta pendiente se revise. */
export const DIAS_VIEJA = 15;
/** Dias entre el tanqueo (o la ida) y su viaje a partir de los cuales se revisa. */
export const DIAS_LEJOS = 15;
/** Dias despues de la ida en los que se busca el viaje de vuelta sugerido. */
export const DIAS_SUGERENCIA = 10;
/** Diferencia en pesos para tomar dos anticipos como del mismo valor. */
const MISMO_VALOR = 1000;

/** Un tramo de anticipo con lo necesario para revisarlo. */
export interface TramoRevision {
  id: number;
  tanqueoId: number | null;
  tramo: "IDA" | "VUELTA";
  /** Sin guion. */
  placa: string;
  cuadroViajeId: number | null;
  valor: number;
  /** Fecha del tanqueo. */
  fecha: string;
  bomba: string | null;
  /** Cargado del Excel de anticipos. */
  deExcel: boolean;
  /** Vales de la relacion de la bomba cruzados con este tramo. */
  vales: number;
}

/** Un viaje del cuadro de la placa. */
export interface ViajeRevision {
  id: number;
  /** Sin guion. */
  placa: string;
  fecha: string;
  empresa: string;
  manifiesto: string | null;
  remision: string | null;
  anulado: boolean;
}

/** Viaje que se propone para un tramo, con lo que ya tiene. */
export interface ViajeCandidato {
  id: number;
  fecha: string;
  empresa: string;
  manifiesto: string | null;
  remision: string | null;
  /** Suma de los anticipos (tramos) que ya tiene. */
  anticipos: number;
  /** Cuantos tramos tiene. */
  tramos: number;
  /** Tanqueo del que ya es la vuelta (otro), o null. */
  esVueltaDe: number | null;
  /** El que SOFI cree correcto. */
  recomendado: boolean;
}

/** Tramo de un caso, con su viaje. */
export interface TramoCaso {
  id: number;
  tanqueoId: number | null;
  tramo: "IDA" | "VUELTA";
  valor: number;
  fecha: string;
  bomba: string | null;
  deExcel: boolean;
  /** Tiene vale de la bomba. */
  conVale: boolean;
  viaje: { id: number; fecha: string; empresa: string; manifiesto: string | null; anulado: boolean } | null;
  /** Otro tramo del caso con el mismo valor (posible duplicado), o null. */
  igualA: number | null;
}

export type TipoCaso =
  "VUELTA_PENDIENTE_VIEJA" | "VUELTA_LEJANA" | "VUELTA_SIN_IDA" | "IDA_LEJANA" | "VIAJE_ANULADO" | "VIAJE_CON_VARIOS" | "POSIBLE_DUPLICADO";

/** Un caso para revisar. */
export interface CasoRevision {
  /** Identifica el caso para marcarlo "esta bien asi". */
  clave: string;
  tipo: TipoCaso;
  /** Sin guion. */
  placa: string;
  /** Fecha del caso (la del tanqueo o la del viaje), para ordenar. */
  fecha: string;
  /** Que pasa, en una linea. */
  detalle: string;
  /** Los tramos del caso; el primero es el que se corrige. */
  tramos: TramoCaso[];
  /** Viaje donde se registro la ida (en los casos de vuelta). */
  ida: { id: number; fecha: string; empresa: string; manifiesto: string | null } | null;
  /** Viajes propuestos para mover o asignar el primer tramo. */
  candidatos: ViajeCandidato[];
}

/** Dias de a hasta b (fechas YYYY-MM-DD). */
export const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
/** Suma dias a una fecha YYYY-MM-DD. */
const sumarDias = (f: string, n: number) => new Date(Date.parse(`${f}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** Orden de los viajes: por fecha y luego por orden de creacion. */
const porFecha = (a: ViajeRevision, b: ViajeRevision) => a.fecha.localeCompare(b.fecha) || a.id - b.id;

/** Indices para revisar: viajes por id y por placa, tramos por viaje y por tanqueo. */
function indices(tramos: TramoRevision[], viajes: ViajeRevision[]) {
  const viaje = new Map(viajes.map((v) => [v.id, v]));
  const dePlaca = new Map<string, ViajeRevision[]>();
  for (const v of viajes) dePlaca.set(v.placa, [...(dePlaca.get(v.placa) ?? []), v]);
  for (const l of dePlaca.values()) l.sort(porFecha);
  const delViaje = new Map<number, TramoRevision[]>();
  const delTanqueo = new Map<number, TramoRevision[]>();
  for (const t of tramos) {
    if (t.cuadroViajeId) delViaje.set(t.cuadroViajeId, [...(delViaje.get(t.cuadroViajeId) ?? []), t]);
    if (t.tanqueoId) delTanqueo.set(t.tanqueoId, [...(delTanqueo.get(t.tanqueoId) ?? []), t]);
  }
  return { viaje, dePlaca, delViaje, delTanqueo };
}
type Indices = ReturnType<typeof indices>;

/** Un viaje como candidato, con lo que ya tiene (sin contar el tramo que se mueve). */
function candidato(v: ViajeRevision, ix: Indices, tramoId: number | null): ViajeCandidato {
  const suyos = (ix.delViaje.get(v.id) ?? []).filter((t) => t.id !== tramoId);
  const vuelta = suyos.find((t) => t.tramo === "VUELTA");
  return {
    id: v.id,
    fecha: v.fecha,
    empresa: v.empresa,
    manifiesto: v.manifiesto,
    remision: v.remision,
    anticipos: suyos.reduce((s, t) => s + t.valor, 0),
    tramos: suyos.length,
    esVueltaDe: vuelta?.tanqueoId ?? null,
    recomendado: false,
  };
}

/**
 * Viajes de la placa que pueden ser la vuelta de una ida: despues del viaje
 * de ida y hasta `dias` dias despues, sin anular. Recomendado: el primero que
 * no tiene ningun anticipo.
 */
export function candidatosVuelta(ida: ViajeRevision, ix: Indices, dias: number, tramoId: number | null): ViajeCandidato[] {
  const hasta = sumarDias(ida.fecha, dias);
  const lista = (ix.dePlaca.get(ida.placa) ?? [])
    .filter((v) => !v.anulado && v.id !== ida.id && porFecha(v, ida) > 0 && v.fecha <= hasta)
    .map((v) => candidato(v, ix, tramoId));
  const libre = lista.find((c) => c.tramos === 0);
  if (libre) libre.recomendado = true;
  return lista;
}

/**
 * Viaje de vuelta que se sugiere en el cuadro: el primero hasta
 * DIAS_SUGERENCIA dias despues de la ida que no tenga anticipos; si todos
 * tienen, el primero que no sea ya la vuelta de otro tanqueo. null si no hay.
 */
export function sugerirVuelta(ida: ViajeRevision, ix: Indices, tramoId: number): ViajeCandidato | null {
  const lista = candidatosVuelta(ida, ix, DIAS_SUGERENCIA, tramoId).filter((c) => c.esVueltaDe === null);
  return lista.find((c) => c.recomendado) ?? lista[0] ?? null;
}

/** Viajes de la placa cerca de una fecha (de `antes` dias antes a `despues` dias despues), sin anular. */
function candidatosCerca(placa: string, fecha: string, antes: number, despues: number, ix: Indices, tramoId: number, sinIda: boolean): ViajeCandidato[] {
  const desde = sumarDias(fecha, -antes);
  const hasta = sumarDias(fecha, despues);
  const lista = (ix.dePlaca.get(placa) ?? []).filter((v) => !v.anulado && v.fecha >= desde && v.fecha <= hasta).map((v) => candidato(v, ix, tramoId));
  // Recomendado: el mas cercano a la fecha que no tenga anticipos (o, para una ida, que no tenga otra ida).
  const libres = lista.filter((c) => c.tramos === 0 || (sinIda && !(ix.delViaje.get(c.id) ?? []).some((t) => t.tramo === "IDA" && t.id !== tramoId)));
  const mejor = libres.sort((a, b) => Math.abs(diasEntre(fecha, a.fecha)) - Math.abs(diasEntre(fecha, b.fecha)))[0];
  if (mejor) mejor.recomendado = true;
  return lista;
}

/**
 * Busca los casos para revisar. `revisados`: claves marcadas "esta bien asi"
 * (no salen). Solo revisa tramos con tanqueo (los de la pantalla Anticipos).
 */
export function casosRevision(tramos: TramoRevision[], viajes: ViajeRevision[], hoy: string, revisados: Set<string> = new Set()): CasoRevision[] {
  const ix = indices(tramos, viajes);
  const resumen = (v: ViajeRevision | undefined) => (v ? { id: v.id, fecha: v.fecha, empresa: v.empresa, manifiesto: v.manifiesto } : null);
  const tramoCaso = (t: TramoRevision, igualA: number | null = null): TramoCaso => {
    const v = t.cuadroViajeId ? ix.viaje.get(t.cuadroViajeId) : undefined;
    return {
      id: t.id,
      tanqueoId: t.tanqueoId,
      tramo: t.tramo,
      valor: t.valor,
      fecha: t.fecha,
      bomba: t.bomba,
      deExcel: t.deExcel,
      conVale: t.vales > 0,
      viaje: v ? { ...resumen(v)!, anulado: v.anulado } : null,
      igualA,
    };
  };
  const casos: CasoRevision[] = [];
  const agregar = (c: Omit<CasoRevision, "clave">, clave: string) => {
    if (!revisados.has(clave)) casos.push({ ...c, clave });
  };
  const fmt = (n: number) => `$${n.toLocaleString("es-CO")}`;

  for (const t of tramos) {
    if (!t.tanqueoId) continue;
    const delTanqueo = ix.delTanqueo.get(t.tanqueoId) ?? [];
    const idaTramo = delTanqueo.find((x) => x.tramo === "IDA");
    const idaViaje = idaTramo?.cuadroViajeId ? ix.viaje.get(idaTramo.cuadroViajeId) : undefined;
    const suViaje = t.cuadroViajeId ? ix.viaje.get(t.cuadroViajeId) : undefined;

    if (t.tramo === "VUELTA" && !idaTramo) {
      agregar(
        {
          tipo: "VUELTA_SIN_IDA",
          placa: t.placa,
          fecha: t.fecha,
          detalle: `Vuelta de ${fmt(t.valor)} sin su ida (se borro la ida del tanqueo). Si en realidad es el anticipo de ese viaje, pásala a ida.`,
          tramos: [tramoCaso(t)],
          ida: null,
          candidatos: suViaje ? candidatosCerca(t.placa, suViaje.fecha, 10, 10, ix, t.id, true) : candidatosCerca(t.placa, t.fecha, 3, 10, ix, t.id, true),
        },
        `VUELTA_SIN_IDA:${t.id}`,
      );
      continue;
    }
    if (t.tramo === "VUELTA" && !t.cuadroViajeId && diasEntre(t.fecha, hoy) > DIAS_VIEJA) {
      agregar(
        {
          tipo: "VUELTA_PENDIENTE_VIEJA",
          placa: t.placa,
          fecha: t.fecha,
          detalle: `Vuelta de ${fmt(t.valor)} sin viaje desde hace ${diasEntre(t.fecha, hoy)} días.`,
          tramos: [tramoCaso(t)],
          ida: resumen(idaViaje),
          candidatos: idaViaje ? candidatosVuelta(idaViaje, ix, DIAS_LEJOS + 5, t.id) : [],
        },
        `VUELTA_PENDIENTE_VIEJA:${t.id}`,
      );
      continue;
    }
    if (t.tramo === "VUELTA" && suViaje && idaViaje) {
      const d = diasEntre(idaViaje.fecha, suViaje.fecha);
      if (d > DIAS_LEJOS || d < 0) {
        agregar(
          {
            tipo: "VUELTA_LEJANA",
            placa: t.placa,
            fecha: t.fecha,
            detalle: d < 0 ? `La vuelta quedó en un viaje de ${-d} días antes de la ida.` : `La vuelta quedó en un viaje de ${d} días después de la ida.`,
            tramos: [tramoCaso(t)],
            ida: resumen(idaViaje),
            candidatos: candidatosVuelta(idaViaje, ix, DIAS_LEJOS + 5, t.id),
          },
          `VUELTA_LEJANA:${t.id}:${suViaje.id}`,
        );
        continue;
      }
    }
    if (t.tramo === "IDA" && suViaje) {
      const d = diasEntre(t.fecha, suViaje.fecha);
      if (Math.abs(d) > DIAS_LEJOS) {
        agregar(
          {
            tipo: "IDA_LEJANA",
            placa: t.placa,
            fecha: t.fecha,
            detalle: `El tanqueo es del ${t.fecha.split("-").reverse().join("/")} pero quedó en un viaje de ${Math.abs(d)} días ${d > 0 ? "después" : "antes"}.`,
            tramos: [tramoCaso(t)],
            ida: null,
            candidatos: candidatosCerca(t.placa, t.fecha, 3, 10, ix, t.id, true),
          },
          `IDA_LEJANA:${t.id}:${suViaje.id}`,
        );
      }
    }
    if (suViaje?.anulado) {
      agregar(
        {
          tipo: "VIAJE_ANULADO",
          placa: t.placa,
          fecha: t.fecha,
          detalle: `El ${t.tramo === "VUELTA" ? "anticipo de vuelta" : "anticipo"} de ${fmt(t.valor)} está en un viaje anulado.`,
          tramos: [tramoCaso(t)],
          ida: t.tramo === "VUELTA" ? resumen(idaViaje) : null,
          candidatos: candidatosCerca(t.placa, suViaje.fecha, 5, 5, ix, t.id, t.tramo === "IDA"),
        },
        `VIAJE_ANULADO:${t.id}:${suViaje.id}`,
      );
    }
  }

  // Viajes con 3 o mas tramos.
  const mismoValor = (a: TramoRevision, b: TramoRevision) => Math.abs(a.valor - b.valor) <= MISMO_VALOR;
  const viajesConVarios = new Set<number>();
  for (const [viajeId, suyos] of ix.delViaje) {
    const conTanqueo = suyos.filter((t) => t.tanqueoId);
    if (conTanqueo.length < 3) continue;
    viajesConVarios.add(viajeId);
    const v = ix.viaje.get(viajeId);
    const ids = conTanqueo.map((t) => t.id).sort((a, b) => a - b);
    const repetidos = conTanqueo.filter((t) => conTanqueo.some((o) => o.id !== t.id && o.tanqueoId !== t.tanqueoId && mismoValor(o, t)));
    agregar(
      {
        tipo: "VIAJE_CON_VARIOS",
        placa: v?.placa ?? conTanqueo[0].placa,
        fecha: v?.fecha ?? conTanqueo[0].fecha,
        detalle:
          `Este viaje tiene ${conTanqueo.length} anticipos (${conTanqueo.filter((t) => t.tramo === "IDA").length} de ida, ${conTanqueo.filter((t) => t.tramo === "VUELTA").length} de vuelta).` +
          (repetidos.length ? " Hay anticipos con el mismo valor: puede ser el mismo tanqueo registrado dos veces." : ""),
        tramos: conTanqueo.map((t) => tramoCaso(t, conTanqueo.find((o) => o.id !== t.id && o.tanqueoId !== t.tanqueoId && mismoValor(o, t))?.id ?? null)),
        ida: null,
        candidatos: v ? candidatosCerca(v.placa, v.fecha, 10, 10, ix, -1, false).filter((c) => c.id !== viajeId) : [],
      },
      `VIAJE_CON_VARIOS:${viajeId}:${ids.join(",")}`,
    );
  }

  // Posibles duplicados: misma placa, mismo dia de tanqueo, mismo valor, tanqueos distintos (no los dos con vale de la bomba).
  const conTanqueo = tramos.filter((t) => t.tanqueoId);
  for (let i = 0; i < conTanqueo.length; i++) {
    for (let j = i + 1; j < conTanqueo.length; j++) {
      const a = conTanqueo[i];
      const b = conTanqueo[j];
      if (a.placa !== b.placa || a.tanqueoId === b.tanqueoId || !mismoValor(a, b) || a.valor <= 0) continue;
      if (a.fecha !== b.fecha || (a.vales > 0 && b.vales > 0)) continue;
      const mismoViaje = !!a.cuadroViajeId && a.cuadroViajeId === b.cuadroViajeId;
      if (mismoViaje && viajesConVarios.has(a.cuadroViajeId!)) continue;
      const [x, y] = a.id < b.id ? [a, b] : [b, a];
      agregar(
        {
          tipo: "POSIBLE_DUPLICADO",
          placa: a.placa,
          fecha: x.fecha,
          detalle: mismoViaje
            ? `Dos anticipos de ${fmt(x.valor)} en el mismo viaje. Si es el mismo tanqueo, borra uno.`
            : `Dos anticipos de ${fmt(x.valor)} de la misma placa el mismo día, en viajes distintos. Si es el mismo tanqueo, borra uno.`,
          tramos: [tramoCaso(x, y.id), tramoCaso(y, x.id)],
          ida: null,
          candidatos: [],
        },
        `POSIBLE_DUPLICADO:${x.id},${y.id}`,
      );
    }
  }
  return casos.sort((a, b) => b.fecha.localeCompare(a.fecha) || a.clave.localeCompare(b.clave));
}

/** Carga los tramos con tanqueo y los viajes de sus placas (desde un mes antes del primer tanqueo). */
export async function cargarDatosRevision(placas?: string[]): Promise<{ tramos: TramoRevision[]; viajes: ViajeRevision[] }> {
  const filtro = placas?.length ? `AND REPLACE(COALESCE(a.placa, c.placa), '-', '') IN (${placas.map(() => "?").join(",")})` : "";
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT a.id, a.tanqueoId, a.tramo, REPLACE(COALESCE(a.placa, c.placa), '-', '') AS placa, a.cuadroViajeId,
            COALESCE(a.efectivo, 0) + COALESCE(a.combustible, 0) AS valor, COALESCE(t.fecha, a.fecha) AS fecha,
            b.nombre AS bomba, t.nota AS notaTanqueo,
            (SELECT COUNT(*) FROM bomba_relacion_vales v WHERE v.cuadroAnticipoId = a.id) AS vales
       FROM cuadro_anticipos a
       LEFT JOIN anticipos_tanqueo t ON t.id = a.tanqueoId
       LEFT JOIN cuadro_viajes c ON c.id = a.cuadroViajeId
       LEFT JOIN bombas b ON b.id = a.bombaId
      WHERE a.tanqueoId IS NOT NULL ${filtro}`,
    placas ?? [],
  );
  const tramos: TramoRevision[] = filas.map((r) => ({
    id: Number(r.id),
    tanqueoId: r.tanqueoId === null ? null : Number(r.tanqueoId),
    tramo: r.tramo === "VUELTA" ? "VUELTA" : "IDA",
    placa: String(r.placa ?? ""),
    cuadroViajeId: r.cuadroViajeId === null ? null : Number(r.cuadroViajeId),
    valor: Number(r.valor),
    fecha: dia(r.fecha)!,
    bomba: r.bomba ?? null,
    deExcel: /excel/i.test(String(r.notaTanqueo ?? "")),
    vales: Number(r.vales ?? 0),
  }));
  const lasPlacas = [...new Set(tramos.map((t) => t.placa).filter(Boolean))];
  if (!lasPlacas.length) return { tramos, viajes: [] };
  const desde = sumarDias(
    tramos.reduce((m, t) => (t.fecha < m ? t.fecha : m), hoyColombia()),
    -30,
  );
  const [vs] = await pool.query<RowDataPacket[]>(
    `SELECT id, REPLACE(placa, '-', '') AS placa, fecha, empresa, manifiesto, remision, anulado
       FROM cuadro_viajes WHERE REPLACE(placa, '-', '') IN (${lasPlacas.map(() => "?").join(",")}) AND fecha >= ?`,
    [...lasPlacas, desde],
  );
  const viajes: ViajeRevision[] = vs.map((v) => ({
    id: Number(v.id),
    placa: String(v.placa),
    fecha: dia(v.fecha)!,
    empresa: String(v.empresa ?? ""),
    manifiesto: v.manifiesto ?? null,
    remision: v.remision ?? null,
    anulado: !!v.anulado,
  }));
  // Viajes a los que apunta algun tramo pero quedaron fuera del rango de fechas.
  const faltan = [...new Set(tramos.map((t) => t.cuadroViajeId).filter((id): id is number => !!id && !viajes.some((v) => v.id === id)))];
  if (faltan.length) {
    const [extra] = await pool.query<RowDataPacket[]>(
      `SELECT id, REPLACE(placa, '-', '') AS placa, fecha, empresa, manifiesto, remision, anulado FROM cuadro_viajes WHERE id IN (${faltan.map(() => "?").join(",")})`,
      faltan,
    );
    for (const v of extra)
      viajes.push({
        id: Number(v.id),
        placa: String(v.placa),
        fecha: dia(v.fecha)!,
        empresa: String(v.empresa ?? ""),
        manifiesto: v.manifiesto ?? null,
        remision: v.remision ?? null,
        anulado: !!v.anulado,
      });
  }
  return { tramos, viajes };
}

/** Indices para usar sugerirVuelta / candidatosVuelta desde fuera. */
export const indicesRevision = indices;

/** Los casos para revisar, sin los marcados "esta bien asi". */
export async function revisarAnticipos(): Promise<CasoRevision[]> {
  const { tramos, viajes } = await cargarDatosRevision();
  const [ok] = await pool.query<RowDataPacket[]>("SELECT clave FROM anticipos_revision_ok");
  return casosRevision(tramos, viajes, hoyColombia(), new Set(ok.map((r) => String(r.clave))));
}

/** Marca un caso como "esta bien asi" (no vuelve a salir mientras no cambie). */
export async function marcarRevisado(clave: unknown, usuarioId: number | null): Promise<void> {
  const c = String(clave ?? "").trim();
  if (!/^[A-Z_]+:[0-9,:]+$/.test(c) || c.length > 120) throw new ErrorCuadro("Caso no valido.");
  await pool.query("INSERT IGNORE INTO anticipos_revision_ok (clave, usuarioId) VALUES (?, ?)", [c, usuarioId]);
}
