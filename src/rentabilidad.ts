/**
 * Rentabilidad: cuanto deja cada viaje cuando el cliente le paga a la empresa
 * (reemplaza el Excel "ejemplo rentabilidad", una hoja por grupo de carros).
 *
 * Se alimenta de lo que ya esta en el sistema: el Cuadro pagos (flete,
 * factura y fechas), Anticipos (efectivo y combustible de la bomba) y Pago a
 * terceros (lo pactado con el tercero y su ICA). Lo que no esta en ningun
 * lado se escribe en el viaje (columnas rent* de cuadro_viajes); vacio = el
 * valor de siempre.
 *
 * Dos clases de grupo:
 * - TERCEROS: lo que paga el cliente con sus descuentos (saldo empresa) menos
 *   lo que se le paga al tercero con los suyos (saldo tercero) = rentabilidad,
 *   sin contar los otros descuentos (prestamos, descuentos del cliente), que
 *   bajan el saldo del tercero pero no son ganancia de la empresa;
 *   menos el anticipo de renta 3,5 % = ganancia. La comision de la matriz
 *   (como en los demas carros) se le descuenta a la empresa, no al tercero.
 * - Socios y carros propios (CELSO, MAURICIO, MILLER, SOCIEDAD -los de dos o
 *   mas socios en Participaciones, ademas de XJB-207 y SPI-982-, JTY-221,
 *   SWK-973, XGJ-197...): lo que paga el cliente menos todos los descuentos y
 *   el anticipo = lo que se le paga al dueno. La comision y T. Lopez son
 *   gastos del dueno: estos carros no le dejan rentabilidad a la empresa.
 * - Reconocidos (convenio entre empresas): son de la empresa, sea el carro
 *   propio, de socio o de tercero; no se le pagan al dueno ni al tercero. Llevan
 *   los descuentos de una factura que entra al banco (retencion, ReteICA y
 *   Supertransporte); sin comision, T. Lopez, descargue, poliza ni anticipo.
 * - Anticipo de renta: es un impuesto pagado por adelantado que se cruza en la
 *   declaracion. A los socios se les descuenta de su saldo; en terceros y
 *   reconocidos lo asume la empresa (`ganancia` = rentabilidad - anticipo).
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { cuadro, dia, ErrorCuadro, hoyColombia } from "./cuadro";
import type { EstadoAnticipoEmpresa, FilaCuadro } from "./cuadro";
import { icaSugerido, terceros } from "./terceros";
import { cambiosDeMatriz, fechaVigencia, vigentesEn } from "./vigencias";
import { exigirVigenciaLibre } from "./proteccion";
import type { FilaVigente } from "./vigencias";

/** Retefuente 1 % + FOPAT 0,1 % (el FOPAT se suma desde que se genera el manifiesto). */
export const RETENCION_CLIENTE = 0.011;
/** Comision bancaria: 4 x 1000 + 5.000 por viaje. */
export const BANCARIA_POR_MIL = 4;
export const BANCARIA_FIJA = 5000;
/** Contribucion a la Supertransporte. */
export const SUPERTRANSPORTE = 0.001201;
/** Anticipo de renta. */
export const ANTICIPO_RENTA = 0.035;
/** Descargue en Cartones America (valor actual; ha cambiado con el tiempo). */
export const DESCARGUE_CAME = 198000;
/** Planilla - poliza RCE por manifiesto. */
export const POLIZA_RCE = 3000;

/** Grupos (hojas del Excel). Los que no estan aqui van por su socio o como PROPIOS. */
export const PLACAS_GRUPO: Record<string, string> = {
  SZX826: "CELSO",
  TLN860: "CELSO",
  TEK298: "CELSO",
  SOR429: "CELSO",
  JTY219: "MAURICIO",
  SZX880: "MAURICIO",
  SWO594: "MAURICIO",
  SRO029: "MAURICIO",
  SZP339: "MILLER",
  SKX202: "MILLER",
  XJB207: "SOCIEDAD",
  SPI982: "SOCIEDAD",
  JTY221: "JTY-221",
  SWK973: "SWK-973",
  XGJ197: "XGJ-197",
};
/** Orden de las pestanas y de las hojas del Excel. */
export const ORDEN_GRUPOS = ["TERCEROS", "CELSO", "MAURICIO", "MILLER", "SOCIEDAD", "JTY-221", "SWK-973", "XGJ-197"];
/** Dobletroque: sin descargue ni poliza (y el anticipo va en efectivo y combustible). */
const SIN_DESCARGUE_NI_POLIZA = new Set(["XGJ-197"]);

/** Carros con hoja propia en el Excel: conservan su pestana aunque sean sociedad. */
const HOJA_PROPIA = new Set(["JTY-221", "SWK-973", "XGJ-197"]);

/**
 * Grupo de un viaje: los carros con hoja propia (JTY-221, SWK-973, XGJ-197);
 * si el carro tiene dos o mas socios en Utilidades > Participaciones en la
 * fecha del viaje, SOCIEDAD; si no, por la placa, los terceros, el socio
 * dueno o PROPIOS.
 */
export function grupoDe(placa: string, flota: string, dueno: string | null, esSociedad = false): string {
  const g = PLACAS_GRUPO[placa.replace(/[^A-Z0-9]/gi, "").toUpperCase()];
  if (g && HOJA_PROPIA.has(g)) return g;
  if (esSociedad) return "SOCIEDAD";
  if (g) return g;
  if (flota === "TERCERO" && !dueno) return "TERCEROS";
  return dueno ? dueno.toUpperCase() : "PROPIOS";
}

/**
 * Una fila de la Matriz Comisiones: el cliente (texto que se busca en la
 * empresa), comision y T. Lopez. Cualquier cliente puede llevar municipio de
 * cargue (origen) y/o de descargue (destino): una comision por cada sitio o
 * ruta (Tolua: Yumbo -> Girardota, Yumbo -> Duitama; Porcelatino...).
 */
export interface ComisionCliente {
  cliente: string;
  comision: number;
  tLopez: number;
  /** Municipio de cargue (origen) y de descargue (destino); null = cualquiera. */
  origen?: string | null;
  destino?: string | null;
}

/** Una fila de la Matriz Retenciones: el cliente y su ReteICA por mil. */
export interface RetencionCliente {
  cliente: string;
  reteicaPorMil: number;
  ciudad: string | null;
  /**
   * El cliente nos descuenta el ICA al pagar (true) o no (false). Solo informa:
   * la empresa siempre lo reporta, asi que en la rentabilidad se resta igual.
   */
  descuenta?: boolean;
}

/** Texto sin tildes ni signos, en mayuscula, para comparar nombres de clientes. */
export const normalizar = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Otros nombres con que aparece un cliente en las matrices. */
const SINONIMOS: Array<[RegExp, string[]]> = [[/CORAME|CARTONES AMERICA/, ["CORAME", "CARTONES AMERICA"]]];

/**
 * La fila de una matriz que le toca a una empresa: la de nombre mas largo que
 * aparezca en ella (como el SEARCH del Excel). Las de URBANO solo para urbanos
 * y, para un urbano, primero esas.
 */
export function buscarEnMatriz<T extends { cliente: string }>(matriz: T[], empresa: string, urbano = false): T | null {
  const e = normalizar(empresa);
  const nombres = [e, ...SINONIMOS.filter(([re]) => re.test(e)).flatMap(([, s]) => s)];
  // Un urbano tambien se busca como "<cliente> URBANO" (CORAME URBANO).
  const textos = urbano ? [...nombres, ...nombres.map((t) => `${t} URBANO`)] : nombres;
  const candidatas = matriz
    .map((m) => ({ m, clave: normalizar(m.cliente) }))
    .filter(({ clave }) => clave && textos.some((t) => t.includes(clave)))
    .filter(({ clave }) => urbano || !clave.includes("URBANO"))
    .sort((a, b) => Number(b.clave.includes("URBANO")) - Number(a.clave.includes("URBANO")) || b.clave.length - a.clave.length);
  return candidatas[0]?.m ?? null;
}

/**
 * La comision que le toca a un viaje: si el cliente tiene filas con municipio
 * de cargue y/o descargue, la que coincida con la ruta del viaje (la mas
 * especifica: con los dos municipios antes que con uno); si ninguna coincide,
 * la fila general del cliente. La ruta es "ORIGEN → DESTINO" (del manifiesto);
 * sin ella se buscan los municipios en lo escrito del viaje (TOLUA-GIRARDOTA).
 * Los municipios se comparan por palabras completas (CALI no es CALIBRADOS).
 */
export function buscarComision(matriz: ComisionCliente[], empresa: string, urbano: boolean, ruta: string | null): ComisionCliente | null {
  const partes = (ruta ?? "").split(/\s*(?:→|->)\s*/);
  const texto = normalizar(`${ruta ?? ""} ${empresa}`);
  const origen = ` ${partes.length === 2 ? normalizar(partes[0]) : texto} `;
  const destino = ` ${partes.length === 2 ? normalizar(partes[1]) : texto} `;
  /** El municipio esta en el texto como palabras completas. */
  const esta = (en: string, municipio: string) => en.includes(` ${normalizar(municipio)} `);
  const coincide = (m: ComisionCliente) => (!m.origen || esta(origen, m.origen)) && (!m.destino || esta(destino, m.destino));
  /** Mas especifica primero: con los dos municipios, y con el nombre de municipio mas largo. */
  const especificidad = (m: ComisionCliente) => (m.origen ? 1000 : 0) + (m.destino ? 1000 : 0) + (m.origen ?? "").length + (m.destino ?? "").length;
  const conRuta = matriz.filter((m) => (m.origen || m.destino) && coincide(m)).sort((a, b) => especificidad(b) - especificidad(a));
  return (
    buscarEnMatriz(conRuta, empresa, urbano) ??
    buscarEnMatriz(
      matriz.filter((m) => !m.origen && !m.destino),
      empresa,
      urbano,
    )
  );
}

/** Lo escrito a mano en el viaje para la rentabilidad (null = el de siempre). */
export interface AjustesRentabilidad {
  rentComision: number | null;
  rentTLopez: number | null;
  rentDescargue: number | null;
  rentPoliza: number | null;
  rentIcaPorMil: number | null;
  fechaPagoRentabilidad: string | null;
  /** Retenciones corregidas o desmarcadas; las que no estan, se calculan y aplican. */
  rentRetenciones: Partial<Record<ClaveRetencion, AjusteRetencion>>;
  /** Otros descuentos al tercero o dueno, y su concepto. */
  rentOtrosDescuentos: number | null;
  rentOtrosConcepto: string | null;
}

/**
 * Retenciones que se pueden corregir en cada viaje: `retencion`,
 * `reteIca` y `supertransporte` se sacan del flete de la empresa; las
 * `...Tercero`, del flete pactado con el tercero; `bancaria` (4 x 1000 + 5.000),
 * del flete del tercero o del dueno; `anticipoRenta` (3,5 %), del flete del
 * dueno o, en terceros, de la rentabilidad. `comision`, `tLopez`, `descargue` y
 * `poliza` solo se desmarcan (su valor se escribe en su propio campo).
 */
export const CLAVES_RETENCION = [
  "retencion",
  "reteIca",
  "supertransporte",
  "bancaria",
  "retencionTercero",
  "reteIcaTercero",
  "supertransporteTercero",
  "anticipoRenta",
  "comision",
  "tLopez",
  "descargue",
  "poliza",
  "pctEmpresa",
  "despachos",
] as const;
export type ClaveRetencion = (typeof CLAVES_RETENCION)[number];

/** Lo escrito en una retencion: su valor (null = el calculado) y si aplica. */
export interface AjusteRetencion {
  valor: number | null;
  aplica: boolean;
}

/** Texto guardado en rentRetenciones -> ajustes validos (lo demas se ignora). */
export function leerRetenciones(texto: unknown): Partial<Record<ClaveRetencion, AjusteRetencion>> {
  let crudo: Record<string, { valor?: unknown; aplica?: unknown }> = {};
  try {
    crudo = JSON.parse(String(texto ?? "{}")) ?? {};
  } catch {
    return {};
  }
  const ajustes: Partial<Record<ClaveRetencion, AjusteRetencion>> = {};
  for (const clave of CLAVES_RETENCION) {
    const a = crudo[clave];
    if (!a) continue;
    const valor = a.valor === null || a.valor === undefined || a.valor === "" ? null : Number(a.valor);
    ajustes[clave] = { valor: valor !== null && Number.isFinite(valor) && valor >= 0 ? valor : null, aplica: a.aplica !== false };
  }
  return ajustes;
}

/** Lo que entra al calculo de un viaje. */
export interface EntradaRentabilidad extends AjustesRentabilidad {
  grupo: string;
  /** Lo que paga el cliente (valor del flete). */
  valorEmpresa: number;
  empresa: string;
  urbano: boolean;
  /** Reconocido de Cartones America (no es un viaje: sin descargue ni poliza). */
  reconocido: boolean;
  /** La primera fila de su remision (la comision va una vez por remision). */
  primeraDeRemision: boolean;
  /** La primera fila de su manifiesto (descargue y poliza van una vez por manifiesto). */
  primeraDeManifiesto: boolean;
  efectivo: number;
  combustible: number;
  transferencia: number;
  /** Terceros: valor pactado con el tercero (null = sin pactar) y su ICA por mil. */
  valorTercero: number | null;
  icaTerceroPorMil: number;
  comisionMatriz: ComisionCliente | null;
  icaMatriz: number | null;
  /**
   * "% empresa" del viaje: el % del flete que Transportes Lopez le descuenta a
   * los viajes de sus carros (5 % por defecto; 0 en los demas carros).
   */
  pctEmpresa: number;
  /** Peso del viaje en kg (para los despachos de Cartones America). */
  pesoKg: number | null;
  /** "Despachos": pesos por tonelada que se descuentan a los viajes de Cartones America. */
  despachosPorTon: number;
}

/** Valores calculados de un viaje (en pesos, redondeados). */
export interface CalculoRentabilidad {
  retencion: number;
  icaPorMil: number;
  reteIca: number;
  /** Comision bancaria (4 x 1000 + 5.000): al flete del tercero o del dueno, nunca al de la empresa. */
  bancaria: number;
  supertransporte: number;
  /** Lo que da cada retencion sin ajustes (para mostrarlo en gris al editar). */
  retencionesCalculadas: Record<ClaveRetencion, number>;
  comision: number;
  tLopez: number;
  descargue: number;
  poliza: number;
  /** "% empresa": lo que Transportes Lopez le descuenta al viaje de su carro (ingreso de la empresa). */
  pctEmpresa: number;
  /** "Despachos" de Cartones America: pesos por tonelada del viaje. */
  despachos: number;
  anticipo: number;
  anticipoRenta: number;
  /** Terceros: lo que le queda a la empresa del flete despues de sus descuentos. */
  saldoEmpresa: number;
  /** Terceros: lo pactado con el tercero y sus descuentos. */
  fleteTercero: number;
  retencionTercero: number;
  reteIcaTercero: number;
  supertransporteTercero: number;
  /** Otros descuentos al tercero o dueno (prestamos, descuentos del cliente): no son ganancia de la empresa. */
  otrosDescuentos: number;
  /** Terceros: lo que se le paga al tercero; socios: lo que se le paga al dueno. */
  saldoBeneficiario: number;
  /** Terceros: saldo empresa - saldo tercero - otros descuentos (antes del anticipo de renta). */
  rentabilidad: number;
  /** Lo que gana la empresa con el viaje. */
  ganancia: number;
}

const r = Math.round;

/** Ordena alfabeticamente (español, sin importar mayusculas ni tildes) por los textos dados, en ese orden. */
export function ordenAlfabetico<T>(filas: T[], textos: (f: T) => string[]): T[] {
  const comparar = new Intl.Collator("es", { sensitivity: "base", numeric: true }).compare;
  return [...filas].sort((a, b) => {
    const ta = textos(a);
    const tb = textos(b);
    for (let i = 0; i < ta.length; i++) {
      const c = comparar(ta[i].trim(), (tb[i] ?? "").trim());
      if (c) return c;
    }
    return 0;
  });
}

/** Calcula la rentabilidad de un viaje (exportado para las pruebas). */
export function calcular(e: EntradaRentabilidad): CalculoRentabilidad {
  const v = e.valorEmpresa;
  const icaPorMil = e.rentIcaPorMil ?? e.icaMatriz ?? icaSugerido(e.empresa);
  const p = e.valorTercero ?? 0;
  const terceros = e.grupo === "TERCEROS";
  // La comision bancaria sale del flete de quien recibe el pago: el tercero o el dueno.
  const baseBancaria = terceros ? p : v;
  const calculadas: Record<ClaveRetencion, number> = {
    retencion: r(v * RETENCION_CLIENTE),
    reteIca: r((v * icaPorMil) / 1000),
    supertransporte: r(v * SUPERTRANSPORTE),
    bancaria: baseBancaria > 0 ? r((baseBancaria * BANCARIA_POR_MIL) / 1000 + BANCARIA_FIJA) : 0,
    retencionTercero: r(p * RETENCION_CLIENTE),
    reteIcaTercero: r((p * e.icaTerceroPorMil) / 1000),
    supertransporteTercero: r(p * SUPERTRANSPORTE),
    // Socios: del flete; terceros: de la rentabilidad (se calcula abajo).
    anticipoRenta: r(v * ANTICIPO_RENTA),
    // Carros de Transportes Lopez (no terceros ni reconocidos): el % empresa del flete.
    pctEmpresa: !terceros && !e.reconocido ? r((v * e.pctEmpresa) / 100) : 0,
    // Cartones America: despachos por tonelada del viaje (no en los reconocidos, que no son viajes, ni en los urbanos).
    despachos:
      !e.reconocido && !e.urbano && /CORAME|CARTONES\s+AMERICA/i.test(e.empresa) && (e.pesoKg ?? 0) > 0 ? r(((e.pesoKg ?? 0) / 1000) * e.despachosPorTon) : 0,
    // Se llenan abajo con lo que da cada una (ver desmarcable).
    comision: 0,
    tLopez: 0,
    descargue: 0,
    poliza: 0,
  };
  /** La retencion con lo escrito en el viaje: desmarcada 0; si no, su valor o el calculado. */
  const aplicada = (clave: ClaveRetencion) => {
    const a = e.rentRetenciones[clave];
    return a && !a.aplica ? 0 : (a?.valor ?? calculadas[clave]);
  };
  /**
   * Comision, T. Lopez, descargue y poliza: el valor sale de su campo o de la
   * matriz; aqui se guarda para mostrarlo y se quita si se desmarco.
   */
  const desmarcable = (clave: ClaveRetencion, valor: number) => {
    calculadas[clave] = valor;
    return e.rentRetenciones[clave]?.aplica === false ? 0 : valor;
  };
  const retencion = aplicada("retencion");
  const reteIca = aplicada("reteIca");
  const bancaria = aplicada("bancaria");
  const supertransporte = aplicada("supertransporte");
  const otrosDescuentos = e.rentOtrosDescuentos ?? 0;
  const anticipo = e.efectivo + e.combustible + e.transferencia;

  if (e.reconocido) {
    // Convenio entre empresas: todo para la empresa, con los descuentos de la factura.
    const anticipoRenta = aplicada("anticipoRenta");
    const saldoEmpresa = v - retencion - reteIca - supertransporte;
    const rentabilidad = saldoEmpresa - otrosDescuentos;
    return {
      retencion,
      icaPorMil,
      reteIca,
      bancaria: 0,
      supertransporte,
      retencionesCalculadas: { ...calculadas, bancaria: 0 },
      comision: 0,
      tLopez: 0,
      descargue: 0,
      poliza: 0,
      pctEmpresa: 0,
      despachos: 0,
      anticipo,
      anticipoRenta,
      saldoEmpresa,
      fleteTercero: 0,
      retencionTercero: 0,
      reteIcaTercero: 0,
      supertransporteTercero: 0,
      otrosDescuentos,
      saldoBeneficiario: 0,
      rentabilidad,
      ganancia: rentabilidad - anticipoRenta,
    };
  }

  if (terceros) {
    // La comision de la matriz, como en los demas carros: una vez por remision y con flete.
    const comision = desmarcable("comision", e.rentComision ?? (e.primeraDeRemision && v > 0 ? (e.comisionMatriz?.comision ?? 0) : 0));
    const tLopez = desmarcable("tLopez", e.rentTLopez ?? 0);
    // Los urbanos no llevan poliza RCE.
    const poliza = desmarcable("poliza", e.rentPoliza ?? (e.primeraDeManifiesto && !e.urbano && p > 0 ? POLIZA_RCE : 0));
    // Despachos de Cartones America: los asume la empresa (el tercero cobra lo pactado).
    const despachos = aplicada("despachos");
    const saldoEmpresa = v - retencion - reteIca - supertransporte - comision - tLopez - despachos;
    const retencionTercero = aplicada("retencionTercero");
    const reteIcaTercero = aplicada("reteIcaTercero");
    const supertransporteTercero = aplicada("supertransporteTercero");
    // Gestion financiera del tercero = 4 x 1000 + 5.000 (bancaria) + Supertransporte.
    const saldoBeneficiario = p - retencionTercero - reteIcaTercero - bancaria - supertransporteTercero - poliza - otrosDescuentos;
    const rentabilidad = saldoEmpresa - saldoBeneficiario - otrosDescuentos;
    calculadas.anticipoRenta = r(rentabilidad * ANTICIPO_RENTA);
    const anticipoRenta = aplicada("anticipoRenta");
    return {
      retencion,
      icaPorMil,
      reteIca,
      bancaria,
      supertransporte,
      retencionesCalculadas: calculadas,
      comision,
      tLopez,
      descargue: 0,
      poliza,
      pctEmpresa: 0,
      despachos,
      anticipo,
      anticipoRenta,
      saldoEmpresa,
      fleteTercero: p,
      retencionTercero,
      reteIcaTercero,
      supertransporteTercero,
      otrosDescuentos,
      saldoBeneficiario,
      rentabilidad,
      ganancia: rentabilidad - anticipoRenta,
    };
  }

  // Dobletroque, reconocidos y urbanos: sin descargue ni poliza; sin flete aun, tampoco.
  const sinExtras = SIN_DESCARGUE_NI_POLIZA.has(e.grupo) || e.reconocido || e.urbano || v <= 0;
  // Comision y T. Lopez una vez por remision, y solo cuando el viaje ya tiene flete.
  const cobra = e.primeraDeRemision && v > 0;
  const comision = desmarcable("comision", e.rentComision ?? (cobra ? (e.comisionMatriz?.comision ?? 0) : 0));
  const tLopez = desmarcable("tLopez", e.rentTLopez ?? (cobra ? (e.comisionMatriz?.tLopez ?? 0) : 0));
  const corame = /CORAME|CARTONES\s+AMERICA/i.test(e.empresa);
  const descargue = desmarcable("descargue", e.rentDescargue ?? (corame && !sinExtras && e.primeraDeManifiesto ? DESCARGUE_CAME : 0));
  const poliza = desmarcable("poliza", e.rentPoliza ?? (!sinExtras && e.primeraDeManifiesto ? POLIZA_RCE : 0));
  const anticipoRenta = aplicada("anticipoRenta");
  const pctEmpresa = aplicada("pctEmpresa");
  const despachos = aplicada("despachos");
  const saldoBeneficiario =
    v -
    retencion -
    reteIca -
    anticipoRenta -
    bancaria -
    supertransporte -
    comision -
    tLopez -
    descargue -
    poliza -
    pctEmpresa -
    despachos -
    anticipo -
    otrosDescuentos;
  return {
    retencion,
    icaPorMil,
    reteIca,
    bancaria,
    supertransporte,
    retencionesCalculadas: calculadas,
    comision,
    tLopez,
    descargue,
    poliza,
    pctEmpresa,
    despachos,
    anticipo,
    anticipoRenta,
    saldoEmpresa: v - retencion - reteIca - supertransporte,
    fleteTercero: 0,
    retencionTercero: 0,
    reteIcaTercero: 0,
    supertransporteTercero: 0,
    otrosDescuentos,
    saldoBeneficiario,
    // Los carros de los socios no le dejan rentabilidad a la empresa: la
    // comision y T. Lopez son gastos que se le descuentan al dueno.
    rentabilidad: 0,
    ganancia: 0,
  };
}

/** Un viaje en la rentabilidad: sus datos del cuadro, lo escrito a mano y lo calculado. */
export interface FilaRentabilidad extends AjustesRentabilidad, CalculoRentabilidad {
  id: number;
  grupo: string;
  fecha: string;
  placa: string;
  /** Terceros: el dueno del vehiculo (como en Pago a terceros). */
  tercero: string | null;
  empresa: string;
  remision: string | null;
  /** Link (Drive) de la remision escaneada. */
  remisionUrl: string | null;
  /** Link (Drive) de la factura. */
  facturaUrl: string | null;
  manifiesto: string | null;
  facturaNumero: string | null;
  facturaFecha: string | null;
  valorEmpresa: number;
  efectivo: number;
  combustible: number;
  transferencia: number;
  /** Dias en que se entrego el anticipo: efectivo, combustible y transferencia. */
  fechasEfectivo: string[];
  fechasCombustible: string[];
  fechaTransferencia: string | null;
  /** Cuando pago el cliente (Cartera / Cuadro pagos). */
  fechaPagoEmpresa: string | null;
  /** Cuando se le pago al tercero o al dueno. */
  fechaPagoBeneficiario: string | null;
  concepto: string | null;
  /** Marcado como revisado en Rentabilidad: cuando (ISO) y quien. */
  rentRevisadoEn: string | null;
  rentRevisadoPor: string | null;
  /** Revisado en el Cuadro pagos por contabilidad y por la gerencia (para el color de la fila). */
  revisadoContabilidad: boolean;
  revisadoGerencia: boolean;
  /**
   * Anticipo que da la empresa (cliente) en el viaje, como en el Cuadro pagos:
   * valor, fecha en que lo pago y estado. Solo dato (para contabilidad).
   */
  anticipoEmpresa: number | null;
  anticipoEmpresaFechaPago: string | null;
  estadoAnticipoEmpresa: EstadoAnticipoEmpresa;
  /**
   * Acuerdo de excedente (ver src/excedentes.ts): lo facturado (0 en un viaje
   * de cruce) cuando es distinto de lo que vale el viaje (valorEmpresa, lo
   * acordado); null si no tiene acuerdo.
   */
  valorFactura: number | null;
  cruceExcedente: boolean;
}

/**
 * Fila que lleva los descuentos de su manifiesto (descargue, poliza y
 * anticipos) cuando tiene varias remesas: la de flete mas alto; si empatan, la
 * primera registrada. Devuelve manifiesto -> id de esa fila (exportado para las
 * pruebas).
 */
export function filaPrincipalPorManifiesto(filas: Array<{ id: number; manifiesto: string | null; valorFlete: number | null }>): Map<string, number> {
  const mejor = new Map<string, { id: number; flete: number }>();
  for (const f of [...filas].sort((a, b) => a.id - b.id)) {
    if (!f.manifiesto) continue;
    const flete = f.valorFlete ?? 0;
    const actual = mejor.get(f.manifiesto);
    if (!actual || flete > actual.flete) mejor.set(f.manifiesto, { id: f.id, flete });
  }
  return new Map([...mejor].map(([m, x]) => [m, x.id]));
}

/** Una fila guardada de la Matriz Comisiones, con su vigencia. */
interface FilaComision extends ComisionCliente, FilaVigente {}
/** Una fila guardada de la Matriz Retenciones, con su vigencia. */
interface FilaRetencionCliente extends RetencionCliente, FilaVigente {}

/** Clave de una comision: el cliente y, si tiene, su origen y destino (Porcelatino). */
const claveComision = (c: { cliente: string; origen?: string | null; destino?: string | null }) =>
  `${c.cliente.trim().toUpperCase()}|${(c.origen ?? "").trim().toUpperCase()}|${(c.destino ?? "").trim().toUpperCase()}`;
/** Clave de una retencion: el cliente y su ciudad (un cliente puede tener varias). */
const claveRetencion = (r: { cliente: string; ciudad: string | null }) => `${r.cliente.trim().toUpperCase()}|${(r.ciudad ?? "").trim().toUpperCase()}`;

/** Repositorio de la rentabilidad y sus matrices. */
export const rentabilidad = {
  /**
   * Parametros de la rentabilidad que se cambian en pantalla: el "% empresa"
   * que Transportes Lopez le descuenta a los viajes de sus carros (5) y los
   * "despachos" por tonelada de Cartones America (3.000).
   */
  async parametros(): Promise<{ pctEmpresa: number; pctEmpresaDesde: string; despachosPorTon: number; despachosDesde: string }> {
    const [[p]] = await pool.query<RowDataPacket[]>(
      "SELECT pctEmpresaLopez, pctEmpresaDesde, despachosPorTon, despachosDesde FROM parametros_empresa WHERE id = 1",
    );
    const num = (x: unknown, defecto: number) => (x === undefined || x === null ? defecto : Number(x));
    return {
      pctEmpresa: num(p?.pctEmpresaLopez, 5),
      pctEmpresaDesde: dia(p?.pctEmpresaDesde) ?? "2026-11-01",
      despachosPorTon: num(p?.despachosPorTon, 3000),
      despachosDesde: dia(p?.despachosDesde) ?? "2026-02-01",
    };
  },

  /**
   * Cambia los parametros ({ pctEmpresa?, pctEmpresaDesde?, despachosPorTon?,
   * despachosDesde? }). Valen para los viajes desde su fecha (las liquidaciones
   * a los duenos ya hechas y los meses aprobados quedan como se hicieron).
   */
  async guardarParametros(d: Record<string, unknown>): Promise<void> {
    if (d.pctEmpresa !== undefined) {
      const v = Number(d.pctEmpresa);
      if (d.pctEmpresa === null || d.pctEmpresa === "" || !Number.isFinite(v) || v < 0 || v > 100) throw new ErrorCuadro("Escribe el % empresa (de 0 a 100).");
      await pool.query("UPDATE parametros_empresa SET pctEmpresaLopez = ? WHERE id = 1", [v]);
    }
    for (const [campo, columna, nombre] of [
      ["pctEmpresaDesde", "pctEmpresaDesde", "la fecha desde la que cuenta el % empresa"],
      ["despachosDesde", "despachosDesde", "la fecha desde la que cuentan los despachos"],
    ] as const) {
      if (d[campo] === undefined) continue;
      const f = String(d[campo] ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) throw new ErrorCuadro(`Escribe ${nombre}.`);
      await pool.query(`UPDATE parametros_empresa SET ${columna} = ? WHERE id = 1`, [f]);
    }
    if (d.despachosPorTon !== undefined) {
      const v = Number(d.despachosPorTon);
      if (d.despachosPorTon === null || d.despachosPorTon === "" || !Number.isFinite(v) || v < 0) throw new ErrorCuadro("Escribe los despachos por tonelada.");
      await pool.query("UPDATE parametros_empresa SET despachosPorTon = ? WHERE id = 1", [v]);
    }
  },

  /** Todos los viajes no anulados, con su grupo y su rentabilidad (los mas recientes primero). */
  async listar(): Promise<FilaRentabilidad[]> {
    // Sin esperar el mantenimiento que arranca al guardar: el cambio se ve de una vez.
    const filas = await cuadro.listar({ esperarMantenimiento: false });
    const [datosTerceros, [ajustes], [bomba], historial] = await Promise.all([
      terceros.listar(filas),
      pool.query<RowDataPacket[]>(
        `SELECT c.id, c.rentComision, c.rentTLopez, c.rentDescargue, c.rentPoliza, c.rentIcaPorMil, c.fechaPagoRentabilidad,
                c.rentRetenciones, c.rentOtrosDescuentos, c.rentOtrosConcepto, c.rentRevisadoEn, u.nombre AS rentRevisadoPor
           FROM cuadro_viajes c LEFT JOIN usuarios u ON u.id = c.rentRevisadoPorId
          WHERE c.anulado = 0`,
      ),
      pool.query<RowDataPacket[]>(
        `SELECT cuadroViajeId, SUM(COALESCE(efectivo, 0)) AS efectivo,
                SUM(COALESCE(combustible, valor - COALESCE(efectivo, 0))) AS combustible,
                GROUP_CONCAT(DISTINCT CASE WHEN efectivo > 0 THEN DATE_FORMAT(fecha, '%Y-%m-%d') END ORDER BY fecha) AS fechasEfectivo,
                GROUP_CONCAT(DISTINCT CASE WHEN COALESCE(combustible, valor - COALESCE(efectivo, 0)) > 0 THEN DATE_FORMAT(fecha, '%Y-%m-%d') END ORDER BY fecha) AS fechasCombustible
           FROM cuadro_anticipos GROUP BY cuadroViajeId`,
      ),
      this.historialMatrices(),
    ]);
    // Cada viaje usa las matrices vigentes en su fecha (un cambio no toca los viajes anteriores).
    const porFecha = new Map<string, { comisiones: FilaComision[]; retenciones: FilaRetencionCliente[] }>();
    const matricesEn = (fecha: string) => {
      let m = porFecha.get(fecha);
      if (!m) {
        m = { comisiones: vigentesEn(historial.comisiones, claveComision, fecha), retenciones: vigentesEn(historial.retenciones, claveRetencion, fecha) };
        porFecha.set(fecha, m);
      }
      return m;
    };
    const deTercero = new Map(datosTerceros.viajes.map((v) => [v.id, v]));
    const ajustePor = new Map(ajustes.map((a) => [Number(a.id), a]));
    const dias = (x: unknown) => (x ? String(x).split(",") : []);
    const bombaPor = new Map(
      bomba.map((b) => [
        Number(b.cuadroViajeId),
        {
          efectivo: Number(b.efectivo),
          combustible: Number(b.combustible),
          fechasEfectivo: dias(b.fechasEfectivo),
          fechasCombustible: dias(b.fechasCombustible),
        },
      ]),
    );
    const vivos = filas.filter((f) => !f.anulado).sort((a, b) => a.id - b.id);
    const remisiones = new Set<string>();
    // Varias remesas en un manifiesto: descargue, poliza y todos sus anticipos van
    // a la fila de flete mas alto (las demas quedan sin ellos).
    const principal = filaPrincipalPorManifiesto(vivos);
    const sinAnticipo = {
      efectivo: 0,
      combustible: 0,
      transferencia: 0,
      fechasEfectivo: [] as string[],
      fechasCombustible: [] as string[],
      fechaTransferencia: null as string | null,
    };
    const anticipoManifiesto = new Map<string, typeof sinAnticipo>();
    const anticipoDe = (f: FilaCuadro) => {
      const b = bombaPor.get(f.id);
      const transferencia = f.anticipoTransferencia ?? 0;
      return {
        efectivo: b?.efectivo ?? 0,
        // Viaje historico (Excel de pagos): el anticipo de la bomba es solo un dato, sin tanqueo.
        combustible: (b?.combustible ?? 0) + (b ? 0 : (f.anticipoBombaHistorico ?? 0)),
        transferencia,
        fechasEfectivo: b?.fechasEfectivo ?? [],
        fechasCombustible: b?.fechasCombustible ?? [],
        fechaTransferencia: transferencia ? f.anticipoTransferenciaFecha : null,
      };
    };
    for (const f of vivos) {
      if (!f.manifiesto) continue;
      const x = anticipoDe(f);
      const g = anticipoManifiesto.get(f.manifiesto) ?? { ...sinAnticipo, fechasEfectivo: [], fechasCombustible: [] };
      g.efectivo += x.efectivo;
      g.combustible += x.combustible;
      g.transferencia += x.transferencia;
      g.fechasEfectivo = [...new Set([...g.fechasEfectivo, ...x.fechasEfectivo])].sort();
      g.fechasCombustible = [...new Set([...g.fechasCombustible, ...x.fechasCombustible])].sort();
      g.fechaTransferencia = g.fechaTransferencia ?? x.fechaTransferencia;
      anticipoManifiesto.set(f.manifiesto, g);
    }
    // "% empresa": a los viajes de los carros de Transportes Lopez (por el vehiculo o, si no tiene, por la placa).
    const [flotaEmpresa] = await pool.query<RowDataPacket[]>("SELECT id, placa, empresa FROM vehiculos WHERE eliminado = 0 AND empresa IS NOT NULL");
    const empresaPorId = new Map(flotaEmpresa.map((x) => [Number(x.id), String(x.empresa)]));
    const empresaPorPlaca = new Map(
      flotaEmpresa.map((x) => [
        String(x.placa)
          .replace(/[^A-Z0-9]/gi, "")
          .toUpperCase(),
        String(x.empresa),
      ]),
    );
    const empresaDe = (f: FilaCuadro) =>
      (f.vehiculoId ? empresaPorId.get(f.vehiculoId) : undefined) ?? empresaPorPlaca.get(f.placa.replace(/[^A-Z0-9]/gi, "").toUpperCase()) ?? null;
    const parametrosRent = await rentabilidad.parametros();
    const pctEmpresaLopez = parametrosRent.pctEmpresa;
    // Sociedades: carros con dos o mas socios vigentes en la fecha del viaje (Utilidades > Participaciones).
    const [partes] = await pool.query<RowDataPacket[]>("SELECT vehiculoId, desde, hasta FROM participaciones");
    const tramos = partes.map((p) => ({ vehiculoId: Number(p.vehiculoId), desde: dia(p.desde)!, hasta: dia(p.hasta) }));
    const esSociedad = (vehiculoId: number | null, fecha: string) =>
      !!vehiculoId && tramos.filter((t) => t.vehiculoId === vehiculoId && t.desde <= fecha && (!t.hasta || t.hasta >= fecha)).length >= 2;
    const resultado = vivos.map((f: FilaCuadro): FilaRentabilidad => {
      const grupo = grupoDe(f.placa, f.flota, f.dueno, esSociedad(f.vehiculoId, f.fecha));
      // Comision una vez por remision; descargue, poliza y anticipos una vez por
      // manifiesto, en su fila de flete mas alto.
      const claveRemision = `${f.placa}|${f.remision || f.manifiesto || `id${f.id}`}`;
      const primeraDeRemision = !remisiones.has(claveRemision);
      remisiones.add(claveRemision);
      const primeraDeManifiesto = !f.manifiesto || principal.get(f.manifiesto) === f.id;
      const b = !f.manifiesto ? anticipoDe(f) : primeraDeManifiesto ? (anticipoManifiesto.get(f.manifiesto) ?? sinAnticipo) : sinAnticipo;
      const a = ajustePor.get(f.id);
      const num = (x: unknown) => (x === null || x === undefined ? null : Number(x));
      const ajustes: AjustesRentabilidad = {
        rentComision: num(a?.rentComision),
        rentTLopez: num(a?.rentTLopez),
        rentDescargue: num(a?.rentDescargue),
        rentPoliza: num(a?.rentPoliza),
        rentIcaPorMil: num(a?.rentIcaPorMil),
        fechaPagoRentabilidad: dia(a?.fechaPagoRentabilidad) ?? null,
        rentRetenciones: leerRetenciones(a?.rentRetenciones),
        rentOtrosDescuentos: num(a?.rentOtrosDescuentos),
        rentOtrosConcepto: a?.rentOtrosConcepto ?? null,
      };
      const t = deTercero.get(f.id);
      const entrada: EntradaRentabilidad = {
        ...ajustes,
        grupo,
        // Con acuerdo de excedente, el viaje vale lo acordado (lo facturado de mas se le debe al cliente; ver src/excedentes.ts).
        valorEmpresa: f.valorAcordado ?? f.valorFlete ?? 0,
        empresa: f.empresa,
        urbano: f.urbano,
        reconocido: !!f.concepto,
        primeraDeRemision,
        primeraDeManifiesto,
        efectivo: b.efectivo,
        combustible: b.combustible,
        transferencia: b.transferencia,
        valorTercero: t?.valorTercero ?? null,
        icaTerceroPorMil: t?.icaPorMil ?? 0,
        comisionMatriz: buscarComision(matricesEn(f.fecha).comisiones, f.empresa, f.urbano, f.ruta),
        icaMatriz: buscarEnMatriz(matricesEn(f.fecha).retenciones, f.empresa)?.reteicaPorMil ?? null,
        // Cada uno desde su fecha (el % empresa desde noviembre de 2026; los despachos desde febrero de 2026).
        pctEmpresa: empresaDe(f) === "LOPEZ" && f.fecha >= parametrosRent.pctEmpresaDesde ? pctEmpresaLopez : 0,
        pesoKg: f.pesoKg,
        despachosPorTon: f.fecha >= parametrosRent.despachosDesde ? parametrosRent.despachosPorTon : 0,
      };
      return {
        ...ajustes,
        ...calcular(entrada),
        id: f.id,
        grupo,
        fecha: f.fecha,
        placa: f.placa,
        tercero: t?.tercero ?? null,
        // El concepto entre parentesis, salvo que el cliente ya lo diga ("CORAME RECONOCIDO").
        empresa: f.concepto && !f.empresa.toUpperCase().includes(f.concepto.toUpperCase()) ? `${f.empresa} (${f.concepto})` : f.empresa,
        remision: f.remision,
        remisionUrl: f.remisionUrl,
        facturaUrl: f.facturaUrl,
        manifiesto: f.manifiesto,
        facturaNumero: f.facturaNumero,
        facturaFecha: f.facturaFecha,
        valorEmpresa: entrada.valorEmpresa,
        efectivo: b.efectivo,
        combustible: b.combustible,
        transferencia: entrada.transferencia,
        fechasEfectivo: b.fechasEfectivo,
        fechasCombustible: b.fechasCombustible,
        fechaTransferencia: b.fechaTransferencia,
        fechaPagoEmpresa: f.facturaFechaPago,
        fechaPagoBeneficiario: f.fechaPagoSaldo,
        concepto: f.concepto,
        rentRevisadoEn: a?.rentRevisadoEn ? new Date(a.rentRevisadoEn).toISOString() : null,
        rentRevisadoPor: a?.rentRevisadoPor ?? null,
        revisadoContabilidad: !!f.revisadoContabilidadPor,
        revisadoGerencia: !!f.revisadoGerenciaPor,
        anticipoEmpresa: f.anticipoEmpresa,
        anticipoEmpresaFechaPago: f.anticipoEmpresaFechaPago,
        estadoAnticipoEmpresa: f.estadoAnticipoEmpresa,
        valorFactura: f.valorAcordado === null ? null : f.cruceExcedente ? 0 : (f.valorFlete ?? 0),
        cruceExcedente: f.cruceExcedente,
      };
    });
    return resultado.sort((x, y) => y.fecha.localeCompare(x.fecha) || y.id - x.id);
  },

  /** Todas las filas de las dos matrices, con su vigencia (la historia de cada cliente). */
  async historialMatrices(): Promise<{ comisiones: FilaComision[]; retenciones: FilaRetencionCliente[] }> {
    const [[c], [rt]] = await Promise.all([
      pool.query<RowDataPacket[]>("SELECT id, cliente, comision, tLopez, origen, destino, vigenteDesde, eliminado FROM rentabilidad_comisiones ORDER BY id"),
      pool.query<RowDataPacket[]>("SELECT id, cliente, reteicaPorMil, ciudad, descuenta, vigenteDesde, eliminado FROM rentabilidad_retenciones ORDER BY id"),
    ]);
    const vigencia = (x: RowDataPacket): FilaVigente => ({ id: Number(x.id), vigenteDesde: dia(x.vigenteDesde) ?? null, eliminado: !!x.eliminado });
    return {
      comisiones: c.map((x) => ({
        ...vigencia(x),
        cliente: String(x.cliente),
        comision: Number(x.comision),
        tLopez: Number(x.tLopez),
        origen: x.origen ?? null,
        destino: x.destino ?? null,
      })),
      retenciones: rt.map((x) => ({
        ...vigencia(x),
        cliente: String(x.cliente),
        reteicaPorMil: Number(x.reteicaPorMil),
        ciudad: x.ciudad ?? null,
        descuenta: x.descuenta === undefined || x.descuenta === null ? true : !!x.descuenta,
      })),
    };
  },

  /** Las dos matrices como rigen en una fecha (hoy si no se da), en orden alfabetico (cliente y ciudad u origen y destino). */
  async matrices(fecha = hoyColombia()): Promise<{ comisiones: ComisionCliente[]; retenciones: RetencionCliente[] }> {
    const h = await this.historialMatrices();
    return {
      comisiones: ordenAlfabetico(vigentesEn(h.comisiones, claveComision, fecha), (x) => [x.cliente, x.origen ?? "", x.destino ?? ""]).map((x) => ({
        cliente: x.cliente,
        comision: x.comision,
        tLopez: x.tLopez,
        origen: x.origen ?? null,
        destino: x.destino ?? null,
      })),
      retenciones: ordenAlfabetico(vigentesEn(h.retenciones, claveRetencion, fecha), (x) => [x.cliente, x.ciudad ?? ""]).map((x) => ({
        cliente: x.cliente,
        reteicaPorMil: x.reteicaPorMil,
        ciudad: x.ciudad,
        descuenta: x.descuenta ?? true,
      })),
    };
  },

  /**
   * Guarda las matrices como deben regir desde una fecha ({ vigenteDesde?,
   * comisiones: [{ cliente, comision, tLopez }], retenciones: [{ cliente,
   * reteicaPorMil, ciudad }] }). No borra lo anterior: agrega una fila por
   * cliente nuevo o cambiado, y marca como quitados los que ya no estan, todo
   * desde esa fecha (hoy si no se da). Los viajes de antes conservan sus
   * valores. Las filas sin cliente se ignoran. En una transaccion. No puede
   * regir desde un mes cerrado en Gastos o con el reparto completo aprobado (ni antes).
   */
  async guardarMatrices(d: Record<string, unknown>) {
    const desde = fechaVigencia(d.vigenteDesde) ?? hoyColombia();
    // No puede regir desde un mes ya cerrado en Gastos o con el reparto aprobado: cambiaria cuentas cerradas.
    await exigirVigenciaLibre(desde, "La matriz de comisiones y retenciones");
    const lista = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : null);
    const comisiones = lista(d.comisiones);
    const retenciones = lista(d.retenciones);
    if (!comisiones && !retenciones) throw new ErrorCuadro("Envia las comisiones y/o las retenciones.");
    const numero = (x: unknown, campo: string) => {
      const n = Number(x ?? 0);
      if (!Number.isFinite(n) || n < 0) throw new ErrorCuadro(`"${campo}" no es un numero valido.`);
      return n;
    };
    const texto = (x: unknown) =>
      String(x ?? "")
        .trim()
        .toUpperCase()
        .slice(0, 160);
    const nuevasC: ComisionCliente[] | null = comisiones
      ? comisiones
          .filter((x) => texto(x.cliente))
          .map((c) => {
            const cliente = texto(c.cliente);
            // Municipio de cargue (origen) y de descargue (destino): opcionales, para cualquier cliente.
            return {
              cliente,
              comision: numero(c.comision, "comision"),
              tLopez: numero(c.tLopez, "T. Lopez"),
              origen: texto(c.origen).slice(0, 80) || null,
              destino: texto(c.destino).slice(0, 80) || null,
            };
          })
      : null;
    const nuevasR: RetencionCliente[] | null = retenciones
      ? retenciones
          .filter((x) => texto(x.cliente))
          .map((r) => ({
            cliente: texto(r.cliente),
            reteicaPorMil: numero(r.reteicaPorMil, "ReteICA"),
            ciudad: texto(r.ciudad) || null,
            descuenta: r.descuenta !== false,
          }))
      : null;
    const historial = await this.historialMatrices();
    const con = await pool.getConnection();
    try {
      await con.beginTransaction();
      if (nuevasC) {
        const actuales = vigentesEn(historial.comisiones, claveComision, desde);
        const { guardar, quitar } = cambiosDeMatriz(
          actuales,
          nuevasC,
          claveComision,
          claveComision,
          (a, n) =>
            a.comision === n.comision && a.tLopez === n.tLopez && (a.origen ?? null) === (n.origen ?? null) && (a.destino ?? null) === (n.destino ?? null),
        );
        const quitados = actuales.filter((a) => quitar.includes(claveComision(a))).map((a) => ({ ...a, eliminado: true }));
        for (const c of [...guardar.map((g) => ({ ...g, eliminado: false })), ...quitados]) {
          // Un segundo cambio el mismo dia reemplaza al primero.
          await con.query(
            "DELETE FROM rentabilidad_comisiones WHERE cliente = ? AND COALESCE(origen, '') = ? AND COALESCE(destino, '') = ? AND vigenteDesde = ?",
            [c.cliente, c.origen ?? "", c.destino ?? "", desde],
          );
          await con.query<ResultSetHeader>(
            "INSERT INTO rentabilidad_comisiones (cliente, comision, tLopez, origen, destino, vigenteDesde, eliminado) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [c.cliente, c.comision, c.tLopez, c.origen ?? null, c.destino ?? null, desde, c.eliminado],
          );
        }
      }
      if (nuevasR) {
        const actuales = vigentesEn(historial.retenciones, claveRetencion, desde);
        const { guardar, quitar } = cambiosDeMatriz(
          actuales,
          nuevasR,
          claveRetencion,
          claveRetencion,
          (a, n) => a.reteicaPorMil === n.reteicaPorMil && (a.descuenta ?? true) === (n.descuenta ?? true),
        );
        const quitados = actuales.filter((a) => quitar.includes(claveRetencion(a))).map((a) => ({ ...a, eliminado: true }));
        for (const rt of [...guardar.map((g) => ({ ...g, eliminado: false })), ...quitados]) {
          await con.query("DELETE FROM rentabilidad_retenciones WHERE cliente = ? AND COALESCE(ciudad, '') = ? AND vigenteDesde = ?", [
            rt.cliente,
            rt.ciudad ?? "",
            desde,
          ]);
          await con.query<ResultSetHeader>(
            "INSERT INTO rentabilidad_retenciones (cliente, reteicaPorMil, ciudad, descuenta, vigenteDesde, eliminado) VALUES (?, ?, ?, ?, ?, ?)",
            [rt.cliente, rt.reteicaPorMil, rt.ciudad, rt.descuenta === false ? 0 : 1, desde, rt.eliminado],
          );
        }
      }
      await con.commit();
    } catch (exc) {
      await con.rollback();
      throw exc;
    } finally {
      con.release();
    }
    return this.matrices(desde);
  },
};
