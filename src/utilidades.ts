/**
 * Utilidades (fases 3 y 4 del modulo de gastos): cascada de rentabilidad por
 * vehiculo, fondo de cada vehiculo y reparto entre socios mes a mes,
 * participaciones (quien es dueno de que vehiculo y en que porcentaje, con
 * vigencia), rentabilidad de la empresa y la cuenta de cada socio. Los
 * calculos estan en calculoUtilidades.ts.
 *
 * - Periodo de cada mes: el del cierre, como las cuentas de los conductores
 *   (noviembre = del 27 de octubre al 26 de noviembre); el cierre de un mes se
 *   puede mover (cortes_reparto) y el siguiente arranca al dia siguiente.
 * - Viajes: los de Rentabilidad (flete, descuentos, anticipos y saldo del
 *   dueno, ya calculados) de los vehiculos de la flota propia, por su fecha.
 * - Libro de gastos: lo que le toco a cada vehiculo, socio o a la empresa
 *   (gastos_reparto) en el mes, por fecha de causacion; los ingresos restan.
 * - Fondo de cada vehiculo: arranca en el mes de inicio (el primer periodo
 *   completo desde la fecha de inicio de los gastos) con su saldo inicial;
 *   cada mes suma la utilidad, resta lo que se le pago al dueno
 *   (los carros en sociedad de MAURICIO: solo las liquidaciones a duenos
 *   registradas a mano, por su fecha; los demas: los viajes pagados al dueno,
 *   por la fecha de pago) y lo que se reparte. La base
 *   (10.000.000 por defecto) no se reparte. Todo editable (fondos_vehiculo).
 * - Aprobar: carro por carro (repartos_vehiculos) con lo que de verdad se le
 *   repartio (puede ser 0); ese carro debe estar aprobado en el mes
 *   anterior. No depende del cierre de Gastos: lo aprobado es una foto, y un
 *   gasto que entre despues no la cambia. Un carro sin aprobar no repartio nada: todo
 *   lo que tenia antes de repartir pasa al mes siguiente. Con todos los carros
 *   aprobados se guarda tambien la foto del mes (repartos_utilidades). Solo se
 *   anula el ultimo mes aprobado de cada carro.
 * - Empresa (estado de resultados, ver estadoEmpresa): la rentabilidad de los
 *   viajes de terceros + los reconocidos (de todos los carros) + T. Lopez
 *   cobrado en los viajes - los gastos que asume la empresa. El anticipo de
 *   renta va aparte (impuesto pagado por adelantado). No se reparte.
 * - Los reconocidos no entran a la cascada de los carros: son de la empresa.
 * - Socios: los de la empresa y los externos. La cuenta de cada socio arranca
 *   en su saldo inicial, suma el neto de cada mes aprobado y resta los pagos
 *   (pagos_socios); lo que no le alcanza se acumula para el mes siguiente.
 *   Solo cuenta lo de los carros aprobados (y sus gastos propios del mes, si
 *   tiene algun carro aprobado en el).
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia, ErrorCuadro, hoyColombia } from "./cuadro";
import { rentabilidad } from "./rentabilidad";
import { nominaDeVehiculos } from "./nominaVehiculos";
import { cierresReparto, deudasSocios } from "./deudasSocios";
import type { NominaEnVehiculo } from "./nominaVehiculos";
import type { FilaRentabilidad } from "./rentabilidad";
import {
  cascadas,
  cierreDe,
  cuentaSocio,
  estadoEmpresa,
  filasConCuentaDelViaje,
  liquidadoPorVehiculo,
  mesDelReparto,
  mesInicioReparto,
  participacionPonderada,
  pasoDe,
  periodoReparto,
  repartoMes,
} from "./calculoUtilidades";
import type {
  Cascada,
  EstadoEmpresa,
  FondoVehiculo,
  MesCuenta,
  Participacion,
  PartidaGasto,
  ReconocidoEmpresa,
  RepartoSocio,
  TLopezVehiculo,
  ViajeCascada,
} from "./calculoUtilidades";
import type { EmpresaVehiculo } from "./roles";

/** Un viaje de terceros en la rentabilidad de la empresa. */
export interface ViajeTercero {
  id: number;
  fecha: string;
  placa: string;
  tercero: string | null;
  cliente: string;
  manifiesto: string | null;
  /** Remision del viaje en el Cuadro pagos. */
  remision: string | null;
  /** Link (Drive) de la remision escaneada. */
  remisionUrl: string | null;
  /** Link (Drive) de la factura. */
  facturaUrl: string | null;
  flete: number;
  saldoEmpresa: number;
  saldoTercero: number;
  rentabilidad: number;
  anticipoRenta: number;
  ganancia: number;
  /** Sin valor pactado con el tercero en Pago a terceros: su rentabilidad no es real (sale todo el flete). */
  sinPactar: boolean;
  /**
   * Los descuentos uno por uno (para el reporte de la empresa). Saldo empresa =
   * flete - retencion - reteIca - supertransporte - comision - tLopez -
   * despachos. Saldo tercero = fletePactado - retencionTercero -
   * reteIcaTercero - bancaria - supertransporteTercero - poliza -
   * otrosDescuentos. Rentabilidad = saldo empresa - saldo tercero - otros
   * descuentos. Opcionales: las fotos de meses aprobados antes no los traen.
   */
  retencion?: number;
  reteIca?: number;
  supertransporte?: number;
  comision?: number;
  tLopez?: number;
  despachos?: number;
  fletePactado?: number;
  retencionTercero?: number;
  reteIcaTercero?: number;
  bancaria?: number;
  supertransporteTercero?: number;
  poliza?: number;
  otrosDescuentos?: number;
  otrosConcepto?: string | null;
}

/** La cascada, el fondo y el reparto de un mes. */
export interface UtilidadesMes {
  mes: string;
  /** Periodo del reparto: del dia siguiente al cierre del mes anterior hasta el cierre de este. */
  desde?: string;
  hasta?: string;
  /** El cierre de este mes se cambio a mano (si no, el dia de cierre por defecto). */
  cierreManual?: boolean;
  /** Mes en que arrancan los fondos (el de la fecha de inicio de los gastos). */
  inicio: string;
  /** Mes cerrado en Gastos. */
  cerrado: boolean;
  /** Si esta aprobado: quien y cuando (y entonces los datos son la foto guardada). */
  aprobado: { por: string | null; en: string } | null;
  /** Meses anteriores sin todos los carros aprobados (en los carros sin aprobar no se repartio nada). */
  pendientes: string[];
  gmfPorMil: number;
  vehiculos: Array<{
    vehiculoId: number;
    placa: string;
    empresa: EmpresaVehiculo;
    dueno: string | null;
    /** Participacion del mes, ponderada por los dias. */
    participaciones: Array<{ socioId: number; socio: string; porcentaje: number }>;
    cascada: Cascada;
    detalleViajes: ViajeCascada[];
    fondo: FondoVehiculo | null;
    /** Reparto de este carro aprobado en el mes: quien y cuando (su fondo es la foto de ese dia). */
    aprobado?: { por: string | null; en: string } | null;
    /** La nomina cargada al vehiculo (paso 4) concepto por concepto: sueldo, %, rojo, aportes y prestaciones. */
    nomina?: NominaEnVehiculo[];
  }>;
  socios: Array<RepartoSocio & { nombre: string; externo: boolean }>;
  /** Vehiculos que reparten o liquidan algo sin participacion que sume 100 %. */
  sinParticipacion: string[];
  /** Socios que hoy le deben a la empresa (Gastos > Deudas de socios): el reparto solo avisa, no descuenta solo. */
  deudasPendientes?: Array<{ socioId: number; socio: string; saldo: number; deudas: number }>;
  /** Estado de resultados de la empresa (no se reparte). */
  empresa: EstadoEmpresa & {
    detalleTerceros: ViajeTercero[];
    detalleReconocidos: ReconocidoEmpresa[];
    detalleTLopez: TLopezVehiculo[];
    /** "% empresa" cobrado a cada carro de Transportes Lopez. */
    detallePctEmpresa?: TLopezVehiculo[];
    gastos: PartidaGasto[];
  };
}

/** Lo que ve cada rol de Utilidades. */
export interface VistaUtilidades {
  /** Fondos y reparto por socio (administrativas: no). */
  reparto: boolean;
  /** Rentabilidad de los viajes de terceros (M&C: no). */
  terceros: boolean;
  /** Estado de resultados de la empresa (solo el rol total); sin el, la empresa va en cero. */
  empresa: boolean;
  /** Solo estos vehiculos y sus socios (M&C: sus carros y los visibles para todos); null = todos. */
  vehiculos?: number[] | null;
}

/** Configuracion del fondo de un vehiculo. */
export interface ConfigFondo {
  vehiculoId: number;
  placa: string;
  empresa: EmpresaVehiculo;
  base: number;
  saldoInicial: number;
  nota: string | null;
  /** Mes desde el que se lleva su cuenta en el reparto (null: desde el inicio); antes no acumula nada y su saldo inicial arranca ese mes. */
  desde: string | null;
}

/** Un socio: de la empresa o externo (solo esta en una sociedad). */
export interface Socio {
  id: number;
  nombre: string;
  activo: boolean;
  externo: boolean;
  documento: string | null;
  nota: string | null;
  /** Lo que se le debia (o el debia, negativo) antes de empezar en el sistema. */
  saldoInicial: number;
}

/** La cuenta de un socio: cada mes con su detalle, sus pagos y el saldo. */
export interface CuentaSocio extends Socio {
  meses: Array<MesCuenta & { detalle: Pick<RepartoSocio, "repartido" | "gmf" | "liquidado" | "recibido" | "totalGastosPropios"> | null }>;
  pagos: Array<{ id: number; fecha: string; monto: number; nota: string | null; soporteUrl: string | null; registradoPor: string | null }>;
  /** Lo que se le debe hoy (negativo = lo que debe el). */
  saldo: number;
}

/** Lo que se lee de la foto de un mes aprobado para el fondo del siguiente. */
type FotoMes = { vehiculos?: Array<{ fondo: FondoVehiculo | null }> };

/** Base de un fondo cuando no se ha configurado. */
export const BASE_POR_DEFECTO = 10_000_000;

/** Normaliza una placa ("SZX-880" -> "SZX880"). */
const placaClave = (p: string) => p.replace(/[^A-Z0-9]/gi, "").toUpperCase();
/** El dia anterior a una fecha. */
const diaAntes = (f: string) => new Date(Date.parse(f) - 86_400_000).toISOString().slice(0, 10);
/** Redondea a centavos. */
const c2 = (v: number) => Math.round(v * 100) / 100;
/** JSON guardado a objeto. */
function json<T>(v: unknown, defecto: T): T {
  try {
    return typeof v === "string" && v ? (JSON.parse(v) as T) : defecto;
  } catch {
    return defecto;
  }
}
/** Mes "AAAA-MM" valido. */
function mesDe(v: unknown): string {
  const m = String(v ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new ErrorCuadro("Elige el mes.");
  return m;
}
/** El mes anterior a "AAAA-MM". */
const mesAnterior = (m: string) => {
  const [a, n] = m.split("-").map(Number);
  return n === 1 ? `${a - 1}-12` : `${a}-${String(n - 1).padStart(2, "0")}`;
};
/** Fecha (Date o texto) a ISO. */
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

/** El mes siguiente a "AAAA-MM". */
const mesSiguiente = (m: string) => {
  const [a, n] = m.split("-").map(Number);
  return n === 12 ? `${a + 1}-01` : `${a}-${String(n + 1).padStart(2, "0")}`;
};

/** Lo aprobado de un carro en un mes. */
interface AprobacionVehiculo {
  repartimos: number;
  fondo: FondoVehiculo;
  por: string | null;
  en: string;
}

/** Los carros aprobados de un mes (vehiculoId -> lo aprobado). */
async function aprobadosDelMes(mes: string): Promise<Map<number, AprobacionVehiculo>> {
  const [filas] = await pool.query<RowDataPacket[]>(
    "SELECT r.vehiculoId, r.repartimos, r.fondo, r.aprobadoEn, u.nombre AS por FROM repartos_vehiculos r LEFT JOIN usuarios u ON u.id = r.aprobadoPorId WHERE r.mes = ?",
    [mes],
  );
  return new Map(
    filas.map((f) => [
      f.vehiculoId as number,
      { repartimos: Number(f.repartimos), fondo: json<FondoVehiculo>(f.fondo, null as unknown as FondoVehiculo), por: f.por ?? null, en: iso(f.aprobadoEn) },
    ]),
  );
}

/** Mes de inicio de los fondos (el primer periodo completo desde la fecha de inicio de los gastos) y el 4 x 1000. */
async function parametros(): Promise<{ inicio: string; gmfPorMil: number }> {
  const [[p]] = await pool.query<RowDataPacket[]>("SELECT gastosDesde, gmfPorMil FROM parametros_empresa WHERE id = 1");
  return {
    inicio: mesInicioReparto(dia(p?.gastosDesde) ?? "2026-10-01", await cierresReparto()),
    gmfPorMil: p?.gmfPorMil === undefined || p?.gmfPorMil === null ? 4 : Number(p.gmfPorMil),
  };
}

/** Lo que se decidio repartir de cada vehiculo ({ vehiculoId: monto }), validado. */
function repartimosDe(x: unknown): Map<number, number> {
  const r = new Map<number, number>();
  if (!x || typeof x !== "object") return r;
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (v === null || v === undefined || v === "") continue;
    const monto = Number(v);
    if (!Number.isFinite(monto) || monto < 0) throw new ErrorCuadro("Lo que se reparte de cada vehiculo debe ser un valor de cero o mas.");
    r.set(Number(k), Math.round(monto * 100) / 100);
  }
  return r;
}

/**
 * Solo los vehiculos dados y los socios que tienen parte en ellos (M&C). Si un
 * socio tiene tambien otros carros, lo suyo se recalcula solo con estos.
 */
export function soloVehiculos(u: UtilidadesMes, ids: Set<number>): UtilidadesMes {
  const vehiculos = u.vehiculos.filter((v) => ids.has(v.vehiculoId));
  const placas = new Set(vehiculos.map((v) => v.placa));
  const socios = u.socios
    .filter((s) => s.porVehiculo.some((p) => ids.has(p.vehiculoId)))
    .map((s) => {
      const porVehiculo = s.porVehiculo.filter((p) => ids.has(p.vehiculoId));
      if (porVehiculo.length === s.porVehiculo.length) return s;
      const suma = (k: "repartido" | "liquidado" | "recibido") => c2(porVehiculo.reduce((t, p) => t + p[k], 0));
      const repartido = suma("repartido");
      const gmf = s.repartido ? c2((s.gmf * repartido) / s.repartido) : 0;
      const liquidado = suma("liquidado");
      const recibido = suma("recibido");
      return { ...s, porVehiculo, repartido, gmf, liquidado, recibido, neto: c2(repartido - gmf - s.totalGastosPropios) };
    });
  const idsSocios = new Set(socios.map((s) => s.socioId));
  return {
    ...u,
    vehiculos,
    socios,
    sinParticipacion: u.sinParticipacion.filter((p) => placas.has(p)),
    deudasPendientes: u.deudasPendientes?.filter((d) => idsSocios.has(d.socioId)),
  };
}

/** Los vehiculos de M&C y los visibles para todos (lo que M&C ve del reparto). */
export async function vehiculosDeMyc(): Promise<number[]> {
  const [filas] = await pool.query<RowDataPacket[]>("SELECT id FROM vehiculos WHERE eliminado = 0 AND (empresa = 'MYC' OR visibleTodos = 1)");
  return filas.map((f) => f.id as number);
}

/** Los socios con parte (vigente o pasada) en esos vehiculos. */
export async function sociosDeVehiculos(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const [filas] = await pool.query<RowDataPacket[]>("SELECT DISTINCT socioId FROM participaciones WHERE vehiculoId IN (?)", [ids]);
  return new Set(filas.map((f) => f.socioId as number));
}

/** El estado de resultados de la empresa con su detalle. */
function armarEmpresa(d: {
  detalleTerceros: ViajeTercero[];
  detalleReconocidos: ReconocidoEmpresa[];
  detalleTLopez: TLopezVehiculo[];
  detallePctEmpresa?: TLopezVehiculo[];
  anticipoSocios: number;
  gastos: PartidaGasto[];
  totalGastos: number;
}): UtilidadesMes["empresa"] {
  return {
    ...estadoEmpresa({
      terceros: d.detalleTerceros,
      reconocidos: d.detalleReconocidos,
      tLopez: d.detalleTLopez,
      pctEmpresa: d.detallePctEmpresa ?? [],
      anticipoSocios: d.anticipoSocios,
      totalGastos: d.totalGastos,
    }),
    detalleTerceros: d.detalleTerceros,
    detalleReconocidos: d.detalleReconocidos,
    detalleTLopez: d.detalleTLopez,
    detallePctEmpresa: d.detallePctEmpresa ?? [],
    gastos: d.gastos,
  };
}

/** Lo de un grupo en un mes de la tendencia. */
export interface GrupoTendencia {
  ingresos: number;
  /** Descuentos, costos y gastos (en la empresa, sus gastos). */
  costos: number;
  utilidad: number;
}

/** Un mes de la tendencia de la rentabilidad. */
export interface MesTendencia {
  mes: string;
  aprobado: boolean;
  carrosLopez: GrupoTendencia;
  carrosMyc: GrupoTendencia;
  empresa: GrupoTendencia;
  /** Carros + empresa. */
  total: number;
}

/** Lo de los carros de una empresa en un mes (de su cascada). */
function grupoCarros(u: UtilidadesMes, empresa: EmpresaVehiculo): GrupoTendencia {
  const vs = u.vehiculos.filter((v) => v.empresa === empresa);
  const s = (f: (c: Cascada) => number) => c2(vs.reduce((t, v) => t + f(v.cascada), 0));
  return {
    ingresos: s((c) => c.ingresos),
    costos: s((c) => c.totalDescuentos + c.totalDirectos + c.totalConductor + c.totalGenerales),
    utilidad: s((c) => c.utilidad),
  };
}

/** Utilidades, fondos, participaciones y socios. */
export const utilidades = {
  /**
   * La tendencia de los ultimos meses hasta `hasta` (incluido): lo que dejaron
   * los carros de cada empresa y la empresa, y el total. Los meses aprobados
   * son su foto; los demas se calculan (los viajes, una sola vez).
   */
  async tendencia(hastaTexto: unknown, mesesTexto: unknown, vista: VistaUtilidades): Promise<MesTendencia[]> {
    const hasta = mesDe(hastaTexto);
    const n = Math.max(2, Math.min(12, Number(mesesTexto) || 6));
    const meses: string[] = [hasta];
    while (meses.length < n) meses.unshift(mesAnterior(meses[0]));
    const filasRent = await rentabilidad.listar();
    const resultado: MesTendencia[] = [];
    for (const mes of meses) {
      // Sin los fondos (la tendencia solo usa la utilidad): no recalcula los saldos de cada mes.
      const u = await this.mes(mes, vista, undefined, filasRent, true);
      const carrosLopez = grupoCarros(u, "LOPEZ");
      const carrosMyc = grupoCarros(u, "MYC");
      const empresa = { ingresos: u.empresa.ingresos, costos: u.empresa.totalGastos, utilidad: u.empresa.utilidad };
      resultado.push({ mes, aprobado: !!u.aprobado, carrosLopez, carrosMyc, empresa, total: c2(carrosLopez.utilidad + carrosMyc.utilidad + empresa.utilidad) });
    }
    return resultado;
  },

  /** Cascada, fondo y reparto del mes, segun lo que ve el rol. Con `repartimos`, simula (aunque este aprobado). sinSaldos: sin calcular el saldo de los fondos (la tendencia). */
  async mes(mesTexto: unknown, vista: VistaUtilidades, repartimos?: unknown, filasRent?: FilaRentabilidad[], sinSaldos = false): Promise<UtilidadesMes> {
    const mes = mesDe(mesTexto);
    const [[aprob]] = await pool.query<RowDataPacket[]>(
      "SELECT r.datos, r.aprobadoEn, u.nombre AS por FROM repartos_utilidades r LEFT JOIN usuarios u ON u.id = r.aprobadoPorId WHERE r.mes = ?",
      [mes],
    );
    const [[cierre]] = await pool.query<RowDataPacket[]>("SELECT 1 AS si FROM periodos_cierre WHERE mes = ?", [mes]);
    const datos: Omit<UtilidadesMes, "cerrado" | "aprobado"> =
      aprob && repartimos === undefined
        ? json(aprob.datos, null)!
        : await this.calcular(mes, repartimosDe(repartimos), filasRent, sinSaldos ? { saldos: new Map() } : {});
    // El periodo siempre al dia (los meses aprobados antes de esto no lo traen en su foto).
    const cierres = await cierresReparto();
    const resultado: UtilidadesMes = {
      ...datos,
      ...periodoReparto(mes, cierres),
      cierreManual: cierres.has(mes),
      cerrado: !!cierre,
      aprobado: aprob ? { por: aprob.por ?? null, en: iso(aprob.aprobadoEn) } : null,
    };
    // Cual carro esta aprobado (en la foto del mes completo tambien).
    const aprobadosCarros = await aprobadosDelMes(mes);
    resultado.vehiculos = resultado.vehiculos.map((v) => {
      const a = aprobadosCarros.get(v.vehiculoId);
      return { ...v, aprobado: a ? { por: a.por, en: a.en } : null };
    });
    // La nomina de cada carro desglosada (tambien en los meses aprobados: sale de los mismos gastos).
    const nomina = await nominaDeVehiculos(resultado.vehiculos.map((v) => v.cascada));
    resultado.vehiculos = resultado.vehiculos.map((v) => ({ ...v, nomina: nomina.get(v.vehiculoId) ?? [] }));
    return this.recortar(resultado, vista);
  },

  /** Quita lo que el rol no ve: el reparto (administrativas), los terceros y la empresa, o los carros que no son suyos (M&C). */
  recortar(u: UtilidadesMes, vista: VistaUtilidades): UtilidadesMes {
    let r = u;
    if (vista.vehiculos) r = soloVehiculos(r, new Set(vista.vehiculos));
    if (!vista.reparto) r = { ...r, vehiculos: r.vehiculos.map((v) => ({ ...v, fondo: null })), socios: [], sinParticipacion: [] };
    if (!vista.empresa) {
      // Sin nada de la empresa (ni terceros, ni reconocidos, ni T. Lopez, ni sus gastos).
      r = {
        ...r,
        empresa: armarEmpresa({ detalleTerceros: [], detalleReconocidos: [], detalleTLopez: [], anticipoSocios: 0, gastos: [], totalGastos: 0 }),
      };
    } else if (!vista.terceros) {
      // Sin los viajes de terceros ni lo cobrado en ellos (reconocidos y T. Lopez de carros de terceros).
      const e = r.empresa;
      r = {
        ...r,
        empresa: armarEmpresa({
          detalleTerceros: [],
          detalleReconocidos: (e.detalleReconocidos ?? []).filter((x) => x.propio),
          detalleTLopez: (e.detalleTLopez ?? []).filter((x) => x.propio),
          anticipoSocios: e.anticipoRenta?.descontadoSocios ?? 0,
          gastos: e.gastos,
          totalGastos: e.totalGastos,
        }),
      };
    }
    return r;
  },

  /**
   * Calcula el mes con los datos actuales y lo que se reparte de cada vehiculo
   * (lo que falte: el sugerido, o nada con sinRepartir). Los carros aprobados
   * en el mes reparten lo aprobado y su fondo es la foto. `saldos`: el saldo
   * con que arranca cada carro (si no, se calcula mes a mes desde el inicio).
   */
  async calcular(
    mes: string,
    repartimosDados: Map<number, number>,
    filasRentDadas?: FilaRentabilidad[],
    opciones: { saldos?: Map<number, number>; sinRepartir?: boolean } = {},
  ): Promise<Omit<UtilidadesMes, "cerrado" | "aprobado">> {
    const repartimos = new Map(repartimosDados);
    const { inicio, gmfPorMil } = await parametros();
    // El periodo del cierre (como las cuentas de los conductores), no el mes calendario.
    const cierres = await cierresReparto();
    const { desde, hasta } = periodoReparto(mes, cierres);
    const [flota] = await pool.query<RowDataPacket[]>(
      "SELECT id, placa, empresa, dueno FROM vehiculos WHERE eliminado = 0 AND empresa IS NOT NULL ORDER BY empresa, placa",
    );
    const porPlaca = new Map(flota.map((v) => [placaClave(v.placa), v.id as number]));
    // Los viajes de Liquidacion de viajes (la tendencia los calcula una vez para todos los meses).
    const filasRent = filasRentDadas ?? (await rentabilidad.listar());
    // Viajes con cuenta de viaje (modulo Cuentas vehiculos): su costo es lo gastado, que llega por el libro de gastos
    // como gasto directo del vehiculo; su anticipo ya no se cuenta (seria contar dos veces la plata del viaje).
    const [conCuenta] = await pool.query<RowDataPacket[]>("SELECT cuadroViajeId FROM cuentas_viaje WHERE gastoId IS NOT NULL");
    // Por viaje (trayecto), no por remesa: las demas remesas del manifiesto tampoco cuentan anticipos.
    const viajesConCuenta = filasConCuentaDelViaje(filasRent, new Set(conCuenta.map((c) => c.cuadroViajeId as number)));
    const delMes = filasRent.filter((f) => f.fecha >= desde && f.fecha <= hasta);
    // 1 y 2 (y los anticipos del 3): los viajes de Rentabilidad de la flota propia en el mes (sin los reconocidos: son de la empresa).
    const viajes: ViajeCascada[] = delMes
      .filter((f) => !f.concepto && porPlaca.has(placaClave(f.placa)))
      .map((f) => ({
        id: f.id,
        vehiculoId: porPlaca.get(placaClave(f.placa))!,
        fecha: f.fecha,
        manifiesto: f.manifiesto,
        remisionUrl: f.remisionUrl,
        facturaUrl: f.facturaUrl,
        cliente: f.empresa,
        flete: f.valorEmpresa,
        retencion: f.retencion,
        reteIca: f.reteIca,
        anticipoRenta: f.anticipoRenta,
        bancaria: f.bancaria,
        supertransporte: f.supertransporte,
        comision: f.comision,
        tLopez: f.tLopez,
        descargue: f.descargue,
        poliza: f.poliza,
        pctEmpresa: f.pctEmpresa ?? 0,
        despachos: f.despachos ?? 0,
        otrosDescuentos: f.otrosDescuentos,
        anticipo: viajesConCuenta.has(f.id) ? 0 : f.anticipo,
        combustible: viajesConCuenta.has(f.id) ? 0 : f.combustible,
        efectivo: viajesConCuenta.has(f.id) ? 0 : f.efectivo,
        transferencia: viajesConCuenta.has(f.id) ? 0 : f.transferencia,
        conCuenta: viajesConCuenta.has(f.id),
        saldoBeneficiario: f.saldoBeneficiario,
      }));
    // Lo que se le pago al dueno en el mes:
    // - Carros en sociedad de MAURICIO (el con otro socio en el periodo): solo las liquidaciones a duenos
    //   registradas a mano (por su fecha), repartidas entre sus carros segun el saldo de sus viajes.
    // - Los demas: los viajes pagados al dueno, por la fecha de pago (sea cual sea la del viaje).
    const [enSociedad] = await pool.query<RowDataPacket[]>(
      `SELECT p.vehiculoId FROM participaciones p JOIN socios s ON s.id = p.socioId
        WHERE p.desde <= ? AND (p.hasta IS NULL OR p.hasta >= ?)
        GROUP BY p.vehiculoId HAVING COUNT(DISTINCT p.socioId) > 1 AND SUM(s.nombre LIKE 'MAURICIO%') > 0`,
      [hasta, desde],
    );
    const soloLiquidaciones = new Set(enSociedad.map((x) => x.vehiculoId as number));
    const [liqs] = await pool.query<RowDataPacket[]>("SELECT pagado, filas FROM liquidaciones_duenos WHERE fecha BETWEEN ? AND ?", [desde, hasta]);
    const deLiquidaciones = liquidadoPorVehiculo(
      liqs.map((l) => ({
        pagado: Number(l.pagado),
        filas: json<Array<{ placa: string; saldo: number }>>(l.filas, []).map((f) => ({ placa: String(f.placa), saldo: Number(f.saldo) })),
      })),
      (placa) => porPlaca.get(placaClave(placa)),
    );
    const liquidado = new Map<number, number>();
    for (const [id, valor] of deLiquidaciones) if (soloLiquidaciones.has(id)) liquidado.set(id, valor);
    for (const f of filasRent) {
      const id = porPlaca.get(placaClave(f.placa));
      if (!id || soloLiquidaciones.has(id) || !f.fechaPagoBeneficiario || f.fechaPagoBeneficiario < desde || f.fechaPagoBeneficiario > hasta) continue;
      liquidado.set(id, c2((liquidado.get(id) ?? 0) + f.saldoBeneficiario));
    }
    // Empresa: los viajes de terceros del mes (sin reconocidos), los reconocidos de todos los carros y T. Lopez cobrado.
    const detalleTerceros: ViajeTercero[] = delMes
      .filter((f) => f.grupo === "TERCEROS" && !f.concepto)
      .map((f) => ({
        id: f.id,
        fecha: f.fecha,
        placa: f.placa,
        tercero: f.tercero,
        cliente: f.empresa,
        manifiesto: f.manifiesto,
        remision: f.remision,
        remisionUrl: f.remisionUrl,
        facturaUrl: f.facturaUrl,
        flete: f.valorEmpresa,
        saldoEmpresa: f.saldoEmpresa,
        saldoTercero: f.saldoBeneficiario,
        rentabilidad: f.rentabilidad,
        anticipoRenta: f.anticipoRenta,
        ganancia: f.ganancia,
        sinPactar: f.fleteTercero <= 0 && f.valorEmpresa > 0,
        retencion: f.retencion,
        reteIca: f.reteIca,
        supertransporte: f.supertransporte,
        comision: f.comision,
        tLopez: f.tLopez,
        despachos: f.despachos,
        fletePactado: f.fleteTercero,
        retencionTercero: f.retencionTercero,
        reteIcaTercero: f.reteIcaTercero,
        bancaria: f.bancaria,
        supertransporteTercero: f.supertransporteTercero,
        poliza: f.poliza,
        otrosDescuentos: f.otrosDescuentos,
        otrosConcepto: f.rentOtrosConcepto ?? null,
      }));
    const detalleReconocidos: ReconocidoEmpresa[] = delMes
      .filter((f) => !!f.concepto)
      .map((f) => ({
        id: f.id,
        fecha: f.fecha,
        placa: f.placa,
        propio: porPlaca.has(placaClave(f.placa)),
        cliente: f.empresa,
        manifiesto: f.manifiesto,
        remisionUrl: f.remisionUrl,
        facturaUrl: f.facturaUrl,
        flete: f.valorEmpresa,
        descuentos: c2(f.valorEmpresa - f.rentabilidad),
        ingreso: f.rentabilidad,
        anticipoRenta: f.anticipoRenta,
        retencion: f.retencion,
        reteIca: f.reteIca,
        supertransporte: f.supertransporte,
        otrosDescuentos: f.otrosDescuentos,
        otrosConcepto: f.rentOtrosConcepto ?? null,
      }));
    const tl = new Map<string, TLopezVehiculo>();
    for (const f of delMes.filter((x) => x.tLopez > 0)) {
      const k = placaClave(f.placa);
      const x = tl.get(k) ?? { placa: f.placa, propio: porPlaca.has(k), viajes: 0, total: 0 };
      x.viajes += 1;
      x.total = c2(x.total + f.tLopez);
      tl.set(k, x);
    }
    const detalleTLopez = [...tl.values()].sort((a, b) => b.total - a.total);
    // El "% empresa" que Transportes Lopez cobra a los viajes de sus carros, por carro.
    const pe = new Map<string, TLopezVehiculo>();
    for (const f of delMes.filter((x) => (x.pctEmpresa ?? 0) > 0)) {
      const k = placaClave(f.placa);
      const x = pe.get(k) ?? { placa: f.placa, propio: porPlaca.has(k), viajes: 0, total: 0 };
      x.viajes += 1;
      x.total = c2(x.total + f.pctEmpresa);
      pe.set(k, x);
    }
    const detallePctEmpresa = [...pe.values()].sort((a, b) => b.total - a.total);
    // El anticipo de renta que se les descuenta a los socios (viajes de la flota propia, sin reconocidos).
    const anticipoSocios = c2(viajes.reduce((t, v) => t + v.anticipoRenta, 0));
    // 3, 4, 5 y lo de la empresa: lo que le toco a cada vehiculo, socio o a la empresa del libro de gastos.
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT r.gastoId, r.vehiculoId, r.socioId, SUM(r.monto) AS monto, g.descripcion, g.categoria, g.tipo, g.destinos, g.empresa, g.origen,
              MAX(e.tipo = 'CONDUCTOR' OR g.liquidacionConductorId IS NOT NULL) AS nominaConductor

         FROM gastos_reparto r JOIN gastos g ON g.id = r.gastoId
         LEFT JOIN nomina_lineas nl ON nl.gastoId = g.id OR nl.gastoProvisionalId = g.id LEFT JOIN empleados e ON e.id = nl.empleadoId
        WHERE g.anulado = 0 AND r.fecha BETWEEN ? AND ?
        GROUP BY r.gastoId, r.vehiculoId, r.socioId, g.descripcion, g.categoria, g.tipo, g.destinos, g.empresa, g.origen`,
      [desde, hasta],
    );
    const partidas: PartidaGasto[] = filas.map((f) => {
      const destinos = json<Array<{ tipo: string }>>(f.destinos, []);
      return {
        gastoId: f.gastoId,
        descripcion: f.descripcion,
        categoria: f.categoria,
        monto: c2((f.tipo === "INGRESO" ? -1 : 1) * Number(f.monto)),
        vehiculoId: f.vehiculoId ?? null,
        socioId: f.socioId ?? null,
        empresa: f.empresa,
        origen: f.origen ?? null,
        paso: pasoDe({
          esNominaConductor: !!Number(f.nominaConductor),
          destinosVehiculo: destinos.filter((d) => d.tipo === "VEHICULO").length,
          destinosSocio: destinos.filter((d) => d.tipo === "SOCIO").length,
          aLaEmpresa: !f.vehiculoId && !f.socioId,
        }),
      };
    });
    const lista = cascadas(
      flota.map((v) => v.id),
      viajes,
      partidas,
    );
    // Fondos: el saldo anterior de cada carro es lo que le quedo el mes anterior: lo aprobado, o, si ese
    // carro no se aprobo, todo lo que tenia antes de repartir (no se repartio nada).
    const config = new Map((await this.fondos()).map((f) => [f.vehiculoId, f]));
    const saldos = opciones.saldos ?? (await this.saldosAl(mes, inicio, filasRent));
    const pendientes: string[] = [];
    if (mes > inicio) {
      const [completos] = await pool.query<RowDataPacket[]>("SELECT mes FROM repartos_utilidades WHERE mes >= ? AND mes < ?", [inicio, mes]);
      const hechos = new Set(completos.map((a) => String(a.mes)));
      for (let m = inicio; m < mes; m = mesSiguiente(m)) if (!hechos.has(m)) pendientes.push(m);
    }
    // Los carros aprobados en el mes reparten lo aprobado.
    const aprobadosMes = await aprobadosDelMes(mes);
    for (const [id, a] of aprobadosMes) repartimos.set(id, a.repartimos);
    // Carros cuya cuenta empieza despues (Cuentas desde): no acumulan ni reparten antes de ese mes.
    const activo = (id: number) => {
      const d = config.get(id)?.desde;
      return !d || mes >= d;
    };
    for (const v of flota) if (!activo(v.id)) repartimos.set(v.id, 0);
    const fondos = new Map<number, { base: number; saldoAnterior: number }>();
    for (const v of flota) {
      const cfg = config.get(v.id);
      fondos.set(v.id, { base: cfg?.base ?? BASE_POR_DEFECTO, saldoAnterior: saldos.get(v.id) ?? cfg?.saldoInicial ?? 0 });
    }
    const participaciones = await this.participacionesTodas();
    const [socios] = await pool.query<RowDataPacket[]>("SELECT id, nombre, externo FROM socios");
    const nombre = new Map(socios.map((s) => [s.id as number, s.nombre as string]));
    const externo = new Map(socios.map((s) => [s.id as number, !!s.externo]));
    // Quien recibe la liquidacion de los viajes de cada carro: su dueno en Flota (si es un socio).
    const idSocio = new Map(socios.map((s) => [String(s.nombre).toUpperCase(), s.id as number]));
    const receptor = new Map<number, number>();
    for (const v of flota) {
      const id = v.dueno ? idSocio.get(String(v.dueno).trim().toUpperCase()) : undefined;
      if (id) receptor.set(v.id, id);
    }
    // Deudas de los socios: gastos aplazados (vuelven al fondo) y lo descontado de las deudas en este reparto (sale).
    const deudas = await deudasSocios.delMes(mes);
    const reparto = repartoMes({
      lista: lista.map((c) => (activo(c.vehiculoId) ? c : { ...c, utilidad: 0 })),
      fondos,
      liquidado: new Map([...liquidado].filter(([id]) => activo(id))),
      repartimos,
      participaciones,
      partidas,
      desde,
      hasta,
      receptor,
      gmfPorMil,
      deudas,
      sinRepartir: opciones.sinRepartir,
    });
    const gastosEmpresa = partidas.filter((p) => p.paso === "EMPRESA");
    const totalGastosEmpresa = c2(gastosEmpresa.reduce((t, p) => t + p.monto, 0));
    const conFondo = mes >= inicio;
    return {
      mes,
      desde,
      hasta,
      cierreManual: cierres.has(mes),
      inicio,
      pendientes,
      gmfPorMil,
      vehiculos: flota.map((v, i) => ({
        vehiculoId: v.id,
        placa: v.placa,
        empresa: v.empresa,
        dueno: v.dueno ?? null,
        participaciones: participacionPonderada(participaciones, v.id, desde, hasta).map((p) => ({ ...p, socio: nombre.get(p.socioId) ?? "?" })),
        cascada: lista[i],
        detalleViajes: viajes.filter((x) => x.vehiculoId === v.id),
        // Aprobado: la foto de su fondo.
        fondo: conFondo && activo(v.id) ? (aprobadosMes.get(v.id)?.fondo ?? reparto.fondos[i]) : null,
      })),
      socios: conFondo
        ? reparto.socios
            .map((s) => ({ ...s, nombre: nombre.get(s.socioId) ?? "?", externo: externo.get(s.socioId) ?? false }))
            .sort((a, b) => a.nombre.localeCompare(b.nombre))
        : [],
      sinParticipacion: conFondo ? reparto.sinParticipacion.filter(activo).map((id) => flota.find((v) => v.id === id)?.placa ?? "?") : [],
      deudasPendientes: conFondo ? await deudasSocios.pendientesPorSocio() : [],
      empresa: armarEmpresa({
        detalleTerceros,
        detalleReconocidos,
        detalleTLopez,
        detallePctEmpresa,
        anticipoSocios,
        gastos: gastosEmpresa,
        totalGastos: totalGastosEmpresa,
      }),
    };
  },

  /**
   * Saldo con que arranca cada carro en `mes`: desde el saldo inicial, mes a
   * mes. Un carro aprobado deja su saldo final aprobado; uno sin aprobar no
   * repartio nada (pasa todo lo que tenia antes de repartir).
   */
  async saldosAl(mes: string, inicio: string, filasRent?: FilaRentabilidad[]): Promise<Map<number, number>> {
    let saldos = new Map((await this.fondos()).map((f) => [f.vehiculoId, f.saldoInicial]));
    if (mes <= inicio) return saldos;
    const filas = filasRent ?? (await rentabilidad.listar());
    for (let m = inicio; m < mes; m = mesSiguiente(m)) {
      const siguientes = new Map(saldos);
      // Mes completo aprobado (o de antes de aprobar por carro): su foto.
      const [[foto]] = await pool.query<RowDataPacket[]>("SELECT datos FROM repartos_utilidades WHERE mes = ?", [m]);
      const deFoto = foto ? (json<FotoMes | null>(foto.datos, null)?.vehiculos ?? []) : null;
      if (deFoto) {
        for (const v of deFoto) if (v.fondo) siguientes.set(v.fondo.vehiculoId, v.fondo.saldoFinal);
      } else {
        const datos = await this.calcular(m, new Map(), filas, { saldos, sinRepartir: true });
        for (const v of datos.vehiculos) if (v.fondo) siguientes.set(v.vehiculoId, v.fondo.saldoFinal);
      }
      saldos = siguientes;
    }
    return saldos;
  },

  /** Revisa que un mes se pueda aprobar: desde el inicio (no hace falta cerrarlo en Gastos). */
  async exigirAprobable(mes: string): Promise<void> {
    const { inicio } = await parametros();
    if (mes < inicio) throw new ErrorCuadro(`Los repartos empiezan en ${inicio} (el primer periodo desde la fecha de inicio de los gastos).`);
  },

  /** Guarda la aprobacion de unos carros del mes con lo que reparte cada uno (y la foto del mes si ya estan todos). */
  async guardarAprobados(mes: string, ids: number[], repartimos: Map<number, number>, usuarioId: number | null): Promise<void> {
    const { inicio } = await parametros();
    const datos = await this.calcular(mes, repartimos);
    const ya = await aprobadosDelMes(mes);
    // Cada carro debe estar aprobado el mes anterior: su saldo sale de ahi.
    if (mes > inicio) {
      const anterior = mesAnterior(mes);
      const [[completo]] = await pool.query<RowDataPacket[]>("SELECT 1 AS si FROM repartos_utilidades WHERE mes = ?", [anterior]);
      const previos = await aprobadosDelMes(anterior);
      // Un carro cuya cuenta empieza este mes no necesita el anterior.
      const desdeDe = new Map((await this.fondos()).map((f) => [f.vehiculoId, f.desde]));
      const faltan = completo ? [] : ids.filter((id) => !previos.has(id) && !((desdeDe.get(id) ?? "") >= mes));
      if (faltan.length) {
        const placas = faltan.map((id) => datos.vehiculos.find((v) => v.vehiculoId === id)?.placa ?? "?");
        throw new ErrorCuadro(`Primero aprueba ${placas.join(", ")} en ${anterior}: su saldo sale de ese mes (si no se repartio nada, apruebalo con 0).`);
      }
    }
    const filas = [];
    for (const id of ids) {
      if (ya.has(id)) continue;
      const v = datos.vehiculos.find((x) => x.vehiculoId === id);
      if (!v?.fondo) throw new ErrorCuadro("Ese vehiculo no tiene fondo en el mes.");
      if (datos.sinParticipacion.includes(v.placa)) throw new ErrorCuadro(`Falta la participacion de ${v.placa}: registrala en Participaciones.`);
      // Lo que le toco a cada socio de este carro (con el 4 x 1000 de su parte).
      const socios = datos.socios.flatMap((s) =>
        s.porVehiculo
          .filter((p) => p.vehiculoId === id)
          .map((p) => ({ socioId: s.socioId, ...p, gmf: Math.round((Math.max(0, p.repartido) * datos.gmfPorMil) / 1000) })),
      );
      filas.push([mes, id, v.fondo.repartimos.toFixed(2), JSON.stringify(v.fondo), JSON.stringify(socios), usuarioId]);
    }
    if (filas.length) await pool.query("INSERT INTO repartos_vehiculos (mes, vehiculoId, repartimos, fondo, socios, aprobadoPorId) VALUES ?", [filas]);
    // Todos los carros aprobados: la foto del mes completo.
    const aprobados = await aprobadosDelMes(mes);
    if (datos.vehiculos.every((v) => !v.fondo || aprobados.has(v.vehiculoId))) {
      const completo = await this.calcular(mes, new Map());
      await pool.query("REPLACE INTO repartos_utilidades (mes, datos, aprobadoPorId) VALUES (?, ?, ?)", [mes, JSON.stringify(completo), usuarioId]);
    }
  },

  /** Aprueba el reparto de un carro en el mes con lo que de verdad se le repartio (puede ser 0). */
  async aprobarVehiculo(mesTexto: unknown, vehiculoId: number, monto: unknown, usuarioId: number | null): Promise<void> {
    const mes = mesDe(mesTexto);
    await this.exigirAprobable(mes);
    if ((await aprobadosDelMes(mes)).has(vehiculoId)) throw new ErrorCuadro("Ese vehiculo ya esta aprobado en el mes.");
    const repartimos = repartimosDe({ [vehiculoId]: monto ?? 0 });
    await this.guardarAprobados(mes, [vehiculoId], repartimos, usuarioId);
  },

  /** Anula la aprobacion de un carro (solo su ultimo mes aprobado: los siguientes salen de el). */
  async anularVehiculo(mesTexto: unknown, vehiculoId: number): Promise<void> {
    const mes = mesDe(mesTexto);
    const [[despues]] = await pool.query<RowDataPacket[]>("SELECT MIN(mes) AS mes FROM repartos_vehiculos WHERE vehiculoId = ? AND mes > ?", [vehiculoId, mes]);
    if (despues?.mes) throw new ErrorCuadro(`Primero anula ${despues.mes} de este vehiculo: su fondo sale de este mes.`);
    await pool.query("DELETE FROM repartos_vehiculos WHERE mes = ? AND vehiculoId = ?", [mes, vehiculoId]);
    await pool.query("DELETE FROM repartos_utilidades WHERE mes = ?", [mes]);
  },

  /** Aprueba todos los carros que falten del mes con lo que se reparte de cada uno (lo que no venga: el sugerido). */
  async aprobar(mesTexto: unknown, repartimos: unknown, usuarioId: number | null): Promise<void> {
    const mes = mesDe(mesTexto);
    await this.exigirAprobable(mes);
    const montos = repartimosDe(repartimos);
    const datos = await this.calcular(mes, montos);
    const ya = await aprobadosDelMes(mes);
    const faltan = datos.vehiculos.filter((v) => v.fondo && !ya.has(v.vehiculoId));
    for (const v of faltan) if (!montos.has(v.vehiculoId)) montos.set(v.vehiculoId, v.fondo!.repartimos);
    await this.guardarAprobados(
      mes,
      faltan.map((v) => v.vehiculoId),
      montos,
      usuarioId,
    );
  },

  /** Anula la aprobacion de todo el mes (si ningun carro esta aprobado en un mes posterior). */
  async anular(mesTexto: unknown): Promise<void> {
    const mes = mesDe(mesTexto);
    const [[despues]] = await pool.query<RowDataPacket[]>(
      "SELECT MIN(mes) AS mes FROM (SELECT mes FROM repartos_utilidades WHERE mes > ? UNION SELECT mes FROM repartos_vehiculos WHERE mes > ?) x",
      [mes, mes],
    );
    if (despues?.mes) throw new ErrorCuadro(`Primero anula ${despues.mes}: su fondo sale de este mes.`);
    await pool.query("DELETE FROM repartos_vehiculos WHERE mes = ?", [mes]);
    await pool.query("DELETE FROM repartos_utilidades WHERE mes = ?", [mes]);
  },

  /** Meses con el reparto aprobado completo (todos los carros). */
  async aprobados(): Promise<string[]> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT mes FROM repartos_utilidades ORDER BY mes");
    return filas.map((f) => String(f.mes));
  },

  /**
   * Cambia el dia de cierre del reparto de un mes ({ hasta: "AAAA-MM-DD" }, o
   * null = el dia por defecto). El periodo del mes siguiente arranca al dia
   * siguiente. No se cambia si este mes o el siguiente ya estan aprobados (aunque sea un solo carro).
   */
  async fijarCierre(mesTexto: unknown, hastaTexto: unknown): Promise<void> {
    const mes = mesDe(mesTexto);
    const siguiente = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 1)).toISOString().slice(0, 7);
    const [aprobados] = await pool.query<RowDataPacket[]>(
      "SELECT mes FROM repartos_utilidades WHERE mes IN (?, ?) UNION SELECT mes FROM repartos_vehiculos WHERE mes IN (?, ?)",
      [mes, siguiente, mes, siguiente],
    );
    if (aprobados.length)
      throw new ErrorCuadro(`El reparto de ${aprobados.map((a) => a.mes).join(" y ")} ya esta aprobado: el cierre no se cambia (anula la aprobacion primero).`);
    if (hastaTexto === null || hastaTexto === undefined || hastaTexto === "") {
      await pool.query("DELETE FROM cortes_reparto WHERE mes = ?", [mes]);
      return;
    }
    const hasta = String(hastaTexto).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta) || Number.isNaN(Date.parse(hasta))) throw new ErrorCuadro("Revisa la fecha de cierre.");
    // Cerca del fin del mes: del 15 de este mes al 15 del siguiente.
    if (hasta < `${mes}-15` || hasta > `${siguiente}-15`) throw new ErrorCuadro(`El cierre de ${mes} debe estar entre el 15 de ese mes y el 15 del siguiente.`);
    const cierres = await cierresReparto();
    const desde = periodoReparto(mes, cierres).desde;
    if (hasta < desde) throw new ErrorCuadro(`El periodo de ${mes} empieza el ${desde}: el cierre no puede ser antes.`);
    if (hasta >= cierreDe(siguiente, cierres)) throw new ErrorCuadro(`El cierre debe ser antes del cierre de ${siguiente} (${cierreDe(siguiente, cierres)}).`);
    await pool.query("INSERT INTO cortes_reparto (mes, hasta) VALUES (?, ?) ON DUPLICATE KEY UPDATE hasta = VALUES(hasta)", [mes, hasta]);
  },

  /** Configuracion del fondo de cada vehiculo de la flota propia (base y saldo inicial). */
  async fondos(): Promise<ConfigFondo[]> {
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT v.id, v.placa, v.empresa, f.base, f.saldoInicial, f.nota, f.desdeMes FROM vehiculos v LEFT JOIN fondos_vehiculo f ON f.vehiculoId = v.id
        WHERE v.eliminado = 0 AND v.empresa IS NOT NULL ORDER BY v.empresa, v.placa`,
    );
    return filas.map((f) => ({
      vehiculoId: f.id,
      placa: f.placa,
      empresa: f.empresa,
      base: f.base === null || f.base === undefined ? BASE_POR_DEFECTO : Number(f.base),
      saldoInicial: f.saldoInicial === null || f.saldoInicial === undefined ? 0 : Number(f.saldoInicial),
      nota: f.nota ?? null,
      desde: f.desdeMes ?? null,
    }));
  },

  /**
   * El ajuste historico guardado (Reparto a socios > Ajuste historico): los
   * parametros, la flota y lo que se cobra, tal como se dejaron en pantalla
   * (el calculo se hace en el navegador). null si nunca se ha guardado.
   */
  async ajusteHistorico(): Promise<{ datos: unknown; actualizadoEn: string } | null> {
    const [[f]] = await pool.query<RowDataPacket[]>("SELECT datos, DATE_FORMAT(actualizadoEn, '%Y-%m-%d %H:%i') AS en FROM ajuste_historico WHERE id = 1");
    if (!f) return null;
    return { datos: JSON.parse(String(f.datos)), actualizadoEn: String(f.en) };
  },

  /** Guarda el ajuste historico (un objeto; maximo 2 MB). */
  async guardarAjusteHistorico(datos: unknown, usuarioId: number | null): Promise<{ datos: unknown; actualizadoEn: string } | null> {
    if (!datos || typeof datos !== "object" || Array.isArray(datos)) throw new ErrorCuadro("No hay ajuste para guardar.");
    const texto = JSON.stringify(datos);
    if (texto.length > 2_000_000) throw new ErrorCuadro("El ajuste es demasiado grande.");
    await pool.query(
      "INSERT INTO ajuste_historico (id, datos, actualizadoPorId) VALUES (1, ?, ?) ON DUPLICATE KEY UPDATE datos = VALUES(datos), actualizadoPorId = VALUES(actualizadoPorId)",
      [texto, usuarioId],
    );
    return this.ajusteHistorico();
  },

  /** Cambia la base, el saldo inicial y el mes desde el que se lleva la cuenta del fondo de un vehiculo ({ base, saldoInicial, nota?, desde? }). */
  async guardarFondo(vehiculoId: number, d: Record<string, unknown>): Promise<void> {
    const base = Number(d.base);
    if (!Number.isFinite(base) || base < 0) throw new ErrorCuadro("La base debe ser un valor de cero o mas.");
    const saldoInicial = Number(d.saldoInicial ?? 0);
    if (!Number.isFinite(saldoInicial)) throw new ErrorCuadro("Revisa el saldo inicial.");
    const [[aprob]] = await pool.query<RowDataPacket[]>(
      "SELECT (SELECT COUNT(*) FROM repartos_utilidades) + (SELECT COUNT(*) FROM repartos_vehiculos WHERE vehiculoId = ?) AS n",
      [vehiculoId],
    );
    const [[actual]] = await pool.query<RowDataPacket[]>("SELECT saldoInicial FROM fondos_vehiculo WHERE vehiculoId = ?", [vehiculoId]);
    if (aprob.n > 0 && Number(actual?.saldoInicial ?? 0) !== saldoInicial)
      throw new ErrorCuadro("Ya hay meses aprobados: el saldo inicial no se cambia (anula las aprobaciones primero).");
    const desde = d.desde ? String(d.desde).slice(0, 7) : null;
    if (desde && !/^\d{4}-\d{2}$/.test(desde)) throw new ErrorCuadro("Revisa el mes desde el que se lleva la cuenta.");
    if (desde) {
      const [[antes]] = await pool.query<RowDataPacket[]>("SELECT MIN(mes) AS mes FROM repartos_vehiculos WHERE vehiculoId = ? AND mes < ?", [
        vehiculoId,
        desde,
      ]);
      if (antes?.mes) throw new ErrorCuadro(`Ese carro ya tiene reparto aprobado en ${antes.mes}: anulalo antes de mover su inicio.`);
    }
    const nota =
      String(d.nota ?? "")
        .trim()
        .slice(0, 300) || null;
    await pool.query(
      `INSERT INTO fondos_vehiculo (vehiculoId, base, saldoInicial, nota, desdeMes) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE base = VALUES(base), saldoInicial = VALUES(saldoInicial), nota = VALUES(nota), desdeMes = VALUES(desdeMes)`,
      [vehiculoId, base.toFixed(2), saldoInicial.toFixed(2), nota, desde],
    );
  },

  /** Cambia el 4 x 1000 que se descuenta al repartir ({ gmfPorMil }). */
  async guardarGmf(d: Record<string, unknown>): Promise<void> {
    const v = Number(d.gmfPorMil);
    if (!Number.isFinite(v) || v < 0 || v > 100) throw new ErrorCuadro("Revisa el 4 x 1000 (por mil).");
    await pool.query("UPDATE parametros_empresa SET gmfPorMil = ? WHERE id = 1", [v]);
  },

  /** Todas las participaciones (para el calculo). */
  async participacionesTodas(): Promise<Participacion[]> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, socioId, porcentaje, desde, hasta FROM participaciones ORDER BY vehiculoId, desde");
    return filas.map((f) => ({ vehiculoId: f.vehiculoId, socioId: f.socioId, porcentaje: Number(f.porcentaje), desde: dia(f.desde)!, hasta: dia(f.hasta) }));
  },

  /** Vehiculos de la flota propia con su participacion vigente y su historial. */
  async participaciones() {
    const [flota] = await pool.query<RowDataPacket[]>(
      "SELECT id, placa, empresa, dueno FROM vehiculos WHERE eliminado = 0 AND empresa IS NOT NULL ORDER BY empresa, placa",
    );
    const [filas] = await pool.query<RowDataPacket[]>(
      "SELECT p.id, p.vehiculoId, p.socioId, s.nombre AS socio, s.externo, p.porcentaje, p.desde, p.hasta FROM participaciones p JOIN socios s ON s.id = p.socioId ORDER BY p.desde, s.nombre",
    );
    const hoy = hoyColombia();
    return flota.map((v) => {
      const historial = filas
        .filter((f) => f.vehiculoId === v.id)
        .map((f) => ({
          id: f.id,
          socioId: f.socioId,
          socio: f.socio,
          externo: !!f.externo,
          porcentaje: Number(f.porcentaje),
          desde: dia(f.desde)!,
          hasta: dia(f.hasta),
        }));
      const vigentes = historial.filter((p) => p.desde <= hoy && (!p.hasta || p.hasta >= hoy));
      return { vehiculoId: v.id, placa: v.placa, empresa: v.empresa as EmpresaVehiculo, dueno: v.dueno ?? null, vigentes, historial };
    });
  },

  /**
   * Registra la participacion de un vehiculo desde una fecha ({ desde, partes: [{ socioId, porcentaje }] }),
   * que debe sumar 100 %. La anterior se cierra el dia antes; lo que empezaba desde esa fecha se reemplaza.
   */
  async guardarParticipacion(vehiculoId: number, d: Record<string, unknown>): Promise<void> {
    const desde = String(d.desde ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde)) throw new ErrorCuadro("Escribe desde cuando aplica.");
    const partes = (Array.isArray(d.partes) ? d.partes : []) as Array<Record<string, unknown>>;
    const limpias = partes.map((p) => ({ socioId: Number(p.socioId), porcentaje: Number(p.porcentaje) })).filter((p) => p.socioId > 0 && p.porcentaje > 0);
    if (!limpias.length) throw new ErrorCuadro("Agrega al menos un socio.");
    if (new Set(limpias.map((p) => p.socioId)).size !== limpias.length) throw new ErrorCuadro("Un socio esta repetido.");
    const suma = limpias.reduce((s, p) => s + p.porcentaje, 0);
    if (Math.abs(suma - 100) > 0.001) throw new ErrorCuadro(`Los porcentajes suman ${suma} %: deben sumar 100 %.`);
    const [[aprob]] = await pool.query<RowDataPacket[]>(
      "SELECT MAX(mes) AS mes FROM (SELECT mes FROM repartos_utilidades UNION SELECT mes FROM repartos_vehiculos WHERE vehiculoId = ?) x",
      [vehiculoId],
    );
    if (aprob?.mes && desde <= cierreDe(String(aprob.mes), await cierresReparto()))
      throw new ErrorCuadro(`El reparto de ${aprob.mes} ya esta aprobado: la nueva participacion debe empezar despues.`);
    await pool.query("DELETE FROM participaciones WHERE vehiculoId = ? AND desde >= ?", [vehiculoId, desde]);
    await pool.query("UPDATE participaciones SET hasta = ? WHERE vehiculoId = ? AND (hasta IS NULL OR hasta >= ?)", [diaAntes(desde), vehiculoId, desde]);
    await pool.query("INSERT INTO participaciones (vehiculoId, socioId, porcentaje, desde) VALUES ?", [
      limpias.map((p) => [vehiculoId, p.socioId, p.porcentaje, desde]),
    ]);
  },

  /** Socios (activos primero). */
  async socios(): Promise<Socio[]> {
    const [filas] = await pool.query<RowDataPacket[]>(
      "SELECT id, nombre, activo, externo, documento, nota, saldoInicial FROM socios ORDER BY activo DESC, nombre",
    );
    return filas.map((f) => ({
      id: f.id as number,
      nombre: f.nombre as string,
      activo: !!f.activo,
      externo: !!f.externo,
      documento: f.documento ?? null,
      nota: f.nota ?? null,
      saldoInicial: Number(f.saldoInicial ?? 0),
    }));
  },

  /** Crea o cambia un socio ({ nombre, externo, documento?, nota?, saldoInicial? }). Externo = no hace parte de la empresa, solo de una sociedad. */
  async guardarSocio(d: Record<string, unknown>, id?: number): Promise<void> {
    const nombre = String(d.nombre ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 80);
    if (!nombre) throw new ErrorCuadro("Escribe el nombre del socio.");
    const [[existe]] = await pool.query<RowDataPacket[]>("SELECT id FROM socios WHERE nombre = ? AND id <> ?", [nombre, id ?? 0]);
    if (existe) throw new ErrorCuadro("Ya hay un socio con ese nombre.");
    const saldoInicial = Number(d.saldoInicial ?? 0);
    if (!Number.isFinite(saldoInicial)) throw new ErrorCuadro("Revisa el saldo inicial.");
    const texto = (v: unknown, max: number) =>
      String(v ?? "")
        .trim()
        .slice(0, max) || null;
    const valores = [nombre, d.externo ? 1 : 0, texto(d.documento, 20), texto(d.nota, 300), saldoInicial.toFixed(2)];
    if (id) await pool.query("UPDATE socios SET nombre = ?, externo = ?, documento = ?, nota = ?, saldoInicial = ? WHERE id = ?", [...valores, id]);
    else await pool.query("INSERT INTO socios (nombre, externo, documento, nota, saldoInicial) VALUES (?, ?, ?, ?, ?)", valores);
  },

  /**
   * Cuenta de cada socio mes a mes: saldo inicial + neto de cada mes aprobado
   * - pagos. Lo que no le alcanza (saldo negativo) se acumula para el mes siguiente.
   */
  async cuentas(): Promise<CuentaSocio[]> {
    const socios = await this.socios();
    const [repartos] = await pool.query<RowDataPacket[]>("SELECT mes, datos FROM repartos_utilidades ORDER BY mes");
    // Lo aprobado carro por carro: cada socio con su parte de cada carro.
    const [porCarro] = await pool.query<RowDataPacket[]>("SELECT mes, socios FROM repartos_vehiculos ORDER BY mes");
    type ParteCarro = RepartoSocio["porVehiculo"][number] & { socioId: number; gmf: number };
    const partesMes = new Map<string, ParteCarro[]>();
    for (const r of porCarro) partesMes.set(String(r.mes), [...(partesMes.get(String(r.mes)) ?? []), ...json<ParteCarro[]>(r.socios, [])]);
    // Gastos propios de cada socio por mes del reparto (cuentan en los meses con algun carro suyo aprobado).
    const cierres = await cierresReparto();
    const [propios] = await pool.query<RowDataPacket[]>(
      `SELECT r.socioId, r.fecha, SUM(CASE WHEN g.tipo = 'INGRESO' THEN -r.monto ELSE r.monto END) AS monto
         FROM gastos_reparto r JOIN gastos g ON g.id = r.gastoId
        WHERE g.anulado = 0 AND r.socioId IS NOT NULL GROUP BY r.socioId, r.fecha`,
    );
    const gastosDe = new Map<string, number>();
    for (const p of propios) {
      const k = `${p.socioId}|${mesDelReparto(dia(p.fecha)!, cierres)}`;
      gastosDe.set(k, c2((gastosDe.get(k) ?? 0) + Number(p.monto)));
    }
    const [pagos] = await pool.query<RowDataPacket[]>(
      "SELECT p.id, p.socioId, p.fecha, p.monto, p.nota, p.soporteUrl, u.nombre AS registradoPor FROM pagos_socios p LEFT JOIN usuarios u ON u.id = p.creadoPorId ORDER BY p.fecha, p.id",
    );
    const fotos = repartos.map((r) => ({ mes: String(r.mes), socios: json<{ socios?: RepartoSocio[] } | null>(r.datos, null)?.socios ?? [] }));
    return socios.map((s) => {
      const detalle = new Map<string, Pick<RepartoSocio, "repartido" | "gmf" | "liquidado" | "recibido" | "totalGastosPropios" | "neto">>();
      // Meses aprobados antes de aprobar por carro: la foto del mes.
      for (const f of fotos) {
        if (partesMes.has(f.mes)) continue;
        const suyo = f.socios.find((x) => x.socioId === s.id);
        if (suyo) detalle.set(f.mes, suyo);
      }
      // Carro por carro: lo suyo de los carros aprobados y sus gastos propios del mes.
      for (const [mes, partes] of partesMes) {
        const suyas = partes.filter((p) => p.socioId === s.id);
        if (!suyas.length) continue;
        const sumar = (f: (p: ParteCarro) => number) => c2(suyas.reduce((t, p) => t + f(p), 0));
        const repartido = sumar((p) => p.repartido);
        const gmf = sumar((p) => p.gmf);
        const liquidado = sumar((p) => p.liquidado);
        const recibido = sumar((p) => p.recibido);
        const totalGastosPropios = gastosDe.get(`${s.id}|${mes}`) ?? 0;
        detalle.set(mes, { repartido, gmf, liquidado, recibido, totalGastosPropios, neto: c2(repartido - gmf - totalGastosPropios) });
      }
      const suyos = pagos
        .filter((p) => p.socioId === s.id)
        .map((p) => ({
          id: p.id as number,
          fecha: dia(p.fecha)!,
          monto: Number(p.monto),
          nota: p.nota ?? null,
          soporteUrl: p.soporteUrl ?? null,
          registradoPor: p.registradoPor ?? null,
        }));
      const netos = new Map([...detalle.entries()].map(([m, d]) => [m, d.neto]));
      const meses = cuentaSocio(s.saldoInicial, netos, suyos).map((m) => {
        const d = detalle.get(m.mes);
        return {
          ...m,
          detalle: d ? { repartido: d.repartido, gmf: d.gmf, liquidado: d.liquidado, recibido: d.recibido, totalGastosPropios: d.totalGastosPropios } : null,
        };
      });
      return { ...s, meses, pagos: suyos, saldo: meses.at(-1)?.saldo ?? s.saldoInicial };
    });
  },

  /** Registra un pago a un socio ({ fecha, monto, nota?, soporteUrl? }). Negativo = lo que el socio le devolvio a la empresa. */
  async registrarPago(socioId: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const fecha = String(d.fecha ?? "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha del pago.");
    const monto = Number(d.monto);
    if (!Number.isFinite(monto) || monto === 0) throw new ErrorCuadro("Escribe el valor del pago.");
    const soporte = String(d.soporteUrl ?? "").trim() || null;
    if (soporte && !/^https?:\/\/\S+$/i.test(soporte)) throw new ErrorCuadro("El soporte debe ser un link (https://...).");
    const [[s]] = await pool.query<RowDataPacket[]>("SELECT id FROM socios WHERE id = ?", [socioId]);
    if (!s) throw new ErrorCuadro("Ese socio no existe.");
    await pool.query("INSERT INTO pagos_socios (socioId, fecha, monto, nota, soporteUrl, creadoPorId) VALUES (?, ?, ?, ?, ?, ?)", [
      socioId,
      fecha,
      monto.toFixed(2),
      String(d.nota ?? "")
        .trim()
        .slice(0, 300) || null,
      soporte?.slice(0, 500) ?? null,
      usuarioId,
    ]);
  },

  /** Borra un pago a un socio (si se registro por error). */
  async borrarPago(id: number): Promise<void> {
    await pool.query("DELETE FROM pagos_socios WHERE id = ?", [id]);
  },

  /** Activa o desactiva un socio (los inactivos no salen al registrar gastos). */
  async activarSocio(id: number, activo: boolean): Promise<void> {
    await pool.query("UPDATE socios SET activo = ? WHERE id = ?", [activo ? 1 : 0, id]);
  },
};
