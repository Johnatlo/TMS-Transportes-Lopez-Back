import { Router, type Request } from "express";
import { responder } from "./cuadro";
import { ErrorCuadro } from "../cuadro";
import { cuentasPagar } from "../cuentasPagar";
import { rolDePeticion } from "../accesos";

/**
 * Cuentas por pagar (ver src/cuentasPagar.ts). Montado en /api/cuentas-pagar
 * con sesion y el area GASTOS (total, administrativo y M&C). Transportes M&C
 * ve todo y registra, cambia y paga solo las facturas de su empresa; los
 * conceptos de retencion no los cambia.
 */
export const cuentasPagarRouter = Router();

/** M&C solo registra y paga en su empresa. */
function exigirEmpresa(req: Request, empresa: unknown): void {
  if (rolDePeticion(req) === "MYC" && empresa !== "MYC") throw new ErrorCuadro("Tu usuario solo registra y paga facturas de Transportes M&C.");
}

/** La factura existe y el usuario la puede cambiar. */
async function exigirFactura(req: Request, id: number): Promise<void> {
  const [f] = await cuentasPagar.facturas({ id });
  if (!f) throw new ErrorCuadro("Esa factura no existe.");
  exigirEmpresa(req, f.empresa);
}

/** GET /api/cuentas-pagar/opciones: conceptos de retencion y proveedores. */
cuentasPagarRouter.get("/opciones", async (_req, res) => {
  const [conceptos, proveedores] = await Promise.all([cuentasPagar.conceptos(), cuentasPagar.proveedores()]);
  res.json({ conceptos, proveedores });
});

/** GET /api/cuentas-pagar/facturas: todas las facturas de proveedor con su saldo y pagos. */
cuentasPagarRouter.get("/facturas", async (_req, res) => {
  res.json(await cuentasPagar.facturas());
});

/**
 * POST /api/cuentas-pagar/facturas: registra una factura y su gasto
 * ({ empresa, proveedorId, numero, fecha, vencimiento?, conceptoId?, subtotal, iva,
 * retencionesManual?, retefuente?, reteiva?, reteica?, descripcion, categoria, destinos,
 * forma?, causaDesde?, causaCuotas?, periodicidad?, soporteUrl?, pagoContado? }).
 */
cuentasPagarRouter.post("/facturas", async (req, res) => {
  await responder(res, async () => {
    exigirEmpresa(req, req.body?.empresa);
    const id = await cuentasPagar.crearFactura(req.body ?? {}, req.usuario?.id ?? null);
    return (await cuentasPagar.facturas({ id }))[0];
  });
});

/** PUT /api/cuentas-pagar/facturas/:id: cambia la factura y su gasto. */
cuentasPagarRouter.put("/facturas/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirFactura(req, id);
    exigirEmpresa(req, req.body?.empresa);
    await cuentasPagar.actualizarFactura(id, req.body ?? {});
    return (await cuentasPagar.facturas({ id }))[0];
  });
});

/** DELETE /api/cuentas-pagar/facturas/:id: anula una factura sin pagos y su gasto. */
cuentasPagarRouter.delete("/facturas/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirFactura(req, id);
    await cuentasPagar.anularFactura(id);
    return { ok: true };
  });
});

/** DELETE /api/cuentas-pagar/facturas/:id/eliminar: elimina la factura del todo, con su gasto y sus pagos (mes abierto). */
cuentasPagarRouter.delete("/facturas/:id/eliminar", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    await exigirFactura(req, id);
    await cuentasPagar.eliminarFactura(id);
    return { ok: true };
  });
});

/** GET /api/cuentas-pagar/pagos: pagos a proveedores con las facturas que abonaron. */
cuentasPagarRouter.get("/pagos", async (_req, res) => {
  res.json(await cuentasPagar.pagos());
});

/** POST /api/cuentas-pagar/pagos: registra un pago ({ empresa, proveedorId, fecha, forma, referencia?, nota?, aplicaciones? o valor }). */
cuentasPagarRouter.post("/pagos", async (req, res) => {
  await responder(res, async () => {
    exigirEmpresa(req, req.body?.empresa);
    const id = await cuentasPagar.registrarPago(req.body ?? {}, req.usuario?.id ?? null);
    return (await cuentasPagar.pagos({ id }))[0];
  });
});

/** PUT /api/cuentas-pagar/pagos/:id: corrige un pago ({ fecha, forma, referencia?, nota?, aplicaciones }); empresa y proveedor no cambian. */
cuentasPagarRouter.put("/pagos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    const [p] = await cuentasPagar.pagos({ id });
    if (!p) throw new ErrorCuadro("Ese pago no existe.");
    exigirEmpresa(req, p.empresa);
    await cuentasPagar.actualizarPago(id, req.body ?? {});
    return (await cuentasPagar.pagos({ id }))[0];
  });
});

/** DELETE /api/cuentas-pagar/pagos/:id: anula un pago (sus facturas vuelven a quedar con saldo). */
cuentasPagarRouter.delete("/pagos/:id", async (req, res) => {
  await responder(res, async () => {
    const id = Number(req.params.id);
    const [p] = await cuentasPagar.pagos({ id });
    if (!p) throw new ErrorCuadro("Ese pago no existe.");
    exigirEmpresa(req, p.empresa);
    await cuentasPagar.anularPago(id);
    return { ok: true };
  });
});

/** POST /api/cuentas-pagar/proveedores: crea un proveedor. */
cuentasPagarRouter.post("/proveedores", async (req, res) => {
  await responder(res, async () => {
    const id = await cuentasPagar.guardarProveedor(req.body ?? {});
    return (await cuentasPagar.proveedores({ id }))[0];
  });
});

/** PUT /api/cuentas-pagar/proveedores/:id: cambia un proveedor. */
cuentasPagarRouter.put("/proveedores/:id", async (req, res) => {
  await responder(res, async () => {
    const id = await cuentasPagar.guardarProveedor(req.body ?? {}, Number(req.params.id));
    return (await cuentasPagar.proveedores({ id }))[0];
  });
});

/** Los conceptos de retencion no los cambia M&C. */
function exigirConceptos(req: Request): void {
  if (rolDePeticion(req) === "MYC") throw new ErrorCuadro("Tu usuario no cambia los conceptos de retencion.");
}

/** POST /api/cuentas-pagar/conceptos: crea un concepto de retencion. */
cuentasPagarRouter.post("/conceptos", async (req, res) => {
  await responder(res, async () => {
    exigirConceptos(req);
    const id = await cuentasPagar.guardarConcepto(req.body ?? {});
    return (await cuentasPagar.conceptos()).find((c) => c.id === id);
  });
});

/** PUT /api/cuentas-pagar/conceptos/:id: cambia un concepto (las facturas ya registradas no cambian). */
cuentasPagarRouter.put("/conceptos/:id", async (req, res) => {
  await responder(res, async () => {
    exigirConceptos(req);
    const id = await cuentasPagar.guardarConcepto(req.body ?? {}, Number(req.params.id));
    return (await cuentasPagar.conceptos()).find((c) => c.id === id);
  });
});
