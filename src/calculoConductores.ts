/**
 * Cuentas de viaje y liquidacion de conductores, sin base de datos (se
 * prueba en calculoConductores.test.ts con las hojas de "cuentas de viaje" y
 * el cuadro SWK-973).
 *
 * - Producido conductor: lo que vale el viaje para el conductor, segun la
 *   matriz de fletes conductor (aparte de la de la empresa y mas baja): por
 *   tonelada (valor x toneladas reales) o fijo por viaje, con el valor vigente
 *   en la fecha del viaje. Sobre el sale el % del conductor (4 % salarial, que
 *   genera prestaciones, y 5 % de viaticos, que no). INTEGRO: un valor por
 *   viaje que se le paga completo (los urbanos, que con el % quedarian muy
 *   bajos); no va al %.
 * - Cuenta de viaje (la hoja que llena el conductor): lo que recibio (anticipo
 *   de la bomba y transferencia) y lo que gasto por concepto. El saldo es
 *   gastos - recibido: positivo, la empresa le debe al conductor; negativo, el
 *   conductor debe (el "rojo" de la hoja).
 * - Prestamos al conductor: un monto con su saldo; cada mes se decide si se
 *   descuenta y cuanto.
 * - Liquidacion del mes: lo de la nomina (sueldo, % y aportes) + el saldo de
 *   las cuentas de viaje - lo que se descuenta de los prestamos.
 */

import { pagoProducido } from "./calculoNomina";

/**
 * Dia de cierre de las cuentas de los conductores: el "mes" de un conductor
 * va del dia siguiente al cierre del mes anterior hasta el cierre de este (con
 * 26: noviembre = del 27 de octubre al 26 de noviembre). Asi los viajes de los
 * ultimos dias del mes no quedan por fuera de ninguna liquidacion.
 */
export const DIA_CORTE = 26;

/** El mes anterior ("AAAA-MM"). */
const mesAnterior = (mes: string) => {
  const [a, m] = mes.split("-").map(Number);
  return m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, "0")}`;
};

/** Fechas del periodo de las cuentas de los conductores de un mes ("AAAA-MM"). */
export function periodoConductores(mes: string): { desde: string; hasta: string } {
  return { desde: `${mesAnterior(mes)}-${DIA_CORTE + 1}`, hasta: `${mes}-${DIA_CORTE}` };
}

/**
 * Si un viaje entra al producido de la nomina del mes `mes` (su periodo de
 * producido va de `desde` a `hasta`): solo si en Cuentas conductores tambien
 * es de ese mes, asi la nomina y la Liquidacion de conductores cuentan los
 * mismos viajes. Los que se movieron de mes ("Quitar de este mes" / "Traer
 * viajes del cierre") van con el mes al que se movieron; los demas, por su
 * fecha dentro del periodo y del corte (del 27 al 26). Antes la nomina contaba
 * otra vez un viaje ya pagado el mes anterior, y los del 27 en adelante
 * entraban a la nomina de este mes y a la liquidacion del siguiente.
 */
export function entraAlProducido(fecha: string, mesMovido: string | null, desde: string, hasta: string, mes: string): boolean {
  if (mesMovido) return mesMovido === mes;
  return fecha >= desde && fecha <= hasta && mesConductores(fecha) === mes;
}

/** El mes de las cuentas de los conductores al que pertenece un viaje (despues del cierre, el siguiente). */
export function mesConductores(fecha: string): string {
  const [a, m, d] = fecha.slice(0, 10).split("-").map(Number);
  if (d <= DIA_CORTE) return fecha.slice(0, 7);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
}

/** El mes siguiente ("AAAA-MM"). */
const mesSiguiente = (mes: string) => {
  const [a, m] = mes.split("-").map(Number);
  return m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, "0")}`;
};

/**
 * Meses de las cuentas de los conductores en que puede contar un viaje: el
 * suyo (por la fecha) y los dos vecinos. Para los viajes del cierre: el que ya
 * se liquido el mes anterior (antes del corte del 27 al 26) o el que se quiere
 * pagar en el mes siguiente.
 */
export function mesesDelViaje(fecha: string): { anterior: string; suyo: string; siguiente: string } {
  const suyo = mesConductores(fecha);
  return { anterior: mesAnterior(suyo), suyo, siguiente: mesSiguiente(suyo) };
}

/**
 * Por que no se puede pasar un viaje de la liquidacion de `desde` a la de
 * `hasta` (null si se puede): la de donde sale no puede estar liquidada
 * (cambiaria lo pagado); la de destino tampoco, salvo que sea un mes anterior
 * (se marca que ya se pago ahi: su liquidacion es una foto y no cambia).
 */
export function problemaAlMover(desde: string, hasta: string, liquidadas: Set<string>): string | null {
  if (desde === hasta) return null;
  if (liquidadas.has(desde)) return `La liquidacion de ${desde} de este conductor ya esta hecha: quitala primero para sacar este viaje.`;
  if (liquidadas.has(hasta) && hasta > desde) return `La liquidacion de ${hasta} de este conductor ya esta hecha: quitala primero para pasarle este viaje.`;
  return null;
}

/** Centavos exactos. */
const c2 = (v: number) => Math.round(v * 100 + Number.EPSILON) / 100;
/** Suma a centavos. */
const suma = (xs: number[]) => c2(xs.reduce((s, x) => s + x, 0));

/**
 * Parte un valor segun unos pesos (porcentajes o cualquier proporcion), a
 * centavos; el redondeo lo absorbe el de mayor peso. Sin pesos positivos, todo
 * va al primero.
 */
export function partirValor(total: number, pesos: number[]): number[] {
  if (!pesos.length) return [];
  const positivos = pesos.map((p) => Math.max(0, p));
  const s = positivos.reduce((a, b) => a + b, 0);
  const fracciones = s > 0 ? positivos.map((p) => p / s) : positivos.map((_, i) => (i === 0 ? 1 : 0));
  const r = fracciones.map((f) => c2(total * f));
  const mayor = fracciones.indexOf(Math.max(...fracciones));
  r[mayor] = c2(r[mayor] + c2(total - suma(r)));
  return r;
}

/** Conceptos de gasto de la hoja de cuenta de viaje, en su orden. */
export const CONCEPTOS = [
  ["acpm", "ACPM"],
  ["peajes", "Peajes"],
  ["cargue", "Cargue"],
  ["descargue", "Descargue"],
  ["parqueo", "Parqueo"],
  ["llantas", "Llantas"],
  ["lavada", "Lavada"],
  ["comision", "Comision"],
  ["engrase", "Engrase"],
  ["propinas", "Propinas"],
  ["arreglos", "Arreglos"],
  ["accesorios", "Accesorios"],
  ["otros", "Otros"],
] as const;
export type Concepto = (typeof CONCEPTOS)[number][0];
export type GastosCuenta = Record<Concepto, number>;

/** Tipos de flete conductor. */
export type TipoFleteConductor = "TON" | "FIJO" | "INTEGRO";
/** El tipo de un texto (de la base o del Excel): por defecto TON. */
export const tipoFleteConductor = (t: unknown): TipoFleteConductor => {
  const x = String(t ?? "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return x === "FIJO" ? "FIJO" : x === "INTEGRO" ? "INTEGRO" : "TON";
};

/**
 * Lo maximo que puede valer una tonelada para el conductor. Los valores por
 * tonelada van de 90.000 a 100.000; 4.300.000 "por tonelada" es el valor del
 * viaje mal marcado y da producidos absurdos (4,3 millones x 33 toneladas).
 */
export const MAX_FLETE_TON = 1_000_000;

/** Por que un flete conductor no se puede guardar (null si esta bien). */
export function errorFleteConductor(valor: number, tipo: TipoFleteConductor): string | null {
  if (tipo === "TON" && valor > MAX_FLETE_TON)
    return `Por tonelada no puede pasar de ${MAX_FLETE_TON.toLocaleString("es-CO")}: ${valor.toLocaleString("es-CO")} parece el valor del viaje. Elige "Fijo por viaje".`;
  return null;
}

/** El tipo de un flete del Excel: el de su columna TIPO o, si viene vacia, por el valor (un valor de viaje es fijo). */
export function tipoDelExcel(t: unknown, valor: number): TipoFleteConductor {
  const x = String(t ?? "").trim();
  if (!x) return valor > MAX_FLETE_TON ? "FIJO" : "TON";
  return tipoFleteConductor(x);
}

/**
 * Manifiestos consolidados (un viaje con varios clientes: en el Cuadro pagos
 * una fila por cliente con el mismo manifiesto y placa): para el conductor es
 * un solo viaje. Entre las filas de cada manifiesto, la del mayor producido
 * conductor lo conserva y las demas quedan en 0 (salvo las que tienen el
 * producido escrito a mano en su cuenta de viaje). Antes cada fila sumaba un
 * flete conductor completo. Devuelve los ids de las filas que quedan en 0.
 */
export function filasConsolidadas(
  viajes: ReadonlyArray<{ cuadroViajeId: number; manifiesto: string | null; placa: string; producido: number | null; producidoManual: boolean }>,
): Set<number> {
  const grupos = new Map<string, typeof viajes>();
  for (const v of viajes) {
    const m = (v.manifiesto ?? "").trim();
    if (!m) continue;
    const k = `${m}|${v.placa.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
    grupos.set(k, [...(grupos.get(k) ?? []), v]);
  }
  const enCero = new Set<number>();
  for (const g of grupos.values()) {
    if (g.length < 2) continue;
    // La que cuenta: la de mayor producido (a igual valor, la primera).
    const mayor = g.reduce((a, b) => ((b.producido ?? -1) > (a.producido ?? -1) ? b : a));
    for (const v of g) if (v !== mayor && !v.producidoManual) enCero.add(v.cuadroViajeId);
  }
  return enCero;
}

/** Un valor de la matriz de fletes conductor desde una fecha. */
export interface FleteConductor {
  tarifaFleteId: number;
  valor: number;
  /** TON: por tonelada; FIJO: por viaje (va al %); INTEGRO: por viaje, se le paga completo. */
  tipo: TipoFleteConductor;
  desde: string;
}

/** El flete conductor vigente de una tarifa en una fecha (el ultimo que empezo antes o ese dia). */
export function fleteConductorEn(fletes: FleteConductor[], tarifaFleteId: number | null, fecha: string): FleteConductor | null {
  if (!tarifaFleteId) return null;
  return fletes.filter((f) => f.tarifaFleteId === tarifaFleteId && f.desde <= fecha).sort((a, b) => b.desde.localeCompare(a.desde))[0] ?? null;
}

/**
 * Tarifa con que se saca el flete conductor de un viaje que no tiene tarifa
 * en el Cuadro (flete traido del Excel o sin elegir): la que el Cuadro deduce
 * exacta o, si quedan varias posibles y todas tienen el mismo flete conductor
 * en esa fecha (por ejemplo las urbanas de un cliente), la primera. null si
 * no hay forma de saberlo.
 */
export function tarifaConductorDeducida(fecha: string, exacta: number | null, posibles: number[], fletes: FleteConductor[]): number | null {
  if (exacta) return exacta;
  if (!posibles.length) return null;
  const valores = posibles.map((id) => fleteConductorEn(fletes, id, fecha));
  if (valores.some((v) => !v)) return null;
  const mismo = valores.every((v) => v!.valor === valores[0]!.valor && v!.tipo === valores[0]!.tipo);
  return mismo ? posibles[0] : null;
}

/**
 * Producido conductor de un viaje: el escrito a mano (si lo hay) o el de la
 * matriz (por tonelada: valor x toneladas reales; fijo: el valor). null si no
 * hay valor (sin tarifa en la matriz o sin peso).
 */
export function producidoConductor(
  viaje: { fecha: string; tarifaFleteId: number | null; pesoKg: number | null },
  fletes: FleteConductor[],
  manual: number | null = null,
): number | null {
  if (manual !== null && manual !== undefined) return c2(manual);
  const f = fleteConductorEn(fletes, viaje.tarifaFleteId, viaje.fecha);
  if (!f) return null;
  if (f.tipo === "FIJO" || f.tipo === "INTEGRO") return c2(f.valor);
  if (!viaje.pesoKg) return null;
  return c2((f.valor * viaje.pesoKg) / 1000);
}

/** true si el flete conductor del viaje es INTEGRO (se le paga completo, sin %). */
export function esIntegro(viaje: { fecha: string; tarifaFleteId: number | null }, fletes: FleteConductor[]): boolean {
  return fleteConductorEn(fletes, viaje.tarifaFleteId, viaje.fecha)?.tipo === "INTEGRO";
}

/** Total de los gastos de una cuenta de viaje. */
export const totalGastos = (g: Partial<GastosCuenta>) => suma(CONCEPTOS.map(([k]) => Number(g[k] ?? 0)));

/**
 * Saldo de una cuenta de viaje con el conductor: gastos - lo que recibio
 * (anticipo + transferencia). Positivo: la empresa le debe; negativo: el
 * conductor debe (el "rojo").
 */
export const saldoCuenta = (gastos: number, recibido: number) => c2(gastos - recibido);

/**
 * El gasto de la nomina del conductor con el rojo de sus viajes (como el
 * "sueldo" del cuadro SWK-973: % + rojo + sueldo): a cada vehiculo le toca su
 * parte del costo (por el reparto) mas el rojo de los viajes que hizo en el.
 * El rojo es un adelanto del sueldo (negativo: recibio de mas) o un reembolso
 * (positivo: puso de su bolsillo); el viaje queda cargando lo que recibio.
 * Devuelve el valor de cada vehiculo (en pesos, suman el gasto), o null si no
 * se puede (algun vehiculo quedaria en cero o negativo): entonces la nomina va
 * sin el rojo y los viajes siguen cargando sus gastos, como antes.
 */
export function nominaConRojo(
  general: number,
  reparto: Array<{ vehiculoId: number; porcentaje: number }>,
  rojos: Map<number, number>,
): { monto: number; vehiculos: Array<{ vehiculoId: number; valor: number }> } | null {
  if (general <= 0 || !reparto.length) return null;
  const valores = new Map<number, number>();
  // La parte del costo de cada vehiculo; el redondeo lo absorbe el de mayor porcentaje.
  const mayor = reparto.reduce((a, b) => (b.porcentaje > a.porcentaje ? b : a));
  for (const r of reparto) valores.set(r.vehiculoId, c2((general * r.porcentaje) / 100));
  const diferencia = c2(general - [...valores.values()].reduce((s, v) => s + v, 0));
  valores.set(mayor.vehiculoId, c2(valores.get(mayor.vehiculoId)! + diferencia));
  for (const [vehiculoId, rojo] of rojos) valores.set(vehiculoId, c2((valores.get(vehiculoId) ?? 0) + rojo));
  const vehiculos = [...valores].map(([vehiculoId, valor]) => ({ vehiculoId, valor }));
  if (vehiculos.some((v) => v.valor <= 0)) return null;
  return { monto: suma(vehiculos.map((v) => v.valor)), vehiculos };
}

/** Saldo de un prestamo: el monto menos lo descontado. */
export const saldoPrestamo = (monto: number, descuentos: number[]) => c2(monto - suma(descuentos));

/** Lo de la nomina del conductor que entra a su liquidacion (null si aun no hay nomina del mes). */
export interface NominaConductor {
  /** Basico + auxilio + % salarial + viaticos. */
  devengado: number;
  /** Salud y pension del conductor. */
  deducciones: number;
  /** Devengado - deducciones. */
  neto: number;
}

/** La liquidacion de un conductor en el mes. */
export interface LiquidacionConductor {
  viajes: number;
  /** Suma del producido conductor de sus viajes que van al % (sin los que no tienen valor). */
  producido: number;
  /** Suma de los viajes integros: se le pagan completos. */
  integro: number;
  viajesSinProducido: number;
  /** % salarial y de viaticos sobre el producido conductor, mas los integros (en la proporcion de los %). */
  salarial: number;
  viaticos: number;
  /** Suma de los saldos de sus cuentas de viaje (positivo: se le debe). */
  saldoCuentas: number;
  viajesSinCuenta: number;
  /** Lo que se le descuenta de prestamos este mes. */
  prestamos: number;
  /** Neto de la nomina (null si no hay nomina del mes). */
  netoNomina: number | null;
  /** Neto de la nomina + saldo de las cuentas - prestamos. */
  totalAPagar: number | null;
}

/**
 * Liquidacion del conductor en el mes: el % sobre el producido conductor de
 * sus viajes (que la nomina paga con el sueldo), el saldo de sus cuentas de
 * viaje y lo que se descuenta de prestamos. El total a pagar es el neto de la
 * nomina + el saldo de las cuentas - los prestamos.
 */
export function liquidarConductor(e: {
  viajes: Array<{ producido: number | null; saldo: number | null; integro?: boolean }>;
  pctSalarial: number;
  pctViaticos: number;
  nomina: NominaConductor | null;
  prestamos: number;
}): LiquidacionConductor {
  const conProducido = e.viajes.filter((v) => v.producido !== null);
  const producido = suma(conProducido.filter((v) => !v.integro).map((v) => v.producido!));
  const integro = suma(conProducido.filter((v) => v.integro).map((v) => v.producido!));
  const pago = pagoProducido(producido, integro, e.pctSalarial, e.pctViaticos);
  const saldoCuentas = suma(e.viajes.filter((v) => v.saldo !== null).map((v) => v.saldo!));
  const netoNomina = e.nomina ? c2(e.nomina.neto) : null;
  return {
    viajes: e.viajes.length,
    producido,
    integro,
    viajesSinProducido: e.viajes.length - conProducido.length,
    salarial: pago.variable,
    viaticos: pago.viaticos,
    saldoCuentas,
    viajesSinCuenta: e.viajes.filter((v) => v.saldo === null).length,
    prestamos: c2(e.prestamos),
    netoNomina,
    totalAPagar: netoNomina === null ? null : c2(netoNomina + saldoCuentas - e.prestamos),
  };
}

/** Texto comparable de un nombre de tarifa (sin tildes ni signos, en mayuscula). */
export const nombreComparable = (t: unknown) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
