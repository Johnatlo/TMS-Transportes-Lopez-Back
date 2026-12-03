import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../db";
import { Router, type Request } from "express";
import { responder } from "./cuadro";
import { ErrorCuadro } from "../cuadro";
import { gastos } from "../gastos";
import { deudasSocios, sociosConVehiculos } from "../deudasSocios";
import { rolDePeticion } from "../accesos";
import type { EmpresaVehiculo } from "../roles";

/**
 * Libro de gastos, cierres de mes y creditos (ver src/gastos.ts). Montado en
 * /api/gastos con sesion y el area GASTOS (total, administrativo y M&C).
 * Transportes M&C ve todos los gastos y registra y cambia los de su empresa;
 * cerrar meses y cambiar la fecha de corte es solo del rol total.
 */
export const gastosRouter = Router();

/** Empresa a la que esta limitado el usuario (M&C), o null si ve las dos. */
const empresaDe = (req: Request): EmpresaVehiculo | null => (rolDePeticion(req) === "MYC" ? "MYC" : null);

/** M&C solo puede registrar en su empresa. */
function exigirEmpresa(req: Request, empresa: unknown): void {
  const limite = empresaDe(req);
  if (limite && empresa !== limite) throw new ErrorCuadro("Tu usuario solo registra gastos de Transportes M&C.");
}

/**
 * Los destinos son todos vehiculos visibles para todos (XGJ-197, al que le
 * hacen cuentas todos los socios): M&C puede registrar y cambiar esos gastos
 * aunque sean de T. Lopez.
 */
async function soloVehiculosDeTodos(destinos: unknown): Promise<boolean> {
  if (!Array.isArray(destinos) || !destinos.length) return false;
  if (destinos.some((d) => (d as { tipo?: unknown })?.tipo !== "VEHICULO")) return false;
  const ids = [...new Set(destinos.map((d) => Number((d as { id?: unknown }).id)))];
  const [filas] = await pool.query<RowDataPacket[]>("SELECT id FROM vehiculos WHERE id IN (?) AND visibleTodos = 1", [ids]);
  return filas.length === ids.length;
}

/** M&C registra gastos de su empresa, o de T. Lopez si van solo a vehiculos visibles para todos (XGJ-197). */
async function exigirEmpresaGasto(req: Request, empresa: unknown, destinos: unknown): Promise<void> {
  const limite = empresaDe(req);
  if (!limite || empresa === limite) return;
  if (!(await soloVehiculosDeTodos(destinos)))
    throw new ErrorCuadro("Tu usuario solo registra gastos de Transportes M&C (o de los vehiculos que ven todos, como el XGJ-197).");
}

/** El gasto existe y el usuario lo puede cambiar (M&C: de su empresa o de los vehiculos visibles para todos). */
async function exigirGasto(req: Request, id: number): Promise<void> {
  const limite = empresaDe(req);
  if (!limite) return;
  const [g] = await gastos.listar({ id });
  if (g && g.empresa !== limite && !(await soloVehiculosDeTodos(g.destinos))) throw new ErrorCuadro("Ese gasto es de la otra empresa.");
}

/** El credito existe y es de una empresa que el usuario ve. */
async function exigirCredito(req: Request, id: number): Promise<void> {
  const limite = empresaDe(req);
  if (!limite) return;
  const [c] = await gastos.creditos({ id });
  if (c && c.empresa !== limite) throw new ErrorCuadro("Ese credito es de la otra empresa.");
}

/** Solo el rol total. */
function exigirTotal(req: Request): void {
  if (rolDePeticion(req) !== "TOTAL") throw new ErrorCuadro("Solo el rol de acceso total puede hacer esto.");
}

/** GET /api/gastos/opciones: vehiculos propios, socios, categorias, fecha de corte y meses cerrados. */
gastosRouter.get("/opciones", async (_req, res) => {
  res.json(await gastos.opciones());
});

/** GET /api/gastos: el libro de gastos (M&C: solo los de su empresa). */
gastosRouter.get("/", async (req, res) => {
  // Antes de listar, los periodos de los gastos recurrentes que ya tocaron (quedan por pagar).
  await gastos.generarRecurrentes(req.usuario?.id ?? null);
  // Y los de las nominas sin cerrar, al dia (provisionales: cambian hasta que se aprueben).
  const { nomina } = await import("../nomina");
  await nomina.sincronizarBorradores(req.usuario?.id ?? null).catch((exc) => console.error(`Gastos de nominas sin cerrar: ${(exc as Error).message}`));
  res.json(await gastos.listar());
});

/** POST /api/gastos/duplicados: gastos ya guardados que pueden ser el mismo (misma factura, o mismo valor y fecha con descripcion parecida). */
gastosRouter.post("/duplicados", async (req, res) => {
  await responder(res, () => gastos.revisarDuplicados(req.body ?? {}));
});

/** GET /api/gastos/recurrentes: gastos recurrentes con el historial de su valor. */
gastosRouter.get("/recurrentes", async (_req, res) => {
  res.json(await gastos.recurrentes());
});

/** POST /api/gastos/recurrentes: crea un recurrente ({ empresa, tipo, categoria, descripcion, proveedor?, tipoFactura?, destinos, periodicidad, desde, hasta?, monto }). */
gastosRouter.post("/recurrentes", async (req, res) => {
  await responder(res, async () => {
    exigirEmpresa(req, req.body?.empresa);
    const id = await gastos.guardarRecurrente(req.body ?? {}, req.usuario?.id ?? null);
    await gastos.generarRecurrentes(req.usuario?.id ?? null);
    return (await gastos.recurrentes({ id }))[0];
  });
});

/** M&C solo cambia los recurrentes de su empresa. */
async function exigirRecurrente(req: Request, id: number): Promise<void> {
  const limite = empresaDe(req);
  if (!limite) return;
  const [r] = await gastos.recurrentes({ id });
  if (r && r.empresa !== limite) throw new ErrorCuadro("Ese recurrente es de la otra empresa.");
}

/** PUT /api/gastos/recurrentes/:id: cambia los datos del recurrente (el valor se cambia aparte, desde una fecha). */
gastosRouter.put("/recurrentes/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirRecurrente(req, id);
    exigirEmpresa(req, req.body?.empresa);
    await gastos.guardarRecurrente(req.body ?? {}, req.usuario?.id ?? null, id);
    return (await gastos.recurrentes({ id }))[0];
  });
});

/** POST /api/gastos/recurrentes/:id/valores: el valor cambia desde una fecha ({ desde, monto }); el historico queda. */
gastosRouter.post("/recurrentes/:id/valores", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirRecurrente(req, id);
    await gastos.cambiarValor(id, req.body ?? {}, req.usuario?.id ?? null);
    return (await gastos.recurrentes({ id }))[0];
  });
});

/** PUT /api/gastos/recurrentes/:id/estado: termina o reactiva el recurrente ({ activo, hasta? }). */
gastosRouter.put("/recurrentes/:id/estado", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirRecurrente(req, id);
    await gastos.estadoRecurrente(id, req.body ?? {});
    return (await gastos.recurrentes({ id }))[0];
  });
});

/** POST /api/gastos: registra un gasto ({ empresa, tipo, categoria, descripcion, monto, fechaPago?, soporteUrl?, causaDesde, causaCuotas?, destinos }). */
gastosRouter.post("/", async (req, res) => {
  await responder(res, async () => {
    await exigirEmpresaGasto(req, req.body?.empresa, req.body?.destinos);
    const id = await gastos.crear(req.body ?? {}, req.usuario?.id ?? null);
    return (await gastos.listar({ id }))[0];
  });
});

/** PUT /api/gastos/:id: cambia el gasto y recalcula su reparto (meses abiertos). */
gastosRouter.put("/:id(\\d+)", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirGasto(req, id);
    await exigirEmpresaGasto(req, req.body?.empresa, req.body?.destinos);
    await gastos.actualizar(id, req.body ?? {});
    return (await gastos.listar({ id }))[0];
  });
});

/** PUT /api/gastos/:id/pago: fecha de pago y link del soporte ({ fechaPago?, soporteUrl? }). */
gastosRouter.put("/:id(\\d+)/pago", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirGasto(req, id);
    await gastos.pago(id, req.body ?? {});
    return (await gastos.listar({ id }))[0];
  });
});

/** PUT /api/gastos/:id/concepto: corrige categoria y descripcion de cualquier gasto ({ categoria, descripcion }). */
gastosRouter.put("/:id(\\d+)/concepto", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirGasto(req, id);
    await gastos.concepto(id, req.body ?? {});
    return (await gastos.listar({ id }))[0];
  });
});

/** DELETE /api/gastos/:id: anula el gasto (queda en el libro, deja de contar). */
gastosRouter.delete("/:id(\\d+)", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirGasto(req, id);
    await gastos.anular(id);
    return (await gastos.listar({ id }))[0];
  });
});

/** POST /api/gastos/cierres: cierra o abre un mes ({ mes: "AAAA-MM", cerrado }). Solo total. Devuelve los meses cerrados. */
gastosRouter.post("/cierres", async (req, res) => {
  await responder(res, async () => {
    exigirTotal(req);
    return gastos.cerrarMes(req.body ?? {}, req.usuario?.id ?? null);
  });
});

/** PUT /api/gastos/corte: cambia la fecha desde la que se registran gastos ({ corte }). Solo total. */
gastosRouter.put("/corte", async (req, res) => {
  await responder(res, async () => {
    exigirTotal(req);
    return { corte: await gastos.fijarCorte(req.body ?? {}) };
  });
});

/** GET /api/gastos/creditos: creditos con su tabla de amortizacion y saldo. */
gastosRouter.get("/creditos", async (req, res) => {
  res.json(await gastos.creditos());
});

/** POST /api/gastos/creditos: crea un credito y su tabla ({ empresa, nombre, entidad?, obligacion?, monto, plazo, primeraCuota, cuotaFija, tasaMensual?, gmfPorMil?, prorratea, destinos, nota? }). */
gastosRouter.post("/creditos", async (req, res) => {
  await responder(res, async () => {
    exigirEmpresa(req, req.body?.empresa);
    const id = await gastos.guardarCredito(req.body ?? {}, req.usuario?.id ?? null);
    return (await gastos.creditos({ id }))[0];
  });
});

/** PUT /api/gastos/creditos/:id: cambia el credito (rehace la tabla si aun no tiene cuotas pagadas). */
gastosRouter.put("/creditos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    exigirEmpresa(req, req.body?.empresa);
    await gastos.guardarCredito(req.body ?? {}, req.usuario?.id ?? null, id);
    return (await gastos.creditos({ id }))[0];
  });
});

/** DELETE /api/gastos/creditos/:id: borra un credito sin cuotas pagadas. */
gastosRouter.delete("/creditos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    await gastos.borrarCredito(id);
    return { ok: true };
  });
});

/** POST /api/gastos/creditos/:id/cuotas/:numero/pago: registra el pago de la cuota y crea su gasto con su 4 x 1000 ({ fechaPago, valor?, soporteUrl? }). */
gastosRouter.post("/creditos/:id/cuotas/:numero/pago", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    await gastos.pagarCuota(id, Number(req.params.numero), req.body ?? {}, req.usuario?.id ?? null);
    return (await gastos.creditos({ id }))[0];
  });
});

/** DELETE /api/gastos/creditos/:id/cuotas/:numero/pago: quita el pago de la cuota y borra su gasto. */
gastosRouter.delete("/creditos/:id/cuotas/:numero/pago", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    await gastos.quitarPagoCuota(id, Number(req.params.numero));
    return (await gastos.creditos({ id }))[0];
  });
});

/** POST /api/gastos/creditos/:id/pagar-hasta-hoy: registra el pago de las cuotas sin pagar hasta hoy, cada una en su fecha. */
gastosRouter.post("/creditos/:id/pagar-hasta-hoy", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    const registradas = await gastos.pagarHastaHoy(id, req.usuario?.id ?? null);
    return { registradas, credito: (await gastos.creditos({ id }))[0] };
  });
});

/** GET /api/gastos/deudas: lo que cada vehiculo o socio le debe a la empresa por cuotas que no pago (Descontar). */
gastosRouter.get("/deudas", async (_req, res) => {
  await responder(res, () => gastos.deudas());
});

/**
 * POST /api/gastos/creditos/:id/descontar: saca un vehiculo o socio de cuotas
 * pagadas (los demas carros cubren su parte) y le deja la deuda ({ numeros,
 * tipo, destinoId, deudorTipo?, deudorId?, nota? }).
 */
gastosRouter.post("/creditos/:id/descontar", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirCredito(req, id);
    await gastos.descontar(id, req.body ?? {}, req.usuario?.id ?? null);
    return gastos.deudas();
  });
});

/** DELETE /api/gastos/descuentos/:id: quita un descuento (vuelve a pagar su parte de la cuota). */
gastosRouter.delete("/descuentos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    const [[x]] = await pool.query<RowDataPacket[]>("SELECT creditoId FROM creditos_descuentos WHERE id = ?", [id]);
    if (x) await exigirCredito(req, x.creditoId);
    await gastos.quitarDescuento(id);
    return gastos.deudas();
  });
});

/** POST /api/gastos/deudas/abonos: abono a la deuda de un vehiculo o socio; entra como ingreso de la empresa ({ deudorTipo, deudorId, empresa, fecha, monto, nota? }). */
gastosRouter.post("/deudas/abonos", async (req, res) => {
  await responder(res, async () => {
    exigirEmpresa(req, req.body?.empresa);
    await gastos.abonarDeuda(req.body ?? {}, req.usuario?.id ?? null);
    return gastos.deudas();
  });
});

/** DELETE /api/gastos/deudas/abonos/:id: quita un abono y su ingreso del libro. */
gastosRouter.delete("/deudas/abonos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    const [[a]] = await pool.query<RowDataPacket[]>("SELECT empresa FROM deudas_abonos WHERE id = ?", [id]);
    if (a) exigirEmpresa(req, a.empresa);
    await gastos.quitarAbono(id);
    return gastos.deudas();
  });
});

// ---------- Deudas de los socios con la empresa (ver deudasSocios.ts) ----------

/**
 * Lo que ve cada rol de las deudas de los socios: el total, todo; M&C, las que
 * van a sus vehiculos (o a los visibles para todos). Los demas roles no las ven
 * (tampoco ven el reparto).
 */
async function vehiculosVisiblesDeudas(req: Request): Promise<Set<number> | null> {
  const rol = rolDePeticion(req);
  if (rol === "TOTAL") return null;
  if (rol !== "MYC") throw new ErrorCuadro("Las deudas de los socios solo las ven el rol de acceso total y Transportes M&C.");
  const [filas] = await pool.query<RowDataPacket[]>("SELECT id FROM vehiculos WHERE eliminado = 0 AND (empresa = 'MYC' OR visibleTodos = 1)");
  return new Set(filas.map((f) => f.id as number));
}

/** Las deudas que el usuario ve. */
async function deudasVisibles(req: Request) {
  const ids = await vehiculosVisiblesDeudas(req);
  const todas = await deudasSocios.listar();
  return ids ? todas.filter((d) => d.vehiculos.every((v) => ids.has(v.vehiculoId))) : todas;
}

/** La deuda existe y el usuario la ve. */
async function exigirDeudaSocio(req: Request, id: number): Promise<void> {
  if (!(await deudasVisibles(req)).some((d) => d.id === id)) throw new ErrorCuadro("Esa deuda no existe o es de vehiculos que no ves.");
}

/** GET /api/gastos/deudas-socios: las deudas de los socios con sus vehiculos, abonos y saldo. */
gastosRouter.get("/deudas-socios", async (req, res) => {
  await responder(res, () => deudasVisibles(req));
});

/** GET /api/gastos/deudas-socios/socios?fecha=: los socios con sus vehiculos y su participacion en esa fecha (para crear una deuda). */
gastosRouter.get("/deudas-socios/socios", async (req, res) => {
  await responder(res, async () => {
    const ids = await vehiculosVisiblesDeudas(req);
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.fecha ?? "")) ? String(req.query.fecha) : undefined;
    const socios = await sociosConVehiculos(fecha);
    return ids ? socios.map((s) => ({ ...s, vehiculos: s.vehiculos.filter((v) => ids.has(v.id)) })).filter((s) => s.vehiculos.length) : socios;
  });
});

/** Los vehiculos de la deuda son de los que el usuario ve (M&C). */
async function exigirVehiculosDeuda(req: Request, vehiculos: unknown): Promise<void> {
  const ids = await vehiculosVisiblesDeudas(req);
  if (!ids) return;
  const elegidos = Array.isArray(vehiculos) ? vehiculos.map(Number) : [];
  if (elegidos.some((v) => !ids.has(v))) throw new ErrorCuadro("Tu usuario solo registra deudas de los vehiculos de Transportes M&C.");
}

/** POST /api/gastos/deudas-socios/previa: como quedaria repartida la deuda entre los vehiculos (no guarda). */
gastosRouter.post("/deudas-socios/previa", async (req, res) => {
  await responder(res, async () => {
    await exigirVehiculosDeuda(req, req.body?.vehiculos);
    return deudasSocios.previa(req.body ?? {});
  });
});

/** POST /api/gastos/deudas-socios: crea una deuda ({ socioId, tipo, fecha, descripcion, monto, vehiculos, reparto, gastoId? }). */
gastosRouter.post("/deudas-socios", async (req, res) => {
  await responder(res, async () => {
    await exigirVehiculosDeuda(req, req.body?.vehiculos);
    await deudasSocios.crear(req.body ?? {}, req.usuario?.id ?? null);
    return deudasVisibles(req);
  });
});

/** DELETE /api/gastos/deudas-socios/:id: anula una deuda sin abonos. */
gastosRouter.delete("/deudas-socios/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirDeudaSocio(req, id);
    await deudasSocios.anular(id);
    return deudasVisibles(req);
  });
});

/** POST /api/gastos/deudas-socios/:id/abonos: abono ({ tipo REPARTO/PAGO, mes (REPARTO), fecha (PAGO), monto, nota? }). */
gastosRouter.post("/deudas-socios/:id/abonos", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirDeudaSocio(req, id);
    await deudasSocios.abonar(id, req.body ?? {}, req.usuario?.id ?? null);
    return deudasVisibles(req);
  });
});

/** DELETE /api/gastos/deudas-socios/abonos/:id: quita un abono. */
gastosRouter.delete("/deudas-socios/abonos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    const [[a]] = await pool.query<RowDataPacket[]>("SELECT deudaId FROM deudas_socios_abonos WHERE id = ?", [id]);
    if (a) await exigirDeudaSocio(req, a.deudaId);
    await deudasSocios.quitarAbono(id);
    return deudasVisibles(req);
  });
});
