/**
 * Anticipos de los viajes: efectivo y combustible (bomba / EDS).
 *
 * Se llevan de dos formas a la vez (como el Excel "cuadro de anticipos"):
 * - Por tanqueo (anticipos_tanqueo): lo que se entrego de una vez en una
 *   bomba, que puede cubrir la ida y la vuelta. Es lo que se corrobora con la
 *   factura de la bomba.
 * - Por viaje (cuadro_anticipos): cada tramo (IDA o VUELTA) con su efectivo y
 *   su combustible, sumado al viaje (recorrido / empresa) del cuadro pagos.
 *
 * Si el anticipo es de ida y vuelta, la vuelta se guarda sin viaje y queda
 * pendiente hasta que alguien la asigna; SOFI sugiere el proximo viaje de esa
 * placa (viajeSugerido), pero no la asigna solo.
 *
 * Ida y vuelta en el Excel (y en lo que se cargo de el): no hay columna que lo
 * diga; son dos anticipos de la misma placa, el mismo dia y en la misma
 * bomba. La pantalla los muestra como posible vuelta para juntarlos con un
 * clic (juntarManual); SOFI no los junta solo. parejasIdaYVuelta y
 * elegirIdaYVuelta dicen cual seria la ida y cual la vuelta.
 *
 * Cuentas con la bomba (resumirBomba): lo que se le debe (todo lo entregado en
 * la bomba), lo pagado, lo que abono un socio (el Zorro) por algunos viajes y
 * el cupo de credito que queda.
 *
 * Cruce con la relacion quincenal de la bomba: el combustible de cada tramo es
 * la formula de la columna COMBUST. del Excel, que da el valor exacto
 * (redondeado): round(galones x precio por galon - descuento). El precio se
 * sugiere desde los parametros (11.390); el descuento (por la sociedad) se
 * sugiere como galones x descuento por galon (250), en pesos. Los dos se
 * pueden cambiar en cada tramo.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { anioPosible, dia, ErrorCuadro, hoyColombia } from "./cuadro";
import { fechaVigencia } from "./vigencias";
import { sqlFlota } from "./flota";
import { cargarDatosRevision, indicesRevision, sugerirVuelta } from "./revisionAnticipos";

export type Tramo = "IDA" | "VUELTA";

/** Dias de diferencia entre el anticipo y su viaje desde los que se avisa (el anticipo se da al cargar). */
export const DIAS_ANTICIPO_LEJANO = 15;

/**
 * Aviso si la fecha del anticipo esta a mas de DIAS_ANTICIPO_LEJANO dias de la
 * del viaje: casi siempre es que se abrio otro viaje de la placa (uno viejo)
 * o que la fecha quedo en la de hoy al registrarlo tarde. null si esta bien.
 */
export function avisoFechaLejana(fechaAnticipo: string, fechaViaje: string): string | null {
  const dias = Math.round((Date.parse(`${fechaAnticipo}T12:00:00Z`) - Date.parse(`${fechaViaje}T12:00:00Z`)) / 86_400_000);
  if (Math.abs(dias) <= DIAS_ANTICIPO_LEJANO) return null;
  const f = (x: string) => x.split("-").reverse().join("/");
  return `El anticipo es del ${f(fechaAnticipo)} y el viaje del ${f(fechaViaje)} (${Math.abs(dias)} dias ${dias > 0 ? "despues" : "antes"}): revisa que sea de este viaje y que la fecha este bien.`;
}

/** Placa comparable: mayusculas sin guion ni espacios ("SZP-339" -> "SZP339"). */
export const placaNormal = (p: unknown) =>
  String(p ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

/** Valor en pesos >= 0; vacio -> 0. Lanza ErrorCuadro si no es numero. */
function pesos(v: unknown, campo: string): number {
  if (v === null || v === undefined || String(v).trim() === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ErrorCuadro(`"${campo}" debe ser un valor positivo.`);
  return Math.round(n);
}

/** Fecha "AAAA-MM-DD" valida o ErrorCuadro. */
function fecha(v: unknown, campo: string): string {
  const t = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new ErrorCuadro(`Escribe ${campo}.`);
  if (!anioPosible(t)) throw new ErrorCuadro(`En ${campo}, el año ${t.slice(0, 4)} no es posible; revisa la fecha.`);
  return t;
}

/** Lo que se pide al registrar un anticipo en un viaje. */
export interface NuevoAnticipo {
  fecha: string;
  bombaId: number | null;
  efectivo: number;
  combustible: number;
  /** true: el anticipo cubre la ida y la vuelta. */
  idaYVuelta: boolean;
  efectivoVuelta: number;
  combustibleVuelta: number;
  facturaBomba: string | null;
  nota: string | null;
  /** Galones, precio por galon y descuento (en pesos) de cada tramo, si se escribieron al registrarlo. */
  galonesIda: GalonesTramo | null;
  galonesVuelta: GalonesTramo | null;
}

/** Galones de un tramo con el precio y el descuento con que se calcula su combustible. */
export interface GalonesTramo {
  galones: number;
  precioGalon: number;
  descuento: number;
}

/**
 * Galones de un tramo del formulario (sufijo "" para la ida, "Vuelta" para la
 * vuelta). Sin galones: null. Con galones, el precio es obligatorio y el
 * descuento vacio es 0.
 */
function galonesDe(d: Record<string, unknown>, sufijo: "" | "Vuelta"): GalonesTramo | null {
  const vacio = (v: unknown) => v === null || v === undefined || String(v).trim() === "";
  const g = d[`galones${sufijo}`];
  if (vacio(g)) return null;
  const galones = Number(g);
  if (!Number.isFinite(galones) || galones <= 0) throw new ErrorCuadro("Los galones deben ser un numero mayor que cero.");
  const precio = Number(d[`precioGalon${sufijo}`]);
  if (vacio(d[`precioGalon${sufijo}`]) || !Number.isFinite(precio) || precio <= 0) throw new ErrorCuadro("Escribe el precio por galon.");
  return { galones, precioGalon: precio, descuento: pesos(d[`descuento${sufijo}`], "Descuento") };
}

/**
 * Valida el anticipo del formulario. Reglas:
 * - Fecha obligatoria; al menos un valor (efectivo o combustible) en la ida.
 * - Si hay combustible (ida o vuelta), la bomba es obligatoria.
 * - Ida y vuelta: la vuelta debe tener algun valor.
 * - Compatibilidad: "valor" sin desglose se toma como combustible.
 * - Galones (opcionales, por tramo): si no se escribio el combustible, se
 *   calcula con la formula de la bomba (galones x precio - descuento).
 */
export function validarAnticipo(d: Record<string, unknown>): NuevoAnticipo {
  const idaYVuelta = d.idaYVuelta === true || d.idaYVuelta === "true" || d.idaYVuelta === 1;
  const efectivo = pesos(d.efectivo, "Efectivo");
  const galonesIda = galonesDe(d, "");
  const galonesVuelta = idaYVuelta ? galonesDe(d, "Vuelta") : null;
  const segunGalones = (g: GalonesTramo | null) => (g ? combustibleSegunFormula(g.galones, g.precioGalon, g.descuento) : 0);
  const combustibleDado = "combustible" in d || "efectivo" in d ? pesos(d.combustible, "Combustible") : pesos(d.valor, "Valor");
  const combustible = combustibleDado || segunGalones(galonesIda);
  const efectivoVuelta = idaYVuelta ? pesos(d.efectivoVuelta, "Efectivo de vuelta") : 0;
  const combustibleVuelta = idaYVuelta ? pesos(d.combustibleVuelta, "Combustible de vuelta") || segunGalones(galonesVuelta) : 0;
  const bombaId = d.bombaId ? Number(d.bombaId) : null;
  if (efectivo + combustible === 0) throw new ErrorCuadro("Escribe el valor del anticipo (efectivo o combustible).");
  if (idaYVuelta && efectivoVuelta + combustibleVuelta === 0) {
    throw new ErrorCuadro("Es de ida y vuelta: escribe el valor del anticipo de vuelta.");
  }
  if ((combustible > 0 || combustibleVuelta > 0) && !bombaId) throw new ErrorCuadro("Elige la bomba donde tanqueo.");
  const texto = (v: unknown, max: number) =>
    String(v ?? "")
      .trim()
      .slice(0, max) || null;
  return {
    fecha: fecha(d.fecha, "la fecha del anticipo"),
    bombaId,
    efectivo,
    combustible,
    idaYVuelta,
    efectivoVuelta,
    combustibleVuelta,
    facturaBomba: texto(d.facturaBomba, 40),
    nota: texto(d.nota, 200),
    galonesIda,
    galonesVuelta,
  };
}

/** Anticipo ya registrado de la placa ese dia (para avisar si el nuevo se repite). */
export interface AnticipoDelDia {
  tramo: Tramo;
  total: number;
  manifiesto: string | null;
}

/** Diferencia que se toma como el mismo valor (redondeos). */
const MISMO_VALOR = 1000;

/**
 * Avisos antes de registrar un anticipo, contra los ya registrados de la misma
 * placa el mismo dia (los errores que se encontraron al cuadrar con el reporte
 * de la empresa):
 * - ya hay uno con el mismo valor (se registro dos veces);
 * - el nuevo es la suma de dos ya registrados (se escribio el total y ademas
 *   cada parte);
 * - uno ya registrado es la suma del nuevo y otro (lo mismo, al reves).
 * Solo avisa: la ida y la vuelta pueden ser del mismo valor el mismo dia.
 */
export function avisosRepetido(valores: number[], existentes: AnticipoDelDia[]): string[] {
  const cerca = (a: number, b: number) => Math.abs(a - b) <= MISMO_VALOR;
  const pesosTexto = (v: number) => Math.round(v).toLocaleString("es-CO");
  const cual = (e: AnticipoDelDia) => `${e.tramo === "VUELTA" ? "vuelta" : "ida"}${e.manifiesto ? ` del manifiesto ${e.manifiesto}` : ""}`;
  const avisos: string[] = [];
  for (const v of valores.filter((x) => x > 0)) {
    const igual = existentes.find((e) => cerca(e.total, v));
    if (igual) avisos.push(`Ya hay un anticipo de ${pesosTexto(v)} ese dia en esta placa (${cual(igual)}).`);
    const pares = existentes.flatMap((a, i) => existentes.slice(i + 1).map((b) => [a, b] as const));
    const suma = pares.find(([a, b]) => cerca(a.total + b.total, v));
    if (suma) avisos.push(`${pesosTexto(v)} es la suma de dos anticipos ya registrados ese dia (${pesosTexto(suma[0].total)} + ${pesosTexto(suma[1].total)}).`);
    const contiene = existentes.find((e) => existentes.some((o) => o !== e && cerca(o.total + v, e.total)));
    if (contiene) avisos.push(`Ya hay un anticipo de ${pesosTexto(contiene.total)} ese dia que seria la suma de este y otro (${cual(contiene)}).`);
  }
  return [...new Set(avisos)];
}

/** Viaje sugerido para una vuelta pendiente, con lo que ya tiene de anticipos. */
export interface ViajeSugerido {
  id: number;
  fecha: string;
  empresa: string;
  manifiesto: string | null;
  /** Suma de los anticipos que ese viaje ya tiene (0 = ninguno). */
  anticiposViaje: number;
}

/** Un tramo del cuadro de anticipos (una fila por viaje). */
export interface FilaAnticipo {
  id: number;
  tanqueoId: number | null;
  tramo: Tramo;
  fecha: string;
  placa: string | null;
  /** Viaje al que se suma; null = vuelta pendiente (se asigna a mano). */
  cuadroViajeId: number | null;
  /** Vuelta pendiente: el viaje que SOFI sugiere (ver vueltasSugeridas). Solo sugerencia. */
  viajeSugerido?: ViajeSugerido | null;
  empresa: string | null;
  manifiesto: string | null;
  /** Remision del viaje en el Cuadro pagos (para buscar por ella). */
  remision: string | null;
  /** Link (Drive) de la remision escaneada. */
  remisionUrl: string | null;
  /** Link (Drive) de la factura. */
  facturaUrl: string | null;
  efectivo: number;
  combustible: number;
  valor: number;
  bombaId: number | null;
  bomba: string | null;
  facturaBomba: string | null;
  fechaFacturaBomba: string | null;
  /** Vencimiento de la factura de la bomba (de la relacion con que se cruzo o de la factura con ese numero). */
  fechaVencimientoBomba: string | null;
  idaYVuelta: boolean;
  /** LOPEZ, MYC o TERCERO (del catalogo de vehiculos). */
  flota: string | null;
  fechaPago: string | null;
  nota: string | null;
  /** Galones del tiquete de la bomba (para el cruce). */
  galones: number | null;
  /** Precio por galon con que se calculo el combustible. */
  precioGalon: number | null;
  /** Descuento en pesos que se resta (por la sociedad). */
  descuento: number | null;
  /** Combustible que se habia registrado antes de calcularlo con los galones. */
  combustibleEntregado: number | null;
  /** Fecha del viaje del cuadro al que se suma. */
  fechaViaje: string | null;
  /** Vale de combustible de la relacion de la bomba con que se cruzo; null = sin cruzar. */
  vale: string | null;
  /** Vale de efectivo de la relacion de la bomba con que se cruzo; null = sin cruzar. */
  valeEfectivo: string | null;
  /**
   * El combustible / el efectivo ya esta cruzado con un vale de la bomba. Aparte
   * del numero de vale porque los vales armados a mano no traen numero.
   */
  cruzadoCombustible: boolean;
  cruzadoEfectivo: boolean;
  /** Efectivo que se habia registrado antes de cruzarlo con el vale. */
  efectivoEntregado: number | null;
  /** Factura (relacion) de la bomba con que se cruzo el vale. */
  relacionId: number | null;
  /** Marcado a mano como cruzado con la bomba (fecha); null = segun los vales. */
  cruzadoManual: string | null;
  /** Descuento por galon de su bomba vigente en su fecha (0 si la bomba no tiene). */
  descuentoGalon: number;
}

/**
 * Descuento por galon de una bomba vigente en una fecha: la fila de
 * descuentos_galon_bomba que rige mas reciente (sin fecha = desde siempre); 0
 * si no tiene. bomba y fecha son expresiones SQL.
 */
const sqlDescuentoGalon = (bomba: string, fecha: string) => `COALESCE((
    SELECT d.descuentoGalon FROM descuentos_galon_bomba d
     WHERE d.bombaId = ${bomba} AND (d.vigenteDesde IS NULL OR d.vigenteDesde <= ${fecha})
     ORDER BY COALESCE(d.vigenteDesde, '1000-01-01') DESC, d.id DESC LIMIT 1), 0)`;

const SELECT_ANTICIPOS = `
  SELECT a.id, a.tanqueoId, a.tramo, a.fecha, COALESCE(a.placa, c.placa) AS placa, a.cuadroViajeId,
         c.empresa, c.manifiesto, c.remision, c.remisionUrl, c.facturaUrl, a.efectivo, a.combustible, a.valor, a.bombaId, b.nombre AS bomba,
         t.facturaBomba, t.fechaFacturaBomba, COALESCE(t.idaYVuelta, 0) AS idaYVuelta,
         COALESCE(
           (SELECT x.fechaVencimiento FROM bomba_relaciones x WHERE x.id = COALESCE(rv.relacionId, re.relacionId)),
           (SELECT x.fechaVencimiento FROM bomba_relaciones x WHERE x.numero = t.facturaBomba)
         ) AS fechaVencimientoBomba,
         (SELECT ${sqlFlota()} FROM vehiculos ve
           WHERE REPLACE(ve.placa, '-', '') = REPLACE(COALESCE(a.placa, c.placa), '-', '') LIMIT 1) AS flota,
         a.fechaPago, a.nota, a.galones, a.precioGalon, a.descuento, a.combustibleEntregado,
         c.fecha AS fechaViaje, rv.vale, COALESCE(rv.relacionId, re.relacionId) AS relacionId,
         re.vale AS valeEfectivo, rv.id IS NOT NULL AS cruzadoCombustible, re.id IS NOT NULL AS cruzadoEfectivo,
         a.efectivoEntregado, a.cruzadoManual, ${sqlDescuentoGalon("a.bombaId", "a.fecha")} AS descuentoGalon
    FROM cuadro_anticipos a
    LEFT JOIN bomba_relacion_vales rv ON rv.cuadroAnticipoId = a.id AND rv.tipo = 'COMBUSTIBLE'
    LEFT JOIN bomba_relacion_vales re ON re.cuadroAnticipoId = a.id AND re.tipo = 'EFECTIVO'
    LEFT JOIN cuadro_viajes c ON c.id = a.cuadroViajeId
    LEFT JOIN anticipos_tanqueo t ON t.id = a.tanqueoId
    LEFT JOIN bombas b ON b.id = a.bombaId`;

/** Fila de SELECT_ANTICIPOS -> FilaAnticipo. */
const mapear = (r: RowDataPacket): FilaAnticipo => ({
  id: r.id,
  tanqueoId: r.tanqueoId ?? null,
  tramo: r.tramo === "VUELTA" ? "VUELTA" : "IDA",
  fecha: dia(r.fecha)!,
  placa: r.placa ?? null,
  cuadroViajeId: r.cuadroViajeId ?? null,
  empresa: r.empresa ?? null,
  manifiesto: r.manifiesto ?? null,
  remision: r.remision ?? null,
  remisionUrl: r.remisionUrl ?? null,
  facturaUrl: r.facturaUrl ?? null,
  efectivo: Number(r.efectivo ?? 0),
  combustible: Number(r.combustible ?? 0),
  valor: Number(r.valor ?? 0),
  bombaId: r.bombaId ?? null,
  bomba: r.bomba ?? null,
  facturaBomba: r.facturaBomba ?? null,
  fechaFacturaBomba: dia(r.fechaFacturaBomba),
  fechaVencimientoBomba: dia(r.fechaVencimientoBomba),
  idaYVuelta: !!r.idaYVuelta,
  flota: r.flota ?? null,
  fechaPago: dia(r.fechaPago),
  nota: r.nota ?? null,
  galones: r.galones === null || r.galones === undefined ? null : Number(r.galones),
  precioGalon: r.precioGalon === null || r.precioGalon === undefined ? null : Number(r.precioGalon),
  descuento: r.descuento === null || r.descuento === undefined ? null : Number(r.descuento),
  combustibleEntregado: r.combustibleEntregado === null || r.combustibleEntregado === undefined ? null : Number(r.combustibleEntregado),
  fechaViaje: dia(r.fechaViaje),
  vale: r.vale ?? null,
  valeEfectivo: r.valeEfectivo ?? null,
  cruzadoCombustible: !!Number(r.cruzadoCombustible),
  cruzadoEfectivo: !!Number(r.cruzadoEfectivo),
  efectivoEntregado: r.efectivoEntregado === null || r.efectivoEntregado === undefined ? null : Number(r.efectivoEntregado),
  relacionId: r.relacionId ?? null,
  cruzadoManual: dia(r.cruzadoManual),
  descuentoGalon: Number(r.descuentoGalon ?? 0),
});

/** Tanqueo de un solo tramo (como quedaron los cargados del Excel), para juntar ida y vuelta. */
export interface TanqueoSuelto {
  tanqueoId: number;
  tramoId: number;
  placa: string;
  fecha: string;
  bombaId: number | null;
  cuadroViajeId: number | null;
  /** Fecha de despacho del viaje del tramo. */
  fechaViaje: string | null;
  /** El viaje sale de Bogota o Soacha (la ida casi siempre). */
  saleDeBogota: boolean;
  facturaBomba: string | null;
}

/** Dias entre dos fechas "AAAA-MM-DD" (sin signo); sin fecha, muy lejos. */
const distancia = (a: string, b: string | null) =>
  b ? Math.abs(Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000)) : 9999;

/**
 * Cual de dos tanqueos del mismo dia es la ida y cual la vuelta: la ida es la
 * del viaje despachado mas cerca del dia del tanqueo; si empatan, la que sale
 * de Bogota / Soacha; si no, el viaje mas antiguo.
 */
export function elegirIdaYVuelta(a: TanqueoSuelto, b: TanqueoSuelto): { ida: TanqueoSuelto; vuelta: TanqueoSuelto } {
  const orden = [a, b].sort(
    (x, y) =>
      distancia(x.fecha, x.fechaViaje) - distancia(y.fecha, y.fechaViaje) ||
      Number(y.saleDeBogota) - Number(x.saleDeBogota) ||
      (x.fechaViaje ?? "9999").localeCompare(y.fechaViaje ?? "9999") ||
      x.tramoId - y.tramoId,
  );
  return { ida: orden[0], vuelta: orden[1] };
}

/**
 * Parejas de ida y vuelta entre los tanqueos sueltos: exactamente dos de la
 * misma placa, el mismo dia y la misma bomba (con 3 o mas no se sabe cuales
 * van juntos). No junta dos con facturas de la bomba distintas.
 */
export function parejasIdaYVuelta(sueltos: TanqueoSuelto[]): Array<{ ida: TanqueoSuelto; vuelta: TanqueoSuelto }> {
  const grupos = new Map<string, TanqueoSuelto[]>();
  for (const t of sueltos) {
    if (t.bombaId === null) continue;
    const clave = `${placaNormal(t.placa)}|${t.fecha}|${t.bombaId}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), t]);
  }
  return [...grupos.values()]
    .filter((g) => g.length === 2 && !(g[0].facturaBomba && g[1].facturaBomba && g[0].facturaBomba !== g[1].facturaBomba))
    .map((g) => elegirIdaYVuelta(g[0], g[1]));
}

/**
 * Cupo con la bomba y precio por galon sugerido para el cruce (parametros de
 * la empresa). El descuento por galon va por bomba (ver descuentosGalon).
 */
export interface ParametrosBomba {
  cupoBomba: number;
  precioGalonBomba: number;
}

/** Descuento sugerido en pesos: galones x descuento por galon, redondeado. */
export const descuentoSugerido = (galones: number, descuentoPorGalon: number) => Math.round(galones * descuentoPorGalon);

/**
 * Combustible de un tramo segun la relacion de la bomba (la formula de la
 * columna COMBUST. del Excel): round(galones x precio - descuento).
 * Ej.: 100,182 galones x 11.230 - 25.044 = 1.100.000.
 */
export const combustibleSegunFormula = (galones: number, precioGalon: number, descuento: number) => Math.round(galones * precioGalon - descuento);

/** Cuentas con la bomba. */
export interface ResumenBomba extends ParametrosBomba {
  /** Todo lo entregado en la bomba (efectivo y combustible). */
  deuda: number;
  /** Lo que la empresa ya le pago a la bomba. */
  pagado: number;
  /** Lo que abono el socio directamente a la bomba y ya se cruzo (solo eso cuenta). */
  abonadoSocio: number;
  /** Abonos del socio registrados que aun no se cruzan: no se descuentan de la deuda. */
  abonadoPorCruzar: number;
  /** Lo que falta por pagarle: deuda - pagado - abonado (minimo 0). */
  pendiente: number;
  /** Cupo de credito que queda: cupo - pendiente. */
  cupoDisponible: number;
}

/**
 * Lo que aun hay que restar de la deuda por los abonos del socio cruzados a
 * mano (sin pago a la bomba). De cada viaje del abono solo cuenta lo que
 * sigue sin pagar en la bomba: si sus tramos ya quedaron pagados (p. ej. se
 * pago suelta la factura de la bomba que los trae), ya estan en lo pagado y
 * restarlos otra vez los descontaria dos veces. Lo del abono que no se
 * repartio en viajes se resta completo.
 * Ej.: abono de 4.400.000 en dos viajes de 2.200.000; uno ya pagado en la
 * bomba y el otro no: solo se restan 2.200.000.
 */
export function abonosPorDescontar(abonos: Array<{ valor: number; viajes: Array<{ valor: number; sinPagarEnBomba: number }> }>): number {
  let total = 0;
  for (const a of abonos) {
    const repartido = a.viajes.reduce((s, v) => s + v.valor, 0);
    total += Math.max(0, a.valor - repartido);
    for (const v of a.viajes) total += Math.max(0, Math.min(v.valor, v.sinPagarEnBomba));
  }
  return Math.round(total);
}

/**
 * Cuentas con la bomba a partir de los tramos: solo cuentan los entregados en
 * una bomba (los de solo efectivo sin bomba no son deuda con ella).
 *
 * Los abonos de los socios solo cuentan cuando se cruzan. Los cruzados en un
 * pago a la bomba estan dentro de lo pagado (sus tramos quedaron pagados): a
 * la deuda solo se le restan los cruzados a mano que aun no estan en un pago
 * (`abonosSinUsar`, ver abonosPorDescontar; por defecto, todos los cruzados).
 */
export function resumirBomba(
  tramos: Pick<FilaAnticipo, "bombaId" | "valor" | "fechaPago">[],
  abonadoSocio: number,
  p: ParametrosBomba,
  abonosSinUsar = abonadoSocio,
  abonadoPorCruzar = 0,
): ResumenBomba {
  const conBomba = tramos.filter((t) => t.bombaId !== null);
  const deuda = conBomba.reduce((s, t) => s + t.valor, 0);
  const pagado = conBomba.filter((t) => !!t.fechaPago).reduce((s, t) => s + t.valor, 0);
  const pendiente = Math.max(0, deuda - pagado - abonosSinUsar);
  return { ...p, deuda, pagado, abonadoSocio, abonadoPorCruzar, pendiente, cupoDisponible: p.cupoBomba - pendiente };
}

/** Un abono del socio, con los viajes a los que corresponde. */
export interface AbonoSocio {
  id: number;
  socio: string;
  fecha: string;
  valor: number;
  nota: string | null;
  /** Pago a la bomba en que se desconto; null = aun no se ha usado. */
  pagoId: number | null;
  /** Ya se cruzo (en un pago a la bomba o a mano): solo asi se descuenta de la deuda. */
  cruzado: boolean;
  /** Fecha del cruce: la del pago a la bomba o la que se puso a mano. */
  cruzadoFecha: string | null;
  viajes: Array<{
    cuadroViajeId: number;
    valor: number;
    placa: string | null;
    empresa: string | null;
    manifiesto: string | null;
    remesa: string | null;
    /** Remision y links (Drive) de la remision y de la factura del viaje. */
    remision: string | null;
    remisionUrl: string | null;
    facturaUrl: string | null;
    fecha: string | null;
  }>;
}

/**
 * Registra en los viajes de unos abonos del socio el anticipo de la empresa
 * pagado (cuadro de anticipos del Zorro): el valor abonado si el viaje aun no
 * tenia anticipo escrito y la fecha del abono si aun no tenia fecha de pago.
 * Lo ya escrito a mano no se pisa.
 */
export const SQL_PAGO_ANTICIPO_ABONOS = `UPDATE cuadro_viajes c
       JOIN (SELECT av.cuadroViajeId, SUM(av.valor) AS valor, MIN(a.fecha) AS fecha
               FROM abonos_socio_viajes av JOIN abonos_socio a ON a.id = av.abonoId
              WHERE av.abonoId IN (?) GROUP BY av.cuadroViajeId) x ON x.cuadroViajeId = c.id
        SET c.anticipoEmpresa = IF(c.anticipoEmpresa IS NULL OR c.anticipoEmpresa = 0, x.valor, c.anticipoEmpresa),
            c.anticipoEmpresaFechaPago = COALESCE(c.anticipoEmpresaFechaPago, x.fecha),
            c.anticipoEmpresaNoAplica = 0`;

/** Anticipos por tanqueo y por tramo: registrar, asignar vueltas, listar y corregir. */
export const anticipos = {
  /**
   * Registra un anticipo en un viaje del cuadro: crea el tanqueo, el tramo de
   * IDA en este viaje y, si es de ida y vuelta, el tramo de VUELTA pendiente
   * (se asigna solo al proximo viaje de la placa). Todo en una transaccion.
   */
  async registrar(cuadroViajeId: number, d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const a = validarAnticipo(d);
    const [viajes] = await pool.query<RowDataPacket[]>("SELECT placa FROM cuadro_viajes WHERE id = ?", [cuadroViajeId]);
    if (!viajes[0]) throw new ErrorCuadro("Viaje no encontrado en el cuadro.");
    const placa = placaNormal(viajes[0].placa);
    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();
      const [t] = await conexion.query<ResultSetHeader>(
        `INSERT INTO anticipos_tanqueo (placa, fecha, bombaId, idaYVuelta, facturaBomba, nota, creadoPorId)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [placa, a.fecha, a.bombaId, a.idaYVuelta ? 1 : 0, a.facturaBomba, a.nota, usuarioId],
      );
      // Los galones (si se escribieron) quedan en el tramo; no lo dan por cruzado con la bomba (eso lo hacen sus vales).
      const tramo = (viaje: number | null, tipo: Tramo, efectivo: number, combustible: number, g: GalonesTramo | null) =>
        conexion.query(
          `INSERT INTO cuadro_anticipos
             (cuadroViajeId, tanqueoId, tramo, placa, bombaId, efectivo, combustible, valor, fecha, nota, creadoPorId, galones, precioGalon, descuento)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            viaje,
            t.insertId,
            tipo,
            placa,
            a.bombaId,
            efectivo,
            combustible,
            efectivo + combustible,
            a.fecha,
            a.nota,
            usuarioId,
            g?.galones ?? null,
            g?.precioGalon ?? null,
            g?.descuento ?? null,
          ],
        );
      await tramo(cuadroViajeId, "IDA", a.efectivo, a.combustible, a.galonesIda);
      if (a.idaYVuelta) await tramo(null, "VUELTA", a.efectivoVuelta, a.combustibleVuelta, a.galonesVuelta);
      await conexion.commit();
    } catch (exc) {
      await conexion.rollback();
      throw exc;
    } finally {
      conexion.release();
    }
  },

  /**
   * Revisa el anticipo que se va a registrar en un viaje: si se repite con los
   * de la misma placa ese dia (ver avisosRepetido) o si su fecha esta lejos de
   * la del viaje (avisoFechaLejana). No guarda nada ni bloquea: son avisos.
   */
  async revisarRepetido(cuadroViajeId: number, d: Record<string, unknown>): Promise<string[]> {
    const a = validarAnticipo(d);
    const [viajes] = await pool.query<RowDataPacket[]>("SELECT placa, fecha FROM cuadro_viajes WHERE id = ?", [cuadroViajeId]);
    if (!viajes[0]) throw new ErrorCuadro("Viaje no encontrado en el cuadro.");
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT a.tramo, COALESCE(a.efectivo, 0) + COALESCE(a.combustible, 0) AS total, c.manifiesto
         FROM cuadro_anticipos a LEFT JOIN cuadro_viajes c ON c.id = a.cuadroViajeId
        WHERE REPLACE(COALESCE(a.placa, c.placa), '-', '') = ? AND a.fecha = ?`,
      [placaNormal(viajes[0].placa), a.fecha],
    );
    const existentes = filas.map((f) => ({
      tramo: (f.tramo === "VUELTA" ? "VUELTA" : "IDA") as Tramo,
      total: Number(f.total),
      manifiesto: f.manifiesto ?? null,
    }));
    const lejos = avisoFechaLejana(a.fecha, dia(viajes[0].fecha)!);
    return [...(lejos ? [lejos] : []), ...avisosRepetido([a.efectivo + a.combustible, a.idaYVuelta ? a.efectivoVuelta + a.combustibleVuelta : 0], existentes)];
  },

  /**
   * Sugerencia para cada vuelta pendiente (ver sugerirVuelta): un viaje de su
   * placa hasta DIAS_SUGERENCIA dias despues de la ida, que no sea ya la
   * vuelta de otro tanqueo, prefiriendo los que no tienen anticipo; con lo
   * que ese viaje ya tiene de anticipos (para avisar antes de asignar). No
   * asigna nada. Devuelve el viaje sugerido por id de tramo.
   */
  async vueltasSugeridas(): Promise<Map<number, ViajeSugerido>> {
    const r = new Map<number, ViajeSugerido>();
    const [pendientes] = await pool.query<RowDataPacket[]>(
      "SELECT DISTINCT REPLACE(placa, '-', '') AS placa FROM cuadro_anticipos WHERE tramo = 'VUELTA' AND cuadroViajeId IS NULL AND tanqueoId IS NOT NULL",
    );
    if (!pendientes.length) return r;
    const { tramos, viajes } = await cargarDatosRevision(pendientes.map((p) => String(p.placa)));
    const ix = indicesRevision(tramos, viajes);
    for (const t of tramos) {
      if (t.tramo !== "VUELTA" || t.cuadroViajeId || !t.tanqueoId) continue;
      const ida = (ix.delTanqueo.get(t.tanqueoId) ?? []).find((x) => x.tramo === "IDA");
      const idaViaje = ida?.cuadroViajeId ? ix.viaje.get(ida.cuadroViajeId) : undefined;
      const s = idaViaje ? sugerirVuelta(idaViaje, ix, t.id) : null;
      if (s) r.set(t.id, { id: s.id, fecha: s.fecha, empresa: s.empresa, manifiesto: s.manifiesto, anticiposViaje: s.anticipos });
    }
    return r;
  },

  /** Tanqueos de un solo tramo de IDA (sin juntar), con su viaje. */
  async sueltos(): Promise<TanqueoSuelto[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.id AS tanqueoId, a.id AS tramoId, t.placa, t.fecha, t.bombaId, a.cuadroViajeId, c.fecha AS fechaViaje,
              t.facturaBomba,
              COALESCE(pl.municipioOrigen, vj.origenRndc) IN ('11001000', '25754000') AS saleDeBogota
         FROM anticipos_tanqueo t
         JOIN cuadro_anticipos a ON a.tanqueoId = t.id
         LEFT JOIN cuadro_viajes c ON c.id = a.cuadroViajeId
         LEFT JOIN viajes vj ON vj.id = c.viajeId
         LEFT JOIN viaje_remesas vr ON vr.id = c.viajeRemesaId
         LEFT JOIN plantillas_viaje pl ON pl.id = vr.plantillaId
        WHERE t.idaYVuelta = 0 AND a.tramo = 'IDA'
          AND (SELECT COUNT(*) FROM cuadro_anticipos x WHERE x.tanqueoId = t.id) = 1`,
    );
    return rows.map((r) => ({
      tanqueoId: r.tanqueoId,
      tramoId: r.tramoId,
      placa: r.placa,
      fecha: dia(r.fecha)!,
      bombaId: r.bombaId ?? null,
      cuadroViajeId: r.cuadroViajeId ?? null,
      fechaViaje: dia(r.fechaViaje),
      saleDeBogota: !!r.saleDeBogota,
      facturaBomba: r.facturaBomba ?? null,
    }));
  },

  /**
   * Junta un tanqueo de ida con otro como su vuelta: el tramo de la vuelta
   * pasa al tanqueo de la ida como VUELTA y el tanqueo de la vuelta se borra.
   * Si los dos estaban en el mismo viaje, la vuelta queda para el proximo
   * viaje de la placa.
   */
  async juntar(ida: TanqueoSuelto, vuelta: TanqueoSuelto): Promise<void> {
    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();
      await conexion.query("UPDATE cuadro_anticipos SET tanqueoId = ?, tramo = 'VUELTA', cuadroViajeId = ? WHERE id = ?", [
        ida.tanqueoId,
        vuelta.cuadroViajeId === ida.cuadroViajeId ? null : vuelta.cuadroViajeId,
        vuelta.tramoId,
      ]);
      await conexion.query("UPDATE anticipos_tanqueo SET idaYVuelta = 1, facturaBomba = COALESCE(facturaBomba, ?) WHERE id = ?", [
        vuelta.facturaBomba,
        ida.tanqueoId,
      ]);
      await conexion.query("DELETE FROM anticipos_tanqueo WHERE id = ?", [vuelta.tanqueoId]);
      await conexion.commit();
    } catch (exc) {
      await conexion.rollback();
      throw exc;
    } finally {
      conexion.release();
    }
  },

  /**
   * Junta a mano dos tanqueos de la misma placa (la posible vuelta que muestra
   * la pantalla): el primero es la ida. Los dos deben ser de un solo tramo.
   */
  async juntarManual(idaTanqueoId: number, vueltaTanqueoId: number): Promise<void> {
    const sueltos = await this.sueltos();
    const ida = sueltos.find((s) => s.tanqueoId === idaTanqueoId);
    const vuelta = sueltos.find((s) => s.tanqueoId === vueltaTanqueoId);
    if (!ida || !vuelta || ida === vuelta) throw new ErrorCuadro("Solo se pueden juntar dos tanqueos de un solo tramo.");
    if (placaNormal(ida.placa) !== placaNormal(vuelta.placa)) throw new ErrorCuadro("Los dos tanqueos deben ser de la misma placa.");
    await this.juntar(ida, vuelta);
  },

  /**
   * Separa la vuelta de un tanqueo de ida y vuelta: queda como un tanqueo de
   * ida propio en el mismo viaje (para corregir una pareja mal hecha).
   */
  async separarVuelta(tanqueoId: number): Promise<void> {
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT a.id, t.placa, t.fecha, t.bombaId FROM cuadro_anticipos a JOIN anticipos_tanqueo t ON t.id = a.tanqueoId WHERE a.tanqueoId = ? AND a.tramo = 'VUELTA'",
      [tanqueoId],
    );
    const v = rows[0];
    if (!v) throw new ErrorCuadro("Ese tanqueo no tiene vuelta.");
    const [t] = await pool.query<ResultSetHeader>(
      "INSERT INTO anticipos_tanqueo (placa, fecha, bombaId, idaYVuelta, nota) VALUES (?, ?, ?, 0, 'Separado de una ida y vuelta')",
      [v.placa, dia(v.fecha), v.bombaId],
    );
    await pool.query("UPDATE cuadro_anticipos SET tanqueoId = ?, tramo = 'IDA' WHERE id = ?", [t.insertId, v.id]);
    await pool.query("UPDATE anticipos_tanqueo SET idaYVuelta = 0 WHERE id = ?", [tanqueoId]);
  },

  /** Los tramos de un viaje (para su detalle), por fecha. */
  async delViaje(cuadroViajeId: number): Promise<FilaAnticipo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`${SELECT_ANTICIPOS} WHERE a.cuadroViajeId = ? ORDER BY a.fecha, a.id`, [cuadroViajeId]);
    return rows.map(mapear);
  },

  /**
   * El cuadro de anticipos completo (una fila por tramo), lo mas reciente
   * primero. Las vueltas pendientes llevan el viaje sugerido (no se asigna solo).
   */
  async cuadro(): Promise<FilaAnticipo[]> {
    const [rows] = await pool.query<RowDataPacket[]>(`${SELECT_ANTICIPOS} ORDER BY a.fecha DESC, a.tanqueoId DESC, a.id`);
    const sugeridos = await this.vueltasSugeridas();
    return rows.map(mapear).map((f) => (f.cuadroViajeId ? f : { ...f, viajeSugerido: sugeridos.get(f.id) ?? null }));
  },

  /**
   * Datos de la factura de la bomba de un tanqueo (para corroborarlo): numero,
   * fecha y, si hace falta, la bomba (cambia tambien en sus tramos).
   */
  async actualizarTanqueo(id: number, d: Record<string, unknown>): Promise<void> {
    const sets: string[] = [];
    const valores: unknown[] = [];
    if ("facturaBomba" in d) {
      sets.push("facturaBomba = ?");
      valores.push(
        String(d.facturaBomba ?? "")
          .trim()
          .slice(0, 40) || null,
      );
    }
    if ("fechaFacturaBomba" in d) {
      sets.push("fechaFacturaBomba = ?");
      valores.push(d.fechaFacturaBomba ? fecha(d.fechaFacturaBomba, "la fecha de la factura") : null);
    }
    if ("bombaId" in d) {
      sets.push("bombaId = ?");
      valores.push(d.bombaId ? Number(d.bombaId) : null);
      await pool.query("UPDATE cuadro_anticipos SET bombaId = ? WHERE tanqueoId = ?", [d.bombaId ? Number(d.bombaId) : null, id]);
    }
    if (sets.length) await pool.query(`UPDATE anticipos_tanqueo SET ${sets.join(", ")} WHERE id = ?`, [...valores, id]);
  },

  /**
   * Cambia un tramo desde el cuadro de anticipos: fecha de pago, nota, si es
   * ida o vuelta (tramo: IDA / VUELTA), cruce
   * a mano (cruzadoManual: fecha, true = hoy, null = quitarlo), a que
   * viaje se suma (para corregir una vuelta asignada al viaje equivocado), el
   * efectivo o el combustible a mano (para corregir lo que no coincide con la
   * bomba; el valor total se recalcula; con reemplazar: true el valor nuevo queda
   * como el registrado, sin diferencia), aceptar lo que cobro la bomba
   * (aceptarBomba: la diferencia queda resuelta) o
   * los datos del cruce: galones, precio por galon y descuento. Con galones,
   * el combustible del tramo se recalcula con la formula de la bomba (precio
   * y descuento vacios = los sugeridos) y se guarda lo que se habia
   * registrado antes, para ver la diferencia.
   */
  async actualizarTramo(id: number, d: Record<string, unknown>): Promise<void> {
    const sets: string[] = [];
    const valores: unknown[] = [];
    if ("fechaPago" in d) {
      sets.push("fechaPago = ?");
      valores.push(d.fechaPago ? fecha(d.fechaPago, "la fecha de pago") : null);
    }
    if ("nota" in d) {
      sets.push("nota = ?");
      valores.push(
        String(d.nota ?? "")
          .trim()
          .slice(0, 200) || null,
      );
    }
    // Cruce a mano (sin vale de la bomba): fecha en que se marco, o null para quitarlo.
    if ("cruzadoManual" in d) {
      sets.push("cruzadoManual = ?");
      valores.push(d.cruzadoManual ? fecha(d.cruzadoManual === true ? hoyColombia() : d.cruzadoManual, "la fecha del cruce") : null);
    }
    // Ida o vuelta a mano (cuando quedo mal marcado).
    if ("tramo" in d) {
      if (d.tramo !== "IDA" && d.tramo !== "VUELTA") throw new ErrorCuadro("El tramo debe ser IDA o VUELTA.");
      sets.push("tramo = ?");
      valores.push(d.tramo);
    }
    if ("cuadroViajeId" in d) {
      sets.push("cuadroViajeId = ?");
      valores.push(d.cuadroViajeId ? Number(d.cuadroViajeId) : null);
    }
    for (const campo of ["efectivo", "combustible"] as const) {
      if (!(campo in d)) continue;
      sets.push(`${campo} = ?`);
      valores.push(pesos(d[campo], campo === "efectivo" ? "Efectivo" : "Combustible"));
    }
    if (sets.length) await pool.query(`UPDATE cuadro_anticipos SET ${sets.join(", ")} WHERE id = ?`, [...valores, id]);
    // Al pasar un tramo a ida o vuelta, el tanqueo queda de ida y vuelta solo si le queda una vuelta.
    if ("tramo" in d) {
      await pool.query(
        `UPDATE anticipos_tanqueo t JOIN cuadro_anticipos a ON a.tanqueoId = t.id AND a.id = ?
            SET t.idaYVuelta = EXISTS (SELECT 1 FROM cuadro_anticipos x WHERE x.tanqueoId = t.id AND x.tramo = 'VUELTA')`,
        [id],
      );
    }
    // Reemplazar (desde el Cuadro pagos o el cuadro de anticipos, cuando el vale llega con otro valor): el valor
    // nuevo queda como el registrado, sin diferencia de cruce; si el combustible tenia galones, ya no cuadran y se quitan.
    if (d.reemplazar === true) {
      if ("efectivo" in d) await pool.query("UPDATE cuadro_anticipos SET efectivoEntregado = NULL WHERE id = ?", [id]);
      if ("combustible" in d) {
        await pool.query("UPDATE cuadro_anticipos SET combustibleEntregado = NULL, galones = NULL, precioGalon = NULL, descuento = NULL WHERE id = ?", [id]);
      }
    }
    if ("efectivo" in d || "combustible" in d) {
      await pool.query("UPDATE cuadro_anticipos SET valor = COALESCE(efectivo, 0) + COALESCE(combustible, 0) WHERE id = ?", [id]);
    }
    // Se acepta lo que cobro la bomba: la diferencia con lo registrado queda resuelta.
    if (d.aceptarBomba === true) {
      await pool.query("UPDATE cuadro_anticipos SET combustibleEntregado = NULL, efectivoEntregado = NULL WHERE id = ?", [id]);
    }
    if ("galones" in d || "precioGalon" in d || "descuento" in d) await this.cruzarTramo(id, d);
  },

  /**
   * Cruce de un tramo con la relacion de la bomba: guarda galones, precio y
   * descuento y recalcula el combustible con la formula. Precio vacio = el
   * sugerido; descuento vacio = galones x descuento por galon sugerido. Sin
   * galones, el tramo vuelve al combustible que se habia registrado.
   */
  async cruzarTramo(id: number, d: Record<string, unknown>): Promise<void> {
    const numero = (campo: string): number | null | undefined => {
      if (!(campo in d)) return undefined;
      const v = d[campo];
      if (v === null || v === undefined || String(v).trim() === "") return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new ErrorCuadro(`"${campo}" debe ser un numero positivo.`);
      return n;
    };
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT a.efectivo, a.combustible, a.galones, a.precioGalon, a.descuento, a.combustibleEntregado,
              ${sqlDescuentoGalon("a.bombaId", "a.fecha")} AS descuentoGalon
         FROM cuadro_anticipos a WHERE a.id = ?`,
      [id],
    );
    const t = rows[0];
    if (!t) return;
    const p = await this.parametrosBomba();
    const nGalones = numero("galones");
    const galones = nGalones === undefined ? (t.galones === null ? null : Number(t.galones)) : nGalones;
    const entregado = t.combustibleEntregado === null ? Number(t.combustible ?? 0) : Number(t.combustibleEntregado);
    const efectivo = Number(t.efectivo ?? 0);
    if (galones === null) {
      // Sin galones no hay cruce: vuelve lo que se habia registrado.
      await pool.query(
        `UPDATE cuadro_anticipos SET galones = NULL, precioGalon = NULL, descuento = NULL, combustibleEntregado = NULL,
                combustible = ?, valor = ? WHERE id = ?`,
        [entregado, efectivo + entregado, id],
      );
      return;
    }
    const nPrecio = numero("precioGalon");
    const precio = (nPrecio === undefined ? (t.precioGalon === null ? null : Number(t.precioGalon)) : nPrecio) ?? p.precioGalonBomba;
    const nDescuento = numero("descuento");
    // Si cambian los galones y el descuento no se escribio, se vuelve a sugerir.
    const descuentoGuardado = t.descuento === null || nGalones !== undefined ? null : Number(t.descuento);
    // El descuento sugerido es el de su bomba en su fecha (solo Chuzaca tiene); queda guardado en pesos.
    const descuento = (nDescuento === undefined ? descuentoGuardado : nDescuento) ?? descuentoSugerido(galones, Number(t.descuentoGalon ?? 0));
    const combustible = combustibleSegunFormula(galones, precio, descuento);
    await pool.query(
      `UPDATE cuadro_anticipos SET galones = ?, precioGalon = ?, descuento = ?, combustibleEntregado = ?,
              combustible = ?, valor = ? WHERE id = ?`,
      [galones, precio, descuento, entregado, combustible, efectivo + combustible, id],
    );
  },

  /**
   * Quita un tramo. Si era la ida de un anticipo de ida y vuelta, tambien
   * quita la vuelta que aun no se asigno a ningun viaje. Si el tanqueo queda
   * sin tramos, se borra.
   */
  async borrarTramo(id: number): Promise<void> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT tanqueoId, tramo FROM cuadro_anticipos WHERE id = ?", [id]);
    const t = rows[0];
    if (!t) return;
    await pool.query("DELETE FROM cuadro_anticipos WHERE id = ?", [id]);
    if (t.tanqueoId) {
      if (t.tramo === "IDA") {
        await pool.query("DELETE FROM cuadro_anticipos WHERE tanqueoId = ? AND tramo = 'VUELTA' AND cuadroViajeId IS NULL", [t.tanqueoId]);
      }
      await pool.query("DELETE FROM anticipos_tanqueo WHERE id = ? AND NOT EXISTS (SELECT 1 FROM cuadro_anticipos WHERE tanqueoId = ?)", [
        t.tanqueoId,
        t.tanqueoId,
      ]);
    }
  },

  /** Las bombas con su descuento por galon vigente en una fecha (hoy si no se da). */
  async descuentosGalon(fecha = hoyColombia()): Promise<Array<{ bombaId: number; bomba: string; ciudad: string | null; descuentoGalon: number }>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT b.id, b.nombre, b.ciudad, ${sqlDescuentoGalon("b.id", "?")} AS descuentoGalon
         FROM bombas b WHERE b.activa = 1 ORDER BY b.nombre`,
      [fecha],
    );
    return rows.map((r) => ({ bombaId: Number(r.id), bomba: String(r.nombre), ciudad: r.ciudad ?? null, descuentoGalon: Number(r.descuentoGalon) }));
  },

  /**
   * Guarda el descuento por galon de las bombas desde una fecha ({ vigenteDesde?,
   * descuentos: [{ bombaId, descuentoGalon }] }): agrega una fila por bomba que
   * cambio (un segundo cambio el mismo dia reemplaza al primero). Los anticipos
   * de antes de esa fecha, y los ya cruzados, no cambian.
   */
  async guardarDescuentosGalon(d: Record<string, unknown>) {
    const desde = fechaVigencia(d.vigenteDesde) ?? hoyColombia();
    const lista = Array.isArray(d.descuentos) ? (d.descuentos as Record<string, unknown>[]) : [];
    const actuales = new Map((await this.descuentosGalon(desde)).map((x) => [x.bombaId, x.descuentoGalon]));
    for (const x of lista) {
      const bombaId = Number(x.bombaId);
      const valor = Number(x.descuentoGalon ?? 0);
      if (!actuales.has(bombaId)) continue;
      if (!Number.isFinite(valor) || valor < 0) throw new ErrorCuadro("El descuento por galon debe ser un numero positivo.");
      if (actuales.get(bombaId) === valor) continue;
      await pool.query("DELETE FROM descuentos_galon_bomba WHERE bombaId = ? AND vigenteDesde = ?", [bombaId, desde]);
      await pool.query("INSERT INTO descuentos_galon_bomba (bombaId, descuentoGalon, vigenteDesde) VALUES (?, ?, ?)", [bombaId, valor, desde]);
    }
    return this.descuentosGalon(desde);
  },

  /** Cupo con la bomba y precio por galon sugerido (el descuento va por bomba: ver descuentosGalon). */
  async parametrosBomba(): Promise<ParametrosBomba> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT cupoBomba, precioGalonBomba FROM parametros_empresa WHERE id = 1");
    const r = rows[0] ?? {};
    return {
      cupoBomba: Number(r.cupoBomba ?? 500000000),
      precioGalonBomba: Number(r.precioGalonBomba ?? 11390),
    };
  },

  /** Cambia el cupo con la bomba y/o los valores sugeridos del cruce. */
  async guardarParametrosBomba(d: Record<string, unknown>): Promise<ParametrosBomba> {
    const sets: string[] = [];
    const valores: unknown[] = [];
    for (const campo of ["cupoBomba", "precioGalonBomba"]) {
      if (!(campo in d)) continue;
      const n = Number(d[campo]);
      if (!Number.isFinite(n) || n < 0) throw new ErrorCuadro(`"${campo}" debe ser un numero positivo.`);
      sets.push(`${campo} = ?`);
      valores.push(n);
    }
    if (sets.length) await pool.query(`UPDATE parametros_empresa SET ${sets.join(", ")} WHERE id = 1`, valores);
    return this.parametrosBomba();
  },

  /** Cuentas con la bomba: deuda, pagado, abonado por el socio, pendiente y cupo disponible. */
  async resumen(): Promise<ResumenBomba> {
    const [tramos] = await pool.query<RowDataPacket[]>("SELECT bombaId, valor, fechaPago FROM cuadro_anticipos");
    // Solo cuentan los abonos cruzados (en un pago o a mano); los demas quedan por cruzar.
    const [[abonos]] = await pool.query<RowDataPacket[]>(
      `SELECT COALESCE(SUM(IF(pagoId IS NOT NULL OR cruzadoFecha IS NOT NULL, valor, 0)), 0) AS cruzado,
              COALESCE(SUM(IF(pagoId IS NULL AND cruzadoFecha IS NULL, valor, 0)), 0) AS porCruzar
         FROM abonos_socio`,
    );
    // Cruzados a mano: de cada viaje, lo que sigue sin pagar en la bomba.
    const [aMano] = await pool.query<RowDataPacket[]>("SELECT id, valor FROM abonos_socio WHERE pagoId IS NULL AND cruzadoFecha IS NOT NULL");
    const [viajesAMano] = aMano.length
      ? await pool.query<RowDataPacket[]>(
          `SELECT av.abonoId, av.valor,
                  (SELECT COALESCE(SUM(t.valor), 0) FROM cuadro_anticipos t
                    WHERE t.cuadroViajeId = av.cuadroViajeId AND t.bombaId IS NOT NULL AND t.fechaPago IS NULL) AS sinPagar
             FROM abonos_socio_viajes av WHERE av.abonoId IN (?)`,
          [aMano.map((a) => a.id)],
        )
      : [[] as RowDataPacket[]];
    const sinUsar = abonosPorDescontar(
      aMano.map((a) => ({
        valor: Number(a.valor),
        viajes: viajesAMano.filter((v) => v.abonoId === a.id).map((v) => ({ valor: Number(v.valor), sinPagarEnBomba: Number(v.sinPagar) })),
      })),
    );
    return resumirBomba(
      tramos.map((t) => ({ bombaId: t.bombaId ?? null, valor: Number(t.valor), fechaPago: dia(t.fechaPago) })),
      Number(abonos.cruzado),
      await this.parametrosBomba(),
      sinUsar,
      Number(abonos.porCruzar),
    );
  },

  /** Abonos del socio, el mas reciente primero, con sus viajes. */
  async abonos(): Promise<AbonoSocio[]> {
    const [abonos] = await pool.query<RowDataPacket[]>(
      "SELECT a.*, p.fecha AS fechaPago FROM abonos_socio a LEFT JOIN bomba_pagos p ON p.id = a.pagoId ORDER BY a.fecha DESC, a.id DESC",
    );
    const [viajes] = await pool.query<RowDataPacket[]>(
      `SELECT av.abonoId, av.cuadroViajeId, av.valor, c.placa, c.empresa, c.manifiesto, c.remesa, c.remision, c.remisionUrl, c.facturaUrl, c.fecha
         FROM abonos_socio_viajes av LEFT JOIN cuadro_viajes c ON c.id = av.cuadroViajeId ORDER BY av.id`,
    );
    return abonos.map((a) => ({
      id: a.id,
      socio: a.socio,
      fecha: dia(a.fecha)!,
      valor: Number(a.valor),
      nota: a.nota ?? null,
      pagoId: a.pagoId ?? null,
      cruzado: !!a.pagoId || !!a.cruzadoFecha,
      cruzadoFecha: dia(a.fechaPago) ?? dia(a.cruzadoFecha),
      viajes: viajes
        .filter((v) => v.abonoId === a.id)
        .map((v) => ({
          cuadroViajeId: v.cuadroViajeId,
          valor: Number(v.valor),
          placa: v.placa ?? null,
          empresa: v.empresa ?? null,
          manifiesto: v.manifiesto ?? null,
          remesa: v.remesa ?? null,
          remision: v.remision ?? null,
          remisionUrl: v.remisionUrl ?? null,
          facturaUrl: v.facturaUrl ?? null,
          fecha: dia(v.fecha),
        })),
    }));
  },

  /**
   * Registra un abono del socio: socio, fecha, nota y los viajes con el valor
   * de cada uno (al menos uno). El valor del abono es la suma de los viajes.
   */
  async registrarAbono(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const socio = String(d.socio ?? "")
      .trim()
      .toUpperCase()
      .slice(0, 100);
    if (!socio) throw new ErrorCuadro("Escribe quien hizo el abono.");
    const f = fecha(d.fecha, "la fecha del abono");
    const lineas = (Array.isArray(d.viajes) ? d.viajes : []) as Array<Record<string, unknown>>;
    const viajes = lineas.map((v) => ({ id: Number(v.cuadroViajeId), valor: pesos(v.valor, "Valor abonado") })).filter((v) => v.id);
    if (viajes.length === 0) throw new ErrorCuadro("Agrega los viajes a los que corresponde el abono.");
    if (viajes.some((v) => v.valor === 0)) throw new ErrorCuadro("Cada viaje del abono necesita su valor.");
    const total = viajes.reduce((s, v) => s + v.valor, 0);
    const conexion = await pool.getConnection();
    try {
      await conexion.beginTransaction();
      const [a] = await conexion.query<ResultSetHeader>("INSERT INTO abonos_socio (socio, fecha, valor, nota, creadoPorId) VALUES (?, ?, ?, ?, ?)", [
        socio,
        f,
        total,
        String(d.nota ?? "")
          .trim()
          .slice(0, 200) || null,
        usuarioId,
      ]);
      await conexion.query("INSERT INTO abonos_socio_viajes (abonoId, cuadroViajeId, valor) VALUES ?", [viajes.map((v) => [a.insertId, v.id, v.valor])]);
      // Los viajes quedan con el anticipo del Zorro pagado (valor y fecha del abono).
      await conexion.query(SQL_PAGO_ANTICIPO_ABONOS, [[a.insertId]]);
      await conexion.commit();
    } catch (exc) {
      await conexion.rollback();
      throw exc;
    } finally {
      conexion.release();
    }
  },

  /**
   * Marca a mano un abono del socio como cruzado (desde esa fecha se descuenta
   * de la deuda con la bomba) o lo devuelve a por cruzar. Los que ya se usaron
   * en un pago a la bomba no se tocan: hay que deshacer el pago.
   */
  async marcarCruceAbono(id: number, d: Record<string, unknown>): Promise<void> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT pagoId FROM abonos_socio WHERE id = ?", [id]);
    if (!filas[0]) throw new ErrorCuadro("Ese abono no existe.");
    if (filas[0].pagoId) throw new ErrorCuadro("Ese abono ya se cruzo en un pago a la bomba: deshaz el pago para cambiarlo.");
    const cruzado = d.cruzado === true || d.cruzado === "true";
    const f = cruzado ? fecha(d.fecha ?? hoyColombia(), "la fecha del cruce") : null;
    await pool.query("UPDATE abonos_socio SET cruzadoFecha = ? WHERE id = ?", [f, id]);
  },

  /**
   * Borra un abono del socio (y su reparto en los viajes). A sus viajes se les
   * quita la fecha de pago del anticipo del Zorro si era la del abono y ningun
   * otro abono los cubre; el valor escrito se deja (sigue por cobrar).
   */
  async borrarAbono(id: number): Promise<void> {
    await pool.query(
      `UPDATE cuadro_viajes c
         JOIN abonos_socio_viajes av ON av.cuadroViajeId = c.id AND av.abonoId = ?
         JOIN abonos_socio a ON a.id = av.abonoId
          SET c.anticipoEmpresaFechaPago = NULL
        WHERE c.anticipoEmpresaFechaPago = a.fecha
          AND NOT EXISTS (SELECT 1 FROM abonos_socio_viajes o WHERE o.cuadroViajeId = c.id AND o.abonoId <> av.abonoId)`,
      [id],
    );
    await pool.query("DELETE FROM abonos_socio WHERE id = ?", [id]);
  },
};
