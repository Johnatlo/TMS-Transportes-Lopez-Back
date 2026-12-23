/**
 * Cuentas entre socios por repuestos (mantenimiento, fase 3).
 *
 * Como lo decidio la gerencia (23/12/2026): un socio (o la empresa) compra un
 * lote y los repuestos terminan en vehiculos de cualquier socio; el dueno del
 * vehiculo le paga al que compro POR APARTE, no por el reparto de utilidades.
 *
 * Cada cosa usada es un cargo:
 * - Una llanta se cobra una sola vez, en el vehiculo y la fecha en que se monto
 *   por primera vez (si despues se rota a otro vehiculo no se vuelve a cobrar).
 * - Un repuesto se cobra al sacarlo del lote para un vehiculo.
 * El costo se reparte entre los duenos del vehiculo segun su participacion en
 * esa fecha (la de Reparto a socios); la parte del propio comprador no se
 * cobra. Lo que no tiene participacion registrada queda "sin dueno" para
 * revisarlo. Los pagos entre socios se restan, y lo que A le debe a B se cruza
 * con lo que B le debe a A.
 *
 * Sin base de datos: se prueba aparte (cuentasRepuestos.test.ts).
 */

/** Un dueno de un vehiculo en una fecha. */
export interface ParteDueno {
  socioId: number;
  /** En % (50 = 50 %). */
  porcentaje: number;
}

/** Algo usado en un vehiculo que alguien tiene que pagarle al que lo compro. */
export interface CargoRepuesto {
  /** "LL-0007" o el nombre del repuesto. */
  que: string;
  fecha: string;
  placa: string;
  costo: number;
  /** Quien lo compro (null = la empresa). */
  compradorId: number | null;
  /** Duenos del vehiculo en esa fecha. */
  duenos: ParteDueno[];
}

/** Un pago de un socio a otro (o a la empresa) por repuestos. */
export interface PagoRepuestos {
  deudorId: number;
  acreedorId: number | null;
  monto: number;
}

/** Lo que le toca a un deudor de un cargo. */
export interface LineaCuenta {
  que: string;
  fecha: string;
  placa: string;
  costo: number;
  porcentaje: number;
  monto: number;
}

/** Saldo entre dos partes: deudor le debe a acreedor (null = la empresa). */
export interface SaldoSocios {
  deudorId: number;
  acreedorId: number | null;
  /** Lo que el deudor ha usado de lo que compro el acreedor. */
  cargado: number;
  /** Lo que el acreedor ha usado de lo del deudor (se cruza). */
  cruzado: number;
  /** Lo que el deudor ya le pago (menos lo que el acreedor le pago a el). */
  pagado: number;
  saldo: number;
  lineas: LineaCuenta[];
}

/** Cargo con su parte sin dueno registrado. */
export interface CargoSinDueno {
  que: string;
  fecha: string;
  placa: string;
  /** Valor que no se pudo repartir (no hay participacion o no suma 100 %). */
  monto: number;
}

/** Redondeo a pesos. */
const pesos = (n: number) => Math.round(n);
/** Clave de un par en orden (el menor primero; la empresa, null, es -1). */
const par = (a: number | null, b: number | null) => {
  const x = a ?? -1;
  const y = b ?? -1;
  return x < y ? `${x}|${y}` : `${y}|${x}`;
};

/**
 * Saldos entre socios: por cada par, lo que uno le debe al otro ya cruzado y
 * con los pagos restados. Solo devuelve los pares con movimiento; el deudor es
 * el que queda debiendo (si quedan a paz y salvo, saldo 0).
 */
export function saldosRepuestos(cargos: CargoRepuesto[], pagos: PagoRepuestos[]): { saldos: SaldoSocios[]; sinDueno: CargoSinDueno[] } {
  // debe[deudor->acreedor] = suma, con sus lineas.
  const debe = new Map<string, { deudorId: number; acreedorId: number | null; monto: number; lineas: LineaCuenta[] }>();
  const sinDueno: CargoSinDueno[] = [];
  const llave = (d: number, a: number | null) => `${d}>${a ?? -1}`;
  for (const c of cargos) {
    let repartido = 0;
    for (const p of c.duenos) {
      repartido += p.porcentaje;
      if (p.socioId === c.compradorId) continue;
      const monto = (c.costo * p.porcentaje) / 100;
      const k = llave(p.socioId, c.compradorId);
      const e = debe.get(k) ?? { deudorId: p.socioId, acreedorId: c.compradorId, monto: 0, lineas: [] };
      e.monto += monto;
      e.lineas.push({ que: c.que, fecha: c.fecha, placa: c.placa, costo: c.costo, porcentaje: p.porcentaje, monto: pesos(monto) });
      debe.set(k, e);
    }
    const falta = Math.round(c.costo * (100 - repartido)) / 100;
    if (Math.abs(falta) >= 1) sinDueno.push({ que: c.que, fecha: c.fecha, placa: c.placa, monto: pesos(falta) });
  }
  const pagado = new Map<string, number>();
  for (const p of pagos) pagado.set(llave(p.deudorId, p.acreedorId), (pagado.get(llave(p.deudorId, p.acreedorId)) ?? 0) + p.monto);

  // Pares con cargos o pagos.
  const pares = new Map<string, [number | null, number | null]>();
  for (const e of debe.values()) pares.set(par(e.deudorId, e.acreedorId), [e.deudorId, e.acreedorId]);
  for (const p of pagos) pares.set(par(p.deudorId, p.acreedorId), [p.deudorId, p.acreedorId]);

  const saldos: SaldoSocios[] = [];
  for (const [a, b] of pares.values()) {
    // a y b pueden ser socio o empresa; la empresa nunca debe (no usa repuestos).
    const ab = a === null ? undefined : debe.get(llave(a, b));
    const ba = b === null ? undefined : debe.get(llave(b, a));
    const pab = a === null ? 0 : (pagado.get(llave(a, b)) ?? 0);
    const pba = b === null ? 0 : (pagado.get(llave(b, a)) ?? 0);
    // Neto de a hacia b.
    const neto = (ab?.monto ?? 0) - (ba?.monto ?? 0) - pab + pba;
    const aDebe = neto >= 0 && a !== null;
    const deudor = aDebe ? a : b;
    const acreedor = aDebe ? b : a;
    if (deudor === null) continue;
    const propio = aDebe ? ab : ba;
    const otro = aDebe ? ba : ab;
    saldos.push({
      deudorId: deudor,
      acreedorId: acreedor,
      cargado: pesos(propio?.monto ?? 0),
      cruzado: pesos(otro?.monto ?? 0),
      pagado: pesos(aDebe ? pab - pba : pba - pab),
      saldo: pesos(Math.abs(neto)),
      lineas: [...(propio?.lineas ?? [])].sort((x, y) => (x.fecha < y.fecha ? 1 : -1)),
    });
  }
  saldos.sort((x, y) => y.saldo - x.saldo);
  return { saldos, sinDueno };
}
