/**
 * Seguimiento despues del descargue y cartera.
 *
 * Toma las filas del cuadro pagos (src/cuadro.ts) y responde tres preguntas:
 *
 * 1. Papeles: ¿de que viajes ya descargados hay que perseguir los papeles?
 *    Desde el dia del descargue hay que comunicarse con el conductor todos
 *    los dias hasta que los papeles queden listos para facturar.
 * 2. Por facturar: viajes con los papeles listos y sin factura, o facturados
 *    sin numero o fecha (sin fecha no se sabe cuando vence).
 * 3. Cartera: facturas con numero y fecha que el cliente aun no paga (sin
 *    "fecha pago factura"), con su vencimiento ("fecha pago cliente", o si no
 *    esta, fecha de factura + dias de credito del cliente), las gestiones de
 *    cobro y la fecha en que el cliente prometio pagar. Avisa desde que pasa
 *    el vencimiento: hay que llamar y cobrar.
 *
 * Todas las alertas se activan cada dia: lo pendiente avisa todos los dias
 * hasta que alguien lo atiende ese dia (registra el seguimiento de los
 * papeles o una gestion de cobro); al dia siguiente vuelve a avisar. Lo
 * pendiente de facturar avisa todos los dias hasta que se factura.
 *
 * Las alertas se calculan con funciones puras (alertaPapeles, agruparCartera,
 * alertasDe) para poder probarlas sin base de datos.
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { CLIENTES_ZORRO, cuadro, dia, ErrorCuadro, ESTADOS_PAPELES, hoyColombia, papelesListos, sumarDias } from "./cuadro";
import type { EstadoPapeles, FilaCuadro } from "./cuadro";
import { grupoDe, GRUPOS_DUENO } from "./duenos";
import { relacionesBomba } from "./relacionesBomba";
import { clienteDeCobro } from "./clientesCobro";
import type { RelacionBomba } from "./relacionesBomba";
import type { GrupoDueno } from "./duenos";
import { contingencia } from "./contingencia";
import type { ViajeContingencia } from "./contingencia";

/** Dias de credito si el cliente no tiene plazo configurado. */
export const DIAS_CREDITO_DEFECTO = 30;
/** Dias despues del descargue en que unos papeles sin radicar ya son urgentes. */
export const DIAS_PAPELES_DEMORADOS = 5;
/**
 * Los viajes cargados antes de esta fecha no generan alertas de papeles ni de
 * facturacion: se manejaron en el Excel y nunca se actualizaron en el TMS
 * (siguen en la lista, pero no llenan la campana). Las facturas con numero y
 * fecha si avisan siempre. Se cambia con SEGUIMIENTO_DESDE en el .env.
 */
export const SEGUIMIENTO_DESDE = /^\d{4}-\d{2}-\d{2}$/.test(process.env.SEGUIMIENTO_DESDE ?? "") ? process.env.SEGUIMIENTO_DESDE! : "2026-10-01";

export type NivelAlerta = "urgente" | "atencion";

export interface AlertaFila {
  nivel: NivelAlerta;
  motivos: string[];
  /** Hay que comunicarse con el conductor (nadie ha preguntado hoy). */
  comunicarse: boolean;
}

/** Dias de `desde` a `hasta` ("AAAA-MM-DD"); negativo si `hasta` es anterior. */
export function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T12:00:00Z`) - Date.parse(`${desde}T12:00:00Z`)) / 86_400_000);
}

/** Dia en Colombia ("AAAA-MM-DD") de un instante ISO. */
export const diaColombia = (iso: string) => new Date(Date.parse(iso) - 5 * 3_600_000).toISOString().slice(0, 10);

/** Viaje que aun no tiene factura (ni marcada ni con numero) y no esta anulado. */
const sinFactura = (f: FilaCuadro) => !f.anulado && !f.facturado && !f.facturaNumero && !f.facturaFecha && !f.facturaFechaPago;

/** El viaje ya descargo: paso la fecha de descargue o los papeles ya salieron de "en ruta". */
export const descargo = (f: FilaCuadro, hoy: string) => f.estadoPapeles !== "EN_RUTA" || (!!f.fechaDescargue && f.fechaDescargue <= hoy);

/**
 * Alerta de papeles de un viaje descargado que aun no esta listo para
 * facturar, o null si no hay nada que hacer.
 *
 * - Todos los clientes, desde el dia del descargue: si nadie ha preguntado
 *   hoy, hay que comunicarse con el conductor. Registrar el seguimiento la
 *   apaga hasta el dia siguiente.
 * - Urgente si faltan papeles o si ya pasaron DIAS_PAPELES_DEMORADOS dias.
 * - Sin alerta si el viaje cargo antes de `desde` (ver SEGUIMIENTO_DESDE).
 */
export function alertaPapeles(f: FilaCuadro, hoy: string, desde = ""): AlertaFila | null {
  if (f.fecha < desde) return null;
  if (!sinFactura(f) || papelesListos(f.estadoPapeles) || !descargo(f, hoy)) return null;
  const dias = f.fechaDescargue ? Math.max(0, diasEntre(f.fechaDescargue, hoy)) : null;
  const revisadoHoy = !!f.papelesRevisadoEn && diaColombia(f.papelesRevisadoEn) === hoy;
  // Ya se atendio hoy: vuelve a avisar manana.
  if (revisadoHoy) return null;
  const motivos: string[] = [
    f.papelesRevisadoEn
      ? `Comunicarse con el conductor: no se ha preguntado hoy por los papeles (ultima vez ${diaColombia(f.papelesRevisadoEn)}).`
      : "Comunicarse con el conductor: nadie ha preguntado por los papeles.",
  ];
  if (f.papelesCompletos === false) {
    motivos.push(`Faltan papeles${f.papelesFaltan ? `: ${f.papelesFaltan}` : ""}.`);
  }
  const demorado = dias !== null && dias >= DIAS_PAPELES_DEMORADOS;
  if (demorado) motivos.push(`Descargo hace ${dias} dias y los papeles aun no estan listos para facturar.`);

  return { nivel: demorado || f.papelesCompletos === false ? "urgente" : "atencion", motivos, comunicarse: true };
}

/**
 * Alerta de facturacion, todos los dias hasta que se factura: papeles listos
 * y sin factura (urgente desde DIAS_PAPELES_DEMORADOS dias), o facturado sin numero o sin fecha (no puede entrar a cartera).
 * Sin alerta si el viaje cargo antes de `desde`.
 */
export function alertaFacturacion(f: FilaCuadro, hoy: string, desde = ""): AlertaFila | null {
  if (f.anulado || f.facturaFechaPago || f.fecha < desde) return null;
  // Quitado del envio a facturacion (no se factura: p. ej. el manifiesto se anulo).
  if (f.sinFacturarEn) return null;
  // Ya se le envio a la contadora: falta que llegue la factura (numero y fecha), no que alguien la haga.
  if (sinFactura(f) && f.enviadoFacturarEn) {
    const enviado = f.enviadoFacturarEn.slice(0, 10).split("-").reverse().join("/");
    return {
      nivel: "atencion",
      motivos: [`Enviado a facturar el ${enviado}: falta el numero y la fecha de la factura.`],
      comunicarse: false,
    };
  }
  if (sinFactura(f) && papelesListos(f.estadoPapeles)) {
    const dias = f.fechaRadicado ? Math.max(0, diasEntre(f.fechaRadicado, hoy)) : null;
    const motivo = dias === null || dias === 0 ? "Listo para facturar: falta la factura." : `Listo para facturar hace ${dias} dias y sin factura.`;
    // Los urbanos se facturan a orden del generador de carga: siempre en amarillo.
    if (f.urbano) {
      return { nivel: "atencion", motivos: [`${motivo} Es urbano: se factura a orden del generador de carga.`], comunicarse: false };
    }
    return {
      nivel: dias !== null && dias >= DIAS_PAPELES_DEMORADOS ? "urgente" : "atencion",
      motivos: [motivo],
      comunicarse: false,
    };
  }
  if ((f.facturado || f.facturaNumero || f.facturaFecha) && (!f.facturaNumero || !f.facturaFecha)) {
    return {
      nivel: "atencion",
      motivos: [`Facturado sin ${!f.facturaNumero ? "numero" : "fecha"} de factura: no entra a cartera hasta tenerlo.`],
      comunicarse: false,
    };
  }
  return null;
}

/** Plazo y contacto de cobro de un cliente. */
export interface PlazoCliente {
  empresa: string;
  diasCredito: number;
  contacto: string | null;
  telefono: string | null;
  correo: string | null;
}

/** Ultima gestion de cobro de una factura. */
export interface GestionCobro {
  id: number;
  facturaNumero: string;
  empresa: string;
  texto: string;
  compromisoPago: string | null;
  autor: string | null;
  creadaEn: string;
}

export interface ViajeFactura {
  id: number;
  fecha: string;
  placa: string;
  manifiesto: string | null;
  remision: string | null;
  /** Link (Drive) de la remision escaneada. */
  remisionUrl: string | null;
  /** Link (Drive) de la factura. */
  facturaUrl: string | null;
  valorFlete: number | null;
  /** Socio dueno del vehiculo o TERCEROS (filtro por dueno). */
  dueno: GrupoDueno;
  /** Revisado en el Cuadro pagos por contabilidad y por la gerencia (para el color de la fila). */
  revisadoContabilidad: boolean;
  revisadoGerencia: boolean;
}

/** Una nota credito: anula una factura y dice cual la reemplaza. */
export interface NotaCredito {
  id: number;
  /** Consecutivo de la nota credito. */
  numero: string;
  fecha: string;
  /** Cliente de la factura (como en la cartera). */
  empresa: string;
  facturaAnulada: string;
  /** La factura que la reemplaza (null si aun no se ha hecho). */
  facturaReemplazo: string | null;
  valor: number | null;
  motivo: string | null;
  registradoPor: string | null;
  creadoEn: string;
}

/** Un anticipo del cliente de una factura: lo que transfirio y cuando. */
export interface RegistroAnticipoCliente {
  id: number;
  valor: number;
  /** Fecha en que el cliente transfirio (null en los que venian de antes). */
  fecha: string | null;
  /** MANUAL: en la cartera; EXCEL: de la importacion; ANTERIOR: el valor que habia antes; VIAJE: el anticipo pagado de un viaje. */
  origen: "MANUAL" | "EXCEL" | "ANTERIOR" | "VIAJE";
  registradoPor: string | null;
  /** El viaje del anticipo (origen VIAJE). */
  viaje: { id: number; placa: string | null; manifiesto: string | null; remision: string | null; fecha: string | null } | null;
}

/** Valor de una placa dentro de una factura (antes del anticipo del cliente). */
export interface PlacaFactura {
  placa: string;
  dueno: GrupoDueno;
  valor: number;
}

/**
 * Saldo de cartera sin viaje (cartera_saldos): factura pendiente de antes de
 * septiembre de 2026, cargada con su valor por placa.
 */
export interface SaldoCartera {
  facturaNumero: string;
  empresa: string;
  fechaFactura: string;
  fechaVence: string | null;
  placas: PlacaFactura[];
}

/** Una factura por cobrar (puede cubrir varios viajes). */
export interface FacturaCartera {
  facturaNumero: string;
  /** Empresa como esta en el cuadro (llave de la factura con el numero). */
  empresa: string;
  /** Cliente al que se le cobra (las variantes de un cliente quedan juntas, ver clienteDeCobro). */
  cliente: string;
  /** Concepto del cobro dentro del cliente ("URBANO", "RECONOCIDO CORAME"); null si es el normal. */
  concepto: string | null;
  facturaFecha: string;
  diasCredito: number;
  /** "Fecha pago cliente" escrita en el cuadro, o fecha de factura + dias de credito. */
  vence: string;
  /** true si el vencimiento es la "fecha pago cliente" escrita a mano. */
  venceManual: boolean;
  /** Positivo: dias vencida. Negativo: dias que faltan. */
  diasVencida: number;
  /** Lo que el cliente debe: valorBruto - anticipoCliente. */
  valor: number;
  /** Valor de los viajes (o de las placas, en un saldo) antes del anticipo del cliente. */
  valorBruto: number;
  /** Anticipo o abono que el cliente ya pago de esta factura. */
  anticipoCliente: number;
  /** true: saldo de antes de septiembre cargado sin viajes. */
  sinViaje: boolean;
  /** Viajes sin valor de flete: el total de la factura esta incompleto. */
  viajesSinValor: number;
  viajes: ViajeFactura[];
  /** Valor por placa (de los viajes, o del saldo). */
  placas: PlacaFactura[];
  /** Lo que debe el cliente repartido por dueno de los vehiculos (suma `valor`). */
  porDueno: Partial<Record<GrupoDueno, number>>;
  ultimaGestion: GestionCobro | null;
  /** Ultimo compromiso de pago del cliente. */
  compromisoPago: string | null;
  alerta: AlertaFila | null;
}

/** Totales de cartera de un cliente, por edades de vencimiento. */
export interface ResumenCliente {
  /** Cliente de cobro (agrupa las variantes de nombre de una misma empresa). */
  empresa: string;
  /** Conceptos distintos de sus facturas ("URBANO", "RECONOCIDO CORAME"...). */
  conceptos: string[];
  diasCredito: number;
  facturas: number;
  total: number;
  porVencer: number;
  vencido1a30: number;
  vencido31a60: number;
  vencido61a90: number;
  vencidoMas90: number;
}

/**
 * Alerta de cobro de una factura sin pagar: empieza cuando pasa la fecha pago
 * cliente (el vencimiento) o la fecha en que el cliente prometio pagar, y
 * avisa todos los dias hasta que se registra la fecha pago factura. El dia en
 * que ya se anoto una gestion de cobro (`gestionHoy`) no avisa. Antes del
 * vencimiento no hay alerta.
 */
export function alertaFactura(vence: string, compromisoPago: string | null, hoy: string, gestionHoy = false): AlertaFila | null {
  if (gestionHoy) return null;
  const motivos: string[] = [];
  const diasVencida = diasEntre(vence, hoy);
  if (diasVencida > 0) motivos.push(`Vencida hace ${diasVencida} dias: llamar al cliente y cobrar.`);
  if (compromisoPago && compromisoPago < hoy) {
    motivos.push(`El cliente prometio pagar el ${compromisoPago} y no se ha registrado el pago.`);
  }
  return motivos.length ? { nivel: "urgente", motivos, comunicarse: false } : null;
}

/**
 * Reparte lo que debe el cliente (neto) entre los duenos de las placas, en
 * proporcion al valor de cada placa: si hubo anticipo del cliente, cada dueno
 * carga su parte. Los redondeos se ajustan en el grupo mas grande para que la
 * suma de exactamente el neto.
 */
export function repartirPorDueno(placas: PlacaFactura[], neto: number): Partial<Record<GrupoDueno, number>> {
  const bruto = placas.reduce((s, p) => s + p.valor, 0);
  const reparto: Partial<Record<GrupoDueno, number>> = {};
  if (bruto <= 0 || neto <= 0) return reparto;
  for (const p of placas) reparto[p.dueno] = (reparto[p.dueno] ?? 0) + Math.round((p.valor * neto) / bruto);
  const grupos = Object.keys(reparto) as GrupoDueno[];
  const diferencia = neto - grupos.reduce((s, g) => s + reparto[g]!, 0);
  if (diferencia) {
    const mayor = grupos.sort((a, b) => reparto[b]! - reparto[a]!)[0];
    reparto[mayor] = reparto[mayor]! + diferencia;
  }
  return reparto;
}

/**
 * Agrupa por factura (numero + empresa) los viajes facturados con numero y
 * fecha que aun no se han cobrado, les suma los saldos sin viaje pendientes,
 * resta el anticipo del cliente de cada factura y calcula vencimiento y
 * alerta. Las facturas mas vencidas primero.
 */
export function agruparCartera(
  filas: FilaCuadro[],
  plazos: Map<string, number>,
  gestiones: Map<string, GestionCobro>,
  hoy: string,
  extras: { saldos?: SaldoCartera[]; anticipos?: Map<string, number>; anuladas?: Set<string> } = {},
): FacturaCartera[] {
  const anticipos = extras.anticipos ?? new Map<string, number>();
  const grupos = new Map<string, FilaCuadro[]>();
  for (const f of filas) {
    // Los historicos (Excel de pagos de antes de septiembre) no van a la cartera: esa ya se cargo como saldos.
    // Los viajes de cruce (acuerdos de excedente) no se cobran: se pagan con el excedente.
    if (f.anulado || f.historico || f.cruceExcedente || f.facturaFechaPago || !f.facturaNumero || !f.facturaFecha) continue;
    const llave = `${f.facturaNumero}|${f.empresa}`;
    grupos.set(llave, [...(grupos.get(llave) ?? []), f]);
  }

  /** Arma la factura con lo comun a viajes y saldos. */
  const factura = (
    llave: string,
    base: { facturaNumero: string; empresa: string; facturaFecha: string; venceEscrito: string | null; concepto?: string | null },
    placas: PlacaFactura[],
    resto: Pick<FacturaCartera, "sinViaje" | "viajesSinValor" | "viajes">,
  ): FacturaCartera => {
    const cobro = clienteDeCobro(base.empresa, base.concepto);
    // El plazo puede estar escrito para el nombre exacto o para el cliente.
    const diasCredito = plazos.get(base.empresa) ?? plazos.get(cobro.cliente) ?? DIAS_CREDITO_DEFECTO;
    // La fecha pago cliente escrita manda; si no hay, se calcula.
    const vence = base.venceEscrito ?? sumarDias(base.facturaFecha, diasCredito);
    const ultimaGestion = gestiones.get(llave) ?? null;
    const compromisoPago = ultimaGestion?.compromisoPago ?? null;
    const valorBruto = placas.reduce((s, p) => s + p.valor, 0);
    const anticipoCliente = anticipos.get(llave) ?? 0;
    const valor = Math.max(0, valorBruto - anticipoCliente);
    return {
      facturaNumero: base.facturaNumero,
      empresa: base.empresa,
      cliente: cobro.cliente,
      concepto: cobro.concepto,
      facturaFecha: base.facturaFecha,
      diasCredito,
      vence,
      venceManual: !!base.venceEscrito,
      diasVencida: diasEntre(vence, hoy),
      valor,
      valorBruto,
      anticipoCliente,
      ...resto,
      placas,
      porDueno: repartirPorDueno(placas, valor),
      ultimaGestion,
      compromisoPago,
      alerta: alertaFactura(vence, compromisoPago, hoy, !!ultimaGestion && diaColombia(ultimaGestion.creadaEn) === hoy),
    };
  };

  const facturas: FacturaCartera[] = [];
  for (const [llave, viajes] of grupos) {
    const { facturaNumero, empresa } = viajes[0];
    facturas.push(
      factura(
        llave,
        {
          facturaNumero: facturaNumero!,
          empresa,
          // Si los viajes tienen fechas distintas, cuenta la mas antigua.
          facturaFecha: viajes.map((v) => v.facturaFecha!).sort()[0],
          venceEscrito:
            viajes
              .map((v) => v.facturaVence)
              .filter((v): v is string => !!v)
              .sort()[0] ?? null,
          // Concepto de los reconocidos de Cartones America de la factura.
          concepto: [...new Set(viajes.map((v) => v.concepto).filter((c): c is string => !!c))].join(" / ") || null,
        },
        viajes.map((v) => ({ placa: v.placa, dueno: grupoDe(v.dueno), valor: v.valorFlete ?? 0 })),
        {
          sinViaje: false,
          viajesSinValor: viajes.filter((v) => v.valorFlete === null).length,
          viajes: viajes.map((v) => ({
            id: v.id,
            fecha: v.fecha,
            placa: v.placa,
            manifiesto: v.manifiesto,
            remision: v.remision,
            remisionUrl: v.remisionUrl,
            facturaUrl: v.facturaUrl,
            valorFlete: v.valorFlete,
            dueno: grupoDe(v.dueno),
            revisadoContabilidad: !!v.revisadoContabilidadPor,
            revisadoGerencia: !!v.revisadoGerenciaPor,
          })),
        },
      ),
    );
  }
  for (const s of extras.saldos ?? []) {
    facturas.push(
      factura(
        `${s.facturaNumero}|${s.empresa}`,
        { facturaNumero: s.facturaNumero, empresa: s.empresa, facturaFecha: s.fechaFactura, venceEscrito: s.fechaVence },
        s.placas,
        { sinViaje: true, viajesSinValor: 0, viajes: [] },
      ),
    );
  }
  // Las facturas con nota credito salen de la cartera: otra factura las reemplazo.
  const anuladas = extras.anuladas ?? new Set<string>();
  return facturas
    .filter((f) => !anuladas.has(`${f.facturaNumero}|${f.empresa}`))
    .sort((a, b) => b.diasVencida - a.diasVencida || a.facturaNumero.localeCompare(b.facturaNumero));
}

/**
 * Solo la parte de un dueno: las facturas con vehiculos suyos, cada una con
 * lo que le toca (porDueno) como valor. Asi los totales y las edades de
 * cartera quedan por dueno.
 */
export function carteraDeDueno(facturas: FacturaCartera[], grupo: GrupoDueno): FacturaCartera[] {
  return facturas.filter((f) => (f.porDueno[grupo] ?? 0) > 0).map((f) => ({ ...f, valor: f.porDueno[grupo]! }));
}

/**
 * Totales por cliente de cobro con edades de vencimiento (0, 1-30, 31-60,
 * 61-90, +90 dias). Las variantes de un cliente (CARTONES AMERICA URBANO,
 * RECONOCIDO...) quedan en el mismo cliente, con sus conceptos.
 */
export function resumirPorCliente(facturas: FacturaCartera[]): ResumenCliente[] {
  const porCliente = new Map<string, ResumenCliente>();
  for (const f of facturas) {
    const r = porCliente.get(f.cliente) ?? {
      empresa: f.cliente,
      conceptos: [] as string[],
      diasCredito: f.diasCredito,
      facturas: 0,
      total: 0,
      porVencer: 0,
      vencido1a30: 0,
      vencido31a60: 0,
      vencido61a90: 0,
      vencidoMas90: 0,
    };
    r.facturas++;
    r.total += f.valor;
    if (f.concepto && !r.conceptos.includes(f.concepto)) r.conceptos.push(f.concepto);
    const d = f.diasVencida;
    if (d <= 0) r.porVencer += f.valor;
    else if (d <= 30) r.vencido1a30 += f.valor;
    else if (d <= 60) r.vencido31a60 += f.valor;
    else if (d <= 90) r.vencido61a90 += f.valor;
    else r.vencidoMas90 += f.valor;
    porCliente.set(f.cliente, r);
  }
  return [...porCliente.values()].sort((a, b) => b.total - a.total);
}

export type TipoAlerta = "PAPELES" | "FACTURACION" | "CARTERA" | "ANTICIPO_EMPRESA" | "BOMBA" | "CONTINGENCIA";

/** Dias antes del vencimiento de una factura de la bomba en que empieza a avisar. */
export const DIAS_AVISO_BOMBA = 5;

/**
 * Alerta de una factura de la bomba sin pagar: urgente si ya vencio,
 * atencion si vence en los proximos DIAS_AVISO_BOMBA dias. Sin vencimiento
 * escrito o ya pagada, no avisa.
 */
export function alertaFacturaBomba(r: Pick<RelacionBomba, "numero" | "total" | "fechaVencimiento" | "fechaPago">, hoy: string): AlertaFila | null {
  if (r.fechaPago || !r.fechaVencimiento) return null;
  const valor = Math.round(r.total).toLocaleString("es-CO");
  const fecha = r.fechaVencimiento.split("-").reverse().join("/");
  if (r.fechaVencimiento < hoy) {
    return { nivel: "urgente", motivos: [`Vencio el ${fecha}: hay que pagarle a la bomba ${valor}.`], comunicarse: false };
  }
  if (r.fechaVencimiento <= sumarDias(hoy, DIAS_AVISO_BOMBA)) {
    return { nivel: "atencion", motivos: [`Vence el ${fecha}: pagarle a la bomba ${valor}.`], comunicarse: false };
  }
  return null;
}

/**
 * Alerta del anticipo que da la empresa (clientes del Zorro, Aburra Limpio y
 * viajes sin manifiesto): avisa todos los dias hasta que se escriben el valor
 * y la fecha en que se pago. El del Zorro lo abona a la bomba; el de los demas
 * nos lo pagan a nosotros. Sin alerta antes de `desde`.
 */
export function alertaAnticipoEmpresa(f: FilaCuadro, desde = ""): AlertaFila | null {
  if (f.fecha < desde) return null;
  // La factura ya se pago completa: no queda anticipo que cobrar (salvo el del Zorro, que va a la bomba).
  if (f.facturaFechaPago && !f.anticipoEmpresaABomba) return null;
  const valor = Math.round(f.anticipoEmpresa ?? 0).toLocaleString("es-CO");
  if (f.estadoAnticipoEmpresa === "FALTA_REGISTRAR") {
    return {
      nivel: "atencion",
      motivos: [
        f.anticipoEmpresaABomba
          ? "Falta registrar el anticipo que el Zorro abona a la bomba y la fecha en que lo abono."
          : "Falta registrar el anticipo que nos da la empresa y la fecha en que nos lo pago.",
      ],
      comunicarse: false,
    };
  }
  if (f.estadoAnticipoEmpresa === "POR_COBRAR") {
    return {
      nivel: "atencion",
      motivos: [
        f.anticipoEmpresaABomba
          ? `El Zorro debe abonar a la bomba el anticipo de ${valor}: registra la fecha en que lo abone.`
          : `La empresa nos debe el anticipo de ${valor}: registra la fecha en que nos lo pague.`,
      ],
      comunicarse: false,
    };
  }
  return null;
}

/** Dias desde el viaje en que el anticipo de la empresa sin registrar o sin cobrar pasa a urgente. */
export const DIAS_ANTICIPO_URGENTE = 15;

/**
 * Alertas del anticipo de la empresa, una por cliente (y destino: el del
 * Zorro se abona a la bomba; el de los demas nos lo pagan): cuantos viajes
 * faltan por registrar, cuantos por cobrar y cuanto suman, con los viajes
 * (los mas viejos primero). Urgente si algun viaje lleva DIAS_ANTICIPO_URGENTE
 * dias o mas. Abre el viaje mas viejo.
 */
export function alertasAnticiposPorEmpresa(filas: FilaCuadro[], hoy: string, desde = ""): AlertaSeguimiento[] {
  const grupos = new Map<string, FilaCuadro[]>();
  for (const f of filas) {
    if (f.historico || !alertaAnticipoEmpresa(f, desde)) continue;
    const llave = `${f.empresa}|${f.anticipoEmpresaABomba ? "BOMBA" : "NOSOTROS"}`;
    grupos.set(llave, [...(grupos.get(llave) ?? []), f]);
  }
  const limite = sumarDias(hoy, -DIAS_ANTICIPO_URGENTE);
  return [...grupos.values()]
    .map((lista) => {
      const ordenados = [...lista].sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id - b.id);
      const primero = ordenados[0];
      const aBomba = primero.anticipoEmpresaABomba;
      const faltan = ordenados.filter((f) => f.estadoAnticipoEmpresa === "FALTA_REGISTRAR");
      const porCobrar = ordenados.filter((f) => f.estadoAnticipoEmpresa === "POR_COBRAR");
      const totalPorCobrar = porCobrar.reduce((s, f) => s + (f.anticipoEmpresa ?? 0), 0);
      const motivos: string[] = [];
      if (faltan.length) motivos.push(`${faltan.length} viaje(s) sin registrar el anticipo${aBomba ? " que el Zorro abona a la bomba" : ""}.`);
      if (porCobrar.length)
        motivos.push(
          aBomba
            ? `${porCobrar.length} viaje(s) por abonar a la bomba: ${pesosTexto(totalPorCobrar)}.`
            : `${porCobrar.length} viaje(s) por cobrar: ${pesosTexto(totalPorCobrar)}.`,
        );
      const viajes = ordenados.map(
        (f) =>
          `${fechaTexto(f.fecha)} · ${f.placa}${f.manifiesto ? ` · manifiesto ${f.manifiesto}` : f.remision ? ` · remision ${f.remision}` : ""}: ${
            f.estadoAnticipoEmpresa === "FALTA_REGISTRAR" ? "sin registrar" : `${pesosTexto(f.anticipoEmpresa ?? 0)} por cobrar`
          }`,
      );
      motivos.push(...viajes.slice(0, 8));
      if (viajes.length > 8) motivos.push(`... y ${viajes.length - 8} viaje(s) mas.`);
      return {
        tipo: "ANTICIPO_EMPRESA" as const,
        nivel: (primero.fecha <= limite ? "urgente" : "atencion") as NivelAlerta,
        titulo: `${primero.empresa} · ${ordenados.length} viaje${ordenados.length === 1 ? "" : "s"}${totalPorCobrar ? ` · ${pesosTexto(totalPorCobrar)}` : ""}${aBomba ? " · se abona a la bomba" : ""}`,
        motivos,
        cuadroId: primero.id,
      };
    })
    .sort((a, b) => (a.nivel === b.nivel ? b.motivos.length - a.motivos.length : a.nivel === "urgente" ? -1 : 1));
}

/** Totales del anticipo de la empresa por cliente (para cobrar). */
export interface ResumenAnticipoEmpresa {
  empresa: string;
  /** Viajes a los que aun no se les escribe el anticipo. */
  faltaRegistrar: number;
  /** Viajes con anticipo escrito y sin pagar, y cuanto suman. */
  viajesPorCobrar: number;
  porCobrar: number;
  /** Lo que ya pago. */
  pagado: number;
  /** Cliente del Zorro: el anticipo se abona a la bomba (si no, nos lo pagan a nosotros). */
  aBomba: boolean;
}

/** Resumen por cliente de los viajes con anticipo de la empresa (mas por cobrar primero). */
export function resumirAnticiposEmpresa(filas: FilaCuadro[]): ResumenAnticipoEmpresa[] {
  const porEmpresa = new Map<string, ResumenAnticipoEmpresa>();
  for (const f of filas) {
    if (f.estadoAnticipoEmpresa === "NO_APLICA") continue;
    const r = porEmpresa.get(f.empresa) ?? {
      empresa: f.empresa,
      faltaRegistrar: 0,
      viajesPorCobrar: 0,
      porCobrar: 0,
      pagado: 0,
      aBomba: f.anticipoEmpresaABomba,
    };
    if (f.estadoAnticipoEmpresa === "FALTA_REGISTRAR") r.faltaRegistrar++;
    if (f.estadoAnticipoEmpresa === "POR_COBRAR") {
      r.viajesPorCobrar++;
      r.porCobrar += f.anticipoEmpresa ?? 0;
    }
    if (f.estadoAnticipoEmpresa === "PAGADO") r.pagado += f.anticipoEmpresa ?? 0;
    porEmpresa.set(f.empresa, r);
  }
  return [...porEmpresa.values()].sort((a, b) => b.porCobrar - a.porCobrar || b.faltaRegistrar - a.faltaRegistrar);
}

/** Una alerta de la campana de seguimiento. */
export interface AlertaSeguimiento {
  tipo: TipoAlerta;
  nivel: NivelAlerta;
  titulo: string;
  motivos: string[];
  /** Fila del cuadro (papeles y facturacion). */
  cuadroId?: number;
  /** Factura (cartera, o de la bomba). */
  facturaNumero?: string;
  empresa?: string;
  /** Viaje del RNDC (manifiesto de contingencia). */
  viajeId?: number;
}

/**
 * Alerta de un manifiesto impreso de contingencia (siempre urgente): sin
 * radicado hay que reintentar expedirlo en el RNDC; con radicado, imprimir el
 * oficial. Se quita sola cuando se imprime el oficial.
 */
export function alertaContingencia(v: ViajeContingencia): AlertaSeguimiento {
  const cuando = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "short", timeStyle: "short" }).format(new Date(v.contingenciaEn));
  return {
    tipo: "CONTINGENCIA",
    nivel: "urgente",
    titulo: `Manifiesto ${v.consecutivoManifiesto ?? "-"}${v.placa ? ` · ${v.placa}` : ""} · de contingencia`,
    motivos: [
      `Se imprimio de contingencia el ${cuando}${v.motivo ? ` (${v.motivo})` : ""}.`,
      v.radicado
        ? `Ya esta radicado en el RNDC (${v.radicado}): imprime el manifiesto oficial apenas el RNDC lo entregue.`
        : "Aun no esta radicado en el RNDC: reintenta expedirlo (Corregir y reintentar) hasta que el RNDC lo acepte, y luego imprime el oficial.",
      'Si ya se imprimio el oficial (por ejemplo, desde el portal del RNDC), marcalo con "Ya se imprimio el oficial".',
    ],
    viajeId: v.id,
  };
}

/** "2026-10-05" -> "05/10/2026". */
const fechaTexto = (f: string) => f.split("-").reverse().join("/");
/** 1234567 -> "$1.234.567". */
const pesosTexto = (n: number) => `$${Math.round(n).toLocaleString("es-CO")}`;

/**
 * Alertas de cartera, una por cliente de cobro: junta sus facturas vencidas
 * (o con el pago prometido incumplido) citando numero, concepto, fecha,
 * vencimiento y valor, y suma el total. Si es una sola factura, la alerta
 * abre esa factura.
 */
export function alertasCarteraPorEmpresa(facturas: FacturaCartera[]): AlertaSeguimiento[] {
  const porEmpresa = new Map<string, FacturaCartera[]>();
  for (const fc of facturas) {
    if (!fc.alerta) continue;
    const cliente = fc.cliente ?? fc.empresa;
    porEmpresa.set(cliente, [...(porEmpresa.get(cliente) ?? []), fc]);
  }
  return [...porEmpresa.entries()]
    .map(([empresa, lista]) => {
      const ordenadas = [...lista].sort((a, b) => a.vence.localeCompare(b.vence));
      const total = ordenadas.reduce((s, f) => s + f.valor, 0);
      const motivos = ordenadas.map((f) => {
        const vencimiento = f.diasVencida > 0 ? `vencida hace ${f.diasVencida} dias (vencio el ${fechaTexto(f.vence)})` : `vence el ${fechaTexto(f.vence)}`;
        const promesa = f.compromisoPago ? ` · prometio pagar el ${fechaTexto(f.compromisoPago)}` : "";
        const concepto = f.concepto ? ` (${f.concepto})` : "";
        return `Factura ${f.facturaNumero}${concepto} del ${fechaTexto(f.facturaFecha)}, ${vencimiento}: ${pesosTexto(f.valor)}${promesa}`;
      });
      motivos.push(`Total por cobrar: ${pesosTexto(total)}. Llamar al cliente y cobrar.`);
      return {
        tipo: "CARTERA" as const,
        nivel: "urgente" as const,
        titulo: `${empresa} · ${ordenadas.length} factura${ordenadas.length === 1 ? "" : "s"} · ${pesosTexto(total)}`,
        motivos,
        facturaNumero: ordenadas.length === 1 ? ordenadas[0].facturaNumero : undefined,
        // Con una sola factura, la llave es su empresa exacta; si no, el cliente.
        empresa: ordenadas.length === 1 ? ordenadas[0].empresa : empresa,
        total,
      };
    })
    .sort((a, b) => b.total - a.total)
    .map(({ total: _total, ...a }) => a);
}

/** Todas las alertas: urgentes primero, luego papeles, facturacion y cartera. */
export function alertasDe(filas: FilaCuadro[], facturas: FacturaCartera[], hoy: string, desde = ""): AlertaSeguimiento[] {
  const titulo = (f: FilaCuadro) =>
    `${f.placa} · ${f.empresa}${f.manifiesto ? ` · manifiesto ${f.manifiesto}` : f.remision ? ` · remision ${f.remision}` : ""}`;
  const lista: AlertaSeguimiento[] = [];
  for (const f of filas) {
    if (f.historico) continue;
    const p = alertaPapeles(f, hoy, desde);
    if (p) lista.push({ tipo: "PAPELES", nivel: p.nivel, titulo: titulo(f), motivos: p.motivos, cuadroId: f.id });
    const fa = alertaFacturacion(f, hoy, desde);
    if (fa) lista.push({ tipo: "FACTURACION", nivel: fa.nivel, titulo: titulo(f), motivos: fa.motivos, cuadroId: f.id });
  }
  // Anticipos de las empresas: una alerta por cliente con todos sus viajes.
  lista.push(...alertasAnticiposPorEmpresa(filas, hoy, desde));
  // Cartera: una alerta por empresa con todas sus facturas vencidas.
  lista.push(...alertasCarteraPorEmpresa(facturas));
  const orden: Record<TipoAlerta, number> = { CONTINGENCIA: -1, PAPELES: 0, FACTURACION: 1, CARTERA: 2, ANTICIPO_EMPRESA: 3, BOMBA: 4 };
  return lista.sort((a, b) => (a.nivel === b.nivel ? orden[a.tipo] - orden[b.tipo] : a.nivel === "urgente" ? -1 : 1));
}

/** Fila del cuadro con su alerta de papeles y de facturacion. */
export type FilaSeguimiento = FilaCuadro & { alertaPapeles: AlertaFila | null; alertaFacturacion: AlertaFila | null };

/** Llave de una factura en los mapas: "numero|empresa" (el mismo numero puede repetirse entre clientes). */
const llaveFactura = (numero: string, empresa: string) => `${numero}|${empresa}`;

// ---------- Anticipos de la empresa cruzados con la cartera ----------
//
// El anticipo que da la empresa (cliente) en un viaje es plata que el cliente
// ya pago de la factura de ese viaje. Se escribe en el viaje (Cuadro pagos o
// Anticipos: valor y fecha de pago) y la cartera lo resta de la factura: cada
// anticipo pagado de un viaje facturado tiene su registro en la cartera
// (origen VIAJE, ligado al viaje), que sigue al viaje. Al reves, lo que se
// registra en la cartera paga primero los anticipos por cobrar de los viajes
// de la factura, asi queda escrito en todas partes una sola vez.

/** Margen en pesos para dar por iguales dos valores (redondeos de antes). */
const MARGEN_PESOS = 10;

/** Condicion SQL (alias c) de un viaje cuyo anticipo pagado cuenta en la cartera de su factura. */
const SQL_ANTICIPO_EN_CARTERA = `c.anulado = 0 AND c.anticipoEmpresaNoAplica = 0 AND c.anticipoEmpresa > 0
   AND c.anticipoEmpresaFechaPago IS NOT NULL AND c.facturaNumero IS NOT NULL AND c.facturaNumero <> ''
   AND c.anticipoEnCarteraManual = 0`;

/**
 * Viajes (en su orden) cuyo anticipo ya queda cubierto por lo escrito a mano
 * en la cartera: se toman mientras quepan en ese total (con el margen de los
 * redondeos). Asi lo que ya estaba en la cartera no se resta dos veces.
 */
export function viajesCubiertos(escrito: number, viajes: Array<{ id: number; valor: number }>): number[] {
  const cubiertos: number[] = [];
  let usado = 0;
  for (const v of viajes) {
    if (usado + v.valor > escrito + MARGEN_PESOS) break;
    usado += v.valor;
    cubiertos.push(v.id);
  }
  return cubiertos;
}

/**
 * Reparte un anticipo registrado en la cartera entre los viajes de la
 * factura (los mas antiguos primero):
 * 1. Paga los anticipos por cobrar que caben completos.
 * 2. Lo que sobra va a los viajes a los que les falta escribir el anticipo:
 *    con uno solo, todo es suyo; con varios, el valor de siempre del cliente
 *    (`usual`, p. ej. 2.000.000 de Aburra) a cada uno mientras alcance; sin
 *    valor de siempre, en partes iguales.
 * Lo que quede es un abono suelto de la factura.
 */
export function repartirAnticipoCartera(
  valor: number,
  porCobrar: Array<{ id: number; valor: number }>,
  faltaRegistrar: number[],
  usual: number | null = null,
): { pagados: number[]; registrar: Array<{ id: number; valor: number }>; sobrante: number } {
  let resto = Math.round(valor);
  const pagados: number[] = [];
  for (const v of porCobrar) {
    const suyo = Math.round(v.valor);
    if (suyo <= resto) {
      pagados.push(v.id);
      resto -= suyo;
    }
  }
  const registrar: Array<{ id: number; valor: number }> = [];
  if (resto > 0 && faltaRegistrar.length === 1) {
    registrar.push({ id: faltaRegistrar[0], valor: resto });
    resto = 0;
  } else if (resto > 0 && faltaRegistrar.length > 1) {
    const u = usual && usual > 0 ? Math.round(usual) : 0;
    if (u) {
      for (const id of faltaRegistrar) {
        if (resto < u - MARGEN_PESOS) break;
        const suyo = Math.abs(resto - u) <= MARGEN_PESOS ? resto : u;
        registrar.push({ id, valor: suyo });
        resto -= suyo;
      }
    } else {
      const n = faltaRegistrar.length;
      const parte = Math.floor(resto / n);
      faltaRegistrar.forEach((id, i) => registrar.push({ id, valor: parte + (i === 0 ? resto - parte * n : 0) }));
      resto = 0;
    }
  }
  return { pagados, registrar, sobrante: resto };
}

/** El anticipo de siempre de un cliente: el valor que mas se repite en sus viajes (null si no hay). */
export function anticipoUsual(viajes: Array<Pick<FilaCuadro, "empresa" | "anticipoEmpresa">>, empresa: string): number | null {
  const cuenta = new Map<number, number>();
  for (const v of viajes) {
    if (v.empresa !== empresa || !v.anticipoEmpresa || v.anticipoEmpresa <= 0) continue;
    const k = Math.round(v.anticipoEmpresa);
    cuenta.set(k, (cuenta.get(k) ?? 0) + 1);
  }
  return [...cuenta.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? null;
}

/**
 * Aplica a los viajes de una factura un anticipo del cliente (ver
 * repartirAnticipoCartera). Con fecha: queda pagado en los viajes (los por
 * cobrar y los que no tenian valor). Sin fecha: solo escribe el valor en los
 * viajes que no lo tenian (queda por cobrar, como deuda). Los del Zorro no se
 * tocan con fecha: ese anticipo se abona a la bomba (Anticipos > Bombas).
 * Devuelve lo que sobro (no le toco a ningun viaje).
 */
async function aplicarAnticipoAViajes(todos: FilaCuadro[], facturaNumero: string, empresa: string, valor: number, fecha: string | null): Promise<number> {
  const orden = (a: FilaCuadro, b: FilaCuadro) => a.fecha.localeCompare(b.fecha) || a.id - b.id;
  const viajes = todos.filter((f) => !f.anulado && f.facturaNumero === facturaNumero && f.empresa === empresa && (!fecha || !f.anticipoEmpresaABomba));
  const reparto = repartirAnticipoCartera(
    valor,
    fecha
      ? viajes
          .filter((f) => f.estadoAnticipoEmpresa === "POR_COBRAR")
          .sort(orden)
          .map((f) => ({ id: f.id, valor: f.anticipoEmpresa ?? 0 }))
      : [],
    viajes
      .filter((f) => f.estadoAnticipoEmpresa === "FALTA_REGISTRAR")
      .sort(orden)
      .map((f) => f.id),
    anticipoUsual(todos, empresa),
  );
  if (reparto.pagados.length)
    await pool.query("UPDATE cuadro_viajes SET anticipoEmpresaFechaPago = ? WHERE id IN (?) AND anticipoEmpresaFechaPago IS NULL", [fecha, reparto.pagados]);
  for (const r of reparto.registrar)
    await pool.query("UPDATE cuadro_viajes SET anticipoEmpresa = ?, anticipoEmpresaFechaPago = ?, anticipoEmpresaNoAplica = 0 WHERE id = ?", [
      r.valor,
      fecha,
      r.id,
    ]);
  return reparto.sobrante;
}

/** Firma de la ultima revision de abonos sueltos sin nada que aplicar (para no repetirla en cada carga de la cartera). */
let firmaSinCambios = "";

/**
 * Aplica a los viajes los anticipos registrados a mano en la cartera que
 * quedaron sueltos (registrados antes del cruce, o cuando la factura tenia
 * varios viajes sin valor): lo que le toque a cada viaje queda pagado alla y
 * sale del registro suelto (asi no cuenta dos veces). Lo que no le toque a
 * nadie sigue como abono de la factura.
 */
export async function aplicarAnticiposSueltos(): Promise<void> {
  const [sueltos] = await pool.query<RowDataPacket[]>(
    `SELECT id, facturaNumero, empresa, valor, fecha FROM cartera_anticipos_cliente_registros
      WHERE origen = 'MANUAL' AND cuadroViajeId IS NULL AND fecha IS NOT NULL ORDER BY fecha, id`,
  );
  if (!sueltos.length) return;
  // Solo si alguna de esas facturas tiene un viaje con el anticipo por cobrar o sin escribir.
  const [candidatos] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM cuadro_viajes c JOIN cartera_anticipos_cliente_registros r
        ON r.origen = 'MANUAL' AND r.cuadroViajeId IS NULL AND r.facturaNumero = c.facturaNumero AND r.empresa = c.empresa
      WHERE c.anulado = 0 AND c.anticipoEmpresaNoAplica = 0 AND c.anticipoEmpresaFechaPago IS NULL`,
  );
  const firma = `${sueltos.map((s) => `${s.id}:${s.valor}`).join(",")}|${candidatos[0].n}`;
  if (!Number(candidatos[0].n) || firma === firmaSinCambios) return;
  let todos = await cuadro.listar();
  let aplico = false;
  for (const s of sueltos) {
    const valor = Math.round(Number(s.valor));
    const sobrante = await aplicarAnticipoAViajes(todos, String(s.facturaNumero), String(s.empresa), valor, dia(s.fecha));
    if (sobrante === valor) continue;
    aplico = true;
    if (sobrante <= 0) await pool.query("DELETE FROM cartera_anticipos_cliente_registros WHERE id = ?", [s.id]);
    else await pool.query("UPDATE cartera_anticipos_cliente_registros SET valor = ? WHERE id = ?", [sobrante, s.id]);
    todos = await cuadro.listar();
  }
  firmaSinCambios = aplico ? "" : firma;
}

/**
 * Pone la cartera al dia con los anticipos de los viajes: crea el registro de
 * cada anticipo pagado de un viaje facturado, corrige el que cambio (valor,
 * fecha o factura) y quita el de los viajes que ya no cuentan (anulados, sin
 * factura o con el anticipo por cobrar otra vez). Solo toca registros VIAJE.
 */
export async function sincronizarAnticiposCartera(): Promise<void> {
  await pool.query(
    `DELETE r FROM cartera_anticipos_cliente_registros r LEFT JOIN cuadro_viajes c ON c.id = r.cuadroViajeId
      WHERE r.cuadroViajeId IS NOT NULL AND (c.id IS NULL OR NOT (${SQL_ANTICIPO_EN_CARTERA}))`,
  );
  await pool.query(
    `UPDATE cartera_anticipos_cliente_registros r JOIN cuadro_viajes c ON c.id = r.cuadroViajeId
        SET r.facturaNumero = c.facturaNumero, r.empresa = c.empresa, r.valor = ROUND(c.anticipoEmpresa), r.fecha = c.anticipoEmpresaFechaPago
      WHERE NOT (r.facturaNumero = c.facturaNumero AND r.empresa = c.empresa AND r.valor = ROUND(c.anticipoEmpresa) AND r.fecha <=> c.anticipoEmpresaFechaPago)`,
  );
  await pool.query(
    `INSERT IGNORE INTO cartera_anticipos_cliente_registros (facturaNumero, empresa, valor, fecha, origen, cuadroViajeId)
     SELECT c.facturaNumero, c.empresa, ROUND(c.anticipoEmpresa), c.anticipoEmpresaFechaPago, 'VIAJE', c.id
       FROM cuadro_viajes c LEFT JOIN cartera_anticipos_cliente_registros r ON r.cuadroViajeId = c.id
      WHERE r.id IS NULL AND ${SQL_ANTICIPO_EN_CARTERA}`,
  );
}

/**
 * Una sola vez, al crear el cruce: en cada factura, los anticipos pagados de
 * sus viajes que ya estaban escritos a mano en la cartera (registros sin
 * viaje) quedan marcados como ya incluidos, para no restarlos dos veces.
 */
export async function marcarAnticiposYaEnCartera(): Promise<void> {
  const [escritos] = await pool.query<RowDataPacket[]>(
    "SELECT facturaNumero, empresa, SUM(valor) AS valor FROM cartera_anticipos_cliente_registros WHERE cuadroViajeId IS NULL GROUP BY facturaNumero, empresa",
  );
  if (!escritos.length) return;
  const [viajes] = await pool.query<RowDataPacket[]>(
    `SELECT c.id, c.facturaNumero, c.empresa, c.anticipoEmpresa FROM cuadro_viajes c WHERE ${SQL_ANTICIPO_EN_CARTERA} ORDER BY c.fecha, c.id`,
  );
  const marcar: number[] = [];
  for (const e of escritos) {
    const suyos = viajes
      .filter((v) => v.facturaNumero === e.facturaNumero && String(v.empresa).toUpperCase() === String(e.empresa).toUpperCase())
      .map((v) => ({ id: v.id as number, valor: Math.round(Number(v.anticipoEmpresa)) }));
    marcar.push(...viajesCubiertos(Number(e.valor), suyos));
  }
  if (marcar.length) await pool.query("UPDATE cuadro_viajes SET anticipoEnCarteraManual = 1 WHERE id IN (?)", [marcar]);
}

/** Lectura y escritura del seguimiento de papeles y de la cartera. */
export const seguimiento = {
  /**
   * Viajes sin factura (descargados o en ruta) con su alerta de papeles y de
   * facturacion: lo que se persigue antes de facturar.
   */
  async papeles(): Promise<FilaSeguimiento[]> {
    const hoy = hoyColombia();
    const filas = await cuadro.listar();
    return filas
      .filter((f) => !f.anulado && !f.historico && !f.facturaFechaPago && (!f.facturaNumero || !f.facturaFecha))
      .map((f) => ({
        ...f,
        alertaPapeles: alertaPapeles(f, hoy, SEGUIMIENTO_DESDE),
        alertaFacturacion: alertaFacturacion(f, hoy, SEGUIMIENTO_DESDE),
      }));
  },

  /**
   * Registra lo que se supo de los papeles (al llamar al conductor): donde
   * estan, quien los tiene, si estan completos y que falta. Marca la hora y el
   * usuario (asi la alerta de "comunicarse" se apaga por hoy) y deja una nota
   * en el viaje con lo registrado.
   */
  async registrarPapeles(id: number, d: Record<string, unknown>, usuarioId: number | null) {
    const actual = await cuadro.obtener(id);
    if (!actual) return null;
    if ("estadoPapeles" in d) {
      if (!(ESTADOS_PAPELES as string[]).includes(String(d.estadoPapeles))) throw new ErrorCuadro("Estado de papeles no valido.");
      if (d.estadoPapeles !== actual.estadoPapeles) await cuadro.actualizar(id, { estadoPapeles: d.estadoPapeles });
    }
    const texto = (v: unknown, max: number) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim().slice(0, max));
    const tiene = "papelesTiene" in d ? texto(d.papelesTiene, 150) : actual.papelesTiene;
    const completos = "papelesCompletos" in d ? (d.papelesCompletos === null ? null : !!d.papelesCompletos) : actual.papelesCompletos;
    // Si estan completos no falta nada.
    const faltan = completos ? null : "papelesFaltan" in d ? texto(d.papelesFaltan, 300) : actual.papelesFaltan;
    if (completos === false && !faltan) throw new ErrorCuadro("Escribe que papeles faltan.");
    await pool.query(
      `UPDATE cuadro_viajes SET papelesTiene = ?, papelesCompletos = ?, papelesFaltan = ?,
              papelesRevisadoEn = ?, papelesRevisadoPorId = ? WHERE id = ?`,
      [tiene, completos === null ? null : completos ? 1 : 0, faltan, new Date(), usuarioId, id],
    );

    const estado = ("estadoPapeles" in d ? d.estadoPapeles : actual.estadoPapeles) as EstadoPapeles;
    const partes = [`Papeles: ${ETIQUETA_PAPELES[estado]}`];
    if (tiene) partes.push(`los tiene ${tiene}`);
    if (completos === true) partes.push("estan completos");
    if (completos === false) partes.push(`faltan: ${faltan}`);
    const nota = texto(d.nota, 600);
    await cuadro.agregarNota(id, `${partes.join(" · ")}.${nota ? ` ${nota}` : ""}`, usuarioId);
    return cuadro.obtener(id);
  },

  /** Plazos de credito y contactos de cobro de los clientes. */
  async plazos(): Promise<PlazoCliente[]> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT * FROM cartera_clientes ORDER BY empresa");
    return rows.map((r) => ({
      empresa: r.empresa,
      diasCredito: Number(r.diasCredito),
      contacto: r.contacto ?? null,
      telefono: r.telefono ?? null,
      correo: r.correo ?? null,
    }));
  },

  /** Crea o cambia el plazo y el contacto de cobro de un cliente. */
  async guardarPlazo(d: Record<string, unknown>) {
    const empresa = String(d.empresa ?? "")
      .trim()
      .toUpperCase();
    if (!empresa) throw new ErrorCuadro("Falta la empresa.");
    const dias = Number(d.diasCredito);
    if (!Number.isInteger(dias) || dias < 0 || dias > 365) throw new ErrorCuadro("Los dias de credito van de 0 a 365.");
    const texto = (v: unknown) => (v === null || v === undefined || String(v).trim() === "" ? null : String(v).trim());
    await pool.query(
      `INSERT INTO cartera_clientes (empresa, diasCredito, contacto, telefono, correo) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE diasCredito = VALUES(diasCredito), contacto = VALUES(contacto),
                               telefono = VALUES(telefono), correo = VALUES(correo)`,
      [empresa, dias, texto(d.contacto), texto(d.telefono), texto(d.correo)],
    );
  },

  /** Ultima gestion de cobro de cada factura, por llave "numero|empresa". */
  async ultimasGestiones(): Promise<Map<string, GestionCobro>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT g.*, u.nombre AS autor FROM cartera_gestiones g
         LEFT JOIN usuarios u ON u.id = g.usuarioId
        WHERE g.id IN (SELECT MAX(id) FROM cartera_gestiones GROUP BY facturaNumero, empresa)`,
    );
    return new Map(rows.map((r) => [llaveFactura(r.facturaNumero, r.empresa), mapearGestion(r)]));
  },

  /**
   * Cartera completa: facturas por cobrar con vencimiento y alerta, totales
   * por cliente, y los viajes facturados que no tienen numero o fecha (no
   * pueden calcular su vencimiento).
   */
  async cartera(dueno?: string) {
    const hoy = hoyColombia();
    const [filas, plazos, gestiones, saldos, anticipos, anuladas] = await Promise.all([
      cuadro.listar(),
      this.plazos(),
      this.ultimasGestiones(),
      this.saldosPendientes(),
      this.anticiposCliente(),
      this.facturasConNotaCredito(),
    ]);
    const todas = agruparCartera(filas, new Map(plazos.map((p) => [p.empresa, p.diasCredito])), gestiones, hoy, {
      saldos,
      anticipos,
      anuladas,
    });
    // Filtro por dueno: solo la parte de sus vehiculos en cada factura.
    const grupo = GRUPOS_DUENO.find((g) => g === String(dueno ?? "").toUpperCase());
    const facturas = grupo ? carteraDeDueno(todas, grupo) : todas;
    return {
      hoy,
      dueno: grupo ?? null,
      facturas,
      clientes: resumirPorCliente(facturas),
      sinDatos: filas.filter(
        (f) => !f.anulado && !f.facturaFechaPago && (f.facturado || f.facturaNumero || f.facturaFecha) && (!f.facturaNumero || !f.facturaFecha),
      ),
      plazos,
    };
  },

  /**
   * Saldos sin viaje que el cliente aun no paga, con su valor por placa y el
   * dueno de cada placa (segun el vehiculo del catalogo; si no esta, tercero).
   */
  async saldosPendientes(): Promise<SaldoCartera[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT s.id, s.facturaNumero, s.empresa, s.fechaFactura, s.fechaVence, p.placa, p.valor,
              (SELECT ve.dueno FROM vehiculos ve WHERE REPLACE(ve.placa, '-', '') = REPLACE(p.placa, '-', '') LIMIT 1) AS dueno
         FROM cartera_saldos s
         LEFT JOIN cartera_saldos_placas p ON p.saldoId = s.id
        WHERE s.fechaPago IS NULL
        ORDER BY s.id, p.id`,
    );
    const porId = new Map<number, SaldoCartera>();
    for (const r of rows) {
      const saldo: SaldoCartera = porId.get(r.id) ?? {
        facturaNumero: r.facturaNumero,
        empresa: r.empresa,
        fechaFactura: dia(r.fechaFactura)!,
        fechaVence: dia(r.fechaVence),
        placas: [],
      };
      if (r.placa) saldo.placas.push({ placa: r.placa, dueno: grupoDe(r.dueno), valor: Number(r.valor) });
      porId.set(r.id, saldo);
    }
    return [...porId.values()];
  },

  /** Anticipo del cliente de cada factura (la suma de sus registros), por llave "numero|empresa". */
  async anticiposCliente(): Promise<Map<string, number>> {
    // Primero la cartera al dia con los anticipos pagados en los viajes (y los sueltos aplicados a sus viajes).
    await aplicarAnticiposSueltos();
    await sincronizarAnticiposCartera();
    const [rows] = await pool.query<RowDataPacket[]>(
      "SELECT facturaNumero, empresa, SUM(valor) AS valor FROM cartera_anticipos_cliente_registros GROUP BY facturaNumero, empresa",
    );
    return new Map(rows.map((r) => [`${r.facturaNumero}|${r.empresa}`, Number(r.valor)]));
  },

  /** Las facturas con nota credito (llave "numero|empresa"): salen de la cartera. */
  async facturasConNotaCredito(): Promise<Set<string>> {
    const [rows] = await pool.query<RowDataPacket[]>("SELECT DISTINCT facturaAnulada, empresa FROM notas_credito");
    return new Set(rows.map((r) => `${r.facturaAnulada}|${r.empresa}`));
  },

  /** Las notas credito (todas, o las de una factura), la mas reciente primero. */
  async notasCredito(filtro: { facturaNumero?: unknown; empresa?: unknown } = {}): Promise<NotaCredito[]> {
    const donde: string[] = [];
    const valores: unknown[] = [];
    if (filtro.facturaNumero) {
      donde.push("n.facturaAnulada = ?");
      valores.push(String(filtro.facturaNumero));
    }
    if (filtro.empresa) {
      donde.push("n.empresa = ?");
      valores.push(String(filtro.empresa));
    }
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT n.*, u.nombre AS registradoPor FROM notas_credito n LEFT JOIN usuarios u ON u.id = n.creadoPorId
        ${donde.length ? `WHERE ${donde.join(" AND ")}` : ""}
        ORDER BY n.fecha DESC, n.id DESC`,
      valores,
    );
    return rows.map((r) => ({
      id: r.id,
      numero: r.numero,
      fecha: dia(r.fecha)!,
      empresa: r.empresa,
      facturaAnulada: r.facturaAnulada,
      facturaReemplazo: r.facturaReemplazo ?? null,
      valor: r.valor === null ? null : Number(r.valor),
      motivo: r.motivo ?? null,
      registradoPor: r.registradoPor ?? null,
      creadoEn: r.creadoEn instanceof Date ? r.creadoEn.toISOString() : String(r.creadoEn),
    }));
  },

  /**
   * Registra la nota credito de una factura anulada ({ numero, fecha, empresa,
   * facturaAnulada, facturaReemplazo?, valor?, motivo? }).
   */
  async agregarNotaCredito(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const texto = (v: unknown, max: number) =>
      String(v ?? "")
        .trim()
        .slice(0, max);
    const numero = texto(d.numero, 40).toUpperCase();
    const empresa = texto(d.empresa, 200);
    const facturaAnulada = texto(d.facturaAnulada, 30);
    const facturaReemplazo = texto(d.facturaReemplazo, 30) || null;
    const fecha = texto(d.fecha, 10);
    if (!numero) throw new ErrorCuadro("Escribe el consecutivo de la nota credito.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha de la nota credito.");
    if (!facturaAnulada || !empresa) throw new ErrorCuadro("Falta la factura que se anula (numero y cliente).");
    if (facturaReemplazo && facturaReemplazo === facturaAnulada) throw new ErrorCuadro("La factura que la reemplaza no puede ser la misma que se anula.");
    const valor = d.valor === null || d.valor === undefined || String(d.valor).trim() === "" ? null : Number(d.valor);
    if (valor !== null && (!Number.isFinite(valor) || valor < 0)) throw new ErrorCuadro("Revisa el valor de la nota credito.");
    const [[repetida]] = await pool.query<RowDataPacket[]>("SELECT facturaAnulada FROM notas_credito WHERE numero = ? AND empresa = ?", [numero, empresa]);
    if (repetida) throw new ErrorCuadro(`La nota credito ${numero} ya esta registrada (anula la factura ${repetida.facturaAnulada}).`);
    await pool.query(
      `INSERT INTO notas_credito (numero, fecha, empresa, facturaAnulada, facturaReemplazo, valor, motivo, creadoPorId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [numero, fecha, empresa, facturaAnulada, facturaReemplazo, valor === null ? null : Math.round(valor), texto(d.motivo, 300) || null, usuarioId],
    );
  },

  /** Borra una nota credito (si se digito mal). */
  async borrarNotaCredito(id: number): Promise<void> {
    await pool.query("DELETE FROM notas_credito WHERE id = ?", [id]);
  },

  /** Los anticipos del cliente de una factura, uno por transferencia (el mas reciente primero). */
  async registrosAnticipoCliente(facturaNumero: unknown, empresa: unknown): Promise<RegistroAnticipoCliente[]> {
    await aplicarAnticiposSueltos();
    await sincronizarAnticiposCartera();
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT r.id, r.valor, r.fecha, r.origen, r.creadoEn, r.cuadroViajeId, u.nombre AS registradoPor,
              c.placa, c.manifiesto, c.remision, c.fecha AS fechaViaje
         FROM cartera_anticipos_cliente_registros r LEFT JOIN usuarios u ON u.id = r.creadoPorId
         LEFT JOIN cuadro_viajes c ON c.id = r.cuadroViajeId
        WHERE r.facturaNumero = ? AND r.empresa = ?
        ORDER BY COALESCE(r.fecha, '1000-01-01') DESC, r.id DESC`,
      [String(facturaNumero ?? ""), String(empresa ?? "")],
    );
    return rows.map((r) => ({
      id: r.id,
      valor: Number(r.valor),
      fecha: dia(r.fecha),
      origen: r.cuadroViajeId ? "VIAJE" : r.origen === "EXCEL" ? "EXCEL" : r.origen === "ANTERIOR" ? "ANTERIOR" : "MANUAL",
      registradoPor: r.registradoPor ?? null,
      viaje: r.cuadroViajeId
        ? { id: r.cuadroViajeId, placa: r.placa ?? null, manifiesto: r.manifiesto ?? null, remision: r.remision ?? null, fecha: dia(r.fechaViaje) }
        : null,
    }));
  },

  /**
   * Registra un anticipo del cliente de una factura ({ facturaNumero, empresa,
   * valor, fecha? }). Con fecha (la de la transferencia): queda pagado en los
   * viajes de la factura y se resta de lo que debe. Sin fecha: queda por
   * cobrar en los viajes que no tenian el anticipo escrito (como deuda).
   */
  async agregarAnticipoCliente(d: Record<string, unknown>, usuarioId: number | null): Promise<void> {
    const facturaNumero = String(d.facturaNumero ?? "").trim();
    const empresa = String(d.empresa ?? "").trim();
    if (!facturaNumero || !empresa) throw new ErrorCuadro("Falta la factura.");
    const valor = Number(d.valor);
    if (!Number.isFinite(valor) || valor <= 0) throw new ErrorCuadro("Escribe el valor del anticipo (mayor que cero).");
    const fecha = d.fecha ? String(d.fecha).slice(0, 10) : null;
    if (fecha !== null && !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Revisa la fecha en que el cliente transfirio.");
    // Primero va a los viajes de la factura (asi queda igual en el Cuadro pagos y en Anticipos);
    // con fecha, lo que sobre queda como abono suelto de la factura.
    const sobrante = await aplicarAnticipoAViajes(await cuadro.listar(), facturaNumero, empresa, Math.round(valor), fecha);
    if (fecha === null && sobrante > 0)
      throw new ErrorCuadro(
        sobrante === Math.round(valor)
          ? "Esta factura no tiene viajes sin anticipo escrito: el anticipo por cobrar se escribe en el viaje (o registra el pago con su fecha)."
          : `Sobran ${sobrante.toLocaleString("es-CO")}: no hay mas viajes de esta factura sin anticipo escrito.`,
      );
    if (fecha !== null && sobrante > 0)
      await pool.query(
        "INSERT INTO cartera_anticipos_cliente_registros (facturaNumero, empresa, valor, fecha, origen, creadoPorId) VALUES (?, ?, ?, ?, 'MANUAL', ?)",
        [facturaNumero, empresa, sobrante, fecha, usuarioId],
      );
    await sincronizarAnticiposCartera();
  },

  /** Borra un anticipo del cliente (si se digito mal). */
  async borrarAnticipoCliente(id: number): Promise<void> {
    const [[r]] = await pool.query<RowDataPacket[]>("SELECT facturaNumero, empresa, cuadroViajeId FROM cartera_anticipos_cliente_registros WHERE id = ?", [id]);
    if (!r) return;
    if (r.cuadroViajeId) {
      // Es el anticipo de un viaje: vuelve a quedar por cobrar en el viaje (y en todas partes).
      await pool.query("UPDATE cuadro_viajes SET anticipoEmpresaFechaPago = NULL WHERE id = ?", [r.cuadroViajeId]);
    }
    await pool.query("DELETE FROM cartera_anticipos_cliente_registros WHERE id = ?", [id]);
    if (!r.cuadroViajeId) {
      // Si lo borrado cubria anticipos de viajes, esos vuelven a contar desde el viaje (siguen pagados alla).
      const [[escrito]] = await pool.query<RowDataPacket[]>(
        "SELECT COALESCE(SUM(valor), 0) AS valor FROM cartera_anticipos_cliente_registros WHERE facturaNumero = ? AND empresa = ? AND cuadroViajeId IS NULL",
        [r.facturaNumero, r.empresa],
      );
      const [marcados] = await pool.query<RowDataPacket[]>(
        "SELECT id, anticipoEmpresa FROM cuadro_viajes WHERE facturaNumero = ? AND empresa = ? AND anticipoEnCarteraManual = 1 ORDER BY fecha, id",
        [r.facturaNumero, r.empresa],
      );
      const siguen = new Set(
        viajesCubiertos(
          Number(escrito.valor),
          marcados.map((v) => ({ id: v.id, valor: Math.round(Number(v.anticipoEmpresa) || 0) })),
        ),
      );
      const sueltos = marcados.map((v) => v.id as number).filter((v) => !siguen.has(v));
      if (sueltos.length) await pool.query("UPDATE cuadro_viajes SET anticipoEnCarteraManual = 0 WHERE id IN (?)", [sueltos]);
    }
    await sincronizarAnticiposCartera();
  },

  /**
   * Anticipos que dan las empresas: los viajes que lo llevan (o a los que se
   * les escribio), con su estado, y el resumen por cliente para cobrar.
   */
  async anticiposEmpresas() {
    const filas = (await cuadro.listar()).filter((f) => f.estadoAnticipoEmpresa !== "NO_APLICA" || f.anticipoEmpresaNoAplica);
    return {
      viajes: filas.filter((f) => !f.anulado),
      empresas: resumirAnticiposEmpresa(filas),
    };
  },

  /**
   * Registra que la empresa pago el anticipo de varios viajes ({ ids, fecha }).
   * Solo los que tienen valor escrito y aun no tienen fecha de pago.
   */
  async pagarAnticiposEmpresa(d: Record<string, unknown>): Promise<number> {
    const ids = (Array.isArray(d.ids) ? d.ids : []).map(Number).filter((x) => x > 0);
    const fecha = String(d.fecha ?? "").slice(0, 10);
    if (ids.length === 0) throw new ErrorCuadro("Elige al menos un viaje.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha en que pago la empresa.");
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE cuadro_viajes SET anticipoEmpresaFechaPago = ?
        WHERE id IN (?) AND anticipoEmpresa > 0 AND anticipoEmpresaFechaPago IS NULL`,
      [fecha, ids],
    );
    return res.affectedRows;
  },

  /** Gestiones de cobro de una factura, la mas reciente primero. */
  async gestiones(facturaNumero: string, empresa: string): Promise<GestionCobro[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT g.*, u.nombre AS autor FROM cartera_gestiones g
         LEFT JOIN usuarios u ON u.id = g.usuarioId
        WHERE g.facturaNumero = ? AND g.empresa = ? ORDER BY g.id DESC`,
      [facturaNumero, empresa],
    );
    return rows.map(mapearGestion);
  },

  /** Anota una gestion de cobro (llamada, correo) y, si la hay, la fecha que prometio el cliente. */
  async agregarGestion(d: Record<string, unknown>, usuarioId: number | null) {
    const facturaNumero = String(d.facturaNumero ?? "").trim();
    const empresa = String(d.empresa ?? "").trim();
    const texto = String(d.texto ?? "").trim();
    if (!facturaNumero || !empresa) throw new ErrorCuadro("Falta la factura.");
    if (!texto) throw new ErrorCuadro("Escribe que se hablo con el cliente.");
    const compromiso = d.compromisoPago ? String(d.compromisoPago).slice(0, 10) : null;
    if (compromiso && !/^\d{4}-\d{2}-\d{2}$/.test(compromiso)) throw new ErrorCuadro("La fecha de compromiso no es valida.");
    await pool.query("INSERT INTO cartera_gestiones (facturaNumero, empresa, texto, compromisoPago, usuarioId) VALUES (?, ?, ?, ?, ?)", [
      facturaNumero,
      empresa,
      texto.slice(0, 1000),
      compromiso,
      usuarioId,
    ]);
  },

  /**
   * Registra el pago de una factura: pone la fecha de pago en todos sus
   * viajes que aun no la tenian. Devuelve cuantos viajes quedaron pagados.
   */
  async registrarPago(d: Record<string, unknown>): Promise<number> {
    const facturaNumero = String(d.facturaNumero ?? "").trim();
    const empresa = String(d.empresa ?? "").trim();
    const fecha = String(d.fecha ?? "").slice(0, 10);
    if (!facturaNumero || !empresa) throw new ErrorCuadro("Falta la factura.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorCuadro("Escribe la fecha en que pago el cliente.");
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE cuadro_viajes SET facturaFechaPago = ?
        WHERE facturaNumero = ? AND empresa = ? AND facturaFechaPago IS NULL AND anulado = 0`,
      [fecha, facturaNumero, empresa],
    );
    // La factura completa pagada: lo que quedaba del anticipo por cobrar de sus viajes tambien (no los del Zorro: ese va a la bomba).
    await pool.query(
      `UPDATE cuadro_viajes SET anticipoEmpresaFechaPago = ?
        WHERE facturaNumero = ? AND empresa = ? AND anulado = 0 AND anticipoEmpresa > 0 AND anticipoEmpresaFechaPago IS NULL
          AND anticipoEmpresaNoAplica = 0 AND NOT (empresa REGEXP ?)`,
      [fecha, facturaNumero, empresa, CLIENTES_ZORRO.source],
    );
    // Si es un saldo sin viaje, queda pagado el saldo.
    const [saldo] = await pool.query<ResultSetHeader>("UPDATE cartera_saldos SET fechaPago = ? WHERE facturaNumero = ? AND empresa = ? AND fechaPago IS NULL", [
      fecha,
      facturaNumero,
      empresa,
    ]);
    return res.affectedRows + saldo.affectedRows;
  },

  /** Alertas de la campana de seguimiento: papeles, facturacion y cartera. */
  async alertas() {
    const hoy = hoyColombia();
    const [filas, plazos, gestiones, saldos, anticipos, anuladas] = await Promise.all([
      cuadro.listar(),
      this.plazos(),
      this.ultimasGestiones(),
      this.saldosPendientes(),
      this.anticiposCliente(),
      this.facturasConNotaCredito(),
    ]);
    const facturas = agruparCartera(filas, new Map(plazos.map((p) => [p.empresa, p.diasCredito])), gestiones, hoy, {
      saldos,
      anticipos,
      anuladas,
    });
    const alertas = alertasDe(filas, facturas, hoy, SEGUIMIENTO_DESDE);
    // Facturas de la bomba por pagar (con fecha de vencimiento).
    for (const r of await relacionesBomba.listar()) {
      const a = alertaFacturaBomba(r, hoy);
      if (a) alertas.push({ tipo: "BOMBA", nivel: a.nivel, titulo: `Factura de la bomba ${r.numero}`, motivos: a.motivos, facturaNumero: r.numero });
    }
    // Manifiestos impresos de contingencia: reintentar hasta tener el oficial.
    for (const v of await contingencia.pendientes()) alertas.push(alertaContingencia(v));
    // Las urgentes primero (las de la bomba entran al final).
    alertas.sort((a, b) => (a.nivel === b.nivel ? 0 : a.nivel === "urgente" ? -1 : 1));
    return {
      hoy,
      urgentes: alertas.filter((a) => a.nivel === "urgente").length,
      alertas,
    };
  },
};

/** Nombre de cada estado de papeles para las notas (igual que en pantalla). */
const ETIQUETA_PAPELES: Record<EstadoPapeles, string> = {
  EN_RUTA: "en ruta",
  DESCARGADO: "ya descargo",
  CONDUCTOR: "con el conductor",
  PARQUEADERO: "en el parqueadero",
  OFICINA: "donde Don Alexander",
  RADICADO: "listos para facturar",
  RADICADOS: "radicados",
};

/** Fila de cartera_gestiones -> GestionCobro. */
function mapearGestion(r: RowDataPacket): GestionCobro {
  return {
    id: r.id,
    facturaNumero: r.facturaNumero,
    empresa: r.empresa,
    texto: r.texto,
    compromisoPago: dia(r.compromisoPago),
    autor: r.autor ?? null,
    creadaEn: new Date(r.creadaEn).toISOString(),
  };
}
