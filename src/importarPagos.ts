/**
 * Carga del Excel de pagos de la empresa ("PAGOS LOPEZ 2026": una hoja por
 * mes con fecha, placa, empresa, remision, manifiesto, peso, flete, anticipos,
 * factura y fechas de pago) al cuadro pagos, con revision:
 *
 * - Los viajes que ya estan en el cuadro (por el numero de manifiesto o, si
 *   no tiene, por la placa, la remision y la fecha) solo se completan: se
 *   llena lo que el cuadro tiene vacio y lo distinto se muestra (no se toca).
 * - Los de antes de CORTE_HISTORICO que no estan se crean como historial: se
 *   ven en el cuadro, Rentabilidad y Liquidacion de viajes, pero no van a
 *   Cartera (esa ya se cargo como saldos sin viaje), alertas, envio a
 *   facturacion ni Cuentas conductores. Su anticipo de la bomba queda como
 *   dato del viaje (sin tanqueo: no toca la deuda con la bomba).
 * - Los de CORTE_HISTORICO en adelante que no estan se proponen sin cargar
 *   (OMITIR): pueden estar en el cuadro con otro dato; la persona decide si
 *   los crea como viajes normales.
 *
 * El navegador lee el Excel y manda las filas (ver cargaExcel.ts); primero se
 * pide la propuesta y luego se confirma. Reimportar no duplica: cada viaje
 * creado guarda la llave de su fila (claveImportacion).
 */
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { pool } from "./db";
import { cuadro, ErrorCuadro } from "./cuadro";
import type { FilaCuadro } from "./cuadro";
import { placaNormal } from "./anticipos";

/** Desde esta fecha los viajes van por el flujo normal (cartera, alertas); antes, historial. */
export const CORTE_HISTORICO = "2026-09-01";
/** Dias de diferencia entre la fecha del Excel y la del cuadro que se aceptan al buscar por remision. */
const DIAS_BUSQUEDA = 3;

/** Una fila del Excel de pagos, ya leida por el navegador. */
export interface PagoImportado {
  hoja: string;
  fila: number;
  fecha: string;
  placa: string;
  /** Cliente como lo escribe el Excel, sin los pesos ("CORAME", "PLECARTON / CARTON CAJAS"). */
  empresa: string;
  remision: string | null;
  manifiesto: string | null;
  pesoKg: number | null;
  /** "VALOR SALDO EMPRESA": el flete del viaje. */
  flete: number | null;
  anticipoEmpresa: number | null;
  fechaPagoAnticipo: string | null;
  anticipoBomba: number | null;
  facturaNumero: string | null;
  facturaFecha: string | null;
  facturaFechaPago: string | null;
  /** Cuando se le pago el saldo al dueno ("FECHA PAGO SALDO") o al tercero ("FACTURAS TERCEROS"). */
  fechaPagoSaldo: string | null;
}

/** Que se hace con una fila. */
export type AccionPago = "CREAR_HISTORICO" | "CREAR" | "COMPLETAR" | "SIN_CAMBIOS" | "OMITIR";

/** Un dato que se llena (cambio) o que el cuadro tiene distinto (diferencia). */
export interface CambioPago {
  campo: CampoPago;
  titulo: string;
  enCuadro: string | number | null;
  enExcel: string | number | null;
}

/** La propuesta de una fila. */
export interface PagoPropuesto extends PagoImportado {
  accion: AccionPago;
  /** El viaje del cuadro con que se cruzo (COMPLETAR / SIN_CAMBIOS). */
  cuadroId: number | null;
  /** Por que hay que mirarla (null = esta clara). */
  duda: string | null;
  cambios: CambioPago[];
  diferencias: CambioPago[];
  clave: string;
}

/** Campos que se completan en un viaje que ya esta. */
type CampoPago =
  | "remision"
  | "manifiesto"
  | "pesoKg"
  | "flete"
  | "anticipoEmpresa"
  | "anticipoEmpresaFechaPago"
  | "facturaNumero"
  | "facturaFecha"
  | "facturaFechaPago"
  | "fechaPagoSaldo";

/** Cada campo: titulo, lo que trae el Excel y lo que tiene el cuadro. */
const CAMPOS: Array<[CampoPago, string, (p: PagoImportado) => string | number | null, (f: FilaCuadro) => string | number | null]> = [
  ["remision", "Remision", (p) => p.remision, (f) => f.remision],
  ["manifiesto", "Manifiesto", (p) => p.manifiesto, (f) => f.manifiesto],
  ["pesoKg", "Peso (kg)", (p) => p.pesoKg, (f) => f.pesoKg],
  ["flete", "Flete", (p) => p.flete, (f) => f.valorFlete],
  ["anticipoEmpresa", "Anticipo de la empresa", (p) => p.anticipoEmpresa, (f) => f.anticipoEmpresa],
  ["anticipoEmpresaFechaPago", "Pago del anticipo", (p) => p.fechaPagoAnticipo, (f) => f.anticipoEmpresaFechaPago],
  ["facturaNumero", "Factura", (p) => p.facturaNumero, (f) => f.facturaNumero],
  ["facturaFecha", "Fecha de la factura", (p) => p.facturaFecha, (f) => f.facturaFecha],
  ["facturaFechaPago", "Pago de la factura", (p) => p.facturaFechaPago, (f) => f.facturaFechaPago],
  ["fechaPagoSaldo", "Pago al dueno o tercero", (p) => p.fechaPagoSaldo, (f) => f.fechaPagoSaldo],
];

/** Mayusculas, sin tildes ni signos. */
const limpio = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();

/** Numero de manifiesto comparable: el primero que traiga ("00005171  00005171A" -> 5171). */
export function numeroManifiesto(m: unknown): number | null {
  const d = String(m ?? "").match(/\d{3,}/);
  return d ? Number(d[0]) : null;
}

/** Dias entre dos fechas "AAAA-MM-DD" (sin signo). */
const dias = (a: string, b: string) => Math.abs(Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000));

/** Vacio: null, texto en blanco o cero. */
const vacio = (v: unknown) => v === null || v === undefined || String(v).trim() === "" || v === 0;

/** Iguales para la comparacion: numeros a 1 peso, textos sin signos ni ceros a la izquierda. */
function iguales(a: string | number | null, b: string | number | null): boolean {
  if (typeof a === "number" || typeof b === "number") return Math.abs(Number(a) - Number(b)) <= 1;
  const n = (x: unknown) => limpio(x).replace(/\b0+(\d)/g, "$1");
  return n(a) === n(b);
}

/**
 * Campos que se llenan si estan vacios pero no se muestran como diferencia: el
 * peso del cuadro es el del manifiesto (34.000) y el del Excel, el de la
 * remision; no es un error.
 */
const SIN_DIFERENCIA = new Set<CampoPago>(["pesoKg"]);

/** El mismo valor: el manifiesto por su numero ("00006549A" = "00006549"); lo demas, con iguales. */
const mismoValor = (campo: CampoPago, a: string | number | null, b: string | number | null) =>
  campo === "manifiesto" ? numeroManifiesto(a) === numeroManifiesto(b) : iguales(a, b);

/** Llave de una fila del Excel (asi reimportar no duplica lo que se creo). */
export const clavePago = (p: PagoImportado) =>
  [p.fecha, placaNormal(p.placa), limpio(p.empresa), limpio(p.remision), numeroManifiesto(p.manifiesto) ?? "", p.flete ?? ""].join("|").slice(0, 160);

/**
 * Propone que hacer con cada fila (sin base de datos: se prueba en
 * importarPagos.test.ts). `claves`: las llaves de los viajes ya creados por
 * una carga anterior.
 */
export function proponerPagos(filas: PagoImportado[], viajes: FilaCuadro[], claves: Set<string>): PagoPropuesto[] {
  const vivos = viajes.filter((v) => !v.anulado);
  const porManifiesto = new Map<number, FilaCuadro[]>();
  for (const v of vivos) {
    const n = numeroManifiesto(v.manifiesto);
    if (n) porManifiesto.set(n, [...(porManifiesto.get(n) ?? []), v]);
  }
  const usados = new Set<number>();
  return filas.map((p): PagoPropuesto => {
    const clave = clavePago(p);
    const base = { ...p, clave, cuadroId: null, duda: null, cambios: [], diferencias: [] };
    if (claves.has(clave)) return { ...base, accion: "SIN_CAMBIOS", duda: null };
    // 1. Por el manifiesto (el mismo numero; si hay varias remesas, la de la misma placa y remision).
    let viaje: FilaCuadro | null = null;
    let duda: string | null = null;
    const n = numeroManifiesto(p.manifiesto);
    if (n) {
      const candidatos = (porManifiesto.get(n) ?? []).filter((v) => !usados.has(v.id));
      viaje =
        candidatos.find((v) => placaNormal(v.placa) === placaNormal(p.placa) && iguales(v.remision, p.remision)) ??
        candidatos.find((v) => placaNormal(v.placa) === placaNormal(p.placa)) ??
        candidatos[0] ??
        null;
      if (viaje && placaNormal(viaje.placa) !== placaNormal(p.placa)) duda = `El manifiesto ${p.manifiesto} esta en el cuadro con la placa ${viaje.placa}.`;
    }
    // 2. Sin manifiesto: misma placa, la misma remision y fecha cercana.
    if (!viaje && p.remision) {
      viaje =
        vivos.find(
          (v) =>
            !usados.has(v.id) && placaNormal(v.placa) === placaNormal(p.placa) && iguales(v.remision, p.remision) && dias(v.fecha, p.fecha) <= DIAS_BUSQUEDA,
        ) ?? null;
    }
    if (!viaje) {
      if (p.fecha < CORTE_HISTORICO) return { ...base, accion: "CREAR_HISTORICO" };
      return {
        ...base,
        accion: "OMITIR",
        duda: "No se encontro en el cuadro pagos: puede estar con otro dato. Crealo solo si de verdad falta.",
      };
    }
    usados.add(viaje.id);
    const cambios: CambioPago[] = [];
    const diferencias: CambioPago[] = [];
    for (const [campo, titulo, deExcel, deCuadro] of CAMPOS) {
      const enExcel = deExcel(p);
      const enCuadro = deCuadro(viaje);
      if (vacio(enExcel)) continue;
      if (vacio(enCuadro)) cambios.push({ campo, titulo, enCuadro, enExcel });
      else if (!SIN_DIFERENCIA.has(campo) && !mismoValor(campo, enCuadro, enExcel)) diferencias.push({ campo, titulo, enCuadro, enExcel });
    }
    return {
      ...base,
      accion: cambios.length ? "COMPLETAR" : "SIN_CAMBIOS",
      cuadroId: viaje.id,
      duda,
      cambios,
      diferencias,
    };
  });
}

/** La propuesta con los viajes del cuadro y las llaves de lo ya cargado. */
export async function propuestaPagos(filas: unknown): Promise<PagoPropuesto[]> {
  if (!Array.isArray(filas) || !filas.length) throw new ErrorCuadro("No llegaron filas del Excel.");
  const [conClave] = await pool.query<RowDataPacket[]>("SELECT claveImportacion FROM cuadro_viajes WHERE claveImportacion IS NOT NULL");
  return proponerPagos(filas as PagoImportado[], await cuadro.listar(), new Set(conClave.map((c) => String(c.claveImportacion))));
}

/** Texto recortado o null. */
const texto = (v: unknown, max: number) => (vacio(v) ? null : String(v).trim().slice(0, max));
/** Fecha "AAAA-MM-DD" o null. */
const fecha = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : null);
/** Numero (>= 0) o null. */
const numero = (v: unknown) => (vacio(v) || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));
/** Manifiesto como lo guarda el cuadro (8 digitos) si es un solo numero; si no, como viene. */
export const manifiestoCuadro = (m: unknown) => {
  const t = texto(m, 200);
  if (!t) return null;
  if (/^\d{1,8}$/.test(t)) return t.padStart(8, "0");
  // Varias versiones en la celda ("00005425/00005425A/00005425B"): el numero y sus letras
  // ("00005425/A/B"), para que quepan en la columna (20 caracteres).
  const partes = t.split(/[\s/,;-]+/).filter(Boolean);
  const base = partes[0].match(/^(\d{1,8})([A-Z]?)$/i);
  if (partes.length > 1 && base && partes.every((p) => p.replace(/[A-Z]$/i, "").padStart(8, "0") === base[1].padStart(8, "0"))) {
    const letras = partes.map((p) => p.match(/[A-Z]$/i)?.[0].toUpperCase()).filter(Boolean);
    return [base[1].padStart(8, "0"), ...letras].join("/").slice(0, 20);
  }
  return t.slice(0, 20);
};

/**
 * Carga las filas confirmadas ({ filas: [{ ...propuesta, accion }] }): crea
 * los viajes (CREAR_HISTORICO / CREAR) y completa lo vacio de los que estan
 * (COMPLETAR: solo los campos vacios, se revisa otra vez al escribir). En una
 * transaccion. Solo el rol total.
 */
export async function importarPagos(filas: unknown, usuarioId: number | null): Promise<{ creados: number; historicos: number; completados: number }> {
  if (!Array.isArray(filas)) throw new ErrorCuadro("No llegaron filas.");
  const lista = filas as PagoPropuesto[];
  const conexion = await pool.getConnection();
  let creados = 0;
  let historicos = 0;
  let completados = 0;
  try {
    await conexion.beginTransaction();
    const [vehiculos] = await conexion.query<RowDataPacket[]>("SELECT id, placa FROM vehiculos WHERE eliminado = 0");
    const idPlaca = new Map(vehiculos.map((v) => [placaNormal(v.placa), v.id as number]));
    const [conClave] = await conexion.query<RowDataPacket[]>("SELECT claveImportacion FROM cuadro_viajes WHERE claveImportacion IS NOT NULL");
    const yaCargadas = new Set(conClave.map((c) => String(c.claveImportacion)));
    for (const p of lista) {
      if (p.accion === "CREAR_HISTORICO" || p.accion === "CREAR") {
        const f = fecha(p.fecha);
        const placa = placaNormal(p.placa);
        const empresa = texto(p.empresa, 200);
        if (!f || !placa || !empresa) continue;
        const clave = clavePago(p);
        if (yaCargadas.has(clave)) continue;
        yaCargadas.add(clave);
        const flete = numero(p.flete);
        const facturaNumero = texto(p.facturaNumero, 30);
        await conexion.query<ResultSetHeader>(
          `INSERT INTO cuadro_viajes
             (fecha, placa, vehiculoId, empresa, remision, manifiesto, pesoKg, tipoFlete, valorFijo, anticipoEmpresa, anticipoEmpresaFechaPago,
              anticipoBombaHistorico, facturado, facturaNumero, facturaFecha, facturaFechaPago, fechaPagoSaldo, historico, claveImportacion, creadoPorId)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'FIJO', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            f,
            placa,
            idPlaca.get(placa) ?? null,
            empresa,
            texto(p.remision, 60),
            manifiestoCuadro(p.manifiesto),
            numero(p.pesoKg),
            flete,
            numero(p.anticipoEmpresa),
            fecha(p.fechaPagoAnticipo),
            numero(p.anticipoBomba),
            facturaNumero ? 1 : 0,
            facturaNumero,
            fecha(p.facturaFecha),
            fecha(p.facturaFechaPago),
            fecha(p.fechaPagoSaldo),
            p.accion === "CREAR_HISTORICO" ? 1 : 0,
            clave,
            usuarioId,
          ],
        );
        if (p.accion === "CREAR_HISTORICO") historicos++;
        else creados++;
        continue;
      }
      if (p.accion !== "COMPLETAR" || !p.cuadroId) continue;
      // Solo lo vacio (se vuelve a mirar al escribir: pudo cambiar mientras se revisaba).
      const sets: string[] = [];
      const valores: unknown[] = [];
      // "Vacio" segun el tipo de la columna: con MySQL en modo estricto (produccion),
      // comparar una fecha con '' o un texto con 0 da error.
      const llenar = (columna: string, valor: unknown, tipo: "texto" | "numero" | "fecha") => {
        if (valor === null || valor === undefined) return;
        const vacio = { texto: ` OR ${columna} = ''`, numero: ` OR ${columna} = 0`, fecha: "" }[tipo];
        sets.push(`${columna} = IF(${columna} IS NULL${vacio}, ?, ${columna})`);
        valores.push(valor);
      };
      const campos = new Set(p.cambios.map((c) => c.campo));
      if (campos.has("remision")) llenar("remision", texto(p.remision, 60), "texto");
      if (campos.has("manifiesto")) llenar("manifiesto", manifiestoCuadro(p.manifiesto), "texto");
      if (campos.has("pesoKg")) llenar("pesoKg", numero(p.pesoKg), "numero");
      if (campos.has("anticipoEmpresa")) llenar("anticipoEmpresa", numero(p.anticipoEmpresa), "numero");
      if (campos.has("anticipoEmpresaFechaPago")) llenar("anticipoEmpresaFechaPago", fecha(p.fechaPagoAnticipo), "fecha");
      if (campos.has("facturaNumero")) {
        llenar("facturaNumero", texto(p.facturaNumero, 30), "texto");
        sets.push("facturado = 1");
      }
      if (campos.has("facturaFecha")) llenar("facturaFecha", fecha(p.facturaFecha), "fecha");
      if (campos.has("facturaFechaPago")) llenar("facturaFechaPago", fecha(p.facturaFechaPago), "fecha");
      if (campos.has("fechaPagoSaldo")) llenar("fechaPagoSaldo", fecha(p.fechaPagoSaldo), "fecha");
      // El flete solo si el viaje no tiene ninguno (ni por tonelada, ni fijo, ni de la matriz).
      const flete = campos.has("flete") ? numero(p.flete) : null;
      if (flete !== null) {
        sets.push("tipoFlete = IF(valorFijo IS NULL AND tarifaKilo IS NULL AND tarifaFleteId IS NULL, 'FIJO', tipoFlete)");
        sets.push("valorFijo = IF(valorFijo IS NULL AND tarifaKilo IS NULL AND tarifaFleteId IS NULL, ?, valorFijo)");
        valores.push(flete);
      }
      if (!sets.length) continue;
      const [r] = await conexion.query<ResultSetHeader>(`UPDATE cuadro_viajes SET ${sets.join(", ")} WHERE id = ? AND anulado = 0`, [...valores, p.cuadroId]);
      if (r.affectedRows) completados++;
    }
    await conexion.commit();
  } catch (exc) {
    await conexion.rollback();
    throw exc;
  } finally {
    conexion.release();
  }
  return { creados, historicos, completados };
}
