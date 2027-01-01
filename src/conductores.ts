/**
 * Modulo Cuentas vehiculos: matriz de fletes conductor, cuentas de viaje, prestamos
 * y liquidacion de los conductores (el calculo esta en calculoConductores.ts).
 * Solo lo ven el rol total y M&C; M&C solo los vehiculos de su flota y los
 * marcados para todos (vehiculos.visibleTodos, como el XGJ-197, al que le
 * hacen cuentas todos los socios), con el conductor que los maneja.
 *
 * - Matriz de fletes conductor: un valor por tarifa de la matriz de fletes de
 *   la empresa (la misma tarifa con que se cobra el viaje), por tonelada,
 *   fijo o integro (fijo que se le paga completo, sin %), con su vigencia. Se
 *   ve solo en este modulo.
 * - Producido conductor de cada viaje de la flota propia: el de la matriz, o
 *   el escrito a mano en su cuenta de viaje. Es lo que la nomina usa como
 *   producido del conductor (4 % salarial y 5 % de viaticos).
 * - Cuenta de viaje: la hoja de gastos del conductor. El ACPM sale del
 *   combustible de los anticipos del viaje (se puede corregir). Al guardarla,
 *   sus gastos quedan en el libro de gastos como un gasto del vehiculo
 *   (categoria VEHICULO, origen CUENTA_VIAJE) en la fecha del viaje; en
 *   Utilidades ese viaje cuenta lo gastado y no el anticipo.
 * - Prestamos: monto, cuota sugerida y lo descontado cada mes (se decide mes
 *   a mes; se ve y se cambia igual aqui y en la nomina).
 * - Liquidacion del mes: neto de la nomina + saldo de las cuentas de viaje -
 *   prestamos descontados. Se marca pagada con su fecha.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia, ErrorCuadro, hoyColombia, mapear, SELECT_CUADRO, SQL_NO_RECONOCIDO } from "./cuadro";
import { cargarTarifas, clienteSoloUrbano, deducirConMatriz } from "./tarifasFlete";
import {
  mesConductores,
  mesesDelViaje,
  periodoConductores,
  problemaAlMover,
  CONCEPTOS,
  esIntegro,
  liquidarConductor,
  partirValor,
  nombreComparable,
  producidoConductor,
  saldoCuenta,
  saldoPrestamo,
  nominaConRojo,
  tarifaConductorDeducida,
  tipoFleteConductor,
  tipoDelExcel,
  filasConsolidadas,
  errorFleteConductor,
  totalGastos,
} from "./calculoConductores";
import type { Concepto, FleteConductor, TipoFleteConductor, GastosCuenta, LiquidacionConductor, NominaConductor } from "./calculoConductores";
import { finDeMes } from "./calculoUtilidades";
import { conductorDelViaje, diasPorVehiculo, nombreNormal, reconocerConductor } from "./calculoNomina";
import type { CalculoLinea, EmpleadoIdentidad } from "./calculoNomina";
import { gastos } from "./gastos";
import { mesesCerrados, repartidoEn } from "./proteccion";
import { viajesBloqueados } from "./proteccionMeses";
import type { EmpresaVehiculo } from "./roles";
import { sqlAcordadoTarifa, valorAcordadoDe } from "./valorAcordado";

/**
 * El flete del viaje como en el Cuadro pagos: fijo, o kilos (los facturados si
 * los hay) x tarifa + adicional. Con acuerdo de excedente, lo acordado (lo que
 * vale el viaje; ver src/excedentes.ts).
 */
function fleteEmpresa(f: RowDataPacket): number | null {
  const kilos = f.pesoFacturadoKg ?? f.pesoReal;
  const factura =
    f.tipoFlete === "FIJO"
      ? num(f.valorFijo)
      : kilos === null || kilos === undefined || f.tarifaKilo === null || f.tarifaKilo === undefined
        ? null
        : Math.round(Number(kilos) * Number(f.tarifaKilo)) + (num(f.fleteAdicional) ?? 0);
  const acordado = valorAcordadoDe({
    pesoKg: num(f.pesoReal),
    acordadoTarifa: f.acordadoTarifa ?? null,
    valorAcordadoManual: num(f.valorAcordadoManual),
    cruceExcedente: !!f.cruceExcedente,
    valorFlete: factura,
  });
  return acordado ?? factura;
}

/** Centavos exactos. */
const c2 = (v: number) => Math.round(v * 100 + Number.EPSILON) / 100;
/** Numero de la base (null si no hay). */
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Mes "AAAA-MM" valido. */
function mesDe(v: unknown): string {
  const m = String(v ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new ErrorCuadro("Elige el mes.");
  return m;
}

/** Valor en pesos >= 0 (vacio = null). */
function pesos(v: unknown, campo: string): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ErrorCuadro(`Revisa ${campo}.`);
  return c2(n);
}

/** Una tarifa de la matriz de la empresa con su flete conductor (vigente e historial). */
export interface TarifaConductor {
  tarifaFleteId: number;
  nombre: string;
  razonSocial: string | null;
  valorEmpresa: number | null;
  tipoEmpresa: string;
  vigente: { id: number; valor: number; tipo: TipoFleteConductor; desde: string } | null;
  historial: Array<{ id: number; valor: number; tipo: TipoFleteConductor; desde: string }>;
  /** Viajes de los ultimos 90 dias con esta tarifa (para saber cuales importan). */
  viajesRecientes: number;
}

/** Un viaje de la flota propia con su producido conductor y su cuenta de viaje. */
export interface ViajeConductor {
  cuadroViajeId: number;
  fecha: string;
  placa: string;
  vehiculoId: number | null;
  empresaVehiculo: EmpresaVehiculo;
  cliente: string;
  manifiesto: string | null;
  remision: string | null;
  remisionUrl: string | null;
  facturaUrl: string | null;
  pesoKg: number | null;
  tarifaFleteId: number | null;
  tarifa: string | null;
  /** true: el viaje no tiene tarifa en el Cuadro y la del flete conductor es la deducida (ver tarifaConductorDeducida). */
  tarifaDeducida: boolean;
  /** Mes de las cuentas de los conductores en que cuenta (el de su fecha, o al que se paso). */
  mesConductor: string;
  /** El mes al que se paso a mano (null si cuenta en el de su fecha). */
  mesMovido: string | null;
  notaMovido: string | null;
  /**
   * Empleado al que se le cuenta: quien manejo el viaje (Cuadro o manifiesto)
   * o, si no esta en Nomina, el asignado al vehiculo (null = de nadie).
   */
  empleadoId: number | null;
  conductor: string | null;
  /** Como se reconocio: por quien manejo o por la asignacion del vehiculo. */
  conductorPor: "conductor" | "vehiculo" | null;
  /** Quien manejo segun el viaje (puede no ser empleado). */
  conductorViaje: string | null;
  /** Por que no tiene conductor (null si tiene). */
  motivoSinConductor: string | null;
  /** El flete que cobra la empresa por el viaje (el del Cuadro pagos), para compararlo con lo del conductor. */
  flete: number | null;
  /** Producido conductor: de la matriz o escrito a mano (null = sin valor). */
  producido: number | null;
  producidoMatriz: number | null;
  producidoManual: boolean;
  /**
   * Fila de un manifiesto consolidado (varios clientes, una fila por cliente)
   * que no es la que cuenta: su producido conductor queda en 0 porque el viaje
   * se le cuenta una sola vez, en la fila con el mayor (filasConsolidadas).
   */
  consolidado: boolean;
  /**
   * Los otros clientes del mismo viaje (manifiesto consolidado): sus filas no se
   * muestran aparte y sus anticipos van sumados en esta (los gastos son del viaje).
   */
  otrosClientes?: Array<{ cuadroViajeId: number; cliente: string; remision: string | null }>;
  /** Flete conductor INTEGRO: se le paga completo (no va al %). */
  integro: boolean;
  /** El cliente ya pago la factura (fecha pago factura en el Cuadro): la fila va en verde. */
  pagadoCliente: boolean;
  /** Lo que recibio: anticipos de la bomba (efectivo + combustible), transferencia del Cuadro pagos y las del gerente. */
  efectivo: number;
  combustible: number;
  transferencia: number;
  /** Transferencias del gerente para completar el anticipo (no van al Cuadro pagos). */
  transferenciasGerente: Array<{ id: number; fecha: string; valor: number; nota: string | null }>;
  recibido: number;
  /** La cuenta de viaje (null = aun no se ha llenado). */
  cuenta:
    | (GastosCuenta & {
        id: number;
        acpmManual: boolean;
        otrosConcepto: string | null;
        nota: string | null;
        total: number;
        saldo: number;
        gastoId: number | null;
        /**
         * El rojo que paso a la nomina del conductor al liquidarlo (null: aun no).
         * Desde ahi el viaje carga lo que recibio el conductor y la nomina el rojo.
         */
        rojoLiquidado?: number | null;
      })
    | null;
}

/** Un prestamo a un empleado con su saldo y lo descontado por mes. */
export interface Prestamo {
  id: number;
  empleadoId: number;
  empleado: string;
  empresa: EmpresaVehiculo;
  fecha: string;
  monto: number;
  cuota: number | null;
  nota: string | null;
  descuentos: Array<{ mes: string; valor: number }>;
  saldo: number;
}

/** La liquidacion de un conductor en un mes. */
export interface LiquidacionMesConductor extends LiquidacionConductor {
  empleadoId: number;
  nombre: string;
  empresa: EmpresaVehiculo;
  pctSalarial: number;
  pctViaticos: number;
  /** Carros con la liquidacion del mes anterior hecha (0 = toda la del mes); vacio si no esta liquidado. */
  liquidadoAnterior?: number[];
  /**
   * Lo de la nomina que cubre el producido del mes. Si aun no hay nomina, el
   * calculo provisional (provisional: true, nominaId null): la liquidacion no
   * espera la nomina. null solo si faltan los parametros de nomina del ano.
   */
  nomina:
    | (NominaConductor & {
        nominaId: number | null;
        provisional: boolean;
        estado: string;
        desde: string;
        hasta: string;
        basico: number;
        auxilio: number;
        salud: number;
        pension: number;
      })
    | null;
  /**
   * Prestamos con saldo o con descuento este mes. nota: el concepto del
   * prestamo. debe: lo que queda debiendo al cerrar este mes (monto menos lo
   * descontado hasta este mes, incluido): va en la hoja como "DEBE".
   */
  prestamosDetalle: Array<{
    prestamoId: number;
    fecha: string;
    monto: number;
    saldo: number;
    cuota: number | null;
    descuento: number | null;
    nota?: string | null;
    debe?: number;
  }>;
  pagada: { fechaPago: string; total: number } | null;
  /** true: es la foto guardada al pagar (no se recalcula). */
  congelada?: boolean;
  /** Lo que se cargo a los vehiculos al liquidarlo (la nomina del conductor); null si no se cargo nada. */
  costoVehiculos?: number | null;
  /**
   * Manejo varios carros en el mes: su liquidacion por carro (cada dueno paga
   * lo de su carro). La nomina se parte como su costo en la nomina (lo del
   * producido segun lo que gano en cada carro y lo demas por dias) y el rojo
   * es el de los viajes de cada carro. Se liquida carro por carro.
   */
  partes?: ParteLiquidacion[];
  /** Placa de la liquidacion por carro en que se descontaron los prestamos del mes. */
  prestamosEn?: string | null;
  /** Por carro: cuantos carros van liquidados de cuantos. */
  parcial?: { liquidadas: number; de: number } | null;
}

/** Lo fijo de la nomina del conductor (no depende de los viajes): se reparte entre sus carros por dias. */
export interface FijosNomina {
  basico: number;
  auxilio: number;
  salud: number;
  pension: number;
  /** Lo demas del neto (ajustes): neto - variable - viaticos - basico - auxilio + salud + pension. */
  otros: number;
}

/** La liquidacion de un conductor en uno de sus carros del mes. */
export interface ParteLiquidacion extends Omit<LiquidacionMesConductor, "partes" | "prestamosEn" | "parcial"> {
  vehiculoId: number;
  placa: string;
  /** Dias que tuvo el carro en el periodo y su % del total de dias: asi se reparte lo fijo. */
  dias: number;
  porcentaje: number;
  /** Los viajes que se liquidan: los del carro con cuenta de viaje. */
  viajesIds: number[];
  /** Lo fijo del mes que le toca al carro (basico, auxilio, salud, pension y otros ajustes de la nomina). */
  fijos: FijosNomina;
  /** Carro de la otra empresa: solo paga los viajes que el conductor hizo en el. */
  otraEmpresa?: boolean;
}

/**
 * Los viajes de la flota propia (no anulados, sin reconocidos) entre dos fechas, con su cuenta.
 * Los del historial (Excel de pagos) cuentan desde la fecha desde la que se registran gastos.
 */
async function viajesEntre(desde: string, hasta: string, empresa: EmpresaVehiculo | null): Promise<ViajeConductor[]> {
  const [filas] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, c.fecha, c.placa, COALESCE(c.vehiculoId, v.id) AS vehiculoId, v.empresa AS empresaVehiculo, c.empresa AS cliente,
            c.manifiesto, c.remision, c.remisionUrl, c.facturaUrl, c.facturaFechaPago, COALESCE(c.pesoKg, 0) AS pesoKg, c.tarifaFleteId, tf.nombre AS tarifa,
            c.tipoFlete, c.valorFijo, c.tarifaKilo, c.pesoFacturadoKg, c.fleteAdicional, c.pesoKg AS pesoReal,
            c.cruceExcedente, c.valorAcordadoManual, ${sqlAcordadoTarifa("c")} AS acordadoTarifa,
            COALESCE(c.anticipoTransferencia, 0) AS transferencia,
            (SELECT COALESCE(SUM(a.efectivo), 0) FROM cuadro_anticipos a WHERE a.cuadroViajeId = c.id) AS efectivo,
            -- Viaje del historial (Excel de pagos) sin tanqueos: su anticipo de la bomba como combustible.
            COALESCE((SELECT SUM(a.combustible) FROM cuadro_anticipos a WHERE a.cuadroViajeId = c.id), IF(c.historico = 1, c.anticipoBombaHistorico, 0), 0) AS combustible,
            cv.id AS cuentaId, cv.producidoManual, cv.acpm, cv.peajes, cv.cargue, cv.descargue, cv.parqueo, cv.llantas, cv.lavada, cv.comision,
            cv.engrase, cv.propinas, cv.arreglos, cv.accesorios, cv.otros, cv.otrosConcepto, cv.nota, cv.gastoId, cv.rojoLiquidado,
            vm.mes AS mesMovido, vm.nota AS notaMovido,
            c.conductor AS conductorCuadro, c.conductorManifiesto, vj.conductorId AS conductorRndcId, co.cedula AS conductorCedula, co.nombre AS conductorNombre
       FROM cuadro_viajes c
       JOIN vehiculos v ON v.id = COALESCE(c.vehiculoId, (SELECT x.id FROM vehiculos x WHERE x.placa = c.placa AND x.eliminado = 0 LIMIT 1))
       LEFT JOIN tarifas_flete tf ON tf.id = c.tarifaFleteId
       LEFT JOIN cuentas_viaje cv ON cv.cuadroViajeId = c.id
       LEFT JOIN viajes vj ON vj.id = c.viajeId
       LEFT JOIN conductores co ON co.id = vj.conductorId
       LEFT JOIN viajes_mes_conductor vm ON vm.cuadroViajeId = c.id
      WHERE c.anulado = 0 AND (c.historico = 0 OR c.fecha >= (SELECT p.gastosDesde FROM parametros_empresa p WHERE p.id = 1)) AND ${SQL_NO_RECONOCIDO} AND c.fecha BETWEEN ? AND ?
        AND v.empresa IS NOT NULL ${empresa ? "AND (v.empresa = ? OR v.visibleTodos = 1)" : ""}
      ORDER BY c.fecha, c.placa, c.id`,
    empresa ? [desde, hasta, empresa] : [desde, hasta],
  );
  const fletes = await fletesConductor();
  // Los viajes sin tarifa en el Cuadro: la tarifa que se deduce para su flete conductor.
  const deducidas = await tarifasDeducidas(
    filas.filter((f) => !f.tarifaFleteId).map((f) => f.id),
    fletes,
  );
  // Transferencias del gerente de esos viajes.
  const ids = filas.map((f) => f.id);
  const [trs] = ids.length
    ? await pool.query<RowDataPacket[]>(
        "SELECT id, cuadroViajeId, fecha, valor, nota FROM transferencias_conductor WHERE cuadroViajeId IN (?) ORDER BY fecha, id",
        [ids],
      )
    : [[] as RowDataPacket[]];
  const [asig] = await pool.query<RowDataPacket[]>(`SELECT empleadoId, vehiculoId, desde, hasta FROM empleados_vehiculos`);
  const asignaciones = asig.map((x) => ({ empleadoId: x.empleadoId as number, vehiculoId: x.vehiculoId as number, desde: dia(x.desde)!, hasta: dia(x.hasta) }));
  const [emps] = await pool.query<RowDataPacket[]>("SELECT id, nombre, cedula, conductorId, fechaIngreso, fechaRetiro FROM empleados WHERE tipo = 'CONDUCTOR'");
  const empleados: EmpleadoIdentidad[] = emps.map((e) => ({
    id: e.id,
    nombre: e.nombre,
    cedula: e.cedula ?? null,
    conductorId: e.conductorId ?? null,
    fechaIngreso: dia(e.fechaIngreso)!,
    fechaRetiro: dia(e.fechaRetiro),
  }));
  const nombreEmpleado = new Map(empleados.map((e) => [e.id, e.nombre]));
  // Conductores del RNDC por nombre (solo los nombres sin repetir), para los cambiados a mano en el Cuadro.
  const [cats] = await pool.query<RowDataPacket[]>("SELECT id, nombre, cedula FROM conductores");
  const repetidos = new Set<string>();
  const catalogo = new Map<string, { id: number; cedula: string | null }>();
  for (const c of cats) {
    const k = nombreNormal(c.nombre);
    if (catalogo.has(k)) repetidos.add(k);
    catalogo.set(k, { id: c.id, cedula: c.cedula ?? null });
  }
  for (const k of repetidos) catalogo.delete(k);
  const viajes = filas.map((f): ViajeConductor => {
    const fecha = dia(f.fecha)!;
    // A quien se le cuenta: quien lo manejo y, si no esta en Nomina, el asignado al vehiculo (como en la nomina).
    const manejo = conductorDelViaje(
      {
        cuadro: f.conductorCuadro ?? null,
        manifiesto: f.conductorManifiesto ?? null,
        conductorId: f.conductorRndcId ?? null,
        cedula: f.conductorCedula ?? null,
        nombre: f.conductorNombre ?? null,
      },
      catalogo,
    );
    const r = reconocerConductor({ vehiculoId: f.vehiculoId, fecha, conductor: manejo }, empleados, asignaciones);
    const deducida = f.tarifaFleteId ? null : (deducidas.get(f.id) ?? null);
    const viaje = { fecha, tarifaFleteId: f.tarifaFleteId ?? deducida?.id ?? null, pesoKg: Number(f.pesoKg) || null };
    const matriz = producidoConductor(viaje, fletes);
    const manual = num(f.producidoManual);
    const efectivo = Number(f.efectivo);
    const combustible = Number(f.combustible);
    const transferencia = Number(f.transferencia);
    const transferenciasGerente = trs
      .filter((t) => t.cuadroViajeId === f.id)
      .map((t) => ({ id: t.id, fecha: dia(t.fecha)!, valor: Number(t.valor), nota: t.nota ?? null }));
    const recibido = c2(efectivo + combustible + transferencia + transferenciasGerente.reduce((s, t) => s + t.valor, 0));
    let cuenta: ViajeConductor["cuenta"] = null;
    if (f.cuentaId) {
      const g = Object.fromEntries(CONCEPTOS.map(([k]) => [k, Number(f[k] ?? 0)])) as GastosCuenta;
      // ACPM vacio = el combustible de los anticipos del viaje.
      const acpmManual = f.acpm !== null;
      g.acpm = acpmManual ? Number(f.acpm) : combustible;
      const total = totalGastos(g);
      cuenta = {
        ...g,
        id: f.cuentaId,
        acpmManual,
        otrosConcepto: f.otrosConcepto ?? null,
        nota: f.nota ?? null,
        total,
        saldo: saldoCuenta(total, recibido),
        gastoId: f.gastoId ?? null,
        rojoLiquidado: num(f.rojoLiquidado),
      };
    }
    return {
      cuadroViajeId: f.id,
      fecha,
      placa: f.placa,
      vehiculoId: f.vehiculoId ?? null,
      empresaVehiculo: f.empresaVehiculo,
      cliente: f.cliente,
      manifiesto: f.manifiesto ?? null,
      remision: f.remision ?? null,
      remisionUrl: f.remisionUrl ?? null,
      facturaUrl: f.facturaUrl ?? null,
      pesoKg: num(f.pesoKg),
      tarifaFleteId: f.tarifaFleteId ?? deducida?.id ?? null,
      tarifa: f.tarifa ?? deducida?.nombre ?? null,
      tarifaDeducida: !!deducida,
      mesConductor: f.mesMovido ?? mesConductores(fecha),
      mesMovido: f.mesMovido && f.mesMovido !== mesConductores(fecha) ? f.mesMovido : null,
      notaMovido: f.mesMovido ? (f.notaMovido ?? null) : null,
      empleadoId: r.empleadoId,
      conductor: r.empleadoId ? (nombreEmpleado.get(r.empleadoId) ?? null) : null,
      conductorPor: r.por,
      conductorViaje: manejo?.nombre ?? manejo?.cedula ?? null,
      motivoSinConductor: r.motivo,
      flete: fleteEmpresa(f),
      producido: manual ?? matriz,
      producidoMatriz: matriz,
      producidoManual: manual !== null,
      consolidado: false,
      integro: esIntegro(viaje, fletes),
      pagadoCliente: !!f.facturaFechaPago,
      efectivo,
      combustible,
      transferencia,
      transferenciasGerente,
      recibido,
      cuenta,
    };
  });
  // Manifiesto consolidado: para el conductor es un solo viaje (el mayor de sus filas).
  const enCero = filasConsolidadas(viajes);
  return unaFilaPorViaje(viajes.map((v) => (enCero.has(v.cuadroViajeId) ? { ...v, producido: 0, consolidado: true, integro: false } : v)));
}

/**
 * Un viaje con varios clientes (mismo manifiesto y placa) es una sola fila en
 * las cuentas de los conductores: las cuentas se llevan por viaje (el trayecto),
 * no por remesa. La fila que lleva el viaje es la que tiene la cuenta de viaje
 * (si ninguna la tiene, la del mayor producido); las demas no se muestran y sus
 * anticipos (efectivo, combustible, transferencias) y su producido se suman en
 * ella, con su cuenta de viaje recalculada (ACPM y saldo). Si dos filas del
 * manifiesto tienen cada una su cuenta de viaje, siguen aparte (no se pierde lo anotado).
 */
export function unaFilaPorViaje(viajes: ViajeConductor[]): ViajeConductor[] {
  const clave = (v: ViajeConductor) => `${(v.manifiesto ?? "").trim()}|${v.placa.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
  const principal = new Map<string, ViajeConductor>();
  for (const v of viajes) {
    if (!(v.manifiesto ?? "").trim()) continue;
    const otra = principal.get(clave(v));
    // Gana la de la cuenta de viaje; entre iguales, la del mayor producido (no la que quedo en 0).
    const mejor = !otra || (!!v.cuenta && !otra.cuenta) || (!!v.cuenta === !!otra.cuenta && (v.producido ?? -1) > (otra.producido ?? -1));
    if (mejor) principal.set(clave(v), v);
  }
  const ocultas = new Set<number>();
  const sumado = new Map<number, ViajeConductor>();
  for (const v of viajes) {
    if (v.cuenta || !(v.manifiesto ?? "").trim()) continue;
    const base = principal.get(clave(v));
    if (!base || base === v) continue;
    const p = sumado.get(base.cuadroViajeId) ?? { ...base, otrosClientes: [...(base.otrosClientes ?? [])] };
    p.efectivo = c2(p.efectivo + v.efectivo);
    p.combustible = c2(p.combustible + v.combustible);
    p.transferencia = c2(p.transferencia + v.transferencia);
    p.transferenciasGerente = [...p.transferenciasGerente, ...v.transferenciasGerente];
    p.recibido = c2(p.recibido + v.recibido);
    // El producido del viaje: el de la fila que lo conserva (las demas estan en 0), aunque la cuenta este en otra.
    if (v.producido !== null) p.producido = c2((p.producido ?? 0) + v.producido);
    if (v.producidoMatriz !== null) p.producidoMatriz = c2((p.producidoMatriz ?? 0) + v.producidoMatriz);
    p.integro = p.integro || v.integro;
    p.consolidado = p.consolidado && v.consolidado;
    // El flete de todo el viaje (lo que cobra la empresa por todos sus clientes).
    if (v.flete !== null) p.flete = c2((p.flete ?? 0) + v.flete);
    p.otrosClientes!.push({ cuadroViajeId: v.cuadroViajeId, cliente: v.cliente, remision: v.remision });
    sumado.set(base.cuadroViajeId, p);
    ocultas.add(v.cuadroViajeId);
  }
  return viajes
    .filter((v) => !ocultas.has(v.cuadroViajeId))
    .map((v) => {
      const p = sumado.get(v.cuadroViajeId);
      if (!p) return v;
      if (!p.cuenta) return p;
      // La cuenta con los anticipos de todo el viaje: el ACPM vacio es el combustible del viaje completo.
      const g = { ...p.cuenta, acpm: p.cuenta.acpmManual ? p.cuenta.acpm : p.combustible };
      const total = totalGastos(g);
      return { ...p, cuenta: { ...g, total, saldo: saldoCuenta(total, p.recibido) } };
    });
}

/**
 * Tarifa del flete conductor de los viajes que no tienen tarifa en el Cuadro
 * (flete del Excel o sin elegir entre varias): la que deduce el Cuadro con su
 * cliente, ruta, configuracion y producto (ver tarifaConductorDeducida).
 */
async function tarifasDeducidas(ids: number[], fletes: FleteConductor[]): Promise<Map<number, { id: number; nombre: string }>> {
  const r = new Map<number, { id: number; nombre: string }>();
  if (!ids.length) return r;
  const [filas] = await pool.query<RowDataPacket[]>(`${SELECT_CUADRO} WHERE c.id IN (?)`, [ids]);
  const tarifas = await cargarTarifas();
  const nombre = new Map(tarifas.map((t) => [t.id, t.nombre]));
  for (const fila of filas.map(mapear)) {
    const urbano = fila.urbano || clienteSoloUrbano(fila.empresa, tarifas);
    const d = await deducirConMatriz({ empresa: fila.empresa, ruta: fila.ruta, urbano, configuracion: fila.configuracion, producto: fila.producto });
    const id = tarifaConductorDeducida(
      fila.fecha,
      d.exacta?.id ?? null,
      d.posibles.map((p) => p.id),
      fletes,
    );
    if (id) r.set(fila.id, { id, nombre: nombre.get(id) ?? "" });
  }
  return r;
}

/** Toda la matriz de fletes conductor. */
async function fletesConductor(): Promise<FleteConductor[]> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT tarifaFleteId, valor, tipo, desde FROM fletes_conductor");
  return filas.map((f) => ({ tarifaFleteId: f.tarifaFleteId, valor: Number(f.valor), tipo: tipoFleteConductor(f.tipo), desde: dia(f.desde)! }));
}

/**
 * Un valor de la matriz de fletes conductor desde `desde` (nuevo, corregido o
 * borrado) no puede cambiar el producido de viajes de meses congelados
 * (cerrados, con su carro repartido, nomina aprobada o liquidacion pagada). Llenar un tramo que no
 * tenia valor si se deja (no cambia nada ya calculado con la matriz).
 */
async function exigirFleteLibre(tarifaFleteId: number, desde: string, accion: "nuevo" | "borrar"): Promise<void> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT desde FROM fletes_conductor WHERE tarifaFleteId = ? ORDER BY desde", [tarifaFleteId]);
  const fechas = filas.map((f) => dia(f.desde)!);
  const existe = fechas.includes(desde);
  // Hasta donde rige: el siguiente valor de la tarifa.
  const hasta = fechas.find((f) => f > desde) ?? null;
  // Un valor nuevo solo cambia viajes que ya tenian valor (los que caen despues de un valor anterior).
  const anterior = fechas.filter((f) => f < desde).pop() ?? null;
  if (accion === "nuevo" && !existe && !anterior) return;
  // Los viajes que cambiarian: los de esa tarifa (la del Cuadro o la deducida) en el tramo en que rige el valor.
  const finTramo = hasta ? new Date(Date.parse(`${hasta}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : "2999-12-31";
  const viajes = (await viajesEntre(desde, finTramo, null)).filter((v) => v.tarifaFleteId === tarifaFleteId);
  if (!viajes.length) return;
  const [nominas] = await pool.query<RowDataPacket[]>(
    "SELECT COALESCE(producidoDesde, desde) AS desde, COALESCE(producidoHasta, hasta) AS hasta FROM nominas WHERE estado = 'APROBADA'",
  );
  const [pagadas] = await pool.query<RowDataPacket[]>("SELECT empleadoId, mes, vehiculoId FROM liquidaciones_conductor");
  const repartido = await repartidoEn();
  const bloqueados = viajesBloqueados(viajes, {
    mesesCerrados: await mesesCerrados(),
    repartido: (v) => !!repartido(v.fecha, v.vehiculoId),
    nominasAprobadas: nominas.map((n) => ({ desde: dia(n.desde)!, hasta: dia(n.hasta)! })),
    // Liquidado completo (conductor|mes) o en un carro (conductor|mes|carro).
    liquidados: new Set(pagadas.map((p) => `${p.empleadoId}|${p.mes}${Number(p.vehiculoId) ? `|${p.vehiculoId}` : ""}`)),
  });
  if (!bloqueados.length) return;
  const lista = bloqueados
    .slice(0, 5)
    .map((b) => `${b.viaje.fecha.split("-").reverse().join("/")} ${b.viaje.placa}${b.viaje.conductor ? ` (${b.viaje.conductor})` : ""}: ${b.motivo}`)
    .join("; ");
  throw new ErrorCuadro(
    `Ese cambio tocaria ${bloqueados.length} viaje(s) que ya no se pueden cambiar: ${lista}${bloqueados.length > 5 ? "..." : ""}. Quita esa liquidacion (o reabre la nomina o el mes) o pon el valor desde una fecha posterior a esos viajes.`,
  );
}

/** Un viaje de la flota propia (de la empresa, si se da), o error. */
async function viajeDeFlota(cuadroViajeId: number, empresa: EmpresaVehiculo | null): Promise<ViajeConductor> {
  const [[c]] = await pool.query<RowDataPacket[]>("SELECT fecha FROM cuadro_viajes WHERE id = ? AND anulado = 0", [cuadroViajeId]);
  if (!c) throw new ErrorCuadro("Ese viaje no existe en el cuadro.");
  const fecha = dia(c.fecha)!;
  const viaje = (await viajesEntre(fecha, fecha, empresa)).find((v) => v.cuadroViajeId === cuadroViajeId);
  if (!viaje) throw new ErrorCuadro("Ese viaje no es de la flota propia (o no es de tu empresa).");
  return viaje;
}

/**
 * La liquidacion de ese conductor en ese mes no esta pagada (si lo esta, hay
 * que quitar el pago para cambiar algo). Liquidado por carro: solo bloquea lo
 * de ese carro (vehiculoId) o, con "prestamos", la liquidacion que desconto
 * los prestamos.
 */
async function exigirSinPagar(empleadoId: number | null, mes: string, que: string, vehiculoId?: number | null | "prestamos"): Promise<void> {
  if (!empleadoId) return;
  const [filas] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, detalle FROM liquidaciones_conductor WHERE empleadoId = ? AND mes = ?", [
    empleadoId,
    mes,
  ]);
  const bloquea = filas.some((f) =>
    !Number(f.vehiculoId)
      ? true
      : vehiculoId === "prestamos"
        ? Number(leerFoto(f.detalle)?.prestamos ?? 0) > 0
        : !vehiculoId || Number(f.vehiculoId) === vehiculoId,
  );
  if (bloquea) throw new ErrorCuadro(`La liquidacion de ${mes} de este conductor ya esta pagada: quita la marca de pagada para cambiar ${que}.`);
}

/** La foto guardada de una liquidacion (null si esta danada). */
function leerFoto(detalle: unknown): (Record<string, unknown> & { viajesIds?: number[]; prestamos?: number }) | null {
  try {
    return JSON.parse(String(detalle));
  } catch {
    return null;
  }
}

/** El producido conductor de un viaje que cae en una nomina aprobada no se cambia (reabre la nomina primero). */
async function exigirSinNominaAprobada(fecha: string): Promise<void> {
  const [[n]] = await pool.query<RowDataPacket[]>(
    "SELECT 1 AS si FROM nominas WHERE estado = 'APROBADA' AND ? BETWEEN COALESCE(producidoDesde, desde) AND COALESCE(producidoHasta, hasta) LIMIT 1",
    [fecha],
  );
  if (n) throw new ErrorCuadro("La nomina que cubre el producido de ese viaje esta aprobada: reabrela en Nomina para cambiar el producido conductor.");
}

/**
 * Mes de las cuentas de los conductores que cubre una nomina: el de su
 * producidoHasta (sirve con el producido del mes calendario o con el corte
 * del 27 al 26).
 */
const mesProducido = (n: { producidoHasta: string }) => n.producidoHasta.slice(0, 7);

/**
 * true si el conductor estaba contratado en algun dia del periodo (ingreso
 * antes del fin y sin retiro o con retiro despues del inicio). Fechas "AAAA-MM-DD" o Date.
 */
export function trabajabaEn(ingreso: unknown, retiro: unknown, periodo: { desde: string; hasta: string }): boolean {
  const d = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);
  const i = d(ingreso);
  const r = d(retiro);
  return (!i || i <= periodo.hasta) && (!r || r >= periodo.desde);
}

/** Repositorio del modulo Cuentas vehiculos. */
export const conductores = {
  /** La matriz: cada tarifa de la empresa con su flete conductor vigente y su historial. */
  async fletes(): Promise<TarifaConductor[]> {
    const [tarifas] = await pool.query<RowDataPacket[]>(
      `SELECT t.id, t.nombre, t.razonSocial, t.valor, t.tipo,
              (SELECT COUNT(*) FROM cuadro_viajes c WHERE c.tarifaFleteId = t.id AND c.anulado = 0 AND c.fecha >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)) AS recientes
         FROM tarifas_flete t
        WHERE t.retirada = 0 OR EXISTS (SELECT 1 FROM fletes_conductor f WHERE f.tarifaFleteId = t.id)
        ORDER BY t.nombre`,
    );
    const [fletes] = await pool.query<RowDataPacket[]>("SELECT id, tarifaFleteId, valor, tipo, desde FROM fletes_conductor ORDER BY desde DESC");
    const hoy = new Date().toISOString().slice(0, 10);
    return tarifas.map((t) => {
      const historial = fletes
        .filter((f) => f.tarifaFleteId === t.id)
        .map((f) => ({ id: f.id as number, valor: Number(f.valor), tipo: tipoFleteConductor(f.tipo), desde: dia(f.desde)! }));
      return {
        tarifaFleteId: t.id,
        nombre: t.nombre,
        razonSocial: t.razonSocial ?? null,
        valorEmpresa: num(t.valor),
        tipoEmpresa: t.tipo,
        vigente: historial.find((h) => h.desde <= hoy) ?? null,
        historial,
        viajesRecientes: Number(t.recientes),
      };
    });
  },

  /**
   * Viajes de la flota propia de los ultimos `dias` que no tienen tarifa (ni en
   * el Cuadro ni deducida): no salen en la matriz y no tienen producido
   * conductor. Por cliente, con cuantos son, sus placas y el ultimo.
   */
  async viajesSinTarifa(dias = 90): Promise<Array<{ cliente: string; viajes: number; placas: string[]; ultimo: string; ids: number[] }>> {
    const hasta = hoyColombia();
    const desde = new Date(Date.parse(hasta) - dias * 86_400_000).toISOString().slice(0, 10);
    const r = new Map<string, { cliente: string; viajes: number; placas: string[]; ultimo: string; ids: number[] }>();
    for (const v of await viajesEntre(desde, hasta, null)) {
      if (v.tarifaFleteId || v.producidoManual) continue;
      const x = r.get(v.cliente) ?? { cliente: v.cliente, viajes: 0, placas: [], ultimo: v.fecha, ids: [] };
      x.viajes += 1;
      if (!x.placas.includes(v.placa)) x.placas.push(v.placa);
      if (v.fecha > x.ultimo) x.ultimo = v.fecha;
      x.ids.push(v.cuadroViajeId);
      r.set(v.cliente, x);
    }
    return [...r.values()].sort((a, b) => b.viajes - a.viajes);
  },

  /** Guarda el flete conductor de una tarifa desde una fecha ({ tarifaFleteId, valor, tipo TON/FIJO/INTEGRO, desde }). */
  async guardarFlete(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const tarifaFleteId = Number(d.tarifaFleteId);
    const [[t]] = await pool.query<RowDataPacket[]>("SELECT id FROM tarifas_flete WHERE id = ?", [tarifaFleteId]);
    if (!t) throw new ErrorCuadro("Esa tarifa no existe.");
    const valor = pesos(d.valor, "el valor");
    if (!valor || valor <= 0) throw new ErrorCuadro("Escribe el flete del conductor (mayor que cero).");
    const desde = String(d.desde ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) throw new ErrorCuadro("Escribe desde cuando aplica.");
    const error = errorFleteConductor(valor, tipoFleteConductor(d.tipo));
    if (error) throw new ErrorCuadro(error);
    await exigirFleteLibre(tarifaFleteId, desde, "nuevo");
    await pool.query(
      `INSERT INTO fletes_conductor (tarifaFleteId, valor, tipo, desde, creadoPorId) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor), tipo = VALUES(tipo)`,
      [tarifaFleteId, valor, tipoFleteConductor(d.tipo), desde, usuarioId],
    );
  },

  /** Borra un valor de la matriz (no si cambiaria meses congelados). */
  async borrarFlete(id: number): Promise<void> {
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT tarifaFleteId, desde FROM fletes_conductor WHERE id = ?", [id]);
    if (!f) return;
    await exigirFleteLibre(f.tarifaFleteId, dia(f.desde)!, "borrar");
    await pool.query("DELETE FROM fletes_conductor WHERE id = ?", [id]);
  },

  /**
   * Importa la matriz desde el Excel (filas { nombre, valor, tipo, desde }):
   * cada nombre se busca entre las tarifas de la empresa (sin tildes ni
   * signos). Con aplicar = false solo dice cuales encontro; con true las guarda.
   */
  async importarFletes(filas: unknown, aplicar: boolean, usuarioId: number | null) {
    if (!Array.isArray(filas)) throw new ErrorCuadro("No llegaron filas.");
    const [tarifas] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM tarifas_flete");
    const porNombre = new Map(tarifas.map((t) => [nombreComparable(t.nombre), t]));
    const resultado = {
      encontradas: [] as Array<{ nombre: string; tarifa: string; valor: number; tipo: string; desde: string }>,
      sinTarifa: [] as string[],
      /** Las que cambiarian meses congelados (no se importan). */
      protegidas: [] as Array<{ nombre: string; motivo: string }>,
    };
    for (const f of filas as Array<Record<string, unknown>>) {
      const nombre = String(f.nombre ?? "").trim();
      const valor = Number(f.valor);
      if (!nombre || !Number.isFinite(valor) || valor <= 0) continue;
      const t = porNombre.get(nombreComparable(nombre));
      if (!t) {
        resultado.sinTarifa.push(nombre);
        continue;
      }
      const desde = /^\d{4}-\d{2}-\d{2}$/.test(String(f.desde ?? "").slice(0, 10)) ? String(f.desde).slice(0, 10) : "1999-04-01";
      const tipo = tipoDelExcel(f.tipo, valor);
      const malo = errorFleteConductor(valor, tipo);
      if (malo) {
        resultado.protegidas.push({ nombre, motivo: malo });
        continue;
      }
      // Igual a lo que ya esta: nada que hacer. Si cambiaria meses congelados, no se importa.
      const [[igual]] = await pool.query<RowDataPacket[]>(
        "SELECT 1 AS si FROM fletes_conductor WHERE tarifaFleteId = ? AND desde = ? AND valor = ? AND tipo = ?",
        [t.id, desde, valor, tipo],
      );
      if (igual) continue;
      try {
        await exigirFleteLibre(t.id, desde, "nuevo");
      } catch (exc) {
        resultado.protegidas.push({ nombre, motivo: exc instanceof Error ? exc.message : "Meses congelados" });
        continue;
      }
      resultado.encontradas.push({ nombre, tarifa: t.nombre, valor, tipo, desde });
      if (aplicar) await this.guardarFlete({ tarifaFleteId: t.id, valor, tipo, desde }, usuarioId);
    }
    return resultado;
  },

  /**
   * Los viajes de la flota propia de un mes con su producido conductor y su
   * cuenta de viaje. porCorte (lo de Cuentas conductores): del 27 del mes
   * anterior al 26 (ver periodoConductores); sin el, el mes calendario (la
   * cuenta del vehiculo en Rentabilidad).
   */
  async viajes(mes: unknown, empresa: EmpresaVehiculo | null, porCorte = true): Promise<ViajeConductor[]> {
    const m = mesDe(mes);
    if (!porCorte) return viajesEntre(`${m}-01`, finDeMes(m), empresa);
    const p = periodoConductores(m);
    // Los del periodo y los que se pasaron a este mes desde los vecinos; sin los que se pasaron a otro.
    const [[r]] = await pool.query<RowDataPacket[]>(
      "SELECT MIN(c.fecha) AS desde, MAX(c.fecha) AS hasta FROM viajes_mes_conductor vm JOIN cuadro_viajes c ON c.id = vm.cuadroViajeId WHERE vm.mes = ?",
      [m],
    );
    const desde = r?.desde && dia(r.desde)! < p.desde ? dia(r.desde)! : p.desde;
    const hasta = r?.hasta && dia(r.hasta)! > p.hasta ? dia(r.hasta)! : p.hasta;
    return (await viajesEntre(desde, hasta, empresa)).filter((v) => v.mesConductor === m);
  },

  /**
   * Viajes que se pueden traer a la liquidacion de un mes o que se sacaron de
   * ella: los de los periodos del mes anterior y del siguiente que cuentan en
   * otro mes, y los del mes que se pasaron a otro. mesPropio: el mes de su
   * fecha (con el corte); problemaTraer: por que no se puede pasar a este mes
   * (la liquidacion de donde sale ya esta hecha, ver problemaAlMover) o null.
   */
  async viajesCercanos(mes: unknown, empresa: EmpresaVehiculo | null): Promise<Array<ViajeConductor & { mesPropio: string; problemaTraer: string | null }>> {
    const m = mesDe(mes);
    const { anterior, siguiente } = mesesDelViaje(`${m}-15`);
    const todos = await viajesEntre(periodoConductores(anterior).desde, periodoConductores(siguiente).hasta, empresa);
    const otros = todos.filter((v) => v.mesConductor !== m);
    const ids = [...new Set(otros.map((v) => v.empleadoId).filter((x): x is number => !!x))];
    const [hechas] = ids.length
      ? await pool.query<RowDataPacket[]>("SELECT empleadoId, mes, vehiculoId FROM liquidaciones_conductor WHERE empleadoId IN (?)", [ids])
      : [[] as RowDataPacket[]];
    return otros.map((v) => {
      const suyas = hechas.filter((x) => Number(x.empleadoId) === v.empleadoId && (!Number(x.vehiculoId) || Number(x.vehiculoId) === v.vehiculoId));
      return {
        ...v,
        mesPropio: mesConductores(v.fecha),
        problemaTraer: v.empleadoId ? problemaAlMover(v.mesConductor, m, new Set(suyas.map((x) => String(x.mes)))) : null,
      };
    });
  },

  /**
   * Pasa un viaje a la liquidacion de otro mes ({ mes, nota }): al anterior
   * (ya se le pago ahi, por ejemplo antes del corte del 27 al 26) o al
   * siguiente; el mes del viaje (o vacio) lo devuelve a su mes. Solo a los
   * meses vecinos y sin tocar liquidaciones ya hechas (ver problemaAlMover).
   */
  async moverDeMes(cuadroViajeId: number, d: Record<string, unknown>, usuarioId: number | null, empresa: EmpresaVehiculo | null): Promise<ViajeConductor> {
    const viaje = await viajeDeFlota(cuadroViajeId, empresa);
    const meses = mesesDelViaje(viaje.fecha);
    const hasta = d.mes ? String(d.mes) : meses.suyo;
    if (![meses.anterior, meses.suyo, meses.siguiente].includes(hasta))
      throw new ErrorCuadro(`Este viaje solo puede contar en ${meses.anterior}, ${meses.suyo} o ${meses.siguiente}.`);
    if (viaje.empleadoId) {
      const [hechas] = await pool.query<RowDataPacket[]>("SELECT mes, vehiculoId FROM liquidaciones_conductor WHERE empleadoId = ?", [viaje.empleadoId]);
      const deSuCarro = hechas.filter((x) => !Number(x.vehiculoId) || Number(x.vehiculoId) === viaje.vehiculoId);
      const problema = problemaAlMover(viaje.mesConductor, hasta, new Set(deSuCarro.map((x) => String(x.mes))));
      if (problema) throw new ErrorCuadro(problema);
    }
    const nota = d.nota ? String(d.nota).trim().slice(0, 300) || null : null;
    if (hasta === meses.suyo) await pool.query("DELETE FROM viajes_mes_conductor WHERE cuadroViajeId = ?", [cuadroViajeId]);
    else
      await pool.query(
        "INSERT INTO viajes_mes_conductor (cuadroViajeId, mes, nota, creadoPorId) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE mes = VALUES(mes), nota = VALUES(nota), creadoPorId = VALUES(creadoPorId)",
        [cuadroViajeId, hasta, nota, usuarioId],
      );
    return viajeDeFlota(cuadroViajeId, empresa);
  },

  /** Producido conductor por viaje entre dos fechas y si es integro (lo usa la nomina). */
  async producidoEntre(desde: string, hasta: string): Promise<Map<number, { valor: number | null; integro: boolean; empleadoId: number | null }>> {
    return new Map((await viajesEntre(desde, hasta, null)).map((v) => [v.cuadroViajeId, { valor: v.producido, integro: v.integro, empleadoId: v.empleadoId }]));
  },

  /**
   * Guarda la cuenta de viaje de un viaje (los conceptos, el ACPM vacio = el
   * combustible de los anticipos, el producido conductor a mano o vacio = el
   * de la matriz, la nota) y deja su gasto en el libro de gastos.
   */
  async guardarCuenta(cuadroViajeId: number, d: Record<string, unknown>, usuarioId: number | null, empresa: EmpresaVehiculo | null): Promise<void> {
    const [[c]] = await pool.query<RowDataPacket[]>("SELECT fecha FROM cuadro_viajes WHERE id = ? AND anulado = 0", [cuadroViajeId]);
    if (!c) throw new ErrorCuadro("Ese viaje no existe en el cuadro.");
    const fecha = dia(c.fecha)!;
    const [viaje] = await viajesEntre(fecha, fecha, empresa).then((vs) => vs.filter((v) => v.cuadroViajeId === cuadroViajeId));
    if (!viaje) throw new ErrorCuadro("Ese viaje no es de la flota propia (o no es de tu empresa).");
    await exigirSinPagar(viaje.empleadoId, viaje.mesConductor, "la cuenta de este viaje", viaje.vehiculoId);
    if ("producidoManual" in d) await exigirSinNominaAprobada(fecha);
    const valores: Record<string, unknown> = {};
    for (const [k, nombre] of CONCEPTOS) {
      if (k === "acpm") continue;
      if (k in d) valores[k] = pesos(d[k], nombre) ?? 0;
    }
    if ("acpm" in d) valores.acpm = pesos(d.acpm, "el ACPM");
    if ("producidoManual" in d) {
      const p = pesos(d.producidoManual, "el producido conductor");
      if (p !== null && p < 0) throw new ErrorCuadro("El producido conductor no puede ser negativo.");
      valores.producidoManual = p;
    }
    if ("otrosConcepto" in d)
      valores.otrosConcepto =
        String(d.otrosConcepto ?? "")
          .trim()
          .slice(0, 200) || null;
    if ("nota" in d)
      valores.nota =
        String(d.nota ?? "")
          .trim()
          .slice(0, 300) || null;
    const columnas = Object.keys(valores);
    if (viaje.cuenta) {
      if (columnas.length)
        await pool.query(`UPDATE cuentas_viaje SET ${columnas.map((k) => `${k} = ?`).join(", ")}, actualizadoPorId = ? WHERE id = ?`, [
          ...columnas.map((k) => valores[k]),
          usuarioId,
          viaje.cuenta.id,
        ]);
    } else {
      await pool.query<ResultSetHeader>(
        `INSERT INTO cuentas_viaje (cuadroViajeId, ${[...columnas, "actualizadoPorId"].join(", ")}) VALUES (?, ${[...columnas, "x"].map(() => "?").join(", ")})`,
        [cuadroViajeId, ...columnas.map((k) => valores[k]), usuarioId],
      );
    }
    await this.sincronizarGasto(cuadroViajeId, usuarioId);
  },

  /**
   * Deja el gasto del libro igual a la cuenta de viaje: lo borra y lo vuelve a
   * crear con el total (si es mayor que cero), en la fecha del viaje y al
   * vehiculo. Si el rojo del viaje ya paso a la nomina del conductor (al
   * liquidarlo), el viaje carga el total menos ese rojo: lo que recibio el
   * conductor (y lo que cambie la cuenta despues). Si el mes esta cerrado, no
   * deja cambiarla.
   */
  async sincronizarGasto(cuadroViajeId: number, usuarioId: number | null): Promise<void> {
    const [[c]] = await pool.query<RowDataPacket[]>("SELECT fecha FROM cuadro_viajes WHERE id = ?", [cuadroViajeId]);
    const fecha = dia(c.fecha)!;
    const [viaje] = (await viajesEntre(fecha, fecha, null)).filter((v) => v.cuadroViajeId === cuadroViajeId);
    if (!viaje?.cuenta) return;
    await gastos.borrarDeCuenta(viaje.cuenta.id);
    let gastoId: number | null = null;
    const enNomina = viaje.cuenta.rojoLiquidado ?? 0;
    const monto = c2(viaje.cuenta.total - enNomina);
    if (monto > 0 && viaje.vehiculoId) {
      const doc = viaje.remision ? `rem. ${viaje.remision}` : viaje.manifiesto ? `manif. ${viaje.manifiesto}` : `viaje ${viaje.cuadroViajeId}`;
      gastoId = await gastos.crear(
        {
          empresa: viaje.empresaVehiculo,
          tipo: "GASTO",
          categoria: "VEHICULO",
          descripcion:
            `Cuenta de viaje ${viaje.placa} ${viaje.cliente} (${doc})${viaje.conductor ? ` - ${viaje.conductor}` : ""}` +
            (enNomina ? ` (lo recibido por el conductor; su rojo de ${Math.round(enNomina).toLocaleString("es-CO")} va en su nomina)` : ""),
          monto,
          forma: "UNICO",
          fechaPago: fecha,
          causaDesde: fecha,
          destinos: [{ tipo: "VEHICULO", id: viaje.vehiculoId, modo: "PARTE", valor: 1 }],
        },
        usuarioId,
        { origen: "CUENTA_VIAJE", creditoId: null, cuentaViajeId: viaje.cuenta.id },
      );
    }
    await pool.query("UPDATE cuentas_viaje SET gastoId = ? WHERE id = ?", [gastoId, viaje.cuenta.id]);
  },

  /**
   * Agrega una transferencia del gerente a un viaje ({ fecha, valor, nota }):
   * completa el anticipo de la bomba y baja el rojo del conductor. No va al
   * Cuadro pagos. Devuelve el viaje como queda.
   */
  async agregarTransferencia(
    cuadroViajeId: number,
    d: Record<string, unknown>,
    usuarioId: number | null,
    empresa: EmpresaVehiculo | null,
  ): Promise<ViajeConductor> {
    const viaje = await viajeDeFlota(cuadroViajeId, empresa);
    await exigirSinPagar(viaje.empleadoId, viaje.mesConductor, "las transferencias de este viaje");
    const fecha = String(d.fecha ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha de la transferencia.");
    const valor = pesos(d.valor, "el valor de la transferencia");
    if (!valor || valor <= 0) throw new ErrorCuadro("Escribe el valor de la transferencia (mayor que cero).");
    const nota =
      String(d.nota ?? "")
        .trim()
        .slice(0, 300) || null;
    await pool.query("INSERT INTO transferencias_conductor (cuadroViajeId, fecha, valor, nota, creadoPorId) VALUES (?, ?, ?, ?, ?)", [
      cuadroViajeId,
      fecha,
      valor,
      nota,
      usuarioId,
    ]);
    return viajeDeFlota(cuadroViajeId, empresa);
  },

  /** Borra una transferencia del gerente. Devuelve el viaje como queda. */
  async borrarTransferencia(id: number, empresa: EmpresaVehiculo | null): Promise<ViajeConductor> {
    const [[t]] = await pool.query<RowDataPacket[]>("SELECT cuadroViajeId FROM transferencias_conductor WHERE id = ?", [id]);
    if (!t) throw new ErrorCuadro("Esa transferencia ya no existe.");
    const viaje = await viajeDeFlota(t.cuadroViajeId, empresa);
    await exigirSinPagar(viaje.empleadoId, viaje.mesConductor, "las transferencias de este viaje");
    await pool.query("DELETE FROM transferencias_conductor WHERE id = ?", [id]);
    return viajeDeFlota(t.cuadroViajeId, empresa);
  },

  /** Borra la cuenta de viaje de un viaje y su gasto del libro. */
  async borrarCuenta(cuadroViajeId: number, empresa: EmpresaVehiculo | null): Promise<void> {
    const [[c]] = await pool.query<RowDataPacket[]>(
      `SELECT cv.id, v.empresa, v.visibleTodos, c.fecha FROM cuentas_viaje cv JOIN cuadro_viajes c ON c.id = cv.cuadroViajeId
         LEFT JOIN vehiculos v ON v.id = COALESCE(c.vehiculoId, (SELECT x.id FROM vehiculos x WHERE x.placa = c.placa AND x.eliminado = 0 LIMIT 1))
        WHERE cv.cuadroViajeId = ?`,
      [cuadroViajeId],
    );
    if (!c) return;
    if (empresa && c.empresa !== empresa && !c.visibleTodos) throw new ErrorCuadro("Ese viaje es de la otra empresa.");
    const [viaje] = (await viajesEntre(dia(c.fecha)!, dia(c.fecha)!, null)).filter((v) => v.cuadroViajeId === cuadroViajeId);
    await exigirSinPagar(viaje?.empleadoId ?? null, viaje?.mesConductor ?? mesConductores(dia(c.fecha)!), "la cuenta de este viaje", viaje?.vehiculoId);
    await gastos.borrarDeCuenta(c.id);
    await pool.query("DELETE FROM cuentas_viaje WHERE id = ?", [c.id]);
  },

  /** Prestamos (de una empresa o de las dos) con su saldo y lo descontado por mes. */
  async prestamos(empresa: EmpresaVehiculo | null, empleadoId?: number): Promise<Prestamo[]> {
    const donde = [empresa ? "e.empresa = ?" : "", empleadoId ? "p.empleadoId = ?" : ""].filter(Boolean);
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT p.*, e.nombre AS empleado, e.empresa FROM prestamos_empleado p JOIN empleados e ON e.id = p.empleadoId
        ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""} ORDER BY p.fecha DESC, p.id DESC`,
      [empresa, empleadoId].filter((x) => x !== null && x !== undefined),
    );
    if (!filas.length) return [];
    const [desc] = await pool.query<RowDataPacket[]>("SELECT prestamoId, mes, valor FROM prestamos_descuentos WHERE prestamoId IN (?) ORDER BY mes", [
      filas.map((f) => f.id),
    ]);
    return filas.map((f) => {
      const descuentos = desc.filter((x) => x.prestamoId === f.id).map((x) => ({ mes: x.mes as string, valor: Number(x.valor) }));
      return {
        id: f.id,
        empleadoId: f.empleadoId,
        empleado: f.empleado,
        empresa: f.empresa,
        fecha: dia(f.fecha)!,
        monto: Number(f.monto),
        cuota: num(f.cuota),
        nota: f.nota ?? null,
        descuentos,
        saldo: saldoPrestamo(
          Number(f.monto),
          descuentos.map((x) => x.valor),
        ),
      };
    });
  },

  /** Registra o cambia un prestamo ({ empleadoId, fecha, monto, cuota?, nota? }). */
  async guardarPrestamo(d: Record<string, unknown>, usuarioId: number | null, empresa: EmpresaVehiculo | null, id?: number): Promise<number> {
    const empleadoId = Number(d.empleadoId);
    const [[e]] = await pool.query<RowDataPacket[]>("SELECT empresa FROM empleados WHERE id = ?", [empleadoId]);
    if (!e) throw new ErrorCuadro("Elige el empleado.");
    if (empresa && e.empresa !== empresa) throw new ErrorCuadro("Ese empleado es de la otra empresa.");
    const fecha = String(d.fecha ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha del prestamo.");
    const monto = pesos(d.monto, "el valor del prestamo");
    if (!monto || monto <= 0) throw new ErrorCuadro("Escribe el valor del prestamo.");
    const cuota = pesos(d.cuota, "la cuota");
    const nota =
      String(d.nota ?? "")
        .trim()
        .slice(0, 300) || null;
    if (id) {
      await pool.query("UPDATE prestamos_empleado SET empleadoId = ?, fecha = ?, monto = ?, cuota = ?, nota = ? WHERE id = ?", [
        empleadoId,
        fecha,
        monto,
        cuota,
        nota,
        id,
      ]);
      return id;
    }
    const [res] = await pool.query<ResultSetHeader>(
      "INSERT INTO prestamos_empleado (empleadoId, fecha, monto, cuota, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?)",
      [empleadoId, fecha, monto, cuota, nota, usuarioId],
    );
    return res.insertId;
  },

  /** Borra un prestamo (con lo descontado). */
  async borrarPrestamo(id: number, empresa: EmpresaVehiculo | null): Promise<void> {
    const [p] = (await this.prestamos(empresa)).filter((x) => x.id === id);
    if (!p) throw new ErrorCuadro("Ese prestamo no existe (o es de la otra empresa).");
    await pool.query("DELETE FROM prestamos_empleado WHERE id = ?", [id]);
  },

  /**
   * Lo que se descuenta de un prestamo en un mes ({ mes, valor }): valor vacio
   * o 0 = ese mes no se descuenta. No puede pasar del saldo. Es el mismo dato
   * en la nomina y en la liquidacion del conductor.
   */
  async descontar(prestamoId: number, d: Record<string, unknown>, usuarioId: number | null, empresa: EmpresaVehiculo | null): Promise<void> {
    const mes = mesDe(d.mes);
    const [p] = (await this.prestamos(empresa)).filter((x) => x.id === prestamoId);
    if (!p) throw new ErrorCuadro("Ese prestamo no existe (o es de la otra empresa).");
    await exigirSinPagar(p.empleadoId, mes, "lo descontado de este prestamo", "prestamos");
    const valor = pesos(d.valor, "lo que se descuenta");
    if (!valor) {
      await pool.query("DELETE FROM prestamos_descuentos WHERE prestamoId = ? AND mes = ?", [prestamoId, mes]);
      return;
    }
    if (valor < 0) throw new ErrorCuadro("Lo que se descuenta no puede ser negativo.");
    const yaEsteMes = p.descuentos.find((x) => x.mes === mes)?.valor ?? 0;
    if (valor > c2(p.saldo + yaEsteMes)) throw new ErrorCuadro(`Solo quedan ${c2(p.saldo + yaEsteMes).toLocaleString("es-CO")} por descontar de ese prestamo.`);
    await pool.query(
      `INSERT INTO prestamos_descuentos (prestamoId, mes, valor, creadoPorId) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE valor = VALUES(valor)`,
      [prestamoId, mes, valor, usuarioId],
    );
  },

  /** Lo que se descuenta de prestamos a cada empleado en un mes. */
  async descuentosDelMes(mes: string): Promise<Map<number, number>> {
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT p.empleadoId, SUM(d.valor) AS valor FROM prestamos_descuentos d JOIN prestamos_empleado p ON p.id = d.prestamoId WHERE d.mes = ? GROUP BY p.empleadoId`,
      [mes],
    );
    return new Map(filas.map((f) => [f.empleadoId as number, Number(f.valor)]));
  },

  /**
   * Saldo de las cuentas de viaje de cada conductor (lo que se le debe o debe)
   * y sus viajes sin cuenta, para la nomina de un mes: si el conductor ya se
   * liquido en ese mes, los viajes de su liquidacion; si no, los del periodo
   * (desde - hasta) que no se liquidaron en otro mes. Asi, al cambiar el
   * periodo del producido no aparecen viajes de otra liquidacion.
   */
  async saldosEntre(desde: string, hasta: string, mes?: string): Promise<Map<number, { saldo: number; sinCuenta: number }>> {
    const r = new Map<number, { saldo: number; sinCuenta: number }>();
    const [liqs] = await pool.query<RowDataPacket[]>("SELECT empleadoId, mes, vehiculoId, detalle FROM liquidaciones_conductor");
    const liquidadoEn = new Map<number, string>();
    const deEsteMes = new Map<number, Set<number>>();
    // Los viajes de las liquidaciones por carro del mes (las demas de ese conductor van por fecha).
    const porCarroMes = new Set<number>();
    for (const l of liqs) {
      let ids: number[] = [];
      try {
        ids = (JSON.parse(String(l.detalle)) as { viajesIds?: number[] }).viajesIds ?? [];
      } catch {
        ids = [];
      }
      for (const id of ids) liquidadoEn.set(id, String(l.mes));
      if (mes && l.mes === mes) {
        if (Number(l.vehiculoId)) for (const id of ids) porCarroMes.add(id);
        else deEsteMes.set(Number(l.empleadoId), new Set(ids));
      }
    }
    // Los viajes de las liquidaciones del mes pueden quedar fuera del periodo: se traen tambien.
    const idsMes = [...[...deEsteMes.values()].flatMap((x) => [...x]), ...porCarroMes];
    let [d, h] = [desde, hasta];
    if (idsMes.length) {
      const [[rango]] = await pool.query<RowDataPacket[]>("SELECT MIN(fecha) AS d, MAX(fecha) AS h FROM cuadro_viajes WHERE id IN (?)", [idsMes]);
      if (rango?.d && dia(rango.d)! < d) d = dia(rango.d)!;
      if (rango?.h && dia(rango.h)! > h) h = dia(rango.h)!;
    }
    for (const v of await viajesEntre(d, h, null)) {
      if (!v.empleadoId) continue;
      const suLiquidacion = deEsteMes.get(v.empleadoId);
      if (
        suLiquidacion
          ? !suLiquidacion.has(v.cuadroViajeId)
          : !porCarroMes.has(v.cuadroViajeId) &&
            (v.fecha < desde || v.fecha > hasta || (liquidadoEn.has(v.cuadroViajeId) && liquidadoEn.get(v.cuadroViajeId) !== mes))
      )
        continue;
      const x = r.get(v.empleadoId) ?? { saldo: 0, sinCuenta: 0 };
      if (v.cuenta) x.saldo = c2(x.saldo + v.cuenta.saldo);
      else x.sinCuenta += 1;
      r.set(v.empleadoId, x);
    }
    return r;
  },

  /**
   * Liquidacion de cada conductor en el mes (el mes del producido): sus viajes
   * con producido conductor y cuenta de viaje, la nomina que cubre ese mes
   * (sueldo, % y aportes), los prestamos y si ya se le pago.
   */
  async liquidacion(
    mes: unknown,
    empresa: EmpresaVehiculo | null,
  ): Promise<{
    mes: string;
    conductores: LiquidacionMesConductor[];
    viajesSinConductor: number;
    motivosSinConductor: Array<{ motivo: string; viajes: number }>;
  }> {
    const m = mesDe(mes);
    const viajes = await this.viajes(m, empresa);
    const { nomina } = await import("./nomina");
    // M&C: sus conductores y los que manejaron un vehiculo visible para todos en el mes (su nomina y prestamos completos).
    const nominaDelMes = (await nomina.nominas({})).find((n) => mesProducido(n) === m) ?? null;
    const deVisibles = [...new Set(viajes.map((v) => v.empleadoId).filter((x): x is number => !!x))];
    const [empleados] = await pool.query<RowDataPacket[]>(
      `SELECT id, nombre, empresa, pctSalarial, pctViaticos, fechaIngreso, fechaRetiro FROM empleados WHERE tipo = 'CONDUCTOR' ${empresa ? "AND (empresa = ? OR id IN (?))" : ""} ORDER BY nombre`,
      empresa ? [empresa, deVisibles.length ? deVisibles : [0]] : [],
    );
    const prestamos = await this.prestamos(null);
    const [pagadas] = await pool.query<RowDataPacket[]>(
      "SELECT id, empleadoId, vehiculoId, fechaPago, total, detalle FROM liquidaciones_conductor WHERE mes = ? ORDER BY id",
      [m],
    );
    const conductores: LiquidacionMesConductor[] = [];
    const periodo = periodoConductores(m);
    // Los carros de cada empleado con fechas (para los dias de cada carro), si hacen falta.
    let asignaciones: Map<number, Array<{ vehiculoId: number; desde: string; hasta: string | null }>> | null = null;
    for (const e of empleados) {
      const suyos = viajes.filter((v) => v.empleadoId === e.id);
      const linea = nominaDelMes?.lineas.find((l) => l.empleadoId === e.id) ?? null;
      const susPrestamos = prestamos.filter((p) => p.empleadoId === e.id);
      const descuento = (p: Prestamo) => p.descuentos.find((x) => x.mes === m)?.valor ?? null;
      const visibles = susPrestamos.filter((p) => p.saldo > 0 || descuento(p) !== null);
      // Salen todos los que trabajaban en el periodo, aunque no tengan viajes (asi se les pueden traer viajes de otro mes).
      if (!suyos.length && !linea && !visibles.length && !trabajabaEn(e.fechaIngreso, e.fechaRetiro, periodo)) continue;
      // Sin nomina del mes: el calculo provisional con su producido (no espera la nomina).
      const viajesLiq = suyos.map((v) => ({ producido: v.producido, saldo: v.cuenta?.saldo ?? null, integro: v.integro }));
      let calculo = linea?.calculo ?? null;
      if (!calculo) {
        const base = liquidarConductor({
          viajes: viajesLiq,
          pctSalarial: Number(e.pctSalarial),
          pctViaticos: Number(e.pctViaticos),
          nomina: null,
          prestamos: 0,
        });
        calculo = await nomina.provisional(e.id, m, base.producido, base.integro).catch(() => null);
      }
      const liq = liquidarConductor({
        viajes: viajesLiq,
        pctSalarial: Number(e.pctSalarial),
        pctViaticos: Number(e.pctViaticos),
        nomina: calculo ? { devengado: calculo.devengado, deducciones: c2(calculo.saludEmpleado + calculo.pensionEmpleado), neto: calculo.neto } : null,
        prestamos: susPrestamos.reduce((s, p) => s + (descuento(p) ?? 0), 0),
      });
      const pagada = pagadas.find((p) => p.empleadoId === e.id && !Number(p.vehiculoId));
      // Pagada: se muestra como se pago (la foto de ese momento); asi un cambio posterior no la altera.
      if (pagada?.detalle) {
        try {
          const foto = JSON.parse(String(pagada.detalle)) as LiquidacionMesConductor;
          // Las fotos de antes no traen el concepto del prestamo: se toma del prestamo.
          foto.prestamosDetalle = (foto.prestamosDetalle ?? []).map((p) => ({
            ...p,
            nota: p.nota ?? susPrestamos.find((x) => x.id === p.prestamoId)?.nota ?? null,
          }));
          conductores.push({ ...foto, pagada: { fechaPago: dia(pagada.fechaPago)!, total: Number(pagada.total) }, congelada: true });
          continue;
        } catch {
          // Foto danada: se recalcula.
        }
      }
      const fila: LiquidacionMesConductor = {
        ...liq,
        empleadoId: e.id,
        nombre: e.nombre,
        empresa: e.empresa,
        pctSalarial: Number(e.pctSalarial),
        pctViaticos: Number(e.pctViaticos),
        nomina: calculo
          ? {
              nominaId: linea && nominaDelMes ? nominaDelMes.id : null,
              provisional: !(linea && nominaDelMes),
              estado: linea && nominaDelMes ? nominaDelMes.estado : "PROVISIONAL",
              desde: linea && nominaDelMes ? nominaDelMes.desde : periodoConductores(m).desde,
              hasta: linea && nominaDelMes ? nominaDelMes.hasta : periodoConductores(m).hasta,
              devengado: calculo.devengado,
              deducciones: c2(calculo.saludEmpleado + calculo.pensionEmpleado),
              neto: calculo.neto,
              basico: calculo.basico,
              auxilio: calculo.auxilio,
              salud: calculo.saludEmpleado,
              pension: calculo.pensionEmpleado,
            }
          : null,
        prestamosDetalle: visibles.map((p) => ({
          prestamoId: p.id,
          fecha: p.fecha,
          monto: p.monto,
          saldo: p.saldo,
          cuota: p.cuota,
          descuento: descuento(p),
          nota: p.nota,
          debe: saldoPrestamo(
            p.monto,
            p.descuentos.filter((x) => x.mes <= m).map((x) => x.valor),
          ),
        })),
        pagada: pagada ? { fechaPago: dia(pagada.fechaPago)!, total: Number(pagada.total) } : null,
      };
      // Varios carros en el mes: su liquidacion por carro (cada carro sus viajes; lo fijo por dias).
      const filasCarro = pagadas.filter((p) => p.empleadoId === e.id && Number(p.vehiculoId));
      if (fila.nomina && calculo) {
        asignaciones ??= new Map((await nomina.empleados()).map((x) => [x.id, x.vehiculos]));
        const desde = nominaDelMes?.desde ?? `${m}-01`;
        const hasta = nominaDelMes?.hasta ?? new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
        const dias = diasPorVehiculo(asignaciones.get(e.id) ?? [], desde, hasta);
        const partes = await partesDe(fila, calculo, suyos, dias, filasCarro);
        if (partes) {
          const liquidadas = partes.filter((p) => p.pagada);
          fila.partes = partes;
          fila.parcial = { liquidadas: liquidadas.length, de: partes.length };
          fila.prestamosEn = liquidadas.find((p) => p.prestamos > 0)?.placa ?? null;
          if (liquidadas.length === partes.length) {
            const fechas = liquidadas.map((p) => p.pagada!.fechaPago).sort();
            fila.pagada = { fechaPago: fechas[fechas.length - 1], total: c2(liquidadas.reduce((s, p) => s + p.pagada!.total, 0)) };
            fila.congelada = true;
          }
        }
      }
      conductores.push(fila);
    }
    // Lo ya liquidado del mes anterior de cada uno (para "Quitar de este mes": si se le pago ahi o se le pagara).
    const [previas] = await pool.query<RowDataPacket[]>("SELECT empleadoId, vehiculoId FROM liquidaciones_conductor WHERE mes = ?", [
      mesesDelViaje(`${m}-15`).anterior,
    ]);
    for (const c of conductores) c.liquidadoAnterior = previas.filter((x) => Number(x.empleadoId) === c.empleadoId).map((x) => Number(x.vehiculoId) || 0);
    // Por que quedan viajes sin conductor (los motivos que mas se repiten primero).
    const motivos = new Map<string, number>();
    for (const v of viajes)
      if (!v.empleadoId) motivos.set(v.motivoSinConductor ?? "Sin conductor", (motivos.get(v.motivoSinConductor ?? "Sin conductor") ?? 0) + 1);
    return {
      mes: m,
      conductores,
      viajesSinConductor: viajes.filter((v) => !v.empleadoId).length,
      motivosSinConductor: [...motivos].map(([motivo, n]) => ({ motivo, viajes: n })).sort((a, b) => b.viajes - a.viajes),
    };
  },

  /**
   * Liquida al conductor en un mes ({ fechaPago }: la fecha en que el gerente
   * lo liquida), con su total de ese momento, y carga de una vez el costo de
   * su nomina a sus vehiculos (gasto NOMINA en el libro, para la rentabilidad
   * y el reparto a socios sin esperar a cerrar la nomina). La nomina toma
   * estos valores y al aprobarla no lo carga otra vez. Si ya estaba
   * liquidado, solo cambia la fecha.
   *
   * Si manejo varios carros en el mes se liquida carro por carro
   * ({ vehiculoId }): sus viajes, su rojo y su parte de la nomina; el costo de
   * esa parte va solo a ese carro. Los prestamos del mes se descuentan en el
   * carro que se elija ({ conPrestamos: true }) o, si no, en el ultimo.
   */
  async pagar(empleadoId: number, mes: unknown, d: Record<string, unknown>, usuarioId: number | null, empresa: EmpresaVehiculo | null): Promise<void> {
    const m = mesDe(mes);
    const fechaPago = String(d.fechaPago ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaPago)) throw new ErrorCuadro("Escribe la fecha en que se le pago.");
    const vehiculoId = Number(d.vehiculoId ?? 0) || 0;
    const [[ya]] = await pool.query<RowDataPacket[]>("SELECT id FROM liquidaciones_conductor WHERE empleadoId = ? AND mes = ? AND vehiculoId = ?", [
      empleadoId,
      m,
      vehiculoId,
    ]);
    if (ya) {
      await pool.query("UPDATE liquidaciones_conductor SET fechaPago = ? WHERE id = ?", [fechaPago, ya.id]);
      return;
    }
    const l = (await this.liquidacion(m, empresa)).conductores.find((c) => c.empleadoId === empleadoId);
    if (!l) throw new ErrorCuadro("Ese conductor no tiene liquidacion en el mes (o es de la otra empresa).");
    if (l.totalAPagar === null) throw new ErrorCuadro(`Faltan los parametros de nomina de ${m.slice(0, 4)}: agregalos en Nomina > Parametros.`);
    if (l.congelada) throw new ErrorCuadro("Ese conductor ya esta liquidado en el mes.");
    // Sus viajes de la liquidacion (los mismos con que se calculo) y el costo de su nomina para los vehiculos.
    const suyos = (await this.viajes(m, empresa)).filter((v) => v.empleadoId === empleadoId);
    const { nomina } = await import("./nomina");
    const costo = await nomina.costoLiquidacion(empleadoId, m, { producido: l.producido, integro: l.integro }, suyos);
    let parte: ParteLiquidacion | null = null;
    let datos: LiquidacionMesConductor | ParteLiquidacion = l;
    let viajesLiq = suyos;
    let general = costo.general;
    let upcs = costo.upcs;
    let extra: Record<string, unknown> = {};
    if (!vehiculoId) {
      if (l.partes) throw new ErrorCuadro(`${l.nombre} manejo varios carros este mes: liquidalo carro por carro (cada dueno paga lo de su carro).`);
    } else {
      parte = l.partes?.find((p) => p.vehiculoId === vehiculoId) ?? null;
      if (!parte || parte.pagada) throw new ErrorCuadro("Ese carro no tiene liquidacion pendiente de este conductor en el mes.");
      const hechas = l.partes!.filter((p) => p.pagada) as Array<ParteLiquidacion & { generalVehiculo?: number; upcsCedulas?: string[] }>;
      const sinPagar = l.partes!.filter((p) => !p.pagada);
      const ultima = sinPagar.length === 1;
      const carros = l.partes!.map((p) => p.vehiculoId);
      viajesLiq = suyos.filter((v) => parte!.viajesIds.includes(v.cuadroViajeId));
      // Su costo: lo que gano en sus viajes (% y viaticos) + lo fijo de la nomina (basico, aportes y
      // prestaciones) por los dias que tuvo el carro; lo fijo que falta se parte entre los sin liquidar.
      const fijoCosto = Math.max(0, c2(costo.general - costo.calculo.variable - costo.calculo.viaticos));
      const restante = Math.max(0, c2(fijoCosto - hechas.reduce((s, h) => s + ((h as { fijoVehiculo?: number }).fijoVehiculo ?? 0), 0)));
      const fijoVehiculo = partirValor(
        restante,
        sinPagar.map((p) => p.porcentaje),
      )[sinPagar.indexOf(parte)];
      general = costo.yaEnGastos ? 0 : c2(parte.salarial + parte.viaticos + fijoVehiculo);
      extra.fijoVehiculo = fijoVehiculo;
      // La UPC adicional va con el carro al que se carga (la de otro carro, con el de mayor parte; en el ultimo, la que falte).
      const cargadas = new Set(hechas.flatMap((h) => h.upcsCedulas ?? []));
      upcs = costo.upcs.filter(
        (u) => !cargadas.has(u.cedula) && (ultima || u.vehiculoId === vehiculoId || (!carros.includes(u.vehiculoId) && carros[0] === vehiculoId)),
      );
      // Los prestamos del mes: en el carro que se elija (en el ultimo, si no se descontaron antes).
      const conPrestamos = l.prestamos > 0 && !l.prestamosEn && (ultima || d.conPrestamos === true);
      datos = {
        ...parte,
        prestamos: conPrestamos ? l.prestamos : 0,
        prestamosDetalle: conPrestamos ? l.prestamosDetalle : [],
        totalAPagar: c2((parte.totalAPagar ?? 0) - (conPrestamos ? l.prestamos : 0)),
      };
      extra = {
        ...extra,
        generalVehiculo: general,
        fraccion: costo.general > 0 ? general / costo.general : 0,
        upcsCedulas: upcs.map((u) => u.cedula),
        vehiculosConductor: carros,
        producidoConductor: l.producido,
        integroConductor: l.integro,
        viajesConductor: l.viajes,
      };
    }
    // El rojo de sus viajes (adelanto o reembolso del sueldo) pasa a su nomina, por vehiculo;
    // esos viajes quedan cargando lo que recibio. Solo las cuentas que aun no pasaron.
    const { conRojo, rojos, total: rojoTotal } = rojoDeViajes(viajesLiq);
    const reparto = parte ? [{ vehiculoId: parte.vehiculoId, porcentaje: 100 }] : costo.reparto;
    const nominaRojo = costo.yaEnGastos ? null : nominaConRojo(general, reparto, rojos);
    const rojoViajes = nominaRojo ? rojoTotal : 0;
    const cargo = nominaRojo ? nominaRojo.monto : general;
    const costoVehiculos = costo.yaEnGastos ? null : c2(cargo + upcs.reduce((s, u) => s + u.valor, 0)) || null;
    const foto = { ...datos, ...extra, calculoNomina: costo.calculo, viajesIds: viajesLiq.map((v) => v.cuadroViajeId), costoVehiculos, rojoViajes };
    const [res] = await pool.query<ResultSetHeader>(
      "INSERT INTO liquidaciones_conductor (empleadoId, vehiculoId, mes, fechaPago, total, detalle, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [empleadoId, vehiculoId, m, fechaPago, datos.totalAPagar, JSON.stringify(foto), usuarioId],
    );
    const liquidacionConductorId = res.insertId;
    const origen = { origen: "LIQUIDACION", creditoId: null, liquidacionConductorId };
    const cuentasMarcadas: number[] = [];
    const enCarro = parte ? ` en ${parte.placa}` : "";
    try {
      if (cargo > 0)
        await gastos.crear(
          {
            empresa: l.empresa,
            tipo: "GASTO",
            categoria: "NOMINA",
            descripcion:
              `Nomina ${m}: ${l.nombre}${enCarro} (liquidado en Cuentas conductores)` +
              (rojoViajes ? `; incluye el rojo de sus viajes: ${Math.round(rojoViajes).toLocaleString("es-CO")}` : ""),
            monto: cargo,
            causaDesde: costo.causaDesde,
            causaHasta: costo.causaHasta,
            destinos: nominaRojo
              ? nominaRojo.vehiculos.map((v) => ({ tipo: "VEHICULO", id: v.vehiculoId, modo: "FIJO", valor: v.valor }))
              : reparto.map((r) => ({ tipo: "VEHICULO", id: r.vehiculoId, modo: "PARTE", valor: r.porcentaje })),
          },
          usuarioId,
          origen,
        );
      if (nominaRojo) await this.marcarRojo(conRojo, { liquidacionConductorId }, usuarioId, cuentasMarcadas);
      for (const u of upcs)
        await gastos.crear(
          {
            empresa: l.empresa,
            tipo: "GASTO",
            categoria: "NOMINA",
            descripcion: `UPC adicional ${m}: ${u.nombre} (CC ${u.cedula}), cotizante ${l.nombre}`,
            monto: u.valor,
            causaDesde: costo.causaDesde,
            causaHasta: costo.causaHasta,
            destinos: [{ tipo: "VEHICULO", id: u.vehiculoId, modo: "PARTE", valor: 1 }],
          },
          usuarioId,
          origen,
        );
    } catch (exc) {
      // Si no se pudo cargar (mes cerrado, por ejemplo), no queda liquidado a medias.
      await pool.query("DELETE FROM gastos WHERE liquidacionConductorId = ?", [liquidacionConductorId]);
      await this.devolverRojo(liquidacionConductorId, usuarioId, cuentasMarcadas).catch(() => {});
      await pool.query("DELETE FROM liquidaciones_conductor WHERE id = ?", [liquidacionConductorId]);
      throw exc;
    }
    // El gasto provisional de su nomina queda solo con lo que falta.
    await nomina.sincronizarBorradores(usuarioId).catch((exc) => console.error(`Provisionales de nomina: ${(exc as Error).message}`));
  },

  /**
   * Quita la liquidacion (la de un carro, con vehiculoId) y el costo que cargo
   * a los vehiculos (no si la nomina del mes ya se aprobo con ella).
   */
  async quitarPago(empleadoId: number, mes: unknown, empresa: EmpresaVehiculo | null, vehiculoId = 0): Promise<void> {
    const m = mesDe(mes);
    if (empresa && !(await this.liquidacion(m, empresa)).conductores.some((c) => c.empleadoId === empleadoId))
      throw new ErrorCuadro("Ese conductor es de la otra empresa.");
    const [[liq]] = await pool.query<RowDataPacket[]>("SELECT id FROM liquidaciones_conductor WHERE empleadoId = ? AND mes = ? AND vehiculoId = ?", [
      empleadoId,
      m,
      vehiculoId,
    ]);
    if (!liq) return;
    const { nomina } = await import("./nomina");
    const aprobada = (await nomina.nominas({})).find((n) => n.producidoHasta.slice(0, 7) === m && n.estado === "APROBADA");
    if (aprobada?.lineas.some((x) => x.empleadoId === empleadoId))
      throw new ErrorCuadro("La nomina de ese mes ya se aprobo con esta liquidacion: reabrela en Nomina antes de quitarla.");
    await gastos.borrarDeLiquidacion(liq.id);
    await this.devolverRojo(liq.id, null);
    await pool.query("DELETE FROM liquidaciones_conductor WHERE id = ?", [liq.id]);
    await nomina.sincronizarBorradores(null).catch((exc) => console.error(`Provisionales de nomina: ${(exc as Error).message}`));
  },

  /**
   * El costo de los conductores va completo al mes de sus viajes
   * (causacionConductores): pone asi las fechas de los gastos de las
   * liquidaciones que quedaron causados por los dias del periodo de nomina. Los
   * de meses cerrados se dejan como estan.
   */
  async recausarLiquidaciones(): Promise<void> {
    const { causacionConductores } = await import("./nomina");
    const [gs] = await pool.query<RowDataPacket[]>(
      "SELECT g.id, l.mes FROM gastos g JOIN liquidaciones_conductor l ON l.id = g.liquidacionConductorId WHERE g.anulado = 0",
    );
    for (const g of gs) {
      try {
        const causa = await causacionConductores(String(g.mes));
        if (await gastos.recausar(Number(g.id), causa.causaDesde, causa.causaHasta)) console.log(`Gasto ${g.id} (liquidacion de ${g.mes}) causado en su mes`);
      } catch (exc) {
        console.warn(`No se pudo pasar el gasto ${g.id} a su mes:`, (exc as Error).message);
      }
    }
  },

  /**
   * Devuelve a sus viajes el rojo que una liquidacion paso a la nomina: las
   * cuentas vuelven a cargar todos sus gastos (como antes de liquidar).
   */
  async devolverRojo(liquidacionConductorId: number, usuarioId: number | null, viajes?: number[]): Promise<void> {
    await devolverRojoDe("liquidacionConductorId", liquidacionConductorId, usuarioId, viajes);
  },

  /** Devuelve a sus viajes el rojo que paso a la nomina al aprobarla (al reabrirla o si falla la aprobacion). */
  async devolverRojoNomina(nominaId: number, usuarioId: number | null): Promise<void> {
    await devolverRojoDe("nominaRojoId", nominaId, usuarioId);
  },

  /**
   * Marca que el rojo de esas cuentas de viaje ya esta en una nomina (de la
   * liquidacion o de la nomina aprobada) y deja cada viaje cargando lo que
   * recibio el conductor. `marcados` junta los viajes tocados (para deshacer).
   */
  async marcarRojo(
    conRojo: ViajeConductor[],
    marca: { liquidacionConductorId?: number; nominaId?: number },
    usuarioId: number | null,
    marcados: number[] = [],
  ): Promise<void> {
    for (const v of conRojo) {
      await pool.query("UPDATE cuentas_viaje SET rojoLiquidado = ?, liquidacionConductorId = ?, nominaRojoId = ? WHERE id = ?", [
        v.cuenta!.saldo,
        marca.liquidacionConductorId ?? null,
        marca.nominaId ?? null,
        v.cuenta!.id,
      ]);
      marcados.push(v.cuadroViajeId);
      await this.sincronizarGasto(v.cuadroViajeId, usuarioId);
    }
  },

  /**
   * Una sola vez por liquidacion: las que se hicieron antes de que el rojo
   * pasara a la nomina y ya cargaron su costo a los vehiculos: su gasto de
   * nomina se rehace con el rojo de sus viajes y esos viajes quedan cargando
   * lo que recibio el conductor. Lo que no se pueda (un mes cerrado) se deja
   * como estaba y se avisa en el registro. Las liquidaciones sin costo
   * cargado toman el rojo al aprobar la nomina.
   */
  async aplicarRojoPendiente(): Promise<void> {
    const [liqs] = await pool.query<RowDataPacket[]>(
      `SELECT l.id, l.mes, l.detalle FROM liquidaciones_conductor l
        WHERE JSON_EXTRACT(l.detalle, '$.rojoViajes') IS NULL
          AND EXISTS (SELECT 1 FROM gastos g WHERE g.liquidacionConductorId = l.id AND g.anulado = 0 AND g.descripcion NOT LIKE 'UPC adicional%')`,
    );
    for (const l of liqs) {
      try {
        const foto = JSON.parse(String(l.detalle)) as Record<string, unknown> & { viajesIds?: number[] };
        const [[g]] = await pool.query<RowDataPacket[]>(
          "SELECT * FROM gastos WHERE liquidacionConductorId = ? AND anulado = 0 AND descripcion NOT LIKE 'UPC adicional%' LIMIT 1",
          [l.id],
        );
        const ids = new Set(foto.viajesIds ?? []);
        const suyos = (await this.viajes(String(l.mes), null)).filter((v) => ids.has(v.cuadroViajeId));
        const { conRojo, rojos, total } = rojoDeViajes(suyos);
        // El reparto con que se cargo la nomina: el % de cada vehiculo segun sus destinos.
        const destinos = (typeof g.destinos === "string" ? JSON.parse(g.destinos) : g.destinos) as Array<{ id: number; valor: number }>;
        const sumaPartes = destinos.reduce((t, d) => t + Number(d.valor), 0) || 1;
        const reparto = destinos.map((d) => ({ vehiculoId: Number(d.id), porcentaje: (Number(d.valor) * 100) / sumaPartes }));
        const conRojoNomina = conRojo.length ? nominaConRojo(Number(g.monto), reparto, rojos) : null;
        if (conRojoNomina) {
          await gastos.borrarGastoDeOrigen(g.id);
          await gastos.crear(
            {
              empresa: g.empresa,
              tipo: "GASTO",
              categoria: "NOMINA",
              descripcion: `${g.descripcion}; incluye el rojo de sus viajes: ${Math.round(total).toLocaleString("es-CO")}`,
              monto: conRojoNomina.monto,
              causaDesde: dia(g.causaDesde)!,
              causaHasta: dia(g.causaHasta)!,
              destinos: conRojoNomina.vehiculos.map((v) => ({ tipo: "VEHICULO", id: v.vehiculoId, modo: "FIJO", valor: v.valor })),
            },
            g.creadoPorId ?? null,
            { origen: "LIQUIDACION", creditoId: null, liquidacionConductorId: l.id },
          );
          await this.marcarRojo(conRojo, { liquidacionConductorId: l.id }, null);
        }
        const [[suma]] = await pool.query<RowDataPacket[]>("SELECT SUM(monto) AS m FROM gastos WHERE liquidacionConductorId = ? AND anulado = 0", [l.id]);
        foto.rojoViajes = conRojoNomina ? total : 0;
        foto.costoVehiculos = suma?.m === null || suma?.m === undefined ? null : Number(suma.m);
        await pool.query("UPDATE liquidaciones_conductor SET detalle = ? WHERE id = ?", [JSON.stringify(foto), l.id]);
        if (conRojoNomina) console.log(`Rojo de la liquidacion ${l.id} (${l.mes}) pasado a su nomina: ${total}`);
      } catch (exc) {
        console.warn(`No se pudo pasar el rojo de la liquidacion ${l.id} a su nomina:`, (exc as Error).message);
      }
    }
  },
};

/**
 * La liquidacion por carro de un conductor que manejo varios en el mes (null
 * si fue uno solo). Cada carro liquida solo sus viajes con cuenta de viaje:
 * su % salarial y viaticos sobre ellos y su rojo (los sin cuenta no entran:
 * no todos los duenos hacen las cuentas al tiempo). Lo fijo de la nomina
 * (basico, auxilio, salud y pension) lo pagan los carros de la empresa del
 * conductor, por los dias que tuvo cada uno; los de la otra empresa no. Las ya liquidadas quedan como se liquidaron y lo fijo que falta se
 * parte entre las demas.
 */
async function partesDe(
  c: LiquidacionMesConductor,
  calculo: CalculoLinea,
  suyos: ViajeConductor[],
  dias: Map<number, number>,
  filas: RowDataPacket[],
): Promise<ParteLiquidacion[] | null> {
  const hechas = new Map<number, ParteLiquidacion>();
  for (const f of filas) {
    const foto = leerFoto(f.detalle) as ParteLiquidacion | null;
    if (foto) hechas.set(Number(f.vehiculoId), { ...foto, pagada: { fechaPago: dia(f.fechaPago)!, total: Number(f.total) }, congelada: true });
  }
  const viajesPor = new Map<number, number>();
  for (const v of suyos) if (v.vehiculoId) viajesPor.set(v.vehiculoId, (viajesPor.get(v.vehiculoId) ?? 0) + 1);
  const conDias = [...dias].filter(([, d]) => d > 0).map(([v]) => v);
  // El de mas dias primero (se lleva los viajes sin carro y el redondeo).
  const ids = [...new Set([...conDias, ...viajesPor.keys(), ...hechas.keys()])].sort(
    (a, b) => (dias.get(b) ?? 0) - (dias.get(a) ?? 0) || (viajesPor.get(b) ?? 0) - (viajesPor.get(a) ?? 0) || a - b,
  );
  if (ids.length < 2 && !hechas.size) return null;
  const [vs] = await pool.query<RowDataPacket[]>("SELECT id, placa, empresa FROM vehiculos WHERE id IN (?)", [ids]);
  const placas = new Map(vs.map((v) => [Number(v.id), String(v.placa)]));
  const empresaDe = new Map(vs.map((v) => [Number(v.id), String(v.empresa ?? "")]));
  // Lo fijo lo pagan los carros de la empresa del conductor (por dias); los de la otra empresa solo sus viajes.
  const propios = ids.filter((id) => empresaDe.get(id) === c.empresa && (dias.get(id) ?? 0) > 0);
  const pesoFijo = (id: number) => (propios.length ? (propios.includes(id) ? (dias.get(id) ?? 0) : 0) : (dias.get(id) ?? 0));
  const n = c.nomina!;
  const totalPeso = ids.reduce((s, id) => s + pesoFijo(id), 0);
  // Lo fijo del mes, partido por dias entre los carros sin liquidar (menos lo que ya llevaron los liquidados).
  const fijos: FijosNomina = {
    basico: n.basico,
    auxilio: n.auxilio,
    salud: n.salud,
    pension: n.pension,
    otros: c2(n.neto - (calculo.variable + calculo.viaticos + n.basico + n.auxilio - n.salud - n.pension)),
  };
  const sinLiquidar = ids.filter((id) => !hechas.has(id));
  const claves = Object.keys(fijos) as Array<keyof FijosNomina>;
  const partidos = new Map(
    claves.map((k) => {
      const resta = c2(fijos[k] - [...hechas.values()].reduce((s, h) => s + (h.fijos?.[k] ?? 0), 0));
      return [k, partirValor(resta, sinLiquidar.map(pesoFijo))];
    }),
  );
  return ids.map((id): ParteLiquidacion => {
    const hecha = hechas.get(id);
    if (hecha) return hecha;
    const i = sinLiquidar.indexOf(id);
    const delCarro = suyos.filter((v) => v.vehiculoId === id || (!v.vehiculoId && id === ids[0]));
    const conCuenta = delCarro.filter((v) => v.cuenta);
    const f = Object.fromEntries(claves.map((k) => [k, partidos.get(k)![i]])) as unknown as FijosNomina;
    // Lo suyo: el % sobre los viajes del carro con cuenta.
    const base = liquidarConductor({
      viajes: conCuenta.map((v) => ({ producido: v.producido, saldo: v.cuenta!.saldo, integro: v.integro })),
      pctSalarial: c.pctSalarial,
      pctViaticos: c.pctViaticos,
      nomina: null,
      prestamos: 0,
    });
    const devengado = c2(f.basico + f.auxilio + base.salarial + base.viaticos + f.otros);
    const deducciones = c2(f.salud + f.pension);
    const neto = c2(devengado - deducciones);
    return {
      ...base,
      viajes: delCarro.length,
      viajesSinCuenta: delCarro.length - conCuenta.length,
      netoNomina: neto,
      totalAPagar: c2(neto + base.saldoCuentas),
      empleadoId: c.empleadoId,
      nombre: c.nombre,
      empresa: c.empresa,
      pctSalarial: c.pctSalarial,
      pctViaticos: c.pctViaticos,
      nomina: { ...n, devengado, deducciones, neto, basico: f.basico, auxilio: f.auxilio, salud: f.salud, pension: f.pension },
      prestamosDetalle: [],
      pagada: null,
      vehiculoId: id,
      placa: placas.get(id) ?? "?",
      dias: dias.get(id) ?? 0,
      porcentaje: totalPeso > 0 ? c2((pesoFijo(id) * 100) / totalPeso) : 0,
      otraEmpresa: !!empresaDe.get(id) && empresaDe.get(id) !== c.empresa,
      viajesIds: conCuenta.map((v) => v.cuadroViajeId),
      fijos: f,
    };
  });
}

/**
 * Viajes con cuenta de viaje cuyo rojo aun no paso a una nomina (y con
 * vehiculo), el rojo de cada vehiculo y el total.
 */
export function rojoDeViajes(viajes: ViajeConductor[]): { conRojo: ViajeConductor[]; rojos: Map<number, number>; total: number } {
  const conRojo = viajes.filter((v) => v.cuenta && v.vehiculoId && v.cuenta.rojoLiquidado == null && v.cuenta.saldo !== 0);
  const rojos = new Map<number, number>();
  for (const v of conRojo) rojos.set(v.vehiculoId!, c2((rojos.get(v.vehiculoId!) ?? 0) + v.cuenta!.saldo));
  return { conRojo, rojos, total: c2(conRojo.reduce((t, v) => t + v.cuenta!.saldo, 0)) };
}

/** Quita la marca del rojo (por liquidacion o por nomina) y deja esos viajes cargando sus gastos otra vez. */
async function devolverRojoDe(campo: "liquidacionConductorId" | "nominaRojoId", id: number, usuarioId: number | null, viajes?: number[]): Promise<void> {
  const [cuentas] = await pool.query<RowDataPacket[]>(`SELECT cuadroViajeId FROM cuentas_viaje WHERE ${campo} = ?`, [id]);
  const ids = [...new Set([...cuentas.map((c) => c.cuadroViajeId as number), ...(viajes ?? [])])];
  await pool.query(`UPDATE cuentas_viaje SET rojoLiquidado = NULL, liquidacionConductorId = NULL, nominaRojoId = NULL WHERE ${campo} = ?`, [id]);
  for (const v of ids) await conductores.sincronizarGasto(v, usuarioId);
}

/** Para las pruebas y el formulario: los conceptos con su nombre. */
export const CONCEPTOS_CUENTA: ReadonlyArray<readonly [Concepto, string]> = CONCEPTOS;
