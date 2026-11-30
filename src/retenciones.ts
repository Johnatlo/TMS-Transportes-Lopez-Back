/**
 * Reglas de Cuentas por pagar sin base de datos (se prueban aparte en
 * retenciones.test.ts): retenciones de una factura de proveedor, su saldo,
 * su estado y la edad de la deuda.
 *
 * Una factura de proveedor se lee de dos maneras:
 * - El gasto (lo que carga el carro o la empresa): el total de la factura,
 *   subtotal + IVA. La retencion no es un descuento: es plata del proveedor
 *   que se le debe a la DIAN (o al municipio).
 * - La cuenta por pagar (lo que se le gira al proveedor): el total menos las
 *   retenciones.
 *
 * Retenciones (las dos empresas son agentes de retencion):
 * - Retefuente: tarifa del concepto sobre el subtotal SIN IVA, solo si el
 *   subtotal llega a la base minima del concepto. Al autorretenedor no se le
 *   practica.
 * - ReteIVA: tarifa (15%) sobre el IVA, si el concepto la lleva, el
 *   proveedor es responsable de IVA y el subtotal llega a la base minima.
 * - ReteICA: tarifa por mil del concepto sobre el subtotal, si el proveedor
 *   la lleva y el subtotal llega a la base minima de ICA del concepto.
 * Los valores se redondean al peso. Se pueden cambiar a mano en la factura.
 */

/** Concepto de retencion (compras, servicios, honorarios...). */
export interface ConceptoRetencion {
  id: number;
  nombre: string;
  /** Retefuente en porcentaje (2.5 = 2,5 %). */
  tarifaRetefuente: number;
  /** Subtotal (sin IVA) desde el que se retiene la fuente y el IVA. */
  baseMinima: number;
  /** ReteIVA en porcentaje del IVA (15). */
  tarifaReteIva: number;
  aplicaReteIva: boolean;
  /** ReteICA por mil (9.66 = 9,66 por mil). */
  tarifaReteIca: number;
  /** Subtotal (sin IVA) desde el que se retiene el ICA. */
  baseMinimaIca: number;
  activo: boolean;
}

/** Lo del proveedor que cambia las retenciones. */
export interface ProveedorRetencion {
  responsableIva: boolean;
  autorretenedor: boolean;
  aplicaReteIca: boolean;
}

/** Retenciones calculadas de una factura, con por que cada una quedo asi. */
export interface CalculoRetenciones {
  retefuente: number;
  reteiva: number;
  reteica: number;
  /** Explicacion corta de cada retencion (para mostrar debajo del valor). */
  motivos: { retefuente: string; reteiva: string; reteica: string };
}

/** Pesos con puntos de miles (sin decimales), para los motivos. */
const pesos = (n: number) => `$ ${Math.round(n).toLocaleString("es-CO")}`;

/** Retenciones de una factura segun el concepto y el proveedor. */
export function calcularRetenciones(subtotal: number, iva: number, concepto: ConceptoRetencion | null, proveedor: ProveedorRetencion): CalculoRetenciones {
  if (!concepto) return { retefuente: 0, reteiva: 0, reteica: 0, motivos: { retefuente: "Sin concepto", reteiva: "Sin concepto", reteica: "Sin concepto" } };
  const llegaBase = subtotal >= concepto.baseMinima;
  const bajoBase = `El subtotal no llega a la base de ${pesos(concepto.baseMinima)}`;

  let retefuente = 0;
  let mFuente: string;
  if (proveedor.autorretenedor) mFuente = "Autorretenedor: no se le retiene";
  else if (concepto.tarifaRetefuente <= 0) mFuente = "El concepto no lleva retefuente";
  else if (!llegaBase) mFuente = bajoBase;
  else {
    retefuente = Math.round((subtotal * concepto.tarifaRetefuente) / 100);
    mFuente = `${concepto.tarifaRetefuente} % de ${pesos(subtotal)}`;
  }

  let reteiva = 0;
  let mIva: string;
  if (!concepto.aplicaReteIva || concepto.tarifaReteIva <= 0) mIva = "El concepto no lleva ReteIVA";
  else if (!proveedor.responsableIva) mIva = "El proveedor no es responsable de IVA";
  else if (iva <= 0) mIva = "La factura no tiene IVA";
  else if (!llegaBase) mIva = bajoBase;
  else {
    reteiva = Math.round((iva * concepto.tarifaReteIva) / 100);
    mIva = `${concepto.tarifaReteIva} % del IVA`;
  }

  let reteica = 0;
  let mIca: string;
  if (!proveedor.aplicaReteIca) mIca = "Al proveedor no se le retiene ICA";
  else if (concepto.tarifaReteIca <= 0) mIca = "El concepto no tiene tarifa de ReteICA";
  else if (subtotal < concepto.baseMinimaIca) mIca = `El subtotal no llega a la base de ${pesos(concepto.baseMinimaIca)}`;
  else {
    reteica = Math.round((subtotal * concepto.tarifaReteIca) / 1000);
    mIca = `${concepto.tarifaReteIca} por mil de ${pesos(subtotal)}`;
  }

  return { retefuente, reteiva, reteica, motivos: { retefuente: mFuente, reteiva: mIva, reteica: mIca } };
}

/** Valores de una factura: total (el gasto) y neto (lo que se le paga al proveedor). */
export function valoresFactura(f: { subtotal: number; iva: number; retefuente: number; reteiva: number; reteica: number }): { total: number; neto: number } {
  const total = f.subtotal + f.iva;
  return { total, neto: total - f.retefuente - f.reteiva - f.reteica };
}

/** Estado de una factura de proveedor. */
export type EstadoFactura = "ANULADA" | "PAGADA" | "VENCIDA" | "PARCIAL" | "PENDIENTE";

/** Estado segun lo pagado y el vencimiento. */
export function estadoFactura(f: { anulada: boolean; neto: number; pagado: number; vencimiento: string }, hoy: string): EstadoFactura {
  if (f.anulada) return "ANULADA";
  if (f.neto - f.pagado <= 0) return "PAGADA";
  if (f.vencimiento < hoy) return "VENCIDA";
  return f.pagado > 0 ? "PARCIAL" : "PENDIENTE";
}

/** Tramo de edad de una deuda, como en los reportes de cartera de proveedores. */
export type EdadDeuda = "POR_VENCER" | "D1_30" | "D31_60" | "D61_90" | "MAS_90";
export const EDADES: Array<{ id: EdadDeuda; nombre: string }> = [
  { id: "POR_VENCER", nombre: "Por vencer" },
  { id: "D1_30", nombre: "1 a 30 dias" },
  { id: "D31_60", nombre: "31 a 60 dias" },
  { id: "D61_90", nombre: "61 a 90 dias" },
  { id: "MAS_90", nombre: "Mas de 90 dias" },
];

/** Dias entre dos fechas "AAAA-MM-DD" (b - a). */
export const diasEntreFechas = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/** Tramo de edad segun los dias de vencida (0 o menos: por vencer). */
export function edadDeuda(vencimiento: string, hoy: string): EdadDeuda {
  const dias = diasEntreFechas(vencimiento, hoy);
  if (dias <= 0) return "POR_VENCER";
  if (dias <= 30) return "D1_30";
  if (dias <= 60) return "D31_60";
  if (dias <= 90) return "D61_90";
  return "MAS_90";
}

/** Vencimiento: la fecha de la factura mas los dias de credito. */
export function vencimientoDe(fecha: string, diasCredito: number): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(0, Math.round(diasCredito)));
  return d.toISOString().slice(0, 10);
}

/**
 * Reparte un pago entre facturas, de la que vence primero a la ultima, sin
 * pasarse del saldo de cada una. Devuelve lo aplicado a cada factura y lo que
 * sobro (si el pago es mayor que la deuda).
 */
export function aplicarPago(
  valor: number,
  facturas: ReadonlyArray<{ id: number; vencimiento: string; saldo: number }>,
): { aplicado: Array<{ id: number; valor: number }>; sobrante: number } {
  let resta = Math.round(valor);
  const aplicado: Array<{ id: number; valor: number }> = [];
  for (const f of [...facturas].sort((a, b) => a.vencimiento.localeCompare(b.vencimiento) || a.id - b.id)) {
    if (resta <= 0) break;
    const v = Math.min(resta, Math.round(f.saldo));
    if (v <= 0) continue;
    aplicado.push({ id: f.id, valor: v });
    resta -= v;
  }
  return { aplicado, sobrante: resta };
}
