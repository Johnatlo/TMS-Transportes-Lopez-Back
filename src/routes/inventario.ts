/**
 * API del inventario de mantenimiento (ver src/inventario.ts). Area RNDC (la
 * flota: los mismos que ven el perfil de los vehiculos), tambien las cuentas
 * entre socios por repuestos (las administrativas las ven desde el 23/12/2026).
 */
import { Router } from "express";
import { cuentasRepuestos, inventario } from "../inventario";
import { responder } from "./cuadro";

export const inventarioRouter = Router();

/** Todo lo de la pantalla de inventario. */
async function todo() {
  const [compras, llantas, salidas, vehiculos, socios, arreglos] = await Promise.all([
    inventario.compras(),
    inventario.llantas(),
    inventario.salidas(),
    inventario.vehiculos(),
    inventario.socios(),
    inventario.arreglos(),
  ]);
  return { compras, llantas, salidas, vehiculos, socios, arreglos };
}

/** GET /api/inventario: compras, llantas, salidas de repuestos, vehiculos (con odometro), socios y arreglos. */
inventarioRouter.get("/", async (_req, res) => {
  res.json(await todo());
});

/** GET /api/inventario/vehiculo/:id: llantas montadas, repuestos usados y arreglos de un vehiculo, con su odometro. */
inventarioRouter.get("/vehiculo/:id", async (req, res) => {
  const id = Number(req.params.id);
  const [llantas, salidas, arreglos, vehiculos] = await Promise.all([
    inventario.llantas(id),
    inventario.salidas(id),
    inventario.arreglos(id),
    inventario.vehiculos(),
  ]);
  const v = vehiculos.find((x) => x.id === id);
  res.json({ llantas, salidas, arreglos, odometro: v?.odometro ?? null, odometroEn: v?.odometroEn ?? null });
});

/** POST /api/inventario/arreglos { vehiculoId, tipo, descripcion?, parte?, fecha, km?, costo?, socioId?, taller?, nota? }. Devuelve todo. */
inventarioRouter.post("/arreglos", async (req, res) => {
  await responder(res, async () => {
    await inventario.registrarArreglo(req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** POST /api/inventario/arreglos/:id/anular. Devuelve todo. */
inventarioRouter.post("/arreglos/:id/anular", async (req, res) => {
  await responder(res, async () => {
    await inventario.anularArreglo(Number(req.params.id));
    return todo();
  });
});

/** GET /api/inventario/llantas/:id/movimientos: historial de una llanta. */
inventarioRouter.get("/llantas/:id/movimientos", async (req, res) => {
  res.json(await inventario.movimientos(Number(req.params.id)));
});

/** POST /api/inventario/compras { fecha, tipo, descripcion, referencia?, cantidad, costoUnitario, socioId?, proveedor?, nota? }. Devuelve todo. */
inventarioRouter.post("/compras", async (req, res) => {
  await responder(res, async () => {
    await inventario.registrarCompra(req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** PUT /api/inventario/compras/:id { fecha, descripcion, referencia?, cantidad, costoUnitario, socioId?, proveedor?, nota? }: corrige una compra. Devuelve todo. */
inventarioRouter.put("/compras/:id", async (req, res) => {
  await responder(res, async () => {
    await inventario.editarCompra(Number(req.params.id), req.body ?? {});
    return todo();
  });
});

/** POST /api/inventario/compras/:id/anular: anula una compra sin usar. Devuelve todo. */
inventarioRouter.post("/compras/:id/anular", async (req, res) => {
  await responder(res, async () => {
    await inventario.anularCompra(Number(req.params.id));
    return todo();
  });
});

/** POST /api/inventario/llantas/:id/montar { vehiculoId, posicion, fecha, km?, reemplazada?, nota? }. Devuelve todo. */
inventarioRouter.post("/llantas/:id/montar", async (req, res) => {
  await responder(res, async () => {
    await inventario.montar(Number(req.params.id), req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** POST /api/inventario/llantas/:id/desmontar { fecha, km?, destino: DISPONIBLE|BAJA, nota? }. Devuelve todo. */
inventarioRouter.post("/llantas/:id/desmontar", async (req, res) => {
  await responder(res, async () => {
    await inventario.desmontar(Number(req.params.id), req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** POST /api/inventario/llantas/:id/baja { fecha, nota? }: da de baja una llanta disponible. Devuelve todo. */
inventarioRouter.post("/llantas/:id/baja", async (req, res) => {
  await responder(res, async () => {
    await inventario.darDeBaja(Number(req.params.id), req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** POST /api/inventario/salidas { compraId, vehiculoId, cantidad, fecha, km?, parte?, nota? }: usa repuestos en un vehiculo. Devuelve todo. */
inventarioRouter.post("/salidas", async (req, res) => {
  await responder(res, async () => {
    await inventario.usarRepuesto(req.body ?? {}, req.usuario?.id ?? null);
    return todo();
  });
});

/** POST /api/inventario/salidas/:id/anular: el repuesto vuelve al lote. Devuelve todo. */
inventarioRouter.post("/salidas/:id/anular", async (req, res) => {
  await responder(res, async () => {
    await inventario.anularSalida(Number(req.params.id));
    return todo();
  });
});

// ---------- CUENTAS ENTRE SOCIOS POR REPUESTOS (todos los que ven el inventario, 23/12/2026) ----------
/** GET /api/inventario/cuentas: saldos entre socios, pagos y lo usado sin dueno. */
inventarioRouter.get("/cuentas", async (_req, res) => {
  res.json(await cuentasRepuestos.resumen());
});

/** POST /api/inventario/cuentas/pagos { fecha, deudorId, acreedorId (null = la empresa), monto, nota? }. Devuelve las cuentas. */
inventarioRouter.post("/cuentas/pagos", async (req, res) => {
  await responder(res, async () => {
    await cuentasRepuestos.registrarPago(req.body ?? {}, req.usuario?.id ?? null);
    return cuentasRepuestos.resumen();
  });
});

/** POST /api/inventario/cuentas/pagos/:id/anular. Devuelve las cuentas. */
inventarioRouter.post("/cuentas/pagos/:id/anular", async (req, res) => {
  await responder(res, async () => {
    await cuentasRepuestos.anularPago(Number(req.params.id));
    return cuentasRepuestos.resumen();
  });
});
