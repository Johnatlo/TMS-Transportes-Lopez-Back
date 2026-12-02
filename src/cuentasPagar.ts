/**
 * Cuentas por pagar (fase 1): proveedores, conceptos de retencion, facturas
 * de proveedor y pagos. Las reglas sin base de datos estan en retenciones.ts.
 *
 * - Toda factura de proveedor pasa por aqui, de credito o de contado (la de
 *   contado se registra y se paga en el mismo paso).
 * - Cada factura crea su gasto en el libro (origen PROVEEDOR) por el
 *   TOTAL (subtotal + IVA), con su reparto a vehiculos, socios o la empresa.
 *   Ese gasto se cambia o se anula desde la factura, no desde el libro.
 * - Al proveedor se le debe el neto: total menos retefuente, ReteIVA y
 *   ReteICA. Las retenciones se calculan con el concepto y el proveedor (ver
 *   retenciones.ts) y se pueden cambiar a mano.
 * - Un pago (comprobante de egreso) abona a una o varias facturas del mismo
 *   proveedor y empresa, sin pasarse del saldo. Cuando una factura queda en
 *   cero, su gasto toma la fecha del ultimo pago (flujo de caja); si se anula
 *   un pago, vuelve a quedar por pagar. Sin datos bancarios: solo la forma de
 *   pago y una referencia.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db";
import { dia, ErrorCuadro, hoyColombia } from "./cuadro";
import { CATEGORIAS, EMPRESAS, gastos } from "./gastos";
import type { Categoria } from "./gastos";
import { aplicarPago, calcularRetenciones, diasEntreFechas, edadDeuda, estadoFactura, valoresFactura, vencimientoDe } from "./retenciones";
import type { ConceptoRetencion, EdadDeuda, EstadoFactura } from "./retenciones";
import type { EmpresaVehiculo } from "./roles";

/** Proveedor con lo que se le debe. */
export interface Proveedor {
  id: number;
  nit: string;
  nombre: string;
  responsableIva: boolean;
  autorretenedor: boolean;
  aplicaReteIca: boolean;
  conceptoId: number | null;
  diasCredito: number;
  contacto: string | null;
  telefono: string | null;
  correo: string | null;
  activo: boolean;
  /** Facturas con saldo y cuanto se le debe en total. */
  facturasPendientes: number;
  saldo: number;
}

/** Forma de un pago (sin datos bancarios). */
export type FormaPago = "TRANSFERENCIA" | "EFECTIVO" | "CHEQUE" | "OTRO";
export const FORMAS_PAGO: FormaPago[] = ["TRANSFERENCIA", "EFECTIVO", "CHEQUE", "OTRO"];

/** Factura de proveedor con su saldo, estado y pagos. */
export interface FacturaProveedor {
  id: number;
  empresa: EmpresaVehiculo;
  proveedorId: number;
  proveedor: string;
  nit: string;
  numero: string;
  fecha: string;
  vencimiento: string;
  conceptoId: number | null;
  concepto: string | null;
  subtotal: number;
  iva: number;
  /** Subtotal + IVA: lo que va al gasto. */
  total: number;
  retefuente: number;
  reteiva: number;
  reteica: number;
  /** Las retenciones se escribieron a mano (no se recalculan). */
  retencionesManual: boolean;
  /** Total menos retenciones: lo que se le paga al proveedor. */
  neto: number;
  pagado: number;
  saldo: number;
  estado: EstadoFactura;
  edad: EdadDeuda;
  /** Dias de vencida (negativo: faltan para vencer). */
  diasVencida: number;
  descripcion: string;
  gastoId: number | null;
  soporteUrl: string | null;
  anulada: boolean;
  /** De contado (se pago al registrarla) o a credito. */
  contado: boolean;
  creadoPor: string | null;
  creadoEn: string;
  pagos: Array<{ pagoId: number; fecha: string; forma: FormaPago; referencia: string | null; valor: number }>;
  /** Su gasto: categoria, a quien se reparte y como se causa (para editar la factura). */
  gasto: { categoria: string; destinos: unknown[]; forma: string; causaDesde: string; causaCuotas: number; periodicidad: string } | null;
}

/** Pago a un proveedor (comprobante de egreso) y a que facturas se aplico. */
export interface PagoProveedor {
  id: number;
  empresa: EmpresaVehiculo;
  proveedorId: number;
  proveedor: string;
  fecha: string;
  forma: FormaPago;
  referencia: string | null;
  valor: number;
  nota: string | null;
  anulado: boolean;
  creadoPor: string | null;
  facturas: Array<{ facturaId: number; numero: string; valor: number }>;
}

/** Texto recortado, o null si queda vacio. */
const texto = (v: unknown, max: number) =>
  String(v ?? "")
    .trim()
    .slice(0, max) || null;
/** Pesos con dos decimales como maximo. */
const plata = (v: unknown) => Math.round(Number(v) * 100) / 100;
/** Si/no que llega del navegador. */
const si = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/** Fecha "AAAA-MM-DD" valida o error con el nombre del campo. */
function fechaDe(v: unknown, campo: string): string {
  const f = String(v ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || Number.isNaN(Date.parse(`${f}T12:00:00Z`))) throw new ErrorCuadro(`Escribe ${campo}.`);
  return f;
}

/** Valor en pesos mayor o igual que cero (o error). */
function valorDe(v: unknown, campo: string, { positivo = false } = {}): number {
  const n = v === "" || v === null || v === undefined ? 0 : Number(v);
  if (!Number.isFinite(n) || n < 0 || (positivo && n <= 0)) throw new ErrorCuadro(`Escribe ${campo}${positivo ? " (mayor que cero)" : ""}.`);
  return plata(n);
}

/** Ejecuta en una transaccion. */
async function enTransaccion<T>(fn: (con: PoolConnection) => Promise<T>): Promise<T> {
  const con = await pool.getConnection();
  try {
    await con.beginTransaction();
    const r = await fn(con);
    await con.commit();
    return r;
  } catch (exc) {
    await con.rollback();
    throw exc;
  } finally {
    con.release();
  }
}

/** Concepto de la base al tipo. */
const aConcepto = (r: RowDataPacket): ConceptoRetencion => ({
  id: r.id,
  nombre: r.nombre,
  tarifaRetefuente: Number(r.tarifaRetefuente),
  baseMinima: Number(r.baseMinima),
  tarifaReteIva: Number(r.tarifaReteIva),
  aplicaReteIva: !!r.aplicaReteIva,
  tarifaReteIca: Number(r.tarifaReteIca),
  baseMinimaIca: Number(r.baseMinimaIca),
  activo: !!r.activo,
});

/** Lo pagado (pagos no anulados) de cada factura, como subconsulta. */
const SQL_PAGADO = `(SELECT COALESCE(SUM(pf.valor), 0) FROM pagos_proveedor_facturas pf
                      JOIN pagos_proveedor p ON p.id = pf.pagoId AND p.anulado = 0 WHERE pf.facturaId = f.id)`;

/**
 * Valida un pago y decide a que facturas abona: con aplicaciones ({ facturaId,
 * valor }) las revisa contra el saldo; con solo el valor abona primero a la
 * que vence antes. Bloquea las facturas del proveedor (dos pagos al tiempo no
 * pasan del saldo). sinPagoId: al corregir un pago, su propio abono no cuenta
 * como pagado.
 */
async function prepararPago(con: PoolConnection, d: Record<string, unknown>, empresa: EmpresaVehiculo, proveedorId: number, sinPagoId: number | null) {
  const fecha = fechaDe(d.fecha, "la fecha en que se hizo el pago");
  const forma = (FORMAS_PAGO.includes(d.forma as FormaPago) ? d.forma : "TRANSFERENCIA") as FormaPago;
  const pedidas = Array.isArray(d.aplicaciones)
    ? (d.aplicaciones as Array<Record<string, unknown>>)
        .map((a) => ({ facturaId: Number(a.facturaId), valor: valorDe(a.valor, "el valor de cada abono") }))
        .filter((a) => a.valor > 0)
    : null;
  const [abiertas] = await con.query<RowDataPacket[]>(
    `SELECT f.id, f.numero, f.fecha, f.vencimiento, f.subtotal + f.iva - f.retefuente - f.reteiva - f.reteica -
            (SELECT COALESCE(SUM(pf.valor), 0) FROM pagos_proveedor_facturas pf
               JOIN pagos_proveedor p ON p.id = pf.pagoId AND p.anulado = 0 AND p.id <> ? WHERE pf.facturaId = f.id) AS saldo
       FROM facturas_proveedor f WHERE f.proveedorId = ? AND f.empresa = ? AND f.anulada = 0 FOR UPDATE`,
    [sinPagoId ?? 0, proveedorId, empresa],
  );
  const saldos = abiertas.map((f) => ({
    id: f.id as number,
    numero: f.numero as string,
    vencimiento: dia(f.vencimiento)!,
    fecha: dia(f.fecha)!,
    saldo: Number(f.saldo),
  }));
  let aplicaciones: Array<{ facturaId: number; valor: number }>;
  if (pedidas) {
    for (const a of pedidas) {
      const f = saldos.find((s) => s.id === a.facturaId);
      if (!f) throw new ErrorCuadro("Una de las facturas no es de ese proveedor y empresa, o esta anulada.");
      if (a.valor > plata(f.saldo))
        throw new ErrorCuadro(`A la factura ${f.numero} le quedan ${f.saldo.toLocaleString("es-CO")}: el abono no puede ser mayor.`);
    }
    aplicaciones = pedidas;
  } else {
    const valor = valorDe(d.valor, "el valor del pago", { positivo: true });
    const r = aplicarPago(
      valor,
      saldos.filter((s) => s.saldo > 0),
    );
    if (r.sobrante > 0) throw new ErrorCuadro(`El pago es mayor que lo que se le debe a este proveedor (sobran ${r.sobrante.toLocaleString("es-CO")}).`);
    aplicaciones = r.aplicado.map((a) => ({ facturaId: a.id, valor: a.valor }));
  }
  if (!aplicaciones.length) throw new ErrorCuadro("Elige a que facturas abona el pago.");
  if (new Set(aplicaciones.map((a) => a.facturaId)).size !== aplicaciones.length) throw new ErrorCuadro("Una factura aparece dos veces en el pago.");
  const antes = aplicaciones.map((a) => saldos.find((s) => s.id === a.facturaId)!).find((f) => f.fecha > fecha);
  if (antes) throw new ErrorCuadro(`El pago no puede ser antes de la factura ${antes.numero} (${antes.fecha.split("-").reverse().join("/")}).`);
  return {
    fecha,
    forma,
    referencia: texto(d.referencia, 60),
    nota: texto(d.nota, 300),
    aplicaciones,
    total: plata(aplicaciones.reduce((s, a) => s + a.valor, 0)),
  };
}

/** Cuentas por pagar: proveedores, conceptos de retencion, facturas y pagos. */
export const cuentasPagar = {
  /** Conceptos de retencion (los inactivos al final). */
  async conceptos(): Promise<ConceptoRetencion[]> {
    const [filas] = await pool.query<RowDataPacket[]>("SELECT * FROM conceptos_retencion ORDER BY activo DESC, nombre");
    return filas.map(aConcepto);
  },

  /** Crea o cambia un concepto. Cambiarlo no toca las facturas ya registradas. */
  async guardarConcepto(d: Record<string, unknown>, id?: number): Promise<number> {
    const nombre = texto(d.nombre, 80);
    if (!nombre) throw new ErrorCuadro("Escribe el nombre del concepto.");
    const tarifaRetefuente = valorDe(d.tarifaRetefuente, "la tarifa de retefuente");
    const tarifaReteIva = valorDe(d.tarifaReteIva ?? 15, "la tarifa de ReteIVA");
    const tarifaReteIca = valorDe(d.tarifaReteIca, "la tarifa de ReteICA");
    if (tarifaRetefuente > 100 || tarifaReteIva > 100) throw new ErrorCuadro("Un porcentaje no pasa de 100.");
    if (tarifaReteIca > 1000) throw new ErrorCuadro("La tarifa de ReteICA es por mil: no pasa de 1000.");
    const valores = [
      nombre,
      tarifaRetefuente,
      valorDe(d.baseMinima, "la base minima"),
      tarifaReteIva,
      si(d.aplicaReteIva) ? 1 : 0,
      tarifaReteIca,
      valorDe(d.baseMinimaIca, "la base minima de ReteICA"),
      d.activo === undefined || si(d.activo) ? 1 : 0,
    ];
    if (id) {
      await pool.query(
        `UPDATE conceptos_retencion SET nombre = ?, tarifaRetefuente = ?, baseMinima = ?, tarifaReteIva = ?, aplicaReteIva = ?,
                tarifaReteIca = ?, baseMinimaIca = ?, activo = ? WHERE id = ?`,
        [...valores, id],
      );
      return id;
    }
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO conceptos_retencion (nombre, tarifaRetefuente, baseMinima, tarifaReteIva, aplicaReteIva, tarifaReteIca, baseMinimaIca, activo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      valores,
    );
    return res.insertId;
  },

  /** Proveedores con lo que se les debe. */
  async proveedores(filtro: { id?: number } = {}): Promise<Proveedor[]> {
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT pr.*,
              (SELECT COUNT(*) FROM facturas_proveedor f WHERE f.proveedorId = pr.id AND f.anulada = 0
                  AND f.subtotal + f.iva - f.retefuente - f.reteiva - f.reteica - ${SQL_PAGADO} > 0) AS facturasPendientes,
              (SELECT COALESCE(SUM(f.subtotal + f.iva - f.retefuente - f.reteiva - f.reteica - ${SQL_PAGADO}), 0)
                 FROM facturas_proveedor f WHERE f.proveedorId = pr.id AND f.anulada = 0) AS saldo
         FROM proveedores pr ${filtro.id ? "WHERE pr.id = ?" : ""} ORDER BY pr.activo DESC, pr.nombre`,
      filtro.id ? [filtro.id] : [],
    );
    return filas.map((r) => ({
      id: r.id,
      nit: r.nit,
      nombre: r.nombre,
      responsableIva: !!r.responsableIva,
      autorretenedor: !!r.autorretenedor,
      aplicaReteIca: !!r.aplicaReteIca,
      conceptoId: r.conceptoId ?? null,
      diasCredito: Number(r.diasCredito),
      contacto: r.contacto ?? null,
      telefono: r.telefono ?? null,
      correo: r.correo ?? null,
      activo: !!r.activo,
      facturasPendientes: Number(r.facturasPendientes),
      saldo: Number(r.saldo),
    }));
  },

  /** Crea o cambia un proveedor (el NIT no se repite). */
  async guardarProveedor(d: Record<string, unknown>, id?: number): Promise<number> {
    const nit = String(d.nit ?? "")
      .replace(/[^0-9-]/g, "")
      .slice(0, 20);
    if (!/\d{5,}/.test(nit)) throw new ErrorCuadro("Escribe el NIT o la cedula del proveedor.");
    const nombre = texto(d.nombre, 150);
    if (!nombre) throw new ErrorCuadro("Escribe el nombre del proveedor.");
    const diasCredito = d.diasCredito === "" || d.diasCredito === undefined || d.diasCredito === null ? 30 : Number(d.diasCredito);
    if (!Number.isInteger(diasCredito) || diasCredito < 0 || diasCredito > 365) throw new ErrorCuadro("Los dias de credito van de 0 a 365.");
    const conceptoId = d.conceptoId ? Number(d.conceptoId) : null;
    const [[repetido]] = await pool.query<RowDataPacket[]>("SELECT id, nombre FROM proveedores WHERE nit = ? AND id <> ?", [nit, id ?? 0]);
    if (repetido) throw new ErrorCuadro(`Ya hay un proveedor con ese NIT: ${repetido.nombre}.`);
    const valores = [
      nit,
      nombre,
      d.responsableIva === undefined || si(d.responsableIva) ? 1 : 0,
      si(d.autorretenedor) ? 1 : 0,
      d.aplicaReteIca === undefined || si(d.aplicaReteIca) ? 1 : 0,
      conceptoId,
      diasCredito,
      texto(d.contacto, 100),
      texto(d.telefono, 30),
      texto(d.correo, 120),
      d.activo === undefined || si(d.activo) ? 1 : 0,
    ];
    if (id) {
      await pool.query(
        `UPDATE proveedores SET nit = ?, nombre = ?, responsableIva = ?, autorretenedor = ?, aplicaReteIca = ?, conceptoId = ?, diasCredito = ?,
                contacto = ?, telefono = ?, correo = ?, activo = ? WHERE id = ?`,
        [...valores, id],
      );
      return id;
    }
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO proveedores (nit, nombre, responsableIva, autorretenedor, aplicaReteIca, conceptoId, diasCredito, contacto, telefono, correo, activo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      valores,
    );
    return res.insertId;
  },

  /** Facturas de proveedor con su saldo y sus pagos, las mas recientes primero. */
  async facturas(filtro: { id?: number; ids?: number[] } = {}): Promise<FacturaProveedor[]> {
    const donde = filtro.id ? "WHERE f.id = ?" : filtro.ids ? "WHERE f.id IN (?)" : "";
    if (filtro.ids && !filtro.ids.length) return [];
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT f.*, pr.nombre AS proveedor, pr.nit, c.nombre AS concepto, u.nombre AS creadoPor, ${SQL_PAGADO} AS pagado,
              g.categoria AS gCategoria, g.destinos AS gDestinos, g.forma AS gForma, g.causaDesde AS gCausaDesde, g.causaCuotas AS gCuotas,
              g.periodicidad AS gPeriodicidad, g.tipoFactura AS gTipoFactura
         FROM facturas_proveedor f
         LEFT JOIN gastos g ON g.id = f.gastoId
         JOIN proveedores pr ON pr.id = f.proveedorId
         LEFT JOIN conceptos_retencion c ON c.id = f.conceptoId
         LEFT JOIN usuarios u ON u.id = f.creadoPorId
        ${donde} ORDER BY f.fecha DESC, f.id DESC`,
      filtro.id ? [filtro.id] : filtro.ids ? [filtro.ids] : [],
    );
    if (!filas.length) return [];
    const [pagos] = await pool.query<RowDataPacket[]>(
      `SELECT pf.facturaId, p.id AS pagoId, p.fecha, p.forma, p.referencia, pf.valor
         FROM pagos_proveedor_facturas pf JOIN pagos_proveedor p ON p.id = pf.pagoId AND p.anulado = 0
        WHERE pf.facturaId IN (?) ORDER BY p.fecha, p.id`,
      [filas.map((f) => f.id)],
    );
    const hoy = hoyColombia();
    return filas.map((f) => {
      const montos = {
        subtotal: Number(f.subtotal),
        iva: Number(f.iva),
        retefuente: Number(f.retefuente),
        reteiva: Number(f.reteiva),
        reteica: Number(f.reteica),
      };
      const { total, neto } = valoresFactura(montos);
      const pagado = Number(f.pagado);
      const vencimiento = dia(f.vencimiento)!;
      return {
        id: f.id,
        empresa: f.empresa,
        proveedorId: f.proveedorId,
        proveedor: f.proveedor,
        nit: f.nit,
        numero: f.numero,
        fecha: dia(f.fecha)!,
        vencimiento,
        conceptoId: f.conceptoId ?? null,
        concepto: f.concepto ?? null,
        ...montos,
        total,
        retencionesManual: !!f.retencionesManual,
        neto,
        pagado,
        saldo: plata(neto - pagado),
        estado: estadoFactura({ anulada: !!f.anulada, neto, pagado, vencimiento }, hoy),
        edad: edadDeuda(vencimiento, hoy),
        diasVencida: diasEntreFechas(vencimiento, hoy),
        descripcion: f.descripcion,
        gastoId: f.gastoId ?? null,
        soporteUrl: f.soporteUrl ?? null,
        anulada: !!f.anulada,
        contado: f.gTipoFactura === "DEBITO",
        creadoPor: f.creadoPor ?? null,
        creadoEn: f.creadoEn instanceof Date ? f.creadoEn.toISOString() : String(f.creadoEn),
        pagos: pagos
          .filter((p) => p.facturaId === f.id)
          .map((p) => ({ pagoId: p.pagoId, fecha: dia(p.fecha)!, forma: p.forma, referencia: p.referencia ?? null, valor: Number(p.valor) })),
        gasto: f.gCategoria
          ? {
              categoria: f.gCategoria,
              destinos: typeof f.gDestinos === "string" ? JSON.parse(f.gDestinos) : (f.gDestinos ?? []),
              forma: f.gForma ?? "UNICO",
              causaDesde: dia(f.gCausaDesde)!,
              causaCuotas: Number(f.gCuotas),
              periodicidad: f.gPeriodicidad ?? "MENSUAL",
            }
          : null,
      };
    });
  },

  /**
   * Valida la factura y calcula sus retenciones (salvo que vengan a mano).
   * Devuelve las columnas de la factura y los datos del gasto que crea.
   */
  async leerFactura(d: Record<string, unknown>, id?: number) {
    const empresa = String(d.empresa ?? "") as EmpresaVehiculo;
    if (!EMPRESAS.includes(empresa)) throw new ErrorCuadro("Elige la empresa: Transportes Lopez o Transportes M&C.");
    const [proveedor] = await this.proveedores({ id: Number(d.proveedorId) || -1 });
    if (!proveedor) throw new ErrorCuadro("Elige el proveedor.");
    const numero = texto(d.numero, 40);
    if (!numero) throw new ErrorCuadro("Escribe el numero de la factura.");
    const [[repetida]] = await pool.query<RowDataPacket[]>(
      "SELECT id FROM facturas_proveedor WHERE proveedorId = ? AND empresa = ? AND numero = ? AND anulada = 0 AND id <> ?",
      [proveedor.id, empresa, numero, id ?? 0],
    );
    if (repetida) throw new ErrorCuadro(`La factura ${numero} de ${proveedor.nombre} ya esta registrada.`);
    const fecha = fechaDe(d.fecha, "la fecha de la factura");
    const vencimiento = d.vencimiento ? fechaDe(d.vencimiento, "el vencimiento") : vencimientoDe(fecha, proveedor.diasCredito);
    if (vencimiento < fecha) throw new ErrorCuadro("El vencimiento no puede ser antes de la fecha de la factura.");
    const subtotal = valorDe(d.subtotal, "el subtotal (sin IVA)", { positivo: true });
    const iva = valorDe(d.iva, "el IVA");
    const conceptoId = d.conceptoId ? Number(d.conceptoId) : proveedor.conceptoId;
    const concepto = conceptoId ? (await this.conceptos()).find((c) => c.id === conceptoId) : null;
    if (conceptoId && !concepto) throw new ErrorCuadro("Ese concepto de retencion no existe.");
    const manual = si(d.retencionesManual);
    const calc = calcularRetenciones(subtotal, iva, concepto ?? null, proveedor);
    const ret = manual
      ? { retefuente: valorDe(d.retefuente, "la retefuente"), reteiva: valorDe(d.reteiva, "el ReteIVA"), reteica: valorDe(d.reteica, "el ReteICA") }
      : { retefuente: calc.retefuente, reteiva: calc.reteiva, reteica: calc.reteica };
    const { total, neto } = valoresFactura({ subtotal, iva, ...ret });
    if (neto < 0) throw new ErrorCuadro("Las retenciones no pueden ser mayores que la factura.");
    const descripcion = texto(d.descripcion, 300) ?? `Factura ${numero} ${proveedor.nombre}`;
    const categoria = String(d.categoria ?? "OTROS") as Categoria;
    if (!CATEGORIAS.includes(categoria)) throw new ErrorCuadro("Elige la categoria del gasto.");
    const forma = d.forma === "DIFERIDO" ? "DIFERIDO" : "UNICO";
    const soporteUrl = texto(d.soporteUrl, 500);
    const fila = {
      empresa,
      proveedorId: proveedor.id,
      numero,
      fecha,
      vencimiento,
      conceptoId: conceptoId ?? null,
      subtotal,
      iva,
      ...ret,
      manual,
      descripcion,
      soporteUrl,
    };
    // El gasto: el total de la factura, con su reparto.
    const gasto: Record<string, unknown> = {
      empresa,
      tipo: "GASTO",
      categoria,
      descripcion,
      monto: total,
      fechaPago: null,
      soporteUrl,
      forma,
      causaDesde: forma === "DIFERIDO" ? (d.causaDesde ?? fecha) : fecha,
      causaCuotas: forma === "DIFERIDO" ? d.causaCuotas : 1,
      periodicidad: d.periodicidad,
      proveedor: proveedor.nombre,
      numeroFactura: numero,
      tipoFactura: d.contado ? "DEBITO" : "CREDITO",
      destinos: d.destinos,
    };
    return { fila, gasto, neto, proveedor };
  },

  /**
   * Registra una factura y su gasto. De contado (pagoContado con fecha y
   * forma): queda pagada en el mismo paso. Con reemplazaGastoId, reemplaza un
   * gasto manual del libro (se anula). Devuelve el id.
   */
  async crearFactura(d: Record<string, unknown>, usuarioId: number | null, recurrente?: { recurrenteId: number; periodo: string }): Promise<number> {
    const contado = d.pagoContado && typeof d.pagoContado === "object" ? (d.pagoContado as Record<string, unknown>) : null;
    const { fila: f, gasto, neto } = await this.leerFactura({ ...d, contado: !!contado });
    // Pasar a Cuentas por pagar un gasto manual con proveedor: la factura lo reemplaza (el manual se anula).
    const reemplazaId = d.reemplazaGastoId ? Number(d.reemplazaGastoId) : null;
    if (reemplazaId) {
      const [viejo] = await gastos.listar({ id: reemplazaId });
      if (!viejo || viejo.anulado) throw new ErrorCuadro("El gasto que se pasa a Cuentas por pagar no existe o ya esta anulado.");
      if (viejo.origen !== "MANUAL") throw new ErrorCuadro("Solo un gasto registrado a mano se pasa a Cuentas por pagar.");
      if (viejo.empresa !== f.empresa) throw new ErrorCuadro("La factura debe ser de la misma empresa que el gasto que reemplaza.");
    }
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO facturas_proveedor (empresa, proveedorId, numero, fecha, vencimiento, conceptoId, subtotal, iva, retefuente, reteiva, reteica,
                                       retencionesManual, descripcion, soporteUrl, creadoPorId)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        f.empresa,
        f.proveedorId,
        f.numero,
        f.fecha,
        f.vencimiento,
        f.conceptoId,
        f.subtotal,
        f.iva,
        f.retefuente,
        f.reteiva,
        f.reteica,
        f.manual ? 1 : 0,
        f.descripcion,
        f.soporteUrl,
        usuarioId,
      ],
    );
    const id = res.insertId;
    try {
      const gastoId = await gastos.crear(gasto, usuarioId, {
        origen: "PROVEEDOR",
        creditoId: null,
        facturaProveedorId: id,
        recurrenteId: recurrente?.recurrenteId ?? null,
        periodo: recurrente?.periodo ?? null,
      });
      await pool.query("UPDATE facturas_proveedor SET gastoId = ? WHERE id = ?", [gastoId, id]);
      if (reemplazaId) await gastos.anular(reemplazaId);
      if (contado && neto > 0)
        await this.registrarPago(
          {
            empresa: f.empresa,
            proveedorId: f.proveedorId,
            fecha: contado.fecha ?? f.fecha,
            forma: contado.forma,
            referencia: contado.referencia,
            aplicaciones: [{ facturaId: id, valor: neto }],
          },
          usuarioId,
        );
    } catch (exc) {
      // Sin su gasto (mes cerrado, destinos mal) la factura no queda.
      const [[fac]] = await pool.query<RowDataPacket[]>("SELECT gastoId FROM facturas_proveedor WHERE id = ?", [id]);
      if (fac?.gastoId) await pool.query("DELETE FROM gastos WHERE id = ?", [fac.gastoId]);
      await pool.query("DELETE FROM facturas_proveedor WHERE id = ?", [id]);
      throw exc;
    }
    return id;
  },

  /** Cambia una factura y su gasto. El neto no puede quedar por debajo de lo ya pagado. */
  async actualizarFactura(id: number, d: Record<string, unknown>): Promise<void> {
    const [actual] = await this.facturas({ id });
    if (!actual) throw new ErrorCuadro("Esa factura no existe.");
    if (actual.anulada) throw new ErrorCuadro("Esa factura esta anulada.");
    const { fila: f, gasto, neto } = await this.leerFactura({ ...d, contado: false }, id);
    if (neto < actual.pagado)
      throw new ErrorCuadro(`Ya se le pagaron ${actual.pagado.toLocaleString("es-CO")}: el neto no puede quedar por debajo. Anula ese pago primero.`);
    if (f.proveedorId !== actual.proveedorId && actual.pagos.length) throw new ErrorCuadro("La factura ya tiene pagos: no se le puede cambiar el proveedor.");
    if (f.empresa !== actual.empresa && actual.pagos.length) throw new ErrorCuadro("La factura ya tiene pagos: no se le puede cambiar la empresa.");
    if (actual.gastoId) {
      // Contado o credito sigue como se registro.
      const [[g]] = await pool.query<RowDataPacket[]>("SELECT tipoFactura FROM gastos WHERE id = ?", [actual.gastoId]);
      await gastos.actualizar(actual.gastoId, { ...gasto, tipoFactura: g?.tipoFactura ?? "CREDITO" }, { desdeOrigen: true });
    }
    await pool.query(
      `UPDATE facturas_proveedor SET empresa = ?, proveedorId = ?, numero = ?, fecha = ?, vencimiento = ?, conceptoId = ?, subtotal = ?, iva = ?,
              retefuente = ?, reteiva = ?, reteica = ?, retencionesManual = ?, descripcion = ?, soporteUrl = ? WHERE id = ?`,
      [
        f.empresa,
        f.proveedorId,
        f.numero,
        f.fecha,
        f.vencimiento,
        f.conceptoId,
        f.subtotal,
        f.iva,
        f.retefuente,
        f.reteiva,
        f.reteica,
        f.manual ? 1 : 0,
        f.descripcion,
        f.soporteUrl,
        id,
      ],
    );
    await this.sincronizarGasto([id]);
  },

  /**
   * Cambia el subtotal de una factura sin pagos (el valor nuevo de un gasto
   * recurrente desde una fecha). Las retenciones se recalculan (salvo que
   * esten a mano). Con pagos no se toca.
   */
  async cambiarSubtotalSinPagos(id: number, subtotal: number): Promise<void> {
    const [f] = await this.facturas({ id });
    if (!f || f.anulada || f.pagos.length || !f.gasto) return;
    await this.actualizarFactura(id, {
      empresa: f.empresa,
      proveedorId: f.proveedorId,
      numero: f.numero,
      fecha: f.fecha,
      vencimiento: f.vencimiento,
      conceptoId: f.conceptoId,
      subtotal,
      iva: f.iva,
      retencionesManual: f.retencionesManual,
      retefuente: f.retefuente,
      reteiva: f.reteiva,
      reteica: f.reteica,
      descripcion: f.descripcion,
      soporteUrl: f.soporteUrl,
      categoria: f.gasto.categoria,
      destinos: f.gasto.destinos,
      forma: f.gasto.forma,
      causaDesde: f.gasto.causaDesde,
      causaCuotas: f.gasto.causaCuotas,
      periodicidad: f.gasto.periodicidad,
    });
  },

  /** Anula una factura sin pagos y su gasto (queda en el libro como anulado). */
  async anularFactura(id: number): Promise<void> {
    const [actual] = await this.facturas({ id });
    if (!actual || actual.anulada) return;
    if (actual.pagos.length) throw new ErrorCuadro("La factura tiene pagos: anulalos primero (en Pagos).");
    if (actual.gastoId) await gastos.anular(actual.gastoId, { desdeOrigen: true });
    await pool.query("UPDATE facturas_proveedor SET anulada = 1 WHERE id = ?", [id]);
  },

  /**
   * Elimina una factura del todo (no queda como anulada): borra su gasto del
   * libro (su mes debe estar abierto) y sus pagos. Un pago que tambien abona
   * a otras facturas no se borra: hay que anularlo o corregirlo primero.
   */
  async eliminarFactura(id: number): Promise<void> {
    const [actual] = await this.facturas({ id });
    if (!actual) throw new ErrorCuadro("Esa factura no existe.");
    const [aplicadas] = await pool.query<RowDataPacket[]>(
      `SELECT pf.pagoId, p.anulado, (SELECT COUNT(*) FROM pagos_proveedor_facturas o WHERE o.pagoId = pf.pagoId AND o.facturaId <> ?) AS otras
         FROM pagos_proveedor_facturas pf JOIN pagos_proveedor p ON p.id = pf.pagoId WHERE pf.facturaId = ?`,
      [id, id],
    );
    if (aplicadas.some((a) => !a.anulado && Number(a.otras) > 0))
      throw new ErrorCuadro("Un pago de esta factura tambien abona a otras facturas: anulalo o corrigelo primero (en Pagos).");
    if (actual.gastoId) await gastos.borrarGastoDeOrigen(actual.gastoId);
    await enTransaccion(async (con) => {
      const soloSuyos = aplicadas.filter((a) => Number(a.otras) === 0).map((a) => a.pagoId);
      await con.query("DELETE FROM pagos_proveedor_facturas WHERE facturaId = ?", [id]);
      if (soloSuyos.length) await con.query("DELETE FROM pagos_proveedor WHERE id IN (?)", [soloSuyos]);
      await con.query("DELETE FROM facturas_proveedor WHERE id = ?", [id]);
    });
  },

  /**
   * Registra un pago a un proveedor. Con aplicaciones ({ facturaId, valor }),
   * abona a esas facturas; con solo el valor, abona primero a la que vence
   * antes. Nunca deja una factura con saldo negativo. Devuelve el id.
   */
  async registrarPago(d: Record<string, unknown>, usuarioId: number | null): Promise<number> {
    const empresa = String(d.empresa ?? "") as EmpresaVehiculo;
    if (!EMPRESAS.includes(empresa)) throw new ErrorCuadro("Elige la empresa que paga.");
    const proveedorId = Number(d.proveedorId);
    const ids = await enTransaccion(async (con) => {
      const p = await prepararPago(con, d, empresa, proveedorId, null);
      const [res] = await con.query<ResultSetHeader>(
        "INSERT INTO pagos_proveedor (empresa, proveedorId, fecha, forma, referencia, valor, nota, creadoPorId) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [empresa, proveedorId, p.fecha, p.forma, p.referencia, p.total, p.nota, usuarioId],
      );
      await con.query("INSERT INTO pagos_proveedor_facturas (pagoId, facturaId, valor) VALUES ?", [
        p.aplicaciones.map((a) => [res.insertId, a.facturaId, a.valor]),
      ]);
      return { pagoId: res.insertId, facturas: p.aplicaciones.map((a) => a.facturaId) };
    });
    await this.sincronizarGasto(ids.facturas);
    return ids.pagoId;
  },

  /**
   * Corrige un pago: la fecha en que se hizo, la forma, la referencia, la nota
   * y a que facturas abona (y cuanto). La empresa y el proveedor no cambian.
   * Las facturas que deja y las que toma recalculan su saldo y su gasto.
   */
  async actualizarPago(id: number, d: Record<string, unknown>): Promise<void> {
    const [actual] = await this.pagos({ id });
    if (!actual) throw new ErrorCuadro("Ese pago no existe.");
    if (actual.anulado) throw new ErrorCuadro("Ese pago esta anulado.");
    const nuevas = await enTransaccion(async (con) => {
      const p = await prepararPago(con, d, actual.empresa, actual.proveedorId, id);
      await con.query("UPDATE pagos_proveedor SET fecha = ?, forma = ?, referencia = ?, valor = ?, nota = ? WHERE id = ?", [
        p.fecha,
        p.forma,
        p.referencia,
        p.total,
        p.nota,
        id,
      ]);
      await con.query("DELETE FROM pagos_proveedor_facturas WHERE pagoId = ?", [id]);
      await con.query("INSERT INTO pagos_proveedor_facturas (pagoId, facturaId, valor) VALUES ?", [p.aplicaciones.map((a) => [id, a.facturaId, a.valor])]);
      return p.aplicaciones.map((a) => a.facturaId);
    });
    await this.sincronizarGasto([...actual.facturas.map((f) => f.facturaId), ...nuevas]);
  },

  /** Anula un pago: sus facturas vuelven a quedar con saldo. */
  async anularPago(id: number): Promise<void> {
    const [aplicadas] = await pool.query<RowDataPacket[]>("SELECT facturaId FROM pagos_proveedor_facturas WHERE pagoId = ?", [id]);
    await pool.query("UPDATE pagos_proveedor SET anulado = 1 WHERE id = ?", [id]);
    await this.sincronizarGasto(aplicadas.map((a) => a.facturaId));
  },

  /** Fecha de pago del gasto de cada factura: la del ultimo pago si quedo en cero; si no, por pagar. */
  async sincronizarGasto(facturaIds: number[]): Promise<void> {
    for (const f of await this.facturas({ ids: [...new Set(facturaIds)] })) {
      if (!f.gastoId || f.anulada) continue;
      const fechaPago =
        f.saldo <= 0 && f.pagos.length
          ? f.pagos
              .map((p) => p.fecha)
              .sort()
              .at(-1)!
          : null;
      await gastos.pago(f.gastoId, { fechaPago }, { desdeOrigen: true });
    }
  },

  /** Pagos a proveedores, los mas recientes primero. */
  async pagos(filtro: { id?: number } = {}): Promise<PagoProveedor[]> {
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT p.*, pr.nombre AS proveedor, u.nombre AS creadoPor FROM pagos_proveedor p
         JOIN proveedores pr ON pr.id = p.proveedorId LEFT JOIN usuarios u ON u.id = p.creadoPorId
        ${filtro.id ? "WHERE p.id = ?" : ""} ORDER BY p.fecha DESC, p.id DESC`,
      filtro.id ? [filtro.id] : [],
    );
    if (!filas.length) return [];
    const [aplicadas] = await pool.query<RowDataPacket[]>(
      `SELECT pf.pagoId, pf.facturaId, f.numero, pf.valor FROM pagos_proveedor_facturas pf JOIN facturas_proveedor f ON f.id = pf.facturaId
        WHERE pf.pagoId IN (?) ORDER BY f.vencimiento`,
      [filas.map((p) => p.id)],
    );
    return filas.map((p) => ({
      id: p.id,
      empresa: p.empresa,
      proveedorId: p.proveedorId,
      proveedor: p.proveedor,
      fecha: dia(p.fecha)!,
      forma: p.forma,
      referencia: p.referencia ?? null,
      valor: Number(p.valor),
      nota: p.nota ?? null,
      anulado: !!p.anulado,
      creadoPor: p.creadoPor ?? null,
      facturas: aplicadas.filter((a) => a.pagoId === p.id).map((a) => ({ facturaId: a.facturaId, numero: a.numero, valor: Number(a.valor) })),
    }));
  },

  /** Facturas con saldo vencidas o que vencen en los proximos dias (para Sofi en el Inicio). */
  async porVencer(dias = 7): Promise<FacturaProveedor[]> {
    const hoy = hoyColombia();
    const limite = vencimientoDe(hoy, dias);
    const [filas] = await pool.query<RowDataPacket[]>(
      `SELECT f.id FROM facturas_proveedor f WHERE f.anulada = 0 AND f.vencimiento <= ?
          AND f.subtotal + f.iva - f.retefuente - f.reteiva - f.reteica - ${SQL_PAGADO} > 0`,
      [limite],
    );
    const lista = await this.facturas({ ids: filas.map((f) => f.id) });
    return lista.sort((a, b) => a.vencimiento.localeCompare(b.vencimiento));
  },
};
