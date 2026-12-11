/**
 * "Plata que saco": todo lo que le salio a un socio (o a los duenos de un
 * carro) en un rango de fechas, movimiento por movimiento, para responderle a
 * un socio que pregunta cuanto ha sacado. Sale de:
 *
 * - Viajes pagados al dueno: el saldo de cada viaje de la flota propia, por su
 *   fecha de pago al dueno (Liquidacion de viajes), como en el fondo del carro.
 *   No en los carros en sociedad con MAURICIO: en esos cuentan las
 *   liquidaciones a duenos registradas a mano (igual que el reparto).
 * - Liquidaciones a duenos (carros en sociedad con MAURICIO): lo pagado en cada
 *   liquidacion, repartido entre sus carros segun el saldo de sus viajes.
 * - Pagos de su cuenta (Reparto a socios > Socios). Un pago negativo es lo
 *   que el socio devolvio.
 * - Prestamos y adelantos (Gastos > Deudas de socios, tipo PRESTAMO).
 * - Gastos propios (los del libro de gastos que van al socio); los ingresos
 *   restan.
 *
 * Por socio: lo de los carros va por su participacion en la fecha de cada
 * movimiento (50 % de un viaje de un carro en sociedad). Por carro: solo lo
 * del carro (viajes, liquidaciones y la parte del carro en los prestamos); los
 * pagos de la cuenta y los gastos propios son del socio, no de un carro.
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia, ErrorCuadro } from "./cuadro";
import { rentabilidad } from "./rentabilidad";
import { liquidadoPorVehiculo } from "./calculoUtilidades";

/** De donde salio la plata. */
export type TipoSalida = "VIAJE" | "LIQUIDACION" | "PAGO_CUENTA" | "PRESTAMO" | "GASTO_PROPIO";

/** Nombre en pantalla de cada tipo, en el orden de los totales. */
export const NOMBRE_SALIDA: Record<TipoSalida, string> = {
  VIAJE: "Viajes pagados al dueño",
  LIQUIDACION: "Liquidaciones a dueños",
  PAGO_CUENTA: "Pagos de su cuenta",
  PRESTAMO: "Préstamos y adelantos",
  GASTO_PROPIO: "Gastos propios",
};

/** Un movimiento: plata que le salio al socio o por el carro. */
export interface SalidaSocio {
  fecha: string;
  tipo: TipoSalida;
  placa: string | null;
  detalle: string;
  /** Lo que le toca (con su participacion si es por socio). */
  valor: number;
  /** El valor completo del movimiento (si se aplico una participacion menor al 100 %). */
  valorCompleto: number | null;
  /** Participacion aplicada (%), si no es el 100 %. */
  porcentaje: number | null;
  soporteUrl: string | null;
}

/** Resultado: los movimientos en orden de fecha y los totales. */
export interface PlataSacada {
  desde: string;
  hasta: string;
  movimientos: SalidaSocio[];
  totales: Array<{ tipo: TipoSalida; nombre: string; cantidad: number; valor: number }>;
  total: number;
}

/** Datos de entrada (ya leidos de la base). */
export interface DatosPlataSacada {
  viajes: Array<{
    vehiculoId: number;
    placa: string;
    fechaPago: string;
    fechaViaje: string;
    saldo: number;
    remision: string | null;
    manifiesto: string | null;
    cliente: string | null;
  }>;
  liquidaciones: Array<{ id: number; fecha: string; nombre: string; pagado: number; filas: Array<{ placa: string; saldo: number }> }>;
  pagos: Array<{ socioId: number; fecha: string; monto: number; nota: string | null; soporteUrl: string | null }>;
  prestamos: Array<{ socioId: number; fecha: string; monto: number; descripcion: string; partes: Array<{ vehiculoId: number; monto: number }> }>;
  gastosPropios: Array<{ socioId: number; fecha: string; monto: number; descripcion: string; categoria: string; soporteUrl: string | null }>;
  participaciones: Array<{ vehiculoId: number; socioId: number; porcentaje: number; desde: string; hasta: string | null }>;
  socios: Map<number, string>;
  placas: Map<number, string>;
  /** Placa (sin guion ni espacios) -> vehiculo. */
  vehiculoDePlaca: (placa: string) => number | undefined;
}

/** Redondea a centavos. */
const r2 = (v: number) => Math.round(v * 100) / 100;
/** "AAAA-MM-DD" -> "DD/MM/AAAA". */
const ddmm = (f: string) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;

/** Los duenos del carro en una fecha, con su porcentaje. */
function duenosEn(d: DatosPlataSacada, vehiculoId: number, fecha: string) {
  return d.participaciones.filter((p) => p.vehiculoId === vehiculoId && p.desde <= fecha && (!p.hasta || p.hasta >= fecha));
}

/** El carro esta en sociedad con MAURICIO en esa fecha (cuentan las liquidaciones a mano, no los viajes pagados). */
export function enSociedadConMauricio(d: DatosPlataSacada, vehiculoId: number, fecha: string): boolean {
  const duenos = duenosEn(d, vehiculoId, fecha);
  return new Set(duenos.map((p) => p.socioId)).size > 1 && duenos.some((p) => /^MAURICIO/i.test(d.socios.get(p.socioId) ?? ""));
}

/**
 * Arma la plata que saco un socio (socioId) o la de los duenos de un carro
 * (vehiculoId) entre desde y hasta (incluidos).
 */
export function armarPlataSacada(d: DatosPlataSacada, filtro: { socioId?: number; vehiculoId?: number }, desde: string, hasta: string): PlataSacada {
  const enRango = (f: string) => f >= desde && f <= hasta;
  const movimientos: SalidaSocio[] = [];
  /** Lo que le toca al filtro de un valor de un carro en una fecha: null si no le toca nada. */
  const parteDe = (vehiculoId: number, fecha: string): number | null => {
    if (filtro.vehiculoId !== undefined) return vehiculoId === filtro.vehiculoId ? 100 : null;
    const suya = duenosEn(d, vehiculoId, fecha)
      .filter((p) => p.socioId === filtro.socioId)
      .reduce((t, p) => t + p.porcentaje, 0);
    return suya > 0 ? suya : null;
  };
  const agregar = (m: Omit<SalidaSocio, "valor" | "valorCompleto" | "porcentaje">, valor: number, pct: number) =>
    movimientos.push({
      ...m,
      valor: r2((valor * pct) / 100),
      valorCompleto: pct < 100 ? r2(valor) : null,
      porcentaje: pct < 100 ? pct : null,
    });

  for (const v of d.viajes) {
    if (!enRango(v.fechaPago) || !v.saldo || enSociedadConMauricio(d, v.vehiculoId, v.fechaPago)) continue;
    const pct = parteDe(v.vehiculoId, v.fechaPago);
    if (pct === null) continue;
    const detalle = [
      v.remision ? `Remisión ${v.remision}` : null,
      v.manifiesto ? `Manifiesto ${v.manifiesto}` : null,
      v.cliente,
      `viaje del ${ddmm(v.fechaViaje)}`,
    ]
      .filter(Boolean)
      .join(" · ");
    agregar({ fecha: v.fechaPago, tipo: "VIAJE", placa: v.placa, detalle, soporteUrl: null }, v.saldo, pct);
  }

  for (const l of d.liquidaciones) {
    if (!enRango(l.fecha)) continue;
    for (const [vehiculoId, valor] of liquidadoPorVehiculo([l], d.vehiculoDePlaca)) {
      if (!valor || !enSociedadConMauricio(d, vehiculoId, l.fecha)) continue;
      const pct = parteDe(vehiculoId, l.fecha);
      if (pct === null) continue;
      agregar(
        { fecha: l.fecha, tipo: "LIQUIDACION", placa: d.placas.get(vehiculoId) ?? null, detalle: `Liquidación a dueños ${l.nombre}`, soporteUrl: null },
        valor,
        pct,
      );
    }
  }

  for (const p of d.prestamos) {
    if (!enRango(p.fecha)) continue;
    if (filtro.socioId !== undefined) {
      if (p.socioId !== filtro.socioId) continue;
      const placas = p.partes.map((x) => d.placas.get(x.vehiculoId)).filter(Boolean);
      agregar({ fecha: p.fecha, tipo: "PRESTAMO", placa: placas.length === 1 ? placas[0]! : null, detalle: p.descripcion, soporteUrl: null }, p.monto, 100);
    } else {
      const parte = p.partes.find((x) => x.vehiculoId === filtro.vehiculoId);
      if (!parte) continue;
      const socio = d.socios.get(p.socioId) ?? "";
      agregar(
        { fecha: p.fecha, tipo: "PRESTAMO", placa: d.placas.get(parte.vehiculoId) ?? null, detalle: `${p.descripcion} (${socio})`, soporteUrl: null },
        parte.monto,
        100,
      );
    }
  }

  // Lo que es del socio y no de un carro: solo por socio.
  if (filtro.socioId !== undefined) {
    for (const p of d.pagos) {
      if (p.socioId !== filtro.socioId || !enRango(p.fecha)) continue;
      agregar({ fecha: p.fecha, tipo: "PAGO_CUENTA", placa: null, detalle: p.nota || "Pago de su cuenta", soporteUrl: p.soporteUrl }, p.monto, 100);
    }
    for (const g of d.gastosPropios) {
      if (g.socioId !== filtro.socioId || !enRango(g.fecha)) continue;
      agregar({ fecha: g.fecha, tipo: "GASTO_PROPIO", placa: null, detalle: `${g.descripcion} (${g.categoria})`, soporteUrl: g.soporteUrl }, g.monto, 100);
    }
  }

  const orden = Object.keys(NOMBRE_SALIDA) as TipoSalida[];
  movimientos.sort((a, b) => a.fecha.localeCompare(b.fecha) || orden.indexOf(a.tipo) - orden.indexOf(b.tipo) || (a.placa ?? "").localeCompare(b.placa ?? ""));
  const totales = orden
    .map((tipo) => {
      const suyos = movimientos.filter((m) => m.tipo === tipo);
      return { tipo, nombre: NOMBRE_SALIDA[tipo], cantidad: suyos.length, valor: r2(suyos.reduce((t, m) => t + m.valor, 0)) };
    })
    .filter((t) => t.cantidad > 0);
  return { desde, hasta, movimientos, totales, total: r2(totales.reduce((t, x) => t + x.valor, 0)) };
}

/** Fecha "AAAA-MM-DD" valida o error. */
function fechaValida(v: unknown, que: string): string {
  const f = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) throw new ErrorCuadro(`Escribe la fecha ${que}.`);
  return f;
}

/** Placa sin guion ni espacios, en mayusculas (SZX-826 -> SZX826). */
const placaClave = (p: string) => p.replace(/[^A-Z0-9]/gi, "").toUpperCase();

/** Lee todo de la base y arma la plata que saco un socio o los duenos de un carro. */
export async function plataSacada(filtro: { socioId?: number; vehiculoId?: number }, desdeTexto: unknown, hastaTexto: unknown): Promise<PlataSacada> {
  const desde = fechaValida(desdeTexto, "desde");
  const hasta = fechaValida(hastaTexto, "hasta");
  if (desde > hasta) throw new ErrorCuadro("La fecha desde va antes de la fecha hasta.");
  if (!filtro.socioId && !filtro.vehiculoId) throw new ErrorCuadro("Elige el socio o el carro.");
  const [flota] = await pool.query<RowDataPacket[]>("SELECT id, placa FROM vehiculos WHERE eliminado = 0 AND empresa IS NOT NULL");
  const porPlaca = new Map(flota.map((v) => [placaClave(String(v.placa)), v.id as number]));
  const placas = new Map(flota.map((v) => [v.id as number, String(v.placa)]));
  const [socios] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM socios");
  const [partes] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, socioId, porcentaje, desde, hasta FROM participaciones");
  const [liqs] = await pool.query<RowDataPacket[]>("SELECT id, fecha, nombre, pagado, filas FROM liquidaciones_duenos WHERE fecha BETWEEN ? AND ?", [
    desde,
    hasta,
  ]);
  const [pagos] = await pool.query<RowDataPacket[]>("SELECT socioId, fecha, monto, nota, soporteUrl FROM pagos_socios WHERE fecha BETWEEN ? AND ?", [
    desde,
    hasta,
  ]);
  const [deudas] = await pool.query<RowDataPacket[]>(
    "SELECT id, socioId, fecha, monto, descripcion FROM deudas_socios WHERE tipo = 'PRESTAMO' AND anulada = 0 AND fecha BETWEEN ? AND ?",
    [desde, hasta],
  );
  const [partesDeuda] = deudas.length
    ? await pool.query<RowDataPacket[]>("SELECT deudaId, vehiculoId, monto FROM deudas_socios_vehiculos WHERE deudaId IN (?)", [deudas.map((x) => x.id)])
    : [[] as RowDataPacket[]];
  const [propios] = await pool.query<RowDataPacket[]>(
    `SELECT r.socioId, r.fecha, CASE WHEN g.tipo = 'INGRESO' THEN -r.monto ELSE r.monto END AS monto, g.descripcion, g.categoria, g.soporteUrl
       FROM gastos_reparto r JOIN gastos g ON g.id = r.gastoId
      WHERE g.anulado = 0 AND r.socioId IS NOT NULL AND r.fecha BETWEEN ? AND ?`,
    [desde, hasta],
  );
  const filasRent = await rentabilidad.listar();
  const viajes: DatosPlataSacada["viajes"] = [];
  for (const f of filasRent) {
    const id = porPlaca.get(placaClave(f.placa));
    if (!id || !f.fechaPagoBeneficiario || f.fechaPagoBeneficiario < desde || f.fechaPagoBeneficiario > hasta) continue;
    viajes.push({
      vehiculoId: id,
      placa: placas.get(id) ?? f.placa,
      fechaPago: f.fechaPagoBeneficiario,
      fechaViaje: f.fecha,
      saldo: f.saldoBeneficiario,
      remision: f.remision ?? null,
      manifiesto: f.manifiesto ?? null,
      cliente: f.empresa ?? null,
    });
  }
  const json = <T>(v: unknown, defecto: T): T => {
    try {
      return typeof v === "string" ? (JSON.parse(v) as T) : ((v as T) ?? defecto);
    } catch {
      return defecto;
    }
  };
  return armarPlataSacada(
    {
      viajes,
      liquidaciones: liqs.map((l) => ({
        id: l.id as number,
        fecha: dia(l.fecha)!,
        nombre: String(l.nombre),
        pagado: Number(l.pagado),
        filas: json<Array<{ placa: string; saldo: number }>>(l.filas, []).map((f) => ({ placa: String(f.placa), saldo: Number(f.saldo) })),
      })),
      pagos: pagos.map((p) => ({
        socioId: p.socioId as number,
        fecha: dia(p.fecha)!,
        monto: Number(p.monto),
        nota: p.nota ?? null,
        soporteUrl: p.soporteUrl ?? null,
      })),
      prestamos: deudas.map((x) => ({
        socioId: x.socioId as number,
        fecha: dia(x.fecha)!,
        monto: Number(x.monto),
        descripcion: String(x.descripcion),
        partes: partesDeuda.filter((p) => p.deudaId === x.id).map((p) => ({ vehiculoId: p.vehiculoId as number, monto: Number(p.monto) })),
      })),
      gastosPropios: propios.map((g) => ({
        socioId: g.socioId as number,
        fecha: dia(g.fecha)!,
        monto: Number(g.monto),
        descripcion: String(g.descripcion),
        categoria: String(g.categoria),
        soporteUrl: g.soporteUrl ?? null,
      })),
      participaciones: partes.map((p) => ({
        vehiculoId: p.vehiculoId as number,
        socioId: p.socioId as number,
        porcentaje: Number(p.porcentaje),
        desde: dia(p.desde)!,
        hasta: dia(p.hasta),
      })),
      socios: new Map(socios.map((s) => [s.id as number, String(s.nombre)])),
      placas,
      vehiculoDePlaca: (p) => porPlaca.get(placaClave(p)),
    },
    filtro,
    desde,
    hasta,
  );
}
