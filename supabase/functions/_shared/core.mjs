import * as crypto from "node:crypto";
import * as buffer from "node:buffer";
// \0rolldown/runtime.js
var __commonJSMin = (cb, mod) => () => (mod || (cb((mod = { exports: {} }).exports, mod, mod.exports), cb = null), mod.exports);
var __require = name => { if(name==="node:crypto")return crypto; if(name==="node:buffer")return buffer; throw new Error("Unsupported module"); };
// cloud-core/db.cjs
var require_db = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	async function asyncMap(values, fn) {
		const out = [];
		for (const value of values) out.push(await fn(value));
		return out;
	}
	function parameters(sql, args) {
		let i = 0, quoted = false, out = "";
		for (let j = 0; j < sql.length; j++) {
			const ch = sql[j];
			if (ch === "'") {
				if (quoted && sql[j + 1] === "'") {
					out += "''";
					j++;
					continue;
				}
				quoted = !quoted;
			}
			out += ch === "?" && !quoted ? "$" + ++i : ch;
		}
		if (quoted || i !== args.length) throw new Error("Internal SQL argument mismatch");
		return out;
	}
	function normalize(result) {
		const fields = result.fields || [], numeric = new Set(fields.filter((f) => [
			20,
			21,
			23,
			1700
		].includes(f.dataTypeID)).map((f) => f.name));
		return result.rows.map((row) => {
			const copy = {};
			for (const [key, value] of Object.entries(row)) {
				if (key === "rowid") continue;
				if (value !== null && (numeric.has(key) || typeof value === "bigint")) {
					const n = Number(value);
					if (!Number.isSafeInteger(n)) throw new Error("Database integer exceeds supported range");
					copy[key] = n;
				} else copy[key] = value;
			}
			return copy;
		});
	}
	function facade(executor) {
		return { prepare(sql) {
			const query = async (args) => executor.query(parameters(sql, args), args);
			return {
				async get(...args) {
					return normalize(await query(args))[0];
				},
				async all(...args) {
					return normalize(await query(args));
				},
				async run(...args) {
					await query(args);
				}
			};
		} };
	}
	module.exports = {
		asyncMap,
		facade,
		parameters,
		normalize
	};
}));
// cloud-core/catalogue.cjs
var require_catalogue = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { randomUUID, randomBytes } = __require("node:crypto");
	var CatalogueError = class extends Error {
		constructor(status, message) {
			super(message);
			this.status = status;
		}
	};
	const bad = (message) => {
		throw new CatalogueError(400, message);
	};
	const missing = () => {
		throw new CatalogueError(404, "Record not found.");
	};
	const conflict = (message) => {
		throw new CatalogueError(409, message);
	};
	const clean = (v, min, max, label) => {
		if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) bad(label + " must be between " + min + " and " + max + " characters.");
		return v.trim();
	};
	const integer = (v, min, max, label) => {
		if (!Number.isSafeInteger(v) || v < min || v > max) bad(label + " must be a whole number between " + min + " and " + max + ".");
		return v;
	};
	function decimal(v, max, label) {
		if (typeof v !== "string" || !/^\d{1,9}(\.\d{1,2})?$/.test(v)) bad(label + " must be a non-negative number with up to two decimal places.");
		const [whole, part = ""] = v.split(".");
		return integer(Number(whole) * 100 + Number(part.padEnd(2, "0")), 0, max, label);
	}
	function ctx(auth, ownerOnly = false) {
		if (!auth?.workspace?.id || !auth?.user?.id || !auth?.membershipId) throw new CatalogueError(401, "Authentication required.");
		if (!(ownerOnly ? ["owner"] : ["owner", "manager"]).includes(auth.user.role)) throw new CatalogueError(403, "Access denied.");
		return auth.workspace.id;
	}
	const reasonFor = (body) => clean(body.reason, 3, 500, "Reason");
	const rowObject = (row) => row ? { ...row } : null;
	async function get(db, table, workspace, id) {
		const row = await db.prepare("SELECT * FROM " + table + " WHERE workspace_id=? AND id=?").get(workspace, id);
		if (!row) missing();
		return rowObject(row);
	}
	async function activeCategory(db, w, id) {
		const c = await get(db, "catalogue_categories", w, id);
		if (c.deleted) missing();
		if (c.archived) conflict("Restore this category before assigning products to it.");
		return c;
	}
	function current(row, version) {
		if (!Number.isSafeInteger(version) || row.version !== version) conflict("This record changed. Reload the catalogue and try again.");
	}
	async function writeAudit(db, auth, entity, id, action, reason, before, after) {
		await db.prepare(`INSERT INTO catalogue_audit(id,workspace_id,actor_user_id,actor_membership_id,actor_name,
        actor_employee_id,actor_role,entity_type,entity_id,action,reason,before_json,after_json,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(), auth.workspace.id, auth.user.id, auth.membershipId, auth.user.fullName, auth.user.employeeId, auth.user.role, entity, id, action, reason, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, (/* @__PURE__ */ new Date()).toISOString());
	}
	async function transaction(db, work) {
		return work();
	}
	async function stockBalance(db, w, id) {
		const row = await db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(delta),0) AS quantity FROM catalogue_stock_movements WHERE workspace_id=? AND item_id=?").get(w, id);
		return { available: row.count ? row.quantity : null };
	}
	function dayNow() {
		return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
	}
	function daysTo(date, today) {
		return Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / 864e5);
	}
	function policy(value) {
		if (!["dated", "none"].includes(value)) bad("Choose whether this item has expiry dates.");
		return value;
	}
	function validDate(v) {
		if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < "1900-01-01" || v > "9999-12-31") bad("Enter a valid expiry date.");
		const d = /* @__PURE__ */ new Date(v + "T00:00:00Z");
		if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== v) bad("Enter a valid expiry date.");
		return v;
	}
	function batchState(b, today) {
		if (b.expiry_kind === "unknown") return "unverified";
		if (b.expiry_kind === "none") return "non_expiring";
		if (b.expiry_date <= today) return "expired";
		return daysTo(b.expiry_date, today) <= 90 ? "expiring" : "valid";
	}
	async function batchesFor(db, w, id, today = dayNow()) {
		return (await db.prepare("SELECT * FROM catalogue_batches WHERE workspace_id=? AND item_id=? ORDER BY CASE expiry_kind WHEN 'dated' THEN 0 WHEN 'none' THEN 1 ELSE 2 END,expiry_date,created_at,rowid").all(w, id)).map((b) => ({
			...b,
			status: batchState(b, today),
			days_remaining: b.expiry_date ? daysTo(b.expiry_date, today) : null
		}));
	}
	function eligible(b) {
		return b.quantity > 0 && [
			"expiring",
			"valid",
			"non_expiring"
		].includes(b.status);
	}
	function batchSummary(batches) {
		return {
			sellable: batches.filter(eligible).reduce((n, b) => n + b.quantity, 0),
			expired: batches.filter((b) => b.status === "expired").reduce((n, b) => n + b.quantity, 0),
			unverified: batches.filter((b) => b.status === "unverified").reduce((n, b) => n + b.quantity, 0),
			next_expiry: batches.find((b) => eligible(b) && b.expiry_date)?.expiry_date ?? null
		};
	}
	async function choosePolicy(db, w, item, body) {
		const mode = item.expiry_policy === "unclassified" ? policy(body.expiryPolicy) : item.expiry_policy;
		if (body.expiryPolicy && body.expiryPolicy !== mode) conflict("Expiry tracking cannot be changed on a stock receipt.");
		if (item.expiry_policy === "unclassified") await db.prepare("UPDATE catalogue_items SET expiry_policy=? WHERE workspace_id=? AND id=?").run(mode, w, item.id);
		return mode;
	}
	async function addBatch(db, auth, item, body, quantity, unitCost, kind, reason) {
		const w = auth.workspace.id, mode = await choosePolicy(db, w, item, body);
		let supplier = null;
		if (body.supplierId) {
			if (!["opening", "receipt"].includes(kind) || typeof body.supplierId !== "string") bad("Select a valid supplier for new stock.");
			supplier = await db.prepare("SELECT id,name,archived FROM procurement_suppliers WHERE workspace_id=? AND id=?").get(w, body.supplierId);
			if (!supplier) missing();
			if (supplier.archived) conflict("Choose an active supplier.");
		}
		if (!quantity) return null;
		const lot = clean(body.lotNumber ?? "", 0, 100, "Stock reference") || (mode === "dated" ? "INTERNAL-" + randomUUID() : null);
		const location = clean(body.shelfLocation ?? "", 0, 100, "Shelf location");
		const expiry = mode === "dated" ? validDate(body.expiryDate) : null;
		if (mode === "none" && body.expiryDate) bad("Non-expiring items must not have an expiry date.");
		if (kind === "receipt" && expiry && expiry <= dayNow()) conflict("Cannot receive stock that expires today or has already expired. Record physically present stock through a verified opening count or reconciliation instead.");
		if (lot && mode === "dated" && await db.prepare("SELECT 1 FROM catalogue_batches WHERE workspace_id=? AND item_id=? AND lower(lot_number COLLATE \"C\")=lower(? COLLATE \"C\") AND expiry_kind='dated' AND expiry_date<>? LIMIT 1").get(w, item.id, lot, expiry)) conflict("This manufacturer lot is already recorded with a different expiry date. Check the packaging.");
		const id = randomUUID();
		await db.prepare("INSERT INTO catalogue_batches(id,workspace_id,item_id,lot_number,shelf_location,expiry_kind,expiry_date,quantity,received_quantity,unit_cost_minor,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(id, w, item.id, lot, location, mode, expiry, quantity, quantity, unitCost, (/* @__PURE__ */ new Date()).toISOString());
		if (supplier) await db.prepare("UPDATE catalogue_batches SET supplier_id=?,supplier_name=? WHERE workspace_id=? AND id=?").run(supplier.id, supplier.name, w, id);
		const b = await get(db, "catalogue_batches", w, id);
		await writeAudit(db, auth, "stock", id, "batch_" + kind, reason, null, {
			...b,
			sku: item.sku
		});
		return b;
	}
	function pickingCtx(auth) {
		if (!auth?.workspace?.id || !auth?.user?.id || !auth?.membershipId) throw new CatalogueError(401, "Authentication required.");
		if (![
			"owner",
			"manager",
			"staff"
		].includes(auth.user.role)) throw new CatalogueError(403, "Access denied.");
		return auth.workspace.id;
	}
	async function batchGroups(db, w, today, id = null) {
		const rows = await db.prepare("SELECT * FROM catalogue_batches WHERE workspace_id=? AND (?::text IS NULL OR item_id=?) ORDER BY item_id,CASE expiry_kind WHEN 'dated' THEN 0 WHEN 'none' THEN 1 ELSE 2 END,expiry_date,created_at,rowid").all(w, id, id);
		const grouped = /* @__PURE__ */ new Map();
		for (const b of rows) {
			if (!grouped.has(b.item_id)) grouped.set(b.item_id, []);
			grouped.get(b.item_id).push({
				...b,
				status: batchState(b, today),
				days_remaining: b.expiry_date ? daysTo(b.expiry_date, today) : null
			});
		}
		return grouped;
	}
	async function pickItems(db, auth, id = null) {
		const w = pickingCtx(auth), today = dayNow();
		const items = await db.prepare(`SELECT i.id,i.sku,i.variant,i.price_minor,i.version,p.name AS product_name,c.name AS category_name,
      (SELECT SUM(m.delta) FROM catalogue_stock_movements m WHERE m.workspace_id=i.workspace_id AND m.item_id=i.id) AS available
      FROM catalogue_items i JOIN catalogue_products p ON i.workspace_id=p.workspace_id AND i.product_id=p.id
      JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
      WHERE i.workspace_id=? AND i.deleted=0 AND i.archived=0 AND p.deleted=0 AND c.deleted=0 AND c.archived=0 AND (?::text IS NULL OR i.id=?) ORDER BY p.name,i.variant`).all(w, id, id);
		const grouped = await batchGroups(db, w, today, id);
		return {
			today,
			currency: (await db.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(w))?.currency || "GHS",
			items: items.map((i) => ({
				...i,
				...batchSummary(grouped.get(i.id) || [])
			}))
		};
	}
	async function pickPlan(db, auth, id, quantity) {
		const w = pickingCtx(auth);
		quantity = integer(quantity, 1, 1e8, "Requested quantity");
		const item = (await pickItems(db, auth, id)).items.find((i) => i.id === id);
		if (!item) missing();
		const today = dayNow(), batches = await batchesFor(db, w, id, today), summary = batchSummary(batches);
		if (summary.sellable < quantity) return {
			today,
			item,
			requested: quantity,
			can_fulfil: false,
			...summary,
			picks: [],
			message: "Insufficient verified, unexpired stock. Do not issue expired or unverified units."
		};
		let remaining = quantity;
		const picks = [];
		for (const b of batches.filter(eligible)) {
			if (!remaining) break;
			const take = Math.min(remaining, b.quantity);
			remaining -= take;
			picks.push({
				id: b.id,
				shelf_location: b.shelf_location,
				expiry_date: b.expiry_date,
				expiry_kind: b.expiry_kind,
				quantity: take,
				available: b.quantity
			});
		}
		return {
			today,
			item,
			requested: quantity,
			can_fulfil: true,
			...summary,
			picks,
			message: "Use the earliest expiry first. Match the printed expiry dates and quantities. No stock has been deducted yet."
		};
	}
	async function list(db, auth) {
		const w = ctx(auth), owner = auth.user.role === "owner", today = dayNow();
		const currency = (await db.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(w))?.currency || "GHS";
		const preferences = await db.prepare("SELECT default_markup_bps,version FROM catalogue_preferences WHERE workspace_id=?").get(w) || {
			default_markup_bps: null,
			version: 0
		};
		const grouped = await batchGroups(db, w, today);
		return {
			currency,
			preferences,
			today,
			storage: "cloud",
			categories: await db.prepare("SELECT id,name,archived,deleted,version FROM catalogue_categories WHERE workspace_id=? AND (?=1 OR deleted=0) ORDER BY name").all(w, Number(owner)),
			products: await db.prepare("SELECT id,name,category_id,deleted,version FROM catalogue_products WHERE workspace_id=? AND (?=1 OR deleted=0) ORDER BY name").all(w, Number(owner)),
			items: (await db.prepare(`SELECT i.id,i.product_id,i.variant,i.sku,i.cost_minor,i.markup_bps,i.price_minor,
              i.pricing_mode,i.manual_price_minor,i.expiry_policy,i.low_stock_threshold,i.archived,i.deleted,i.version,i.created_at,i.updated_at,p.name AS product_name,
              p.category_id,p.version AS product_version,p.deleted AS product_deleted,c.name AS category_name,c.archived AS category_archived,
              c.deleted AS category_deleted,
              (SELECT SUM(m.delta) FROM catalogue_stock_movements m WHERE m.workspace_id=i.workspace_id AND m.item_id=i.id) AS available
            FROM catalogue_items i JOIN catalogue_products p ON p.workspace_id=i.workspace_id AND p.id=i.product_id
            JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
            WHERE i.workspace_id=? AND (?=1 OR (i.deleted=0 AND p.deleted=0 AND c.deleted=0)) ORDER BY p.name,i.variant`).all(w, Number(owner))).map((i) => {
				const batches = grouped.get(i.id) || [];
				return {
					...i,
					batches,
					...batchSummary(batches)
				};
			})
		};
	}
	async function category(db, auth, body, id = null) {
		const w = ctx(auth), reason = id ? reasonFor(body) : "New category", name = clean(body.name, 2, 80, "Category name");
		return await transaction(db, async () => {
			if (!id) {
				id = randomUUID();
				await db.prepare("INSERT INTO catalogue_categories(id,workspace_id,name) VALUES(?,?,?)").run(id, w, name);
				await writeAudit(db, auth, "category", id, "category_created", reason, null, await get(db, "catalogue_categories", w, id));
			} else {
				const old = await get(db, "catalogue_categories", w, id);
				current(old, body.version);
				if (old.deleted) missing();
				const archived = integer(body.archived, 0, 1, "Archived");
				if (archived && await db.prepare(`SELECT 1 FROM catalogue_products p JOIN catalogue_items i
                ON i.workspace_id=p.workspace_id AND i.product_id=p.id WHERE p.workspace_id=? AND p.category_id=? AND p.deleted=0 AND i.deleted=0 AND i.archived=0 LIMIT 1`).get(w, id)) conflict("Archive or move active items before archiving this category.");
				if (old.name === name && old.archived === archived) conflict("No changes were made.");
				await db.prepare("UPDATE catalogue_categories SET name=?,archived=?,version=version+1 WHERE workspace_id=? AND id=?").run(name, archived, w, id);
				await writeAudit(db, auth, "category", id, "category_updated", reason, old, await get(db, "catalogue_categories", w, id));
			}
			return await list(db, auth);
		});
	}
	function itemValues(body) {
		if (!["auto", "manual"].includes(body.pricingMode)) bad("Choose automatic or manual pricing.");
		const cost = decimal(body.cost, 1e8, "Cost price");
		return {
			variant: clean(body.variant ?? "", 0, 80, "Variant"),
			cost_minor: cost,
			markup_bps: body.pricingMode === "auto" ? decimal(body.markup, 1e5, "Markup") : 0,
			pricing_mode: body.pricingMode,
			manual_price_minor: body.pricingMode === "manual" ? decimal(body.manualPrice, 11e8, "Selling price") : null,
			low_stock_threshold: integer(body.lowStockThreshold, 0, 1e6, "Low-stock threshold")
		};
	}
	async function generateSku(db, w) {
		for (let i = 0; i < 20; i++) {
			const code = "DS-" + randomBytes(6).toString("hex").toUpperCase();
			if (!await db.prepare("SELECT 1 FROM catalogue_items WHERE workspace_id=? AND sku=?").get(w, code)) return code;
		}
		throw new Error("Unable to allocate unique SKU");
	}
	async function recordMovement(db, auth, item, kind, delta, unitCost, reason, batch = null, auditKind = kind) {
		const w = auth.workspace.id;
		const before = await stockBalance(db, w, item.id);
		const id = randomUUID(), createdAt = (/* @__PURE__ */ new Date()).toISOString();
		await db.prepare(`INSERT INTO catalogue_stock_movements(id,workspace_id,item_id,kind,delta,unit_cost_minor,actor_membership_id,reason,created_at,batch_id)
        VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, w, item.id, kind, delta, unitCost, auth.membershipId, reason, createdAt, batch?.id ?? null);
		await writeAudit(db, auth, "stock", id, "stock_" + auditKind, reason, {
			sku: item.sku,
			available: before.available
		}, {
			sku: item.sku,
			item_id: item.id,
			available: (await stockBalance(db, w, item.id)).available,
			quantity_change: delta,
			unit_cost_minor: unitCost,
			batch_id: batch?.id ?? null,
			lot_number: batch?.lot_number ?? null,
			expiry_date: batch?.expiry_date ?? null,
			supplier_name: batch?.supplier_name ?? null
		});
	}
	async function createItem(db, auth, body) {
		const w = ctx(auth), reason = body.productId ? "New variant" : "New product";
		if (!body.productId && (typeof body.categoryId !== "string" || !body.categoryId.trim())) bad("Select a category before adding a product.");
		return await transaction(db, async () => {
			let pricedBody = body;
			if (body.pricingMode === "auto") {
				const pref = await db.prepare("SELECT default_markup_bps,version FROM catalogue_preferences WHERE workspace_id=?").get(w);
				if (body.markupPreferenceVersion !== void 0 && body.markupPreferenceVersion !== (pref?.version ?? 0)) conflict("The default profit markup has changed. Reload inventory and review the selling price.");
				if (pref?.default_markup_bps != null) {
					const defaultMarkup = pref.default_markup_bps;
					if (body.markup != null && body.markup !== "" && decimal(body.markup, 1e5, "Markup") !== defaultMarkup) conflict("Automatic pricing uses the pharmacy's fixed profit markup. Reload inventory or use manual selling price.");
					pricedBody = {
						...body,
						markup: (defaultMarkup / 100).toFixed(2)
					};
				}
			}
			const values = itemValues(pricedBody), expiryPolicy = policy(body.expiryPolicy), opening = integer(body.openingQuantity, 0, 1e8, "Opening quantity");
			let p;
			if (body.productId) {
				p = await get(db, "catalogue_products", w, body.productId);
				current(p, body.productVersion);
				if (p.deleted) missing();
				await activeCategory(db, w, p.category_id);
				if (!values.variant) bad("Give the new variant a name.");
			} else {
				const cat = await db.prepare("SELECT * FROM catalogue_categories WHERE workspace_id=? AND id=? AND archived=0 AND deleted=0").get(w, body.categoryId);
				if (!cat) bad("Select an active category before adding a product.");
				const id = randomUUID(), name = clean(body.productName, 2, 120, "Product name");
				await db.prepare("INSERT INTO catalogue_products(id,workspace_id,category_id,name) VALUES(?,?,?,?)").run(id, w, body.categoryId, name);
				p = await get(db, "catalogue_products", w, id);
				await writeAudit(db, auth, "product", id, "product_created", reason, null, {
					...p,
					category_name: cat.name
				});
			}
			const id = randomUUID();
			await db.prepare(`INSERT INTO catalogue_items(id,workspace_id,product_id,variant,sku,cost_minor,markup_bps,low_stock_threshold,pricing_mode,manual_price_minor,expiry_policy)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, w, p.id, values.variant, await generateSku(db, w), values.cost_minor, values.markup_bps, values.low_stock_threshold, values.pricing_mode, values.manual_price_minor, expiryPolicy);
			const item = await get(db, "catalogue_items", w, id);
			await writeAudit(db, auth, "item", id, "item_created", reason, null, {
				...item,
				product_name: p.name
			});
			const batch = await addBatch(db, auth, item, body, opening, values.cost_minor, "opening", reason);
			await recordMovement(db, auth, item, "opening", opening, values.cost_minor, reason, batch);
			return await list(db, auth);
		});
	}
	async function updateItem(db, auth, id, body) {
		const w = ctx(auth), reason = reasonFor(body), values = itemValues(body);
		const archived = integer(body.archived, 0, 1, "Archived"), name = clean(body.productName, 2, 120, "Product name");
		return await transaction(db, async () => {
			const old = await get(db, "catalogue_items", w, id), p = await get(db, "catalogue_products", w, old.product_id);
			current(old, body.version);
			current(p, body.productVersion);
			if (old.deleted || p.deleted) missing();
			const cat = await get(db, "catalogue_categories", w, body.categoryId);
			if (cat.deleted) missing();
			const groupChanged = p.name !== name || p.category_id !== cat.id;
			if (cat.archived && (!archived || groupChanged)) conflict("Restore or choose an active category first.");
			const itemChanged = Object.entries(values).some(([k, v]) => old[k] !== v) || archived !== old.archived;
			if (!groupChanged && !itemChanged) conflict("No changes were made.");
			if (groupChanged) {
				await db.prepare("UPDATE catalogue_products SET name=?,category_id=?,version=version+1 WHERE workspace_id=? AND id=?").run(name, cat.id, w, p.id);
				await writeAudit(db, auth, "product", p.id, "product_updated", reason, {
					...p,
					category_name: (await get(db, "catalogue_categories", w, p.category_id)).name
				}, {
					...await get(db, "catalogue_products", w, p.id),
					category_name: cat.name
				});
			}
			if (itemChanged) {
				await db.prepare(`UPDATE catalogue_items SET variant=?,cost_minor=?,markup_bps=?,low_stock_threshold=?,archived=?,pricing_mode=?,manual_price_minor=?,
                version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?`).run(values.variant, values.cost_minor, values.markup_bps, values.low_stock_threshold, archived, values.pricing_mode, values.manual_price_minor, w, id);
				await writeAudit(db, auth, "item", id, "item_updated", reason, {
					...old,
					product_name: p.name
				}, {
					...await get(db, "catalogue_items", w, id),
					product_name: name
				});
			}
			return await list(db, auth);
		});
	}
	async function audit(db, auth) {
		const w = ctx(auth, true);
		return (await db.prepare("SELECT * FROM catalogue_audit WHERE workspace_id=? ORDER BY created_at DESC,rowid DESC LIMIT 200").all(w)).map(({ before_json, after_json, ...row }) => ({
			...row,
			before: before_json ? JSON.parse(before_json) : null,
			after: after_json ? JSON.parse(after_json) : null
		}));
	}
	async function itemHistory(db, auth, id) {
		const w = ctx(auth), item = await get(db, "catalogue_items", w, id);
		if (auth.user.role !== "owner" && (item.deleted || (await get(db, "catalogue_products", w, item.product_id)).deleted)) missing();
		const parse = ({ before_json, after_json, ...row }) => ({
			...row,
			before: before_json ? JSON.parse(before_json) : null,
			after: after_json ? JSON.parse(after_json) : null
		});
		const events = (await db.prepare(`SELECT * FROM catalogue_audit WHERE workspace_id=? AND (
      (entity_type='item' AND entity_id=?) OR
      (entity_type='product' AND entity_id=? AND action<>'product_created') OR
      (entity_type='stock' AND ((after_json::jsonb->>'item_id')=? OR (before_json::jsonb->>'item_id')=? OR entity_id IN
        (SELECT id FROM catalogue_stock_movements WHERE workspace_id=? AND item_id=?)))
      ) AND action NOT IN ('batch_opening','batch_receipt','batch_count_corrected','batch_reconciled')
      ORDER BY created_at DESC,rowid DESC LIMIT 200`).all(w, id, item.product_id, id, id, w, id)).map(parse);
		const created = await db.prepare("SELECT * FROM catalogue_audit WHERE workspace_id=? AND entity_type='item' AND entity_id=? AND action='item_created' ORDER BY created_at,rowid LIMIT 1").get(w, id);
		const last = await db.prepare(`SELECT * FROM catalogue_audit WHERE workspace_id=? AND entity_type='stock' AND action='stock_receipt'
      AND ((after_json::jsonb->>'item_id')=? OR entity_id IN (SELECT id FROM catalogue_stock_movements WHERE workspace_id=? AND item_id=?))
      ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(w, id, w, id);
		return {
			events,
			created: created ? parse(created) : null,
			lastRestock: last ? parse(last) : null
		};
	}
	async function setPreferences(db, auth, body) {
		const w = ctx(auth, true), markup = decimal(body.defaultMarkup, 1e5, "Default markup");
		return await transaction(db, async () => {
			const old = await db.prepare("SELECT * FROM catalogue_preferences WHERE workspace_id=?").get(w);
			current(old || { version: 0 }, body.version);
			const reason = old ? reasonFor(body) : "Initial pricing default";
			if (old?.default_markup_bps === markup) conflict("No changes were made.");
			await db.prepare(`INSERT INTO catalogue_preferences(workspace_id,default_markup_bps) VALUES(?,?)
          ON CONFLICT(workspace_id) DO UPDATE SET default_markup_bps=excluded.default_markup_bps,version=catalogue_preferences.version+1`).run(w, markup);
			await writeAudit(db, auth, "settings", w, old ? "default_markup_updated" : "default_markup_created", reason, old, await db.prepare("SELECT * FROM catalogue_preferences WHERE workspace_id=?").get(w));
			return await list(db, auth);
		});
	}
	async function stock(db, auth, id, body) {
		const w = ctx(auth, [
			"adjustment",
			"reconcile",
			"metadata"
		].includes(body.kind));
		if (![
			"opening",
			"receipt",
			"adjustment",
			"reconcile",
			"metadata"
		].includes(body.kind)) bad("Invalid stock operation.");
		const reason = body.kind === "opening" ? "Opening count" : body.kind === "receipt" ? "Restock" : reasonFor(body);
		return await transaction(db, async () => {
			const item = await get(db, "catalogue_items", w, id), p = await get(db, "catalogue_products", w, item.product_id);
			current(item, body.version);
			if (item.deleted || p.deleted) missing();
			const before = (await stockBalance(db, w, id)).available;
			let delta, unitCost = null, batch = null;
			if (body.kind === "opening") {
				if (before !== null) conflict("Opening stock has already been recorded.");
				delta = integer(body.quantity, 0, 1e8, "Opening quantity");
				unitCost = item.cost_minor;
				batch = await addBatch(db, auth, item, body, delta, unitCost, "opening", reason);
			} else if (body.kind === "receipt") {
				if (item.archived || (await get(db, "catalogue_categories", w, p.category_id)).archived) conflict("Restore this item before receiving new stock.");
				if (before === null) conflict("Enter an opening count first.");
				delta = integer(body.quantity, 1, 1e8, "Quantity received");
				unitCost = decimal(body.unitCost, 1e8, "Purchase unit cost");
				batch = await addBatch(db, auth, item, body, delta, unitCost, "receipt", reason);
			} else {
				if (before === null) conflict("Enter an opening count first.");
				if (typeof body.batchId !== "string" || !body.batchId) bad("Select the exact stock batch.");
				const old = await get(db, "catalogue_batches", w, body.batchId);
				if (old.item_id !== id) missing();
				if (body.kind === "metadata") {
					if (old.expiry_kind === "unknown") conflict("Verify unclassified stock instead.");
					const lot = clean(body.lotNumber ?? old.lot_number ?? "", 0, 100, "Stock reference") || (old.expiry_kind === "dated" ? "INTERNAL-" + randomUUID() : null);
					const expiry = old.expiry_kind === "dated" ? validDate(body.expiryDate) : null;
					const location = clean(body.shelfLocation ?? old.shelf_location ?? "", 0, 100, "Shelf location");
					if (lot && expiry && await db.prepare("SELECT 1 FROM catalogue_batches WHERE workspace_id=? AND item_id=? AND id<>? AND lower(lot_number COLLATE \"C\")=lower(? COLLATE \"C\") AND expiry_kind='dated' AND expiry_date<>? LIMIT 1").get(w, id, old.id, lot, expiry)) conflict("Another receipt for this lot has a different date. Verify all related physical stock before resolving the discrepancy.");
					if (lot === old.lot_number && expiry === old.expiry_date && location === old.shelf_location) conflict("No changes were made.");
					await db.prepare("UPDATE catalogue_batches SET lot_number=?,expiry_date=?,shelf_location=? WHERE workspace_id=? AND id=?").run(lot, expiry, location, w, old.id);
					await writeAudit(db, auth, "stock", old.id, "batch_details_corrected", reason, old, {
						...await get(db, "catalogue_batches", w, old.id),
						sku: item.sku
					});
					await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
					return await list(db, auth);
				}
				if (body.kind === "reconcile") {
					if (old.expiry_kind !== "unknown") conflict("Only unverified stock can be assigned to verified batches.");
					const quantity = integer(body.quantity, 1, old.quantity, "Verified quantity");
					batch = await addBatch(db, auth, item, body, quantity, old.unit_cost_minor, "reconciled", reason);
					await db.prepare("UPDATE catalogue_batches SET quantity=quantity-? WHERE workspace_id=? AND id=?").run(quantity, w, old.id);
					await writeAudit(db, auth, "stock", old.id, "batch_reconciled_transfer", reason, old, {
						...await get(db, "catalogue_batches", w, old.id),
						destination_batch_id: batch.id,
						quantity_transferred: quantity,
						sku: item.sku
					});
					await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
					return await list(db, auth);
				}
				const quantity = integer(body.quantity, 0, 1e8, "Actual batch count");
				if (old.expiry_kind === "unknown" && quantity > old.quantity) conflict("Verify additional units as a new batch instead.");
				delta = quantity - old.quantity;
				if (!delta) conflict("The counted stock already matches the recorded amount.");
				await db.prepare("UPDATE catalogue_batches SET quantity=? WHERE workspace_id=? AND id=?").run(quantity, w, old.id);
				batch = await get(db, "catalogue_batches", w, old.id);
				await writeAudit(db, auth, "stock", old.id, "batch_count_corrected", reason, old, {
					...batch,
					sku: item.sku
				});
			}
			if ((before ?? 0) + delta > 1e8 || (before ?? 0) + delta < 0) bad("Stock balance is outside the supported range.");
			await recordMovement(db, auth, item, body.kind, delta, unitCost, reason, batch);
			await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
			return await list(db, auth);
		});
	}
	async function requireEmpty(db, w, id) {
		const count = (await stockBalance(db, w, id)).available;
		if (count === null) conflict("Enter the opening count before deleting this item.");
		if (count !== 0) conflict("This item has stock. Resolve the stock balance before deleting it.");
	}
	async function remove(db, auth, type, id, body) {
		const w = ctx(auth, true), reason = reasonFor(body);
		const table = {
			category: "catalogue_categories",
			product: "catalogue_products",
			item: "catalogue_items"
		}[type];
		if (!table) bad("Invalid record type.");
		const deleted = integer(body.deleted, 0, 1, "Deleted");
		return await transaction(db, async () => {
			const old = await get(db, table, w, id);
			current(old, body.version);
			if (old.deleted === deleted) conflict("No changes were made.");
			if (type === "category" && deleted) {
				if (await db.prepare("SELECT 1 FROM catalogue_products WHERE workspace_id=? AND category_id=? AND deleted=0 LIMIT 1").get(w, id)) conflict("Move or delete all products in this category first.");
			}
			if (type === "product") {
				if (deleted) for (const item of await db.prepare("SELECT id FROM catalogue_items WHERE workspace_id=? AND product_id=? AND deleted=0").all(w, id)) await requireEmpty(db, w, item.id);
				else await activeCategory(db, w, old.category_id);
			}
			if (type === "item") {
				const p = await get(db, "catalogue_products", w, old.product_id);
				current(p, body.productVersion);
				if (p.deleted) conflict("Restore the parent product first.");
				if (deleted) {
					await requireEmpty(db, w, id);
					if ((await db.prepare("SELECT COUNT(*) AS n FROM catalogue_items WHERE workspace_id=? AND product_id=? AND deleted=0").get(w, p.id)).n <= 1) conflict("Delete the parent product instead of its last remaining item.");
				} else await activeCategory(db, w, p.category_id);
			}
			await db.prepare("UPDATE " + table + " SET deleted=?,version=version+1 WHERE workspace_id=? AND id=?").run(deleted, w, id);
			await writeAudit(db, auth, type, id, type + (deleted ? "_deleted" : "_restored"), reason, old, await get(db, table, w, id));
			return await list(db, auth);
		});
	}
	async function consumeSale(db, auth, line, invoice) {
		const w = pickingCtx(auth), id = line.itemId;
		const item = await get(db, "catalogue_items", w, id);
		current(item, line.version);
		if (item.price_minor !== line.unitPriceMinor) conflict("Selling price changed. Refresh the cart.");
		const plan = await pickPlan(db, auth, id, line.quantity);
		if (!plan.can_fulfil) conflict("Not enough eligible stock. Refresh the cart.");
		const actual = plan.picks.map((p) => ({
			id: p.id,
			quantity: p.quantity,
			expiryDate: p.expiry_date
		}));
		if (JSON.stringify(actual) !== JSON.stringify(line.picks)) conflict("Expiry or quantity changed. Check the stock again.");
		let cost = 0, unknown = false;
		const picks = await asyncMap(plan.picks, async (p) => {
			const b = await get(db, "catalogue_batches", w, p.id);
			await db.prepare("UPDATE catalogue_batches SET quantity=quantity-? WHERE workspace_id=? AND id=?").run(p.quantity, w, b.id);
			await recordMovement(db, auth, item, "adjustment", -p.quantity, null, "Sale " + invoice, b, "sale");
			if (b.unit_cost_minor == null) unknown = true;
			else cost += b.unit_cost_minor * p.quantity;
			return {
				...p,
				unit_cost_minor: b.unit_cost_minor
			};
		});
		await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
		return {
			name: plan.item.product_name + (plan.item.variant ? " · " + plan.item.variant : ""),
			sku: item.sku,
			quantity: line.quantity,
			unitPriceMinor: item.price_minor,
			cost: unknown ? null : cost,
			picks
		};
	}
	async function restoreRefundStock(db, auth, line, picks, invoice) {
		const w = ctx(auth), item = await get(db, "catalogue_items", w, line.item_id);
		const product = await get(db, "catalogue_products", w, item.product_id);
		if (item.deleted || item.archived || product.deleted) conflict("Restore the product before returning stock, or record a refund only.");
		await activeCategory(db, w, product.category_id);
		const before = (await stockBalance(db, w, item.id)).available;
		if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || before === null || before + line.quantity > 1e8) conflict("Cannot safely restore this stock. Record a refund only.");
		if (!picks.length || picks.reduce((n, p) => n + p.quantity, 0) !== line.quantity || new Set(picks.map((p) => p.stock_id)).size !== picks.length) conflict("Original stock allocation is unavailable. Record a refund only.");
		for (const p of picks) {
			const b = await get(db, "catalogue_batches", w, p.stock_id);
			if (b.item_id !== item.id || b.expiry_date !== p.expiry_date || b.unit_cost_minor !== p.unit_cost_minor || ![
				"valid",
				"expiring",
				"non_expiring"
			].includes(batchState(b, dayNow())) || !Number.isSafeInteger(p.quantity) || p.quantity <= 0 || b.quantity + p.quantity > 1e8) conflict("Original stock is expired, unverified or changed. Record a refund only.");
			await db.prepare("UPDATE catalogue_batches SET quantity=quantity+? WHERE workspace_id=? AND id=?").run(p.quantity, w, b.id);
			await recordMovement(db, auth, item, "adjustment", p.quantity, null, "Refund " + invoice, b, "refund_return");
		}
		await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, item.id);
	}
	async function reconcileCount(db, auth, id, body) {
		const w = ctx(auth, true), reason = reasonFor(body);
		const count = integer(body.count, 0, 1e8, "Actual quantity");
		return await transaction(db, async () => {
			const item = await get(db, "catalogue_items", w, id);
			current(item, body.version);
			if (item.deleted || (await get(db, "catalogue_products", w, item.product_id)).deleted) missing();
			if (![
				"dated",
				"none",
				"unknown"
			].includes(body.expiryKind)) bad("Select an expiry group.");
			const date = body.expiryKind === "dated" ? validDate(body.expiryDate) : null;
			const records = (await batchesFor(db, w, id)).filter((b) => b.expiry_kind === body.expiryKind && b.expiry_date === date);
			if (!records.length) missing();
			const before = records.reduce((n, b) => n + b.quantity, 0);
			if (count > before) {
				if (body.expiryKind === "unknown" || records.some((b) => b.unit_cost_minor == null) || new Set(records.map((b) => b.unit_cost_minor)).size !== 1) conflict("Extra units need a verified expiry and known cost. Correct the exact receipt in Stock history, or use Restock for a new purchase.");
				const delta = count - before, b = records[records.length - 1];
				if (((await stockBalance(db, w, id)).available ?? 0) + delta > 1e8) bad("Stock balance is outside the supported range.");
				await db.prepare("UPDATE catalogue_batches SET quantity=quantity+? WHERE workspace_id=? AND id=?").run(delta, w, b.id);
				await recordMovement(db, auth, item, "adjustment", delta, null, reason, b, "reconciliation");
				await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
				return await list(db, auth);
			}
			if (count === before) conflict("Physical count already matches recorded stock.");
			let remaining = before - count;
			for (const b of records) {
				const qty = Math.min(remaining, b.quantity);
				if (!qty) continue;
				remaining -= qty;
				await db.prepare("UPDATE catalogue_batches SET quantity=quantity-? WHERE workspace_id=? AND id=?").run(qty, w, b.id);
				await recordMovement(db, auth, item, "adjustment", -qty, null, reason, b, "reconciliation");
			}
			await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
			return await list(db, auth);
		});
	}
	async function receivePurchaseLine(db, auth, id, body) {
		const w = ctx(auth), reason = reasonFor(body), item = await get(db, "catalogue_items", w, id), p = await get(db, "catalogue_products", w, item.product_id);
		current(item, body.version);
		if (item.deleted || p.deleted) missing();
		if (item.archived) conflict("Restore the item before receiving stock.");
		await activeCategory(db, w, p.category_id);
		const before = (await stockBalance(db, w, id)).available;
		if (before === null) conflict("Record an opening count before receiving stock.");
		const quantity = integer(body.quantity, 1, 1e8, "Quantity received"), cost = decimal(body.unitCost, 1e8, "Purchase unit cost");
		if (before + quantity > 1e8) bad("Stock balance is outside the supported range.");
		const batch = await addBatch(db, auth, item, body, quantity, cost, "receipt", reason);
		await recordMovement(db, auth, item, "receipt", quantity, cost, reason, batch);
		await db.prepare("UPDATE catalogue_items SET version=version+1,updated_at=to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') WHERE workspace_id=? AND id=?").run(w, id);
		return {
			batch,
			quantity,
			cost,
			name: p.name + (item.variant ? " · " + item.variant : ""),
			sku: item.sku
		};
	}
	module.exports = {
		receivePurchaseLine,
		consumeSale,
		restoreRefundStock,
		reconcileCount,
		CatalogueError,
		list,
		category,
		createItem,
		updateItem,
		audit,
		decimal,
		setPreferences,
		stock,
		remove,
		pickItems,
		pickPlan,
		itemHistory
	};
}));
// cloud-core/sharedSecurity.cjs
var require_sharedSecurity = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { randomUUID } = __require("node:crypto");
	const { CatalogueError } = require_catalogue();
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const permissions = {
		pos: "Complete sales",
		sales: "View sales and receipts",
		refunds: "Record refunds",
		inventory: "View and edit catalogue",
		stock: "Receive or correct stock",
		suppliers: "Manage suppliers and purchases",
		supplierPayments: "Record supplier payments",
		expenses: "View and record expenses",
		finance: "Financial reports and cash reconciliation",
		customers: "Manage customer directory and purchase history",
		customerLink: "Link a registered customer to a sale"
	};
	const defaults = {
		owner: Object.keys(permissions),
		manager: Object.keys(permissions),
		staff: [
			"pos",
			"sales",
			"customerLink"
		]
	};
	async function access(db, auth) {
		const base = defaults[auth.user.role] || [];
		if (auth.user.role === "owner") return base;
		const row = await db.prepare("SELECT denied_json FROM employee_permissions WHERE workspace_id=? AND membership_id=?").get(auth.workspace.id, auth.membershipId);
		let denied = [];
		if (row) try {
			denied = JSON.parse(row.denied_json);
			if (!Array.isArray(denied)) denied = base;
		} catch {
			denied = base;
		}
		return base.filter((p) => !denied.includes(p));
	}
	function needs(path, method, role) {
		path = path.replace(/\/+$/, "");
		if (path.startsWith("/api/operations")) {
			const p = path.slice(15);
			if (p === "/scan") return ["pos"];
			if (p === "/customer-lookup") return ["pos", "customerLink"];
			if (p === "/customers" || /^\/customers\/[^/]+$/.test(p)) return ["customers"];
			if (/^\/barcodes\/[^/]+$/.test(p)) return method === "GET" ? ["inventory"] : ["inventory", "stock"];
			if (p === "/alerts") return ["inventory"];
			if (p === "/reports") return ["finance"];
			return ["__unknown"];
		}
		if (path.startsWith("/api/catalogue")) {
			const p = path.slice(14);
			if (p === "/restock-imports" || p.startsWith("/restock-imports/")) return ["inventory", "stock"];
			if (p === "/pick-items" || /^\/pick-plan\/[^/]+$/.test(p)) return ["pos"];
			if (/^\/items\/[^/]+\/stock$/.test(p) || /^\/items\/[^/]+\/reconcile$/.test(p)) return ["inventory", "stock"];
			if (/^\/items\/[^/]+$/.test(p) || p === "/items") return method === "GET" ? ["inventory"] : ["inventory", "stock"];
			return ["inventory"];
		}
		if (path.startsWith("/api/business")) {
			const p = path.slice(13);
			if (p === "/sales" && method === "POST") return ["pos"];
			if (/^\/sales\/[^/]+\/refund$/.test(p)) return ["sales", "refunds"];
			if (p === "/sales" || /^\/sales\/[^/]+$/.test(p)) return ["sales"];
			if (p === "/summary") return [role === "staff" ? "sales" : "finance"];
			if (p === "/expenses") return ["expenses"];
			return ["finance"];
		}
		if (path.startsWith("/api/procurement")) {
			const p = path.slice(16);
			if (p === "/supplier-options") return ["stock"];
			if (/^\/suppliers\/[^/]+\/spending$/.test(p) && method !== "GET" || /^\/purchases\/[^/]+\/payments$/.test(p)) return ["suppliers", "supplierPayments"];
			if (p === "/purchases" && method === "POST") return [
				"suppliers",
				"stock",
				"inventory"
			];
			return ["suppliers"];
		}
		return [];
	}
	async function event(db, auth, type, subject, details) {
		await db.prepare("INSERT INTO security_events VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(), auth.workspace.id, auth.membershipId, auth.user.fullName || "", auth.user.employeeId || "", type, subject, details, (/* @__PURE__ */ new Date()).toISOString());
	}
	async function directory(db, auth) {
		if (auth.user.role !== "owner") fail(403, "Only the owner may manage permissions.");
		return (await db.prepare("SELECT m.id,m.employee_id,m.role,m.status,u.full_name,p.denied_json,p.version FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN employee_permissions p ON p.workspace_id=m.workspace_id AND p.membership_id=m.id WHERE m.workspace_id=? AND m.role<>'owner' ORDER BY m.employee_id").all(auth.workspace.id)).map((r) => ({
			id: r.id,
			employeeId: r.employee_id,
			role: r.role,
			status: r.status,
			name: r.full_name,
			allowed: defaults[r.role].filter((p) => !JSON.parse(r.denied_json || "[]").includes(p)),
			eligible: defaults[r.role],
			version: r.version || 0
		}));
	}
	async function setAccess(db, auth, id, body) {
		if (auth.user.role !== "owner") fail(403, "Only the owner may manage permissions.");
		const reason = typeof body.reason === "string" ? body.reason.trim() : "";
		if (reason.length < 3 || reason.length > 250 || !Array.isArray(body.allowed) || !Number.isSafeInteger(body.version)) fail(400, "Choose permissions and a reason.");
		{
			const employee = (await directory(db, auth)).find((r) => r.id === id);
			if (!employee || employee.status !== "active") fail(404, "Active employee not found on this server. Ask them to sign in online first.");
			if (employee.version !== body.version) fail(409, "Permissions changed. Reload and review them again.");
			if (new Set(body.allowed).size !== body.allowed.length || !body.allowed.every((p) => employee.eligible.includes(p))) fail(400, "Cannot grant permissions beyond the assigned role.");
			const denied = Object.keys(permissions).filter((p) => !body.allowed.includes(p));
			await db.prepare("INSERT INTO employee_permissions VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,membership_id) DO UPDATE SET denied_json=excluded.denied_json,version=excluded.version,updated_at=excluded.updated_at").run(auth.workspace.id, id, JSON.stringify(denied), employee.version + 1, (/* @__PURE__ */ new Date()).toISOString());
			await event(db, auth, "permission_changed", employee.employeeId, JSON.stringify({
				before: employee.allowed,
				after: body.allowed,
				reason
			}));
			return await directory(db, auth);
		}
	}
	async function review(db, auth) {
		if (auth.user.role !== "owner") fail(403, "Only the owner may review security activity.");
		const w = auth.workspace.id, since = (/* @__PURE__ */ new Date(Date.now() - 6048e5)).toISOString();
		return {
			events: await db.prepare("SELECT actor_name,actor_employee_id,event_type,subject,details,created_at FROM security_events WHERE workspace_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100").all(w),
			refunds: await db.prepare("SELECT actor_name,actor_employee_id,COUNT(*) AS count FROM business_refunds WHERE workspace_id=? AND created_at>=? GROUP BY actor_membership_id,actor_name,actor_employee_id HAVING COUNT(*)>=3 ORDER BY count DESC LIMIT 30").all(w, since),
			differences: await db.prepare("SELECT actor_name,actor_employee_id,business_day,counted_minor-(opening_minor+cash_sales_minor-cash_refunds_minor+other_in_minor-other_out_minor) AS variance,created_at FROM business_cash_counts WHERE workspace_id=? AND created_at>=? AND counted_minor<>(opening_minor+cash_sales_minor-cash_refunds_minor+other_in_minor-other_out_minor) ORDER BY created_at DESC LIMIT 50").all(w, since),
			denied: await db.prepare("SELECT actor_name,actor_employee_id,COUNT(*) AS count FROM security_events WHERE workspace_id=? AND event_type='access_denied' AND created_at>=? GROUP BY actor_membership_id,actor_name,actor_employee_id HAVING COUNT(*)>=3 ORDER BY count DESC LIMIT 30").all(w, since),
			since
		};
	}
	module.exports = {
		permissions,
		access,
		needs,
		directory,
		setAccess,
		review
	};
}));
// cloud-core/operations.cjs
var require_operations = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { randomUUID, randomBytes } = __require("node:crypto"), catalogue = require_catalogue();
	const { CatalogueError } = catalogue;
	const fail = (n, m) => {
		throw new CatalogueError(n, m);
	};
	const today = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
	function workspace(auth, roles = ["owner", "manager"]) {
		if (!auth?.workspace?.id || !auth?.membershipId || !auth?.user?.id) fail(401, "Sign in first.");
		if (!roles.includes(auth.user.role)) fail(403, "Access denied.");
		return auth.workspace.id;
	}
	function text(x, label, min = 0, max = 100) {
		if (typeof x !== "string" || x.trim().length < min || x.trim().length > max || /[\u0000-\u001f\u007f]/.test(x)) fail(400, "Enter a valid " + label + ".");
		return x.trim();
	}
	function number(x, min, max, label) {
		if (!Number.isSafeInteger(x) || x < min || x > max) fail(400, "Invalid " + label + ".");
		return x;
	}
	function date(x) {
		if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x) || !Number.isFinite(Date.parse(x + "T00:00:00Z")) || (/* @__PURE__ */ new Date(x + "T00:00:00Z")).toISOString().slice(0, 10) !== x) fail(400, "Invalid date.");
		return x;
	}
	function period(q) {
		const to = date(q.to || today()), from = date(q.from || to.slice(0, 7) + "-01");
		if (to > today() || from > to || (Date.parse(to) - Date.parse(from)) / 864e5 > 365) fail(400, "Select a period of up to 366 days, ending today or earlier.");
		return {
			from,
			to
		};
	}
	function pageFor(q) {
		return number(Number(q.page ?? 1), 1, 1e5, "page");
	}
	const paginate = (rows, count, page, limit = 20) => ({
		rows,
		count,
		page,
		pages: Math.max(1, Math.ceil(count / limit))
	});
	async function tx(db, fn) {
		return fn();
	}
	async function audit(db, a, entity, id, action, reason) {
		await db.prepare("INSERT INTO operations_events VALUES(?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), a.workspace.id, a.membershipId, a.user.fullName, a.user.employeeId, entity, id, action, reason, (/* @__PURE__ */ new Date()).toISOString());
	}
	async function events(db, a, entity, id) {
		return await db.prepare("SELECT actor_name,actor_employee_id,action,reason,created_at FROM operations_events WHERE workspace_id=? AND entity_type=? AND entity_id=? ORDER BY created_at DESC,rowid DESC LIMIT 30").all(a.workspace.id, entity, id);
	}
	async function customer(db, w, id) {
		const r = await db.prepare("SELECT id,code,name,phone,archived,version,created_at,updated_at FROM business_customers WHERE workspace_id=? AND id=?").get(w, id);
		if (!r) fail(404, "Customer not found.");
		return r;
	}
	async function customers(db, a, q = {}) {
		const w = workspace(a), page = pageFor(q), search = text(q.search ?? "", "search", 0, 100), status = q.status || "active";
		if (![
			"active",
			"archived",
			"all"
		].includes(status)) fail(400, "Invalid customer filter.");
		const args = [
			w,
			status,
			status,
			search,
			search,
			search
		], where = "workspace_id=? AND (?='all' OR archived=(CASE WHEN ?='archived' THEN 1 ELSE 0 END)) AND (strpos(lower(name),lower(?))>0 OR strpos(lower(code),lower(?))>0 OR strpos(phone,?)>0)";
		const n = (await db.prepare("SELECT COUNT(*) n FROM business_customers WHERE " + where).get(...args)).n;
		return paginate(await db.prepare("SELECT id,code,name,phone,archived,version,created_at FROM business_customers WHERE " + where + " ORDER BY lower(name COLLATE \"C\"),id LIMIT 20 OFFSET ?").all(...args, (page - 1) * 20), n, page);
	}
	async function saveCustomer(db, a, body, id = null) {
		const w = workspace(a), name = text(body.name, "customer name", 1, 100), phone = text(body.phone ?? "", "phone", 0, 32), reason = id === null ? "New customer" : text(body.reason ?? "", "reason", 3, 250);
		if (phone && !/^[+0-9() .-]{4,32}$/.test(phone)) fail(400, "Use a phone number or leave it blank.");
		if (id === null && body.archived !== void 0 && body.archived !== false) fail(400, "New customers must be active.");
		return await tx(db, async () => {
			const stamp = (/* @__PURE__ */ new Date()).toISOString();
			if (id === null) {
				id = randomUUID();
				const code = "CU-" + randomBytes(6).toString("hex").toUpperCase();
				await db.prepare("INSERT INTO business_customers(id,workspace_id,code,name,phone,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").run(id, w, code, name, phone, stamp, stamp);
				await audit(db, a, "customer", id, "Customer registered", reason);
			} else {
				const old = await customer(db, w, id);
				if (old.version !== body.version) fail(409, "Customer changed. Refresh before editing.");
				if (typeof body.archived !== "boolean") fail(400, "Choose customer status.");
				await db.prepare("UPDATE business_customers SET name=?,phone=?,archived=?,version=version+1,updated_at=? WHERE workspace_id=? AND id=?").run(name, phone, +body.archived, stamp, w, id);
				await audit(db, a, "customer", id, old.archived !== +body.archived ? body.archived ? "Customer archived" : "Customer restored" : "Customer updated", reason);
			}
			return { customer: await customer(db, w, id) };
		});
	}
	async function lookupCustomer(db, a, code) {
		const w = workspace(a, [
			"owner",
			"manager",
			"staff"
		]), value = text(code, "customer code", 3, 40).toUpperCase();
		if (!/^CU-[A-F0-9]{12}$/.test(value)) fail(404, "Active customer not found. Check the code.");
		const row = await db.prepare("SELECT id,code,name FROM business_customers WHERE workspace_id=? AND code=? AND archived=0").get(w, value);
		if (!row) fail(404, "Active customer not found. Check the code.");
		return { customer: row };
	}
	async function validateCustomer(db, w, id) {
		const row = await customer(db, w, id);
		if (row.archived) fail(409, "Customer is archived. Remove the customer link or ask a manager.");
		return row;
	}
	async function customerHistory(db, a, id, q = {}) {
		const w = workspace(a), c = await customer(db, w, id), page = pageFor(q), args = [w, id];
		const join = " FROM customer_sale_links l JOIN business_sales s ON s.workspace_id=l.workspace_id AND s.id=l.sale_id LEFT JOIN business_refunds r ON r.workspace_id=s.workspace_id AND r.sale_id=s.id WHERE l.workspace_id=? AND l.customer_id=?";
		const count = (await db.prepare("SELECT COUNT(*) n" + join).get(...args)).n;
		const totals = await db.prepare("SELECT s.currency,COUNT(*) transactions,COALESCE(SUM(s.total_minor),0) gross,COALESCE(SUM(CASE WHEN r.id IS NOT NULL THEN s.total_minor ELSE 0 END),0) refunds" + join + " GROUP BY s.currency").all(...args);
		const rows = await db.prepare("SELECT s.id,s.invoice,s.created_at,s.currency,s.total_minor,s.payment,r.created_at refunded_at" + join + " ORDER BY s.created_at DESC,s.id DESC LIMIT 20 OFFSET ?").all(...args, (page - 1) * 20);
		return {
			customer: c,
			...paginate(rows, count, page),
			totals,
			events: await events(db, a, "customer", id)
		};
	}
	async function productBarcode(db, a, id) {
		const w = workspace(a);
		if (!await db.prepare("SELECT id FROM catalogue_items WHERE workspace_id=? AND id=? AND deleted=0").get(w, id)) fail(404, "Product not found.");
		const row = await db.prepare("SELECT barcode,version,updated_at FROM catalogue_barcodes WHERE workspace_id=? AND item_id=?").get(w, id);
		return {
			barcode: row?.barcode || "",
			version: row?.version || 0,
			events: await events(db, a, "barcode", id)
		};
	}
	function barcodeValue(v) {
		const code = text(v, "barcode", 1, 64);
		if (!/^[A-Za-z0-9._:+/-]+$/.test(code)) fail(400, "Use a standard text barcode (letters, digits or . _ : + / -).");
		return code;
	}
	async function saveBarcode(db, a, id, body) {
		const w = workspace(a), code = body.barcode === "" ? "" : barcodeValue(body.barcode), reason = text(body.reason, "reason", 3, 250);
		return await tx(db, async () => {
			const old = await productBarcode(db, a, id);
			if (old.version !== body.version) fail(409, "Barcode changed. Refresh first.");
			const normalized = code || null;
			if (code && await db.prepare("SELECT 1 FROM catalogue_items WHERE workspace_id=? AND lower(sku COLLATE \"C\")=lower(? COLLATE \"C\") AND id<>?").get(w, code, id)) fail(409, "This barcode conflicts with another item code.");
			if (code && await db.prepare("SELECT 1 FROM catalogue_barcodes WHERE workspace_id=? AND barcode=? AND item_id<>?").get(w, code, id)) fail(409, "This barcode already belongs to another item.");
			await db.prepare("INSERT INTO catalogue_barcodes VALUES(?,?,?,?,?) ON CONFLICT(workspace_id,item_id) DO UPDATE SET barcode=excluded.barcode,version=excluded.version,updated_at=excluded.updated_at").run(w, id, normalized, old.version + 1, (/* @__PURE__ */ new Date()).toISOString());
			await audit(db, a, "barcode", id, code ? "Barcode saved" : "Barcode removed", reason);
			return await productBarcode(db, a, id);
		});
	}
	async function scan(db, a, value) {
		const w = workspace(a, [
			"owner",
			"manager",
			"staff"
		]), code = barcodeValue(value);
		const alias = await db.prepare("SELECT item_id FROM catalogue_barcodes WHERE workspace_id=? AND barcode=?").get(w, code);
		const sku = await db.prepare("SELECT id FROM catalogue_items WHERE workspace_id=? AND lower(sku COLLATE \"C\")=lower(? COLLATE \"C\")").get(w, code);
		if (alias && sku && alias.item_id !== sku.id) fail(409, "Barcode and item code conflict. Ask a manager to correct the mapping.");
		const id = alias?.item_id || sku?.id;
		if (!id) fail(404, "Barcode not found. Search by product name or ask a manager to assign it.");
		const item = (await catalogue.pickItems(db, a, id)).items[0];
		if (!item) fail(404, "This product is unavailable or archived.");
		return { item };
	}
	async function alerts(db, a, q = {}) {
		workspace(a);
		const days = number(Number(q.days ?? 90), 1, 365, "alert window"), page = pageFor(q), kind = q.kind || "all", search = text(q.search ?? "", "search", 0, 100).toLowerCase();
		if (![
			"all",
			"expired",
			"unverified",
			"soon",
			"low",
			"uncounted"
		].includes(kind)) fail(400, "Invalid alert filter.");
		const data = await catalogue.list(db, a);
		const rows = data.items.filter((i) => !i.deleted && !i.archived && !i.product_deleted && !i.category_deleted && !i.category_archived).map((i) => {
			const relevant = (i.batches || []).filter((b) => b.quantity > 0 && (b.status === "expired" || b.status === "unverified" || b.days_remaining > 0 && b.days_remaining <= days));
			const soon = relevant.filter((b) => b.days_remaining > 0 && b.days_remaining <= days && b.status !== "unverified").reduce((n, b) => n + b.quantity, 0);
			const low = i.available !== null && i.sellable <= i.low_stock_threshold, uncounted = i.available === null;
			const flags = {
				expired: i.expired,
				unverified: i.unverified,
				soon,
				low,
				uncounted
			};
			return {
				id: i.id,
				name: i.product_name + (i.variant ? " · " + i.variant : ""),
				sku: i.sku,
				category: i.category_name,
				quantity: i.available,
				sellable: i.sellable,
				threshold: i.low_stock_threshold,
				nextExpiry: i.next_expiry,
				...flags,
				attention: relevant.slice(0, 10).map((b) => ({
					id: b.id,
					expiry: b.expiry_date,
					quantity: b.quantity,
					status: b.status === "valid" ? "expiring" : b.status,
					shelf: b.shelf_location
				})),
				attentionCount: relevant.length
			};
		});
		const counts = Object.fromEntries([
			"expired",
			"unverified",
			"soon",
			"low",
			"uncounted"
		].map((k) => [k, rows.filter((x) => x[k]).length]));
		const matched = rows.filter((x) => (kind === "all" ? x.expired || x.unverified || x.soon || x.low || x.uncounted : x[kind]) && [
			x.name,
			x.sku,
			x.category
		].some((v) => v.toLowerCase().includes(search))).sort((a, b) => Number(!!b.expired) - Number(!!a.expired) || Number(!!b.unverified) - Number(!!a.unverified) || Number(!!b.low) - Number(!!a.low) || (a.nextExpiry || "9999").localeCompare(b.nextExpiry || "9999") || a.name.localeCompare(b.name));
		return {
			...paginate(matched.slice((page - 1) * 20, page * 20), matched.length, page),
			counts,
			days,
			today: data.today
		};
	}
	async function reports(db, a, q = {}) {
		const w = workspace(a), { from, to } = period(q), args = [
			w,
			from,
			to
		];
		return {
			from,
			to,
			employee: await db.prepare(`WITH events AS (
 SELECT actor_membership_id id,actor_name name,actor_employee_id employee, currency,1 sales,0 refunds,total_minor gross,0 refunded FROM business_sales WHERE workspace_id=? AND substr(created_at,1,10) BETWEEN ? AND ?
 UNION ALL SELECT s.actor_membership_id,s.actor_name,s.actor_employee_id,s.currency,0,1,0,s.total_minor FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND substr(r.created_at,1,10) BETWEEN ? AND ?
 ) SELECT id,MAX(name) name,MAX(employee) employee,currency,SUM(sales) sales,SUM(refunds) refunds,SUM(gross) gross,SUM(refunded) refunded,SUM(gross-refunded) net FROM events GROUP BY id,currency ORDER BY net DESC,id LIMIT 100`).all(...args, ...args),
			refundActors: await db.prepare("SELECT r.actor_membership_id id,MAX(r.actor_name) name,MAX(r.actor_employee_id) employee,s.currency,COUNT(*) refunds,SUM(s.total_minor) amount FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND substr(r.created_at,1,10) BETWEEN ? AND ? GROUP BY r.actor_membership_id,s.currency ORDER BY amount DESC LIMIT 100").all(...args),
			products: await db.prepare(`WITH events AS (
 SELECT l.item_id id,l.name name,l.sku,s.currency,l.quantity units,0 refunded_units,l.quantity*l.unit_price_minor gross,0 refunded FROM business_sale_lines l JOIN business_sales s ON s.workspace_id=l.workspace_id AND s.id=l.sale_id WHERE s.workspace_id=? AND substr(s.created_at,1,10) BETWEEN ? AND ?
 UNION ALL SELECT l.item_id,l.name,l.sku,s.currency,0,l.quantity,0,l.quantity*l.unit_price_minor FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id JOIN business_sale_lines l ON l.workspace_id=s.workspace_id AND l.sale_id=s.id WHERE r.workspace_id=? AND substr(r.created_at,1,10) BETWEEN ? AND ?
 ) SELECT id,MAX(name) name,MAX(sku) sku,currency,SUM(units) units,SUM(refunded_units) refunded_units,SUM(gross) gross,SUM(refunded) refunded,SUM(gross-refunded) net FROM events GROUP BY id,currency ORDER BY gross DESC,id LIMIT 100`).all(...args, ...args),
			hourly: await db.prepare("SELECT substr(created_at,12,2) AS \"hour\",currency,COUNT(*) sales,SUM(total_minor) gross FROM business_sales WHERE workspace_id=? AND substr(created_at,1,10) BETWEEN ? AND ? GROUP BY \"hour\",currency ORDER BY \"hour\"").all(...args),
			totals: await db.prepare(`WITH events AS (
 SELECT currency,1 sales,0 refunds,total_minor gross,0 refunded,discount_minor discount FROM business_sales WHERE workspace_id=? AND substr(created_at,1,10) BETWEEN ? AND ?
 UNION ALL SELECT s.currency,0,1,0,s.total_minor,0 FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND substr(r.created_at,1,10) BETWEEN ? AND ?
 ) SELECT currency,SUM(sales) sales,SUM(refunds) refunds,SUM(gross) gross,SUM(refunded) refunded,SUM(gross-refunded) net,SUM(discount) discount FROM events GROUP BY currency`).all(...args, ...args),
			limit: 100
		};
	}
	module.exports = {
		customers,
		saveCustomer,
		lookupCustomer,
		customerHistory,
		validateCustomer,
		productBarcode,
		saveBarcode,
		scan,
		alerts,
		reports
	};
}));
// cloud-core/business.cjs
var require_business = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { randomUUID, createHash } = __require("node:crypto");
	const catalogue = require_catalogue();
	const { CatalogueError } = catalogue;
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const today = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
	function context(auth, management = false) {
		if (!auth?.workspace?.id || !auth?.membershipId || !auth?.user?.id) fail(401, "Sign in first.");
		if (!(management ? ["owner", "manager"] : [
			"owner",
			"manager",
			"staff"
		]).includes(auth.user.role)) fail(403, "Access denied.");
		return auth.workspace.id;
	}
	const isStaff = (auth) => auth.user.role === "staff";
	function txt(v, label, max = 120, min = 0) {
		if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) fail(400, "Invalid " + label + ".");
		return v.trim();
	}
	function int(v, min, max, label) {
		if (!Number.isSafeInteger(v) || v < min || v > max) fail(400, "Invalid " + label + ".");
		return v;
	}
	function date(v) {
		if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v + "T00:00:00Z")) || (/* @__PURE__ */ new Date(v + "T00:00:00Z")).toISOString().slice(0, 10) !== v) fail(400, "Invalid date.");
		return v;
	}
	function period(q = {}) {
		const to = date(q.to || today()), from = date(q.from || to.slice(0, 7) + "-01");
		if (from > to || to > today() || (Date.parse(to) - Date.parse(from)) / 864e5 > 365) fail(400, "Choose a valid period of up to 366 days, ending today or earlier.");
		return {
			from,
			to
		};
	}
	async function unit(db, w) {
		return (await db.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(w))?.currency || "GHS";
	}
	async function tx(db, fn) {
		return fn();
	}
	async function invoice(db, auth, id) {
		const w = context(auth);
		const s = await db.prepare("SELECT id,invoice,customer,payment,currency,subtotal_minor,discount_minor,total_minor,cash_received_minor,change_minor,created_at,actor_name,actor_employee_id,cost_minor FROM business_sales WHERE workspace_id=? AND id=? AND (?=0 OR actor_membership_id=?)").get(w, id, +isStaff(auth), auth.membershipId);
		if (!s) fail(404, "Sale not found.");
		const lines = await db.prepare("SELECT id,name,sku,quantity,unit_price_minor,cost_minor FROM business_sale_lines WHERE workspace_id=? AND sale_id=? ORDER BY rowid").all(w, id);
		if (isStaff(auth)) {
			delete s.cost_minor;
			lines.forEach((l) => delete l.cost_minor);
		}
		return {
			sale: s,
			refund: await db.prepare("SELECT id,actor_name,actor_employee_id,reason,created_at,stock_returned FROM business_refunds WHERE workspace_id=? AND sale_id=?").get(w, id) || null,
			lines: await asyncMap(lines, async (l) => ({
				...l,
				picks: await db.prepare("SELECT expiry_date,quantity FROM business_sale_picks WHERE line_id=? ORDER BY rowid").all(l.id)
			}))
		};
	}
	async function checkout(db, auth, body) {
		const w = context(auth), requestId = txt(body.requestId, "request ID", 80, 12);
		if (body.confirmed !== true) fail(400, "Confirm the physical expiry dates first.");
		if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 50) fail(400, "Add between 1 and 50 different items.");
		const lines = body.lines.map((l) => {
			if (!l || !Array.isArray(l.picks) || !l.picks.length || l.picks.length > 100) fail(400, "Check stock for all cart items.");
			return {
				itemId: txt(l.itemId, "item ID", 100, 1),
				quantity: int(l.quantity, 1, 1e5, "quantity"),
				version: int(l.version, 1, Number.MAX_SAFE_INTEGER, "item version"),
				unitPriceMinor: int(l.unitPriceMinor, 0, 11e8, "unit price"),
				picks: l.picks.map((p) => ({
					id: txt(p.id, "stock reference", 100, 1),
					quantity: int(p.quantity, 1, 1e5, "pick quantity"),
					expiryDate: p.expiryDate === null ? null : date(p.expiryDate)
				}))
			};
		});
		if (new Set(lines.map((l) => l.itemId)).size !== lines.length) fail(400, "Duplicate cart item.");
		const payment = txt(body.payment, "payment", 20);
		if (![
			"Cash",
			"Mobile money",
			"Card",
			"Other"
		].includes(payment)) fail(400, "Choose a payment method.");
		const subtotal = lines.reduce((n, l) => n + l.quantity * l.unitPriceMinor, 0);
		int(subtotal, 0, 1e11, "cart total");
		const legacy = body.checkoutVersion === void 0;
		if (!legacy && ![2, 3].includes(body.checkoutVersion)) fail(400, "Unsupported checkout version. Refresh Dosely.");
		let cashReceived = null, hash, customerId = null;
		if (legacy) {
			const customer = txt(body.customer ?? "", "customer", 100), discount = catalogue.decimal(body.discount ?? "0", 1e11, "Discount");
			hash = createHash("sha256").update(JSON.stringify({
				lines,
				customer,
				payment,
				discount,
				actor: auth.membershipId
			})).digest("hex");
		} else {
			if ((body.customer ?? "") !== "" || body.discount !== void 0 && body.discount !== "0") fail(400, "Discounts and customer details are not used in the new checkout.");
			if (payment === "Cash") {
				cashReceived = catalogue.decimal(body.cashReceived, 1e11, "Cash received");
				if (cashReceived < subtotal) fail(400, "Cash received must cover the total.");
			} else if (body.cashReceived !== void 0 && body.cashReceived !== null) fail(400, "Cash received applies only to cash payments.");
			if (body.checkoutVersion === 3) customerId = txt(body.customerId, "customer reference", 100, 1);
			else if (body.customerId !== void 0) fail(400, "Use the supported customer checkout format.");
			const hashed = body.checkoutVersion === 3 ? {
				version: 3,
				lines,
				payment,
				cashReceived,
				actor: auth.membershipId,
				customerId
			} : {
				version: 2,
				lines,
				payment,
				cashReceived,
				actor: auth.membershipId
			};
			hash = createHash("sha256").update(JSON.stringify(hashed)).digest("hex");
		}
		return await tx(db, async () => {
			const previous = await db.prepare("SELECT id,request_hash FROM business_sales WHERE workspace_id=? AND request_id=?").get(w, requestId);
			if (previous) {
				if (previous.request_hash !== hash) fail(409, "This checkout reference is already used. Check your sales history.");
				return await invoice(db, auth, previous.id);
			}
			if (legacy) fail(400, "Older checkout was not recorded. Start a new sale with the updated checkout.");
			if (customerId) {
				if (!(await require_sharedSecurity().access(db, auth)).includes("customerLink")) fail(403, "Customer linking is restricted. Ask the owner.");
				await require_operations().validateCustomer(db, w, customerId);
			}
			const id = randomUUID(), reference = "DS-" + id.toUpperCase(), stamp = (/* @__PURE__ */ new Date()).toISOString();
			const taken = await asyncMap(lines, async (l) => await catalogue.consumeSale(db, auth, l, reference));
			const cost = taken.some((l) => l.cost === null) ? null : taken.reduce((n, l) => n + l.cost, 0);
			if (cost !== null) int(cost, 0, Number.MAX_SAFE_INTEGER, "cost total");
			await db.prepare("INSERT INTO business_sales(id,workspace_id,request_id,request_hash,invoice,actor_membership_id,actor_name,actor_employee_id,customer,payment,currency,subtotal_minor,discount_minor,total_minor,cost_minor,created_at,cash_received_minor,change_minor) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, w, requestId, hash, reference, auth.membershipId, auth.user.fullName, auth.user.employeeId, "", payment, await unit(db, w), subtotal, 0, subtotal, cost, stamp, cashReceived, cashReceived === null ? null : cashReceived - subtotal);
			if (customerId) await db.prepare("INSERT INTO customer_sale_links VALUES(?,?,?,?)").run(w, id, customerId, stamp);
			for (let i = 0; i < taken.length; i++) {
				const l = taken[i], lineId = randomUUID();
				await db.prepare("INSERT INTO business_sale_lines VALUES(?,?,?,?,?,?,?,?,?)").run(lineId, w, id, lines[i].itemId, l.name, l.sku, l.quantity, l.unitPriceMinor, l.cost);
				for (const p of l.picks) await db.prepare("INSERT INTO business_sale_picks VALUES(?,?,?,?,?,?)").run(randomUUID(), lineId, p.id, p.expiry_date, p.quantity, p.unit_cost_minor);
			}
			return await invoice(db, auth, id);
		});
	}
	async function sales(db, auth, q = {}) {
		const w = context(auth), { from, to } = period(q), staff = isStaff(auth), page = int(Number(q.page ?? 1), 1, 1e5, "page"), limit = 20, search = txt(q.search ?? "", "search", 100);
		const payment = q.payment || "", status = q.status || "all";
		if (payment && ![
			"Cash",
			"Mobile money",
			"Card",
			"Other"
		].includes(payment)) fail(400, "Invalid payment filter.");
		if (![
			"all",
			"completed",
			"refunded"
		].includes(status)) fail(400, "Invalid status filter.");
		const args = [
			w,
			from,
			to,
			+staff,
			auth.membershipId,
			payment,
			payment,
			status,
			status,
			search,
			search,
			search,
			search,
			search,
			search
		];
		const where = "s.workspace_id=? AND substr(s.created_at,1,10) BETWEEN ? AND ? AND (?=0 OR s.actor_membership_id=?) AND (?='' OR s.payment=?) AND (?='all' OR (?='refunded')=(r.id IS NOT NULL)) AND (strpos(lower(s.invoice),lower(?))>0 OR strpos(lower(s.customer),lower(?))>0 OR strpos(lower(s.actor_name),lower(?))>0 OR strpos(lower(s.actor_employee_id),lower(?))>0 OR EXISTS(SELECT 1 FROM business_sale_lines l WHERE l.workspace_id=s.workspace_id AND l.sale_id=s.id AND (strpos(lower(l.name),lower(?))>0 OR strpos(lower(l.sku),lower(?))>0)))";
		const join = " FROM business_sales s LEFT JOIN business_refunds r ON r.workspace_id=s.workspace_id AND r.sale_id=s.id WHERE ";
		const count = (await db.prepare("SELECT COUNT(*) AS n" + join + where).get(...args)).n;
		const rows = await db.prepare("SELECT s.id,s.invoice,s.customer,s.payment,s.currency,s.total_minor,s.created_at,s.actor_name,s.actor_employee_id,r.created_at AS refunded_at,r.stock_returned" + join + where + " ORDER BY s.created_at DESC,s.id DESC LIMIT ? OFFSET ?").all(...args, limit, (page - 1) * limit);
		const lines = db.prepare("SELECT name,sku,quantity FROM business_sale_lines WHERE workspace_id=? AND sale_id=? ORDER BY rowid");
		return {
			rows: await asyncMap(rows, async (r) => ({
				...r,
				products: await lines.all(w, r.id)
			})),
			count,
			page,
			pages: Math.max(1, Math.ceil(count / limit)),
			from,
			to
		};
	}
	async function refundSale(db, auth, id, body) {
		const w = context(auth, true), reason = txt(body.reason, "refund reason", 500, 3);
		if (body.confirmed !== true) fail(400, "Confirm the full refund was issued through the original payment method.");
		return await tx(db, async () => {
			const original = await invoice(db, auth, id);
			if (original.refund) return original;
			const returnStock = body.returnToStock === true;
			if (body.returnToStock !== void 0 && typeof body.returnToStock !== "boolean") fail(400, "Invalid stock return choice.");
			if (returnStock) {
				if (body.stockConfirmed !== true) fail(400, "Confirm that all items are verified and eligible for resale.");
				const perms = await require_sharedSecurity().access(db, auth);
				if (!perms.includes("inventory") || !perms.includes("stock")) fail(403, "Stock return permission required. Ask the owner.");
				const lines = await db.prepare("SELECT id,item_id,quantity FROM business_sale_lines WHERE workspace_id=? AND sale_id=? ORDER BY rowid").all(w, id);
				if (!lines.length) fail(409, "Original sale items are unavailable. Record a refund only.");
				const picks = db.prepare("SELECT stock_id,expiry_date,quantity,unit_cost_minor FROM business_sale_picks WHERE line_id=? ORDER BY rowid");
				for (const line of lines) await catalogue.restoreRefundStock(db, auth, line, await picks.all(line.id), original.sale.invoice);
			}
			await db.prepare("INSERT INTO business_refunds(id,workspace_id,sale_id,actor_membership_id,actor_name,actor_employee_id,reason,created_at,stock_returned) VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(), w, id, auth.membershipId, auth.user.fullName, auth.user.employeeId, reason, (/* @__PURE__ */ new Date()).toISOString(), +returnStock);
			return await invoice(db, auth, id);
		});
	}
	async function cashFigures(db, w, day) {
		return {
			cash_sales_minor: (await db.prepare("SELECT COALESCE(SUM(total_minor),0) AS n FROM business_sales WHERE workspace_id=? AND payment='Cash' AND substr(created_at,1,10)=?").get(w, day)).n,
			cash_refunds_minor: (await db.prepare("SELECT COALESCE(SUM(s.total_minor),0) AS n FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND s.payment='Cash' AND substr(r.created_at,1,10)=?").get(w, day)).n
		};
	}
	function dayFor(v) {
		const d = date(v || today());
		if (d > today()) fail(400, "Choose today or an earlier date.");
		return d;
	}
	async function cashCounts(db, auth, q = {}) {
		const w = context(auth, true), day = dayFor(q.day);
		const figures = await cashFigures(db, w, day);
		const counts = await db.prepare("SELECT *,opening_minor+cash_sales_minor-cash_refunds_minor+other_in_minor-other_out_minor AS expected_minor,counted_minor-(opening_minor+cash_sales_minor-cash_refunds_minor+other_in_minor-other_out_minor) AS variance_minor FROM business_cash_counts WHERE workspace_id=? AND business_day=? ORDER BY created_at DESC,rowid DESC LIMIT 100").all(w, day);
		return {
			day,
			currency: await unit(db, w),
			...figures,
			counts
		};
	}
	async function recordCashCount(db, auth, body) {
		const w = context(auth, true), day = dayFor(body.day), opening = catalogue.decimal(body.opening, 1e11, "Opening float"), otherIn = catalogue.decimal(body.otherIn, 1e11, "Other cash in"), otherOut = catalogue.decimal(body.otherOut, 1e11, "Other cash out"), counted = catalogue.decimal(body.counted, 1e11, "Counted cash"), notes = txt(body.notes ?? "", "notes", 500);
		const id = txt(body.requestId, "count reference", 80, 12);
		return await tx(db, async () => {
			const existing = await db.prepare("SELECT * FROM business_cash_counts WHERE id=?").get(id);
			if (existing) {
				if (existing.workspace_id !== w || existing.actor_membership_id !== auth.membershipId || existing.business_day !== day || existing.opening_minor !== opening || existing.other_in_minor !== otherIn || existing.other_out_minor !== otherOut || existing.counted_minor !== counted || existing.notes !== notes) fail(409, "This cash count reference is already used.");
				return await cashCounts(db, auth, { day });
			}
			const f = await cashFigures(db, w, day), expected = opening + f.cash_sales_minor - f.cash_refunds_minor + otherIn - otherOut;
			if (body.salesMinor !== f.cash_sales_minor || body.refundsMinor !== f.cash_refunds_minor) fail(409, "Sales changed since you opened the count. Refresh and recheck the figures.");
			if ((otherIn || otherOut || expected !== counted) && notes.length < 3) fail(400, "Add a reason for other cash movements or a difference.");
			await db.prepare("INSERT INTO business_cash_counts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, w, day, auth.membershipId, auth.user.fullName, auth.user.employeeId, opening, f.cash_sales_minor, f.cash_refunds_minor, otherIn, otherOut, counted, notes, (/* @__PURE__ */ new Date()).toISOString());
			return await cashCounts(db, auth, { day });
		});
	}
	async function dailySales(db, auth, q = {}) {
		const w = context(auth, true), day = dayFor(q.day);
		const sales = await db.prepare("SELECT actor_name,actor_employee_id,payment,COUNT(*) AS transactions,SUM(total_minor) AS gross FROM business_sales WHERE workspace_id=? AND substr(created_at,1,10)=? GROUP BY actor_name,actor_employee_id,payment ORDER BY actor_employee_id,payment").all(w, day);
		const refunds = await db.prepare("SELECT r.actor_name,r.actor_employee_id,s.payment,COUNT(*) AS transactions,SUM(s.total_minor) AS amount FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND substr(r.created_at,1,10)=? GROUP BY r.actor_name,r.actor_employee_id,s.payment ORDER BY r.actor_employee_id,s.payment").all(w, day);
		return {
			day,
			currency: await unit(db, w),
			sales,
			refunds
		};
	}
	async function expenses(db, auth, q = {}) {
		const w = context(auth, true), { from, to } = period(q);
		const page = int(Number(q.page ?? 1), 1, 1e5, "page"), count = (await db.prepare("SELECT COUNT(*) AS n FROM all_business_expenses WHERE workspace_id=? AND expense_date BETWEEN ? AND ?").get(w, from, to)).n;
		const rows = await db.prepare("SELECT * FROM all_business_expenses WHERE workspace_id=? AND expense_date BETWEEN ? AND ? ORDER BY expense_date DESC,created_at DESC LIMIT 20 OFFSET ?").all(w, from, to, (page - 1) * 20);
		const totals = await db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total,COALESCE(SUM(CASE WHEN source='inventory' THEN amount_minor ELSE 0 END),0) AS supplier FROM all_business_expenses WHERE workspace_id=? AND expense_date BETWEEN ? AND ?").get(w, from, to);
		return {
			rows,
			count,
			page,
			pages: Math.max(1, Math.ceil(count / 20)),
			currency: await unit(db, w),
			totals
		};
	}
	async function addExpense(db, auth, body) {
		const w = context(auth, true), category = txt(body.category, "expense category", 50, 1), description = txt(body.description, "description", 250, 3), day = date(body.date), amount = catalogue.decimal(body.amount, 1e9, "Expense");
		if (![
			"Rent",
			"Utilities",
			"Salaries",
			"Transport",
			"Maintenance",
			"Supplies",
			"Other operating costs"
		].includes(category) || amount === 0 || day > today()) fail(400, "Choose an operating expense, positive amount and valid past or current date.");
		const requestId = body.requestId === void 0 ? randomUUID() : txt(body.requestId, "expense request ID", 80, 12);
		const hash = createHash("sha256").update(JSON.stringify({
			actor: auth.membershipId,
			category,
			description,
			amount,
			day
		})).digest("hex");
		return await tx(db, async () => {
			const existing = await db.prepare("SELECT expense_id,request_hash FROM expense_request_refs WHERE workspace_id=? AND request_id=?").get(w, requestId);
			if (existing) {
				if (existing.request_hash !== hash) fail(409, "Expense reference was used with different details. Review the expense history.");
				return { id: existing.expense_id };
			}
			const id = randomUUID();
			await db.prepare("INSERT INTO business_expenses VALUES(?,?,?,?,?,?,?,?,?,?)").run(id, w, auth.membershipId, auth.user.fullName, auth.user.employeeId, category, description, amount, day, (/* @__PURE__ */ new Date()).toISOString());
			await db.prepare("INSERT INTO expense_request_refs VALUES(?,?,?,?)").run(w, requestId, hash, id);
			return { id };
		});
	}
	async function summary(db, auth, q = {}) {
		const w = context(auth), { from, to } = period(q), staff = isStaff(auth);
		const salesWhere = "workspace_id=? AND substr(created_at,1,10) BETWEEN ? AND ? AND (?=0 OR actor_membership_id=?)";
		const args = [
			w,
			from,
			to,
			+staff,
			auth.membershipId
		];
		const gross = await db.prepare("SELECT COUNT(*) AS transactions,COALESCE(SUM(total_minor),0) AS revenue,COALESCE(SUM(discount_minor),0) AS discount,COALESCE(SUM(cost_minor),0) AS known_cost,COUNT(*)-COUNT(cost_minor) AS unknown_cost FROM business_sales WHERE " + salesWhere).get(...args);
		const daily = await db.prepare("SELECT substr(created_at,1,10) AS day,SUM(total_minor) AS revenue,COUNT(*) AS transactions FROM business_sales WHERE " + salesWhere + " GROUP BY day ORDER BY day").all(...args);
		const todaySales = await db.prepare("SELECT COALESCE(SUM(total_minor),0) AS total,COUNT(*) AS transactions FROM business_sales WHERE " + salesWhere).get(w, today(), today(), +staff, auth.membershipId);
		const methods = await db.prepare("SELECT payment,COUNT(*) AS transactions,SUM(total_minor) AS total FROM business_sales WHERE " + salesWhere + " GROUP BY payment").all(...args);
		const refundJoin = " FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND substr(r.created_at,1,10) BETWEEN ? AND ? AND (?=0 OR s.actor_membership_id=?)";
		const refundTotal = await db.prepare("SELECT COALESCE(SUM(s.total_minor),0) AS n,COUNT(*) AS count,COALESCE(SUM(CASE WHEN r.stock_returned=1 THEN COALESCE(s.cost_minor,0) ELSE 0 END),0) AS returned_cost,COALESCE(SUM(CASE WHEN r.stock_returned=1 AND s.cost_minor IS NULL THEN 1 ELSE 0 END),0) AS unknown_returned_cost" + refundJoin).get(...args);
		const refundToday = (await db.prepare("SELECT COALESCE(SUM(s.total_minor),0) AS n" + refundJoin).get(w, today(), today(), +staff, auth.membershipId)).n;
		const refundDaily = await db.prepare("SELECT substr(r.created_at,1,10) AS day,SUM(s.total_minor) AS amount" + refundJoin + " GROUP BY day").all(...args);
		const refundMethods = await db.prepare("SELECT s.payment,SUM(s.total_minor) AS amount" + refundJoin + " GROUP BY s.payment").all(...args);
		for (const r of refundDaily) {
			let d = daily.find((v) => v.day === r.day);
			if (!d) {
				d = {
					day: r.day,
					revenue: 0,
					transactions: 0
				};
				daily.push(d);
			}
			d.revenue -= r.amount;
			d.refunds = r.amount;
		}
		daily.sort((a, b) => a.day.localeCompare(b.day));
		for (const r of refundMethods) {
			let m = methods.find((v) => v.payment === r.payment);
			if (!m) {
				m = {
					payment: r.payment,
					total: 0,
					transactions: 0
				};
				methods.push(m);
			}
			m.total -= r.amount;
			m.refunds = r.amount;
		}
		const result = {
			from,
			to,
			currency: await unit(db, w),
			today: {
				...todaySales,
				total: todaySales.total - refundToday
			},
			grossRevenue: gross.revenue,
			revenue: gross.revenue - refundTotal.n,
			refunds: refundTotal.n,
			refundCount: refundTotal.count,
			transactions: gross.transactions,
			discount: gross.discount,
			daily,
			methods
		};
		if (!staff) {
			const spend = (await db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM business_expenses WHERE workspace_id=? AND expense_date BETWEEN ? AND ?").get(w, from, to)).total;
			const supplierSpend = (await db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM all_supplier_spending WHERE workspace_id=? AND expense_date BETWEEN ? AND ?").get(w, from, to)).total;
			const expDaily = await db.prepare("SELECT expense_date AS day,SUM(amount_minor) AS expenses FROM all_business_expenses WHERE workspace_id=? AND expense_date BETWEEN ? AND ? GROUP BY day").all(w, from, to);
			const items = (await catalogue.list(db, auth)).items.filter((i) => !i.deleted && !i.product_deleted && !i.category_deleted && !i.archived && !i.category_archived);
			const low = items.filter((i) => i.available !== null && i.sellable <= i.low_stock_threshold).map((i) => ({
				id: i.id,
				name: i.product_name + (i.variant ? " · " + i.variant : ""),
				sku: i.sku,
				quantity: i.sellable,
				threshold: i.low_stock_threshold
			}));
			const expiry = items.filter((i) => i.expired || i.unverified || i.batches?.some((b) => b.quantity > 0 && b.status === "expiring")).map((i) => ({
				name: i.product_name + (i.variant ? " · " + i.variant : ""),
				expired: i.expired,
				unverified: i.unverified,
				next_expiry: i.next_expiry
			}));
			const unknown = gross.unknown_cost + refundTotal.unknown_returned_cost, cost = gross.known_cost - refundTotal.returned_cost;
			Object.assign(result, {
				expenses: spend + supplierSpend,
				operating_expenses: spend,
				supplier_spending: supplierSpend,
				cost: unknown ? null : cost,
				unknown_cost: unknown,
				gross_profit: unknown ? null : result.revenue - cost,
				net_profit: unknown ? null : result.revenue - cost - spend,
				expenseDaily: expDaily,
				low,
				expiry,
				inventory: {
					items: items.length,
					quantity: items.reduce((n, i) => n + i.sellable, 0),
					sellable_value: items.reduce((n, i) => n + i.sellable * i.price_minor, 0)
				}
			});
		}
		return result;
	}
	module.exports = {
		checkout,
		sales,
		invoice,
		expenses,
		addExpense,
		summary,
		refundSale,
		cashCounts,
		recordCashCount,
		dailySales
	};
}));
// cloud-core/procurement.cjs
var require_procurement = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { randomUUID, createHash } = __require("node:crypto");
	const catalogue = require_catalogue();
	const { CatalogueError } = catalogue;
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const stamp = () => (/* @__PURE__ */ new Date()).toISOString(), today = () => stamp().slice(0, 10);
	const methods = [
		"Cash",
		"Mobile money",
		"Card",
		"Bank transfer",
		"Other"
	];
	function context(auth) {
		if (!auth?.workspace?.id || !auth?.membershipId || !auth?.user?.id) fail(401, "Sign in first.");
		if (!["owner", "manager"].includes(auth.user.role)) fail(403, "Access denied.");
		return auth.workspace.id;
	}
	function txt(v, label, min = 0, max = 120) {
		if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) fail(400, label + " is invalid.");
		return v.trim();
	}
	function int(v, min, max, label) {
		if (!Number.isSafeInteger(v) || v < min || v > max) fail(400, label + " is invalid.");
		return v;
	}
	function date(v, label) {
		if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v + "T00:00:00Z")) || (/* @__PURE__ */ new Date(v + "T00:00:00Z")).toISOString().slice(0, 10) !== v) fail(400, "Enter a valid " + label + ".");
		return v;
	}
	async function tx(db, fn) {
		return fn();
	}
	const money = (v, label) => catalogue.decimal(v, 1e11, label);
	const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
	const currency = async (db, w) => (await db.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(w))?.currency || "GHS";
	const actor = (a) => [
		a.membershipId,
		a.user.fullName,
		a.user.employeeId
	];
	async function getSupplier(db, w, id) {
		const s = await db.prepare("SELECT * FROM procurement_suppliers WHERE workspace_id=? AND id=?").get(w, id);
		if (!s) fail(404, "Supplier not found.");
		return s;
	}
	async function suppliers(db, auth, q = {}) {
		const w = context(auth), s = txt(q.search ?? "", "Search", 0, 100), status = q.status || "active";
		if (![
			"all",
			"active",
			"archived"
		].includes(status)) fail(400, "Invalid supplier filter.");
		const page = int(Number(q.page ?? 1), 1, 1e5, "Page"), limit = 20;
		const where = "WHERE s.workspace_id=? AND (?='all' OR s.archived=(CASE WHEN ?='archived' THEN 1 ELSE 0 END)) AND (strpos(lower(s.name),lower(?))>0 OR strpos(lower(s.phone),lower(?))>0 OR strpos(lower(s.email),lower(?))>0)";
		const args = [
			w,
			status,
			status,
			s,
			s,
			s
		], count = (await db.prepare("SELECT COUNT(*) AS n FROM procurement_suppliers s " + where).get(...args)).n;
		const rows = (await db.prepare(`SELECT s.*,
 COALESCE((SELECT SUM(t.amount_minor) FROM all_supplier_spending t WHERE t.workspace_id=s.workspace_id AND t.supplier_id=s.id),0) AS spent_minor,
 COALESCE((SELECT SUM(i.total_minor) FROM procurement_invoices i WHERE i.workspace_id=s.workspace_id AND i.supplier_id=s.id),0) AS purchased_minor,
 COALESCE((SELECT SUM(p.amount_minor) FROM procurement_payments p JOIN procurement_invoices i ON i.workspace_id=p.workspace_id AND i.id=p.invoice_id WHERE i.workspace_id=s.workspace_id AND i.supplier_id=s.id),0) AS paid_minor
 FROM procurement_suppliers s ${where} ORDER BY s.name,s.id LIMIT ? OFFSET ?`).all(...args, limit, (page - 1) * limit)).map((s) => ({
			...s,
			balance_minor: s.purchased_minor - s.paid_minor
		}));
		const totals = await db.prepare("SELECT COUNT(*) AS active FROM procurement_suppliers WHERE workspace_id=? AND archived=0").get(w);
		const purchases = (await db.prepare("SELECT COALESCE(SUM(total_minor),0) AS total FROM procurement_invoices WHERE workspace_id=?").get(w)).total;
		const paid = (await db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS total FROM procurement_payments WHERE workspace_id=?").get(w)).total;
		const spent = (await db.prepare("SELECT COALESCE(SUM(amount_minor),0) AS n FROM all_supplier_spending WHERE workspace_id=?").get(w)).n;
		return {
			rows,
			count,
			page,
			pages: Math.max(1, Math.ceil(count / limit)),
			currency: await currency(db, w),
			totals: {
				...totals,
				purchases,
				paid,
				balance: purchases - paid,
				spent
			}
		};
	}
	async function saveSupplier(db, auth, body, id = null) {
		const w = context(auth), name = txt(body.name, "Supplier name", 2, 120), phone = txt(body.phone ?? "", "Phone", 0, 50), email = txt(body.email ?? "", "Email", 0, 120), address = txt(body.address ?? "", "Address", 0, 250), notes = txt(body.notes ?? "", "Notes", 0, 500), reason = id ? txt(body.reason, "Reason", 3, 500) : "New supplier";
		if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, "Enter a valid email or leave it blank.");
		const archived = id ? int(body.archived, 0, 1, "Status") : 0;
		return await tx(db, async () => {
			const old = id ? await getSupplier(db, w, id) : null;
			if (old && old.version !== body.version) fail(409, "Supplier changed. Refresh and try again.");
			if (await db.prepare("SELECT 1 FROM procurement_suppliers WHERE workspace_id=? AND lower(name COLLATE \"C\")=lower(? COLLATE \"C\") AND id<>?").get(w, name, id || "")) fail(409, "A supplier with this name already exists.");
			if (old) await db.prepare("UPDATE procurement_suppliers SET name=?,phone=?,email=?,address=?,notes=?,archived=?,version=version+1,updated_at=? WHERE workspace_id=? AND id=?").run(name, phone, email, address, notes, archived, stamp(), w, id);
			else {
				id = randomUUID();
				await db.prepare("INSERT INTO procurement_suppliers(id,workspace_id,name,phone,email,address,notes,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(id, w, name, phone, email, address, notes, stamp(), stamp());
			}
			const supplier = await getSupplier(db, w, id);
			await db.prepare("INSERT INTO procurement_supplier_events VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), w, id, ...actor(auth), old ? "updated" : "created", reason, old ? JSON.stringify(old) : null, JSON.stringify(supplier), stamp());
			return { supplier };
		});
	}
	async function supplierDetails(db, auth, id) {
		const w = context(auth);
		return {
			supplier: await getSupplier(db, w, id),
			events: await db.prepare("SELECT action,reason,actor_name,actor_employee_id,created_at FROM procurement_supplier_events WHERE workspace_id=? AND supplier_id=? ORDER BY created_at DESC,rowid DESC LIMIT 100").all(w, id),
			...await spending(db, auth, id)
		};
	}
	async function supplierOptions(db, auth) {
		const w = context(auth);
		return { suppliers: await db.prepare("SELECT id,name FROM procurement_suppliers WHERE workspace_id=? AND archived=0 ORDER BY name,id").all(w) };
	}
	async function spending(db, auth, id, q = {}) {
		const w = context(auth);
		await getSupplier(db, w, id);
		const page = int(Number(q.page ?? 1), 1, 1e5, "Page"), limit = 10;
		const totals = await db.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(amount_minor),0) AS spent FROM all_supplier_spending WHERE workspace_id=? AND supplier_id=?").get(w, id);
		return {
			records: await db.prepare("SELECT * FROM all_supplier_spending WHERE workspace_id=? AND supplier_id=? ORDER BY expense_date DESC,created_at DESC,id DESC LIMIT ? OFFSET ?").all(w, id, limit, (page - 1) * limit),
			...totals,
			page,
			pages: Math.max(1, Math.ceil(totals.count / limit)),
			currency: await currency(db, w)
		};
	}
	async function recordSpending(db, auth, id, body) {
		const w = context(auth), requestId = txt(body.requestId, "Request reference", 12, 80), amount = money(body.amount, "Amount"), day = date(body.date, "payment date"), notes = txt(body.notes ?? "", "Notes", 0, 250);
		if (!amount || day > today()) fail(400, "Enter a positive amount and today's or an earlier date.");
		const requestHash = hash({
			id,
			amount,
			day,
			notes
		});
		return await tx(db, async () => {
			const existing = await db.prepare("SELECT * FROM supplier_spending WHERE workspace_id=? AND request_id=?").get(w, requestId);
			if (existing) {
				if (existing.request_hash !== requestHash || existing.actor_membership_id !== auth.membershipId) fail(409, "This spending reference has already been used.");
				return { id: existing.id };
			}
			const supplier = await getSupplier(db, w, id);
			if (supplier.archived) fail(409, "Restore this supplier before recording new spending.");
			const recordId = randomUUID();
			await db.prepare("INSERT INTO supplier_spending VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(recordId, w, id, supplier.name, requestId, requestHash, amount, day, notes, ...actor(auth), stamp());
			return { id: recordId };
		});
	}
	const balanceQuery = `SELECT i.*,COALESCE((SELECT SUM(p.amount_minor) FROM procurement_payments p WHERE p.workspace_id=i.workspace_id AND p.invoice_id=i.id),0) AS paid_minor FROM procurement_invoices i`;
	function withBalance(i) {
		return {
			...i,
			balance_minor: i.total_minor - i.paid_minor
		};
	}
	async function invoice(db, auth, id) {
		const w = context(auth), i = await db.prepare(balanceQuery + " WHERE i.workspace_id=? AND i.id=?").get(w, id);
		if (!i) fail(404, "Purchase not found.");
		const lines = await db.prepare("SELECT id,item_id,item_name,sku,quantity,expiry_kind,expiry_date,unit_cost_minor FROM procurement_lines WHERE workspace_id=? AND invoice_id=? ORDER BY rowid").all(w, id);
		const payments = await db.prepare("SELECT id,amount_minor,payment_method,payment_date,reference,notes,actor_name,actor_employee_id,created_at FROM procurement_payments WHERE workspace_id=? AND invoice_id=? ORDER BY created_at,rowid").all(w, id);
		return {
			invoice: withBalance(i),
			lines,
			payments
		};
	}
	async function purchases(db, auth, q = {}) {
		const w = context(auth), search = txt(q.search ?? "", "Search", 0, 100), supplier = txt(q.supplierId ?? "", "Supplier", 0, 80), status = q.status || "all";
		if (![
			"all",
			"paid",
			"unpaid",
			"overdue"
		].includes(status)) fail(400, "Invalid purchase filter.");
		let from = q.from ? date(q.from, "start date") : "1900-01-01", to = q.to ? date(q.to, "end date") : today();
		if (from > to || to > today()) fail(400, "Choose valid invoice dates.");
		const page = int(Number(q.page ?? 1), 1, 1e5, "Page"), limit = 20;
		const args = [
			w,
			from,
			to,
			supplier,
			supplier,
			search,
			search,
			search
		];
		const query = `WITH records AS (${balanceQuery} WHERE i.workspace_id=? AND i.invoice_date BETWEEN ? AND ? AND (?='' OR i.supplier_id=?) AND (strpos(lower(i.reference),lower(?))>0 OR strpos(lower(i.supplier_name),lower(?))>0 OR EXISTS(SELECT 1 FROM procurement_lines l WHERE l.workspace_id=i.workspace_id AND l.invoice_id=i.id AND strpos(lower(l.item_name),lower(?))>0)))`;
		const binds = [
			...args,
			status,
			status,
			status,
			status,
			today()
		];
		const count = (await db.prepare(query + " SELECT COUNT(*) AS n FROM records WHERE (?='all' OR (?='paid' AND paid_minor=total_minor) OR (?='unpaid' AND paid_minor<total_minor) OR (?='overdue' AND paid_minor<total_minor AND due_date<?))").get(...binds)).n;
		return {
			rows: (await db.prepare(query + " SELECT * FROM records WHERE (?='all' OR (?='paid' AND paid_minor=total_minor) OR (?='unpaid' AND paid_minor<total_minor) OR (?='overdue' AND paid_minor<total_minor AND due_date<?)) ORDER BY invoice_date DESC,created_at DESC,id LIMIT ? OFFSET ?").all(...binds, limit, (page - 1) * limit)).map(withBalance),
			count,
			page,
			pages: Math.max(1, Math.ceil(count / limit)),
			currency: await currency(db, w)
		};
	}
	async function makePayment(db, auth, i, body, requestId, requestHash) {
		const w = auth.workspace.id, amount = money(body.amount, "Payment amount"), method = body.method, day = date(body.paymentDate, "payment date"), ref = txt(body.reference ?? "", "Payment reference", 0, 120), notes = txt(body.notes ?? "", "Payment notes", 0, 500);
		if (!methods.includes(method) || day > today() || day < i.invoice_date || amount <= 0) fail(400, "Choose a positive payment and a date between invoice date and today.");
		if (body.confirmed !== true) fail(400, "Confirm the actual supplier payment has been made.");
		if (amount > i.balance_minor) fail(409, "Payment exceeds the outstanding balance.");
		await db.prepare("INSERT INTO procurement_payments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), w, i.id, requestId, requestHash, amount, method, day, ref, notes, ...actor(auth), stamp());
	}
	async function receive(db, auth, body) {
		const w = context(auth), requestId = txt(body.requestId, "Request reference", 12, 80), supplierId = txt(body.supplierId, "Supplier", 1, 80), reference = txt(body.reference, "Supplier invoice reference", 1, 120), day = date(body.invoiceDate, "invoice date"), due = body.dueDate ? date(body.dueDate, "due date") : null, notes = txt(body.notes ?? "", "Invoice notes", 0, 500);
		if (day > today() || due && due < day) fail(400, "Invoice or due date is invalid.");
		if (body.confirmed !== true) fail(400, "Confirm the stock has been physically received and expiry dates checked.");
		if (!Array.isArray(body.lines) || !body.lines.length || body.lines.length > 50) fail(400, "Add between 1 and 50 stock lines.");
		if (body.lines.some((l) => !l || typeof l !== "object" || Array.isArray(l))) fail(400, "Invalid stock line.");
		const lines = body.lines.map((l) => ({
			itemId: txt(l.itemId, "Item", 1, 80),
			version: int(l.version, 0, 1e9, "Item version"),
			quantity: int(l.quantity, 1, 1e8, "Quantity"),
			unitCost: txt(l.unitCost, "Unit cost", 1, 14),
			expiryPolicy: l.expiryPolicy,
			expiryDate: l.expiryDate || "",
			shelfLocation: txt(l.shelfLocation ?? "", "Shelf location", 0, 100)
		}));
		if (body.payment && (typeof body.payment !== "object" || Array.isArray(body.payment))) fail(400, "Invalid payment details.");
		const requestHash = hash({
			supplierId,
			reference,
			day,
			due,
			notes,
			lines,
			payment: body.payment ?? null
		});
		let total = 0;
		for (const l of lines) {
			total += l.quantity * catalogue.decimal(l.unitCost, 1e8, "Purchase unit cost");
			if (!Number.isSafeInteger(total) || total > 1e11) fail(400, "Purchase total exceeds supported range.");
		}
		return await tx(db, async () => {
			const old = await db.prepare("SELECT id,request_hash,actor_membership_id FROM procurement_invoices WHERE workspace_id=? AND request_id=?").get(w, requestId);
			if (old) {
				if (old.request_hash !== requestHash || old.actor_membership_id !== auth.membershipId) fail(409, "This purchase reference has already been used.");
				return await invoice(db, auth, old.id);
			}
			const supplier = await getSupplier(db, w, supplierId);
			if (supplier.archived) fail(409, "Restore the supplier before receiving stock.");
			if (await db.prepare("SELECT 1 FROM procurement_invoices WHERE workspace_id=? AND supplier_id=? AND lower(reference COLLATE \"C\")=lower(? COLLATE \"C\")").get(w, supplierId, reference)) fail(409, "That supplier invoice was already recorded. Open it in Purchase history.");
			const versions = /* @__PURE__ */ new Map();
			for (const l of lines) {
				const row = await db.prepare("SELECT version FROM catalogue_items WHERE workspace_id=? AND id=? AND deleted=0").get(w, l.itemId);
				if (!row) fail(404, "Product not found.");
				if (row.version !== l.version) fail(409, "Inventory changed. Refresh and reselect the product.");
				versions.set(l.itemId, row.version);
			}
			const id = randomUUID(), reason = "Received supplier invoice " + reference + " (" + id + ")";
			await db.prepare("INSERT INTO procurement_invoices VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, w, supplierId, supplier.name, reference, requestId, requestHash, day, due, notes, await currency(db, w), total, ...actor(auth), stamp());
			for (const l of lines) {
				const r = await catalogue.receivePurchaseLine(db, auth, l.itemId, {
					...l,
					version: versions.get(l.itemId),
					reason,
					supplierId
				});
				versions.set(l.itemId, versions.get(l.itemId) + 1);
				await db.prepare("INSERT INTO procurement_lines VALUES(?,?,?,?,?,?,?,?,?,?,?)").run(randomUUID(), w, id, l.itemId, r.batch.id, r.name, r.sku, r.quantity, r.batch.expiry_kind, r.batch.expiry_date, r.cost);
			}
			if (body.payment) await makePayment(db, auth, (await invoice(db, auth, id)).invoice, body.payment, "initial:" + requestId, hash(body.payment));
			return await invoice(db, auth, id);
		});
	}
	async function pay(db, auth, id, body) {
		const w = context(auth), requestId = txt(body.requestId, "Request reference", 12, 80);
		if (requestId.startsWith("initial:")) fail(400, "Invalid payment reference.");
		const requestHash = hash({
			id,
			amount: body.amount,
			method: body.method,
			paymentDate: body.paymentDate,
			reference: body.reference ?? "",
			notes: body.notes ?? "",
			confirmed: body.confirmed
		});
		return await tx(db, async () => {
			const old = await db.prepare("SELECT * FROM procurement_payments WHERE workspace_id=? AND request_id=?").get(w, requestId);
			if (old) {
				if (old.request_hash !== requestHash || old.invoice_id !== id || old.actor_membership_id !== auth.membershipId) fail(409, "This payment request was already used.");
				return await invoice(db, auth, id);
			}
			await makePayment(db, auth, (await invoice(db, auth, id)).invoice, body, requestId, requestHash);
			return await invoice(db, auth, id);
		});
	}
	module.exports = {
		suppliers,
		saveSupplier,
		supplierDetails,
		supplierOptions,
		spending,
		recordSpending,
		purchases,
		invoice,
		receive,
		pay
	};
}));
// cloud-core/alerts.cjs
var require_alerts = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { asyncMap } = require_db();
	const { CatalogueError } = require_catalogue();
	const PAGE_SIZE = 20;
	const dateAt = (now, days) => new Date(now + days * 864e5).toISOString().slice(0, 10);
	const active = `SELECT i.id,p.name || CASE WHEN i.variant<>'' THEN ' · '||i.variant ELSE '' END AS name,i.sku,c.name AS category
 FROM catalogue_items i JOIN catalogue_products p ON p.workspace_id=i.workspace_id AND p.id=i.product_id
 JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
 WHERE i.workspace_id=? AND i.deleted=0 AND i.archived=0 AND p.deleted=0 AND c.deleted=0 AND c.archived=0`;
	async function getAlerts(db, auth, q = {}, now = Date.now()) {
		if (!auth?.workspace?.id || !auth?.user?.id || !auth?.membershipId) throw new CatalogueError(401, "Sign in first.");
		if (![
			"owner",
			"manager",
			"staff"
		].includes(auth.user.role)) throw new CatalogueError(403, "Access denied.");
		const kind = q.kind ?? "summary", page = Number(q.page ?? 1);
		if (![
			"summary",
			"expiry",
			"stock",
			"refunds",
			"approvals"
		].includes(kind) || !Number.isSafeInteger(page) || page < 1 || page > 1e5) throw new CatalogueError(400, "Invalid alerts filter.");
		if (kind === "approvals" && auth.user.role !== "owner") throw new CatalogueError(403, "Owner required.");
		const w = auth.workspace.id, today = dateAt(now, 0), until = dateAt(now, 14), refundSince = dateAt(now, -13), tomorrow = dateAt(now, 1);
		const stock = `WITH active AS (${active}) SELECT a.id,a.name,a.sku,a.category,0 AS quantity,a.id||':'||MAX(m.created_at) AS alert_key FROM active a
 JOIN catalogue_stock_movements m ON m.workspace_id=? AND m.item_id=a.id
 GROUP BY a.id,a.name,a.sku,a.category HAVING SUM(m.delta)=0`;
		const queries = {
			expiry: {
				sql: `WITH active AS (${active}) SELECT a.id,a.name,a.sku,a.category,b.expiry_date AS expiry,SUM(b.quantity) AS quantity,a.id||':'||b.expiry_date||':'||MAX(b.created_at)||':'||SUM(b.quantity)::text AS alert_key
 FROM active a JOIN catalogue_batches b ON b.workspace_id=? AND b.item_id=a.id
 WHERE b.quantity>0 AND b.expiry_kind='dated' AND b.expiry_date<=?
 GROUP BY a.id,a.name,a.sku,a.category,b.expiry_date`,
				args: [
					w,
					w,
					until
				],
				order: "expiry,lower(name COLLATE \"C\"),id"
			},
			stock: {
				sql: stock,
				args: [w, w],
				order: "lower(name COLLATE \"C\"),id"
			},
			refunds: {
				sql: `SELECT r.id,s.invoice,r.created_at,r.actor_name,r.actor_employee_id,r.stock_returned,r.id::text AS alert_key
 FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id
 WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?`,
				args: [
					w,
					refundSince,
					tomorrow
				],
				order: "created_at DESC,id DESC"
			}
		};
		const counts = {}, unreadCounts = {}, errors = {};
		let rows = [], pages = 1, currentPage = 1;
		async function group(key, fn) {
			await db.prepare("SAVEPOINT dosely_alert_group").run();
			try {
				await fn();
				await db.prepare("RELEASE SAVEPOINT dosely_alert_group").run();
			} catch (e) {
				await db.prepare("ROLLBACK TO SAVEPOINT dosely_alert_group").run();
				await db.prepare("RELEASE SAVEPOINT dosely_alert_group").run();
				delete counts[key];
				delete unreadCounts[key];
				const code = typeof e.code === "string" && /^[A-Z0-9]{5}$/.test(e.code) ? e.code : "INTERNAL";
				console.error("Dosely alert group failed", key, code);
				errors[key] = [
					"42P01",
					"42883",
					"42703",
					"42501"
				].includes(code) ? "Cloud database update or permissions need attention (" + code + ")." : "This alert type could not be loaded (" + code + "). Retry or check Edge Function logs.";
			}
		}
		if (auth.user.role === "owner") await group("approvals", async () => {
			await db.prepare("SELECT dosely_data.reconcile_verified_public_requests(?::uuid)").get(auth.user.id);
			const { result } = await db.prepare("SELECT dosely_data.employee_approval_alerts(?::uuid,?::integer) result").get(auth.user.id, kind === "approvals" ? page : 1);
			counts.approvals = result.count;
			unreadCounts.approvals = result.unread;
			if (kind === "approvals") {
				rows = result.rows;
				pages = result.pages;
				currentPage = result.page;
			}
		});
		for (const [key, { sql, args, order }] of Object.entries(queries)) await group(key, async () => {
			const r = await db.prepare("SELECT COUNT(*) n,COUNT(*) FILTER(WHERE NOT EXISTS(SELECT 1 FROM alert_reads r WHERE r.workspace_id=? AND r.user_id=? AND r.kind=? AND r.alert_key=q.alert_key)) unread FROM (" + sql + ") q").get(w, auth.user.id, key, ...args);
			counts[key] = r.n;
			unreadCounts[key] = r.unread;
			if (kind === key) {
				pages = Math.max(1, Math.ceil(counts[key] / PAGE_SIZE));
				currentPage = Math.min(page, pages);
				rows = await db.prepare("SELECT q.*,EXISTS(SELECT 1 FROM alert_reads r WHERE r.workspace_id=? AND r.user_id=? AND r.kind=? AND r.alert_key=q.alert_key) AS is_read FROM (" + sql + ") q ORDER BY " + order + " LIMIT ? OFFSET ?").all(w, auth.user.id, key, ...args, PAGE_SIZE, (currentPage - 1) * PAGE_SIZE);
			}
		});
		return {
			counts,
			unreadCounts,
			errors,
			today,
			until,
			refundSince,
			kind,
			page: currentPage,
			pages,
			rows
		};
	}
	async function markRead(db, auth, body) {
		if (typeof body.read !== "boolean" || typeof body.key !== "string" || body.key.length > 300 || body.kind === "summary") throw new CatalogueError(400, "Invalid alert update.");
		const data = await getAlerts(db, auth, {
			kind: body.kind,
			page: body.page
		});
		if (data.errors[body.kind]) throw new CatalogueError(503, data.errors[body.kind]);
		if (!data.rows.some((r) => r.alert_key === body.key)) throw new CatalogueError(409, "Alert changed. Refresh alerts and try again.");
		if (body.read) await db.prepare("INSERT INTO alert_reads(workspace_id,user_id,kind,alert_key) VALUES(?,?,?,?) ON CONFLICT DO NOTHING").run(auth.workspace.id, auth.user.id, body.kind, body.key);
		else await db.prepare("DELETE FROM alert_reads WHERE workspace_id=? AND user_id=? AND kind=? AND alert_key=?").run(auth.workspace.id, auth.user.id, body.kind, body.key);
		return getAlerts(db, auth, {
			kind: body.kind,
			page: body.page
		});
	}
	module.exports = {
		getAlerts,
		markRead
	};
}));
// cloud-core/emailTransport.cjs
var require_emailTransport = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { createHash } = __require("node:crypto");
	const escape = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({
		"&": "&amp;",
		"<": "&lt;",
		">": "&gt;",
		"\"": "&quot;",
		"'": "&#39;"
	})[c]);
	const header = (s) => String(s ?? "").replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim().slice(0, 100);
	const validEmail = (s) => typeof s === "string" && s.length <= 254 && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(s);
	function config(env = globalThis.process?.env || {}) {
		const key = env.DOSELY_RESEND_API_KEY?.trim(), from = env.DOSELY_MAIL_FROM?.trim();
		return {
			ready: !!key && validEmail(from),
			key,
			from
		};
	}
	var MailError = class extends Error {
		constructor(code, retry = false) {
			super(code);
			this.code = code;
			this.retry = retry;
		}
	};
	function mailRow(value) {
		const invitePrefix = "Open this private signup link: ";
		const isInvite = typeof value === "string" && value.startsWith(invitePrefix);
		const prefix = isInvite ? invitePrefix : "Open this secure confirmation link: ";
		if (typeof value === "string" && value.startsWith(prefix)) {
			const url = value.slice(prefix.length);
			if (/^https:\/\/[^\s<>]+$/.test(url)) return "<a href=\"" + escape(url) + "\" style=\"display:inline-block;padding:12px 18px;background:#0b7467;color:white;text-decoration:none;border-radius:8px\">" + (isInvite ? "Create account" : "Verify email") + "</a><br><span style=\"display:block;font-size:12px;overflow-wrap:anywhere;word-break:break-all;margin-top:12px\">If the button does not open, copy this link into your browser:<br>" + escape(url) + "</span>";
		}
		return escape(value);
	}
	function payload(workspace, email, subject, sections, cfg = config()) {
		if (!cfg.ready) throw new MailError("Provider not configured", true);
		if (!validEmail(email)) throw new MailError("Invalid verified recipient");
		const name = header(workspace);
		const brand = /^dosely\b/i.test(name) ? name : name + " · Dosely";
		const text = brand + "\n" + subject + "\n\n" + sections.map(([title, rows]) => title + "\n" + rows.join("\n")).join("\n\n");
		return {
			from: "\"" + brand.replace(/[<>"\\]/g, "") + "\" <" + cfg.from + ">",
			to: [email],
			subject: header(subject + " — " + name),
			text,
			html: "<!doctype html><html lang=\"en\"><body style=\"font-family:Arial,sans-serif;background:#f3f6f5;padding:20px;color:#183630\"><main style=\"max-width:640px;margin:auto;background:white;border:1px solid #dbe6e1;border-radius:14px;overflow:hidden\"><header style=\"background:#0b7467;color:white;padding:24px\"><strong>Dosely</strong><p style=\"margin:6px 0 0\">" + escape(workspace) + "</p></header><div style=\"padding:24px\"><h1 style=\"font-size:24px\">" + escape(subject) + "</h1>" + sections.map(([title, rows]) => "<section style=\"margin:24px 0\"><h2 style=\"font-size:16px;border-bottom:1px solid #dbe6e1;padding-bottom:8px\">" + escape(title) + "</h2>" + rows.map((r) => "<p style=\"margin:9px 0;line-height:1.5\">" + mailRow(r) + "</p>").join("") + "</section>").join("") + "<p style=\"font-size:12px;color:#61736d\">Sent by Dosely for " + escape(workspace) + ".</p></div></main></body></html>"
		};
	}
	async function send(p, id, cfg = config(), fetcher = globalThis.fetch) {
		if (!cfg.ready) throw new MailError("Provider not configured", true);
		let r;
		try {
			r = await fetcher("https://api.resend.com/emails", {
				method: "POST",
				headers: {
					Authorization: "Bearer " + cfg.key,
					"Content-Type": "application/json",
					"Idempotency-Key": "dosely-" + id
				},
				body: JSON.stringify(p),
				signal: AbortSignal.timeout(12e3)
			});
		} catch {
			throw new MailError("Network or provider timeout", true);
		}
		if (!r.ok) throw new MailError("Email provider HTTP " + r.status, r.status === 408 || r.status === 409 || r.status === 429 || r.status >= 500);
		let data;
		try {
			data = await r.json();
		} catch {
			throw new MailError("Unconfirmed provider response", true);
		}
		if (typeof data?.id !== "string" || !data.id) throw new MailError("Unconfirmed provider response", true);
		return data.id;
	}
	const hash = (s) => createHash("sha256").update(s).digest("hex");
	module.exports = {
		config,
		payload,
		send,
		hash,
		validEmail,
		MailError
	};
}));
// cloud-core/cloudServices.cjs
var require_cloudServices = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { createHash, createHmac, randomInt, randomBytes } = __require("node:crypto");
	const { CatalogueError } = require_catalogue();
	const mail = require_emailTransport();
	const { facade } = require_db();
	const fail = (s, m) => {
		throw new CatalogueError(s, m);
	};
	const hash = (s) => createHash("sha256").update(s).digest("hex");
	const DAY = 864e5, iso = (n) => new Date(n).toISOString();
	const money = (n, c) => c + " " + (n / 100).toLocaleString("en-GH", {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2
	});
	const validId = (s) => typeof s === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s);
	function text(s, min, max) {
		if (typeof s !== "string" || s.trim().length < min || s.trim().length > max) fail(400, "Check the required details.");
		return s.trim();
	}
	function nextCutoff(now, time, weekday = null) {
		let n = Date.parse(iso(now).slice(0, 10) + "T" + time + ":00Z");
		if (weekday !== null) {
			n += (weekday - new Date(n).getUTCDay() + 7) % 7 * DAY;
			if (n <= now) n += 7 * DAY;
		} else if (n <= now) n += DAY;
		return iso(n);
	}
	async function txWork(driver, fn) {
		return driver.transaction(async (tx) => {
			await tx.query("SET LOCAL ROLE dosely_backend", []);
			await tx.query("SET LOCAL search_path=dosely_data,pg_catalog", []);
			await tx.query("SET LOCAL lock_timeout='8s'", []);
			await tx.query("SET LOCAL statement_timeout='12s'", []);
			await tx.query("SELECT pg_catalog.pg_advisory_xact_lock(200026)", []);
			return fn(facade(tx), tx);
		});
	}
	async function limit(driver, scope, max, minutes) {
		return txWork(driver, async (d) => {
			await d.prepare("DELETE FROM confirmation_limits WHERE start_at < now()-interval '1 day'").run();
			return (await d.prepare(`INSERT INTO confirmation_limits(scope,start_at,attempts) VALUES(?,now(),1)
  ON CONFLICT(scope) DO UPDATE SET start_at=CASE WHEN confirmation_limits.start_at < now()-(?::int*interval '1 minute') THEN now() ELSE confirmation_limits.start_at END,
  attempts=CASE WHEN confirmation_limits.start_at < now()-(?::int*interval '1 minute') THEN 1 ELSE confirmation_limits.attempts+1 END RETURNING attempts`).get(scope, minutes, minutes)).attempts <= max;
		});
	}
	function inviteHash(email, code, secret) {
		if (typeof secret !== "string" || !/^[a-f0-9]{64}$/i.test(secret)) fail(503, "Invitation security is not configured. Ask the owner.");
		if (!mail.validEmail(email) || typeof code !== "string" || !/^\d{6}$/.test(code)) fail(400, "Enter the six-digit code and invited email.");
		return createHmac("sha256", secret).update(JSON.stringify([
			"dosely-invite-v2",
			email.trim().toLowerCase(),
			code
		])).digest("hex");
	}
	async function invited(driver, email, code, secret) {
		return txWork(driver, async (d) => (await d.prepare("SELECT dosely_data.invited_workspace(?,?) brand").get(email, inviteHash(email, code, secret)))?.brand);
	}
	async function employee(d, a, action, body, verifiedOwnerId, inviteSecret) {
		if (a.user.role !== "owner") fail(403, "Owner access required.");
		if (action !== "list" && verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		if (action === "list") await d.prepare("SELECT dosely_data.reconcile_verified_public_requests(?::uuid)").get(a.user.id);
		const p = {};
		let code, privateToken;
		if (action === "invite" || action === "direct-invite") p.reason = "New employee invitation";
		else if (action === "approve") p.reason = "Owner approved verified employee";
		else if (action !== "list") p.reason = text(body.reason, 3, 500);
		if (["invite", "update"].includes(action)) {
			p.fullName = text(body.fullName, 2, 120);
			if (!["manager", "staff"].includes(body.role)) fail(400, "Choose Manager or Staff.");
			p.role = body.role;
		}
		if (action === "invite") {
			p.email = text(body.email, 3, 254).toLowerCase();
			if (!mail.validEmail(p.email)) fail(400, "Enter a valid email.");
			code = String(randomInt(1e6)).padStart(6, "0");
			p.tokenHash = inviteHash(p.email, code, inviteSecret);
		}
		if (action === "direct-invite") {
			p.email = text(body.email, 3, 254).toLowerCase();
			if (!mail.validEmail(p.email) || ![
				"staff",
				"manager",
				"owner"
			].includes(body.role)) fail(400, "Choose a role and valid email.");
			p.role = body.role;
			privateToken = randomBytes(32).toString("hex");
			p.tokenHash = hash(privateToken);
			if (p.role === "owner") {
				code = String(randomInt(1e6)).padStart(6, "0");
				p.codeHash = inviteHash(p.email, code, inviteSecret);
			}
		}
		if (action === "approve" && body.role !== void 0) {
			if (!["staff", "manager"].includes(body.role)) fail(400, "Choose Staff or Manager.");
			p.role = body.role;
		}
		if ([
			"update",
			"cancel",
			"approve"
		].includes(action)) {
			if (!validId(body.targetId)) fail(400, "Invalid employee or invitation.");
			p.targetId = body.targetId;
		}
		if (action === "update") {
			if (!["active", "suspended"].includes(body.status)) fail(400, "Choose Active or Suspended.");
			p.status = body.status;
		}
		let result;
		try {
			result = (await d.prepare("SELECT dosely_data.employee_action(?::uuid,?,?::text::jsonb) result").get(a.user.id, action, JSON.stringify(p))).result;
		} catch (e) {
			if (e.code === "P0001" || e.code === "23505") fail(409, "Unable to make that employee change. Refresh the directory; check for an existing invitation or membership.");
			if (e.code === "22023") fail(400, "The employee details were rejected. Check the employee form; if this persists, contact support.");
			throw e;
		}
		const message = {
			list: "Employee directory refreshed.",
			invite: "Invitation created.",
			"direct-invite": "Private invitation created.",
			update: "Employee updated.",
			cancel: "Invitation cancelled.",
			approve: "Employee approved. They can now sign in."
		}[action];
		return {
			snapshot: result.snapshot,
			refreshedAt: result.snapshot.generatedAt,
			message,
			...privateToken ? {
				privateToken,
				invitedRole: p.role,
				invitationId: result.invitationId,
				invitedEmail: p.email,
				...code ? { invitationCode: code } : {}
			} : code ? {
				invitationCode: code,
				invitationId: result.invitationId,
				invitedEmail: p.email
			} : {}
		};
	}
	async function getSettings(d, a, cfg) {
		const w = a.workspace.id, m = a.membershipId;
		const s = await d.prepare("SELECT * FROM email_report_settings WHERE workspace_id=? AND membership_id=?").get(w, m);
		const latest = await d.prepare("SELECT kind,status,error,updated_at FROM email_report_jobs WHERE workspace_id=? AND membership_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1").get(w, m);
		return {
			settings: s || {
				active: 0,
				daily_enabled: 1,
				weekly_enabled: 1,
				daily_time: "23:30",
				weekly_time: "23:30",
				weekly_day: 0,
				daily_next: null,
				weekly_next: null,
				version: 0,
				email: a.user.email
			},
			ownerEmail: a.user.email,
			emailChanged: !!s && s.email.toLowerCase() !== a.user.email.toLowerCase(),
			configured: !!cfg?.ready,
			latestDelivery: latest || null
		};
	}
	async function saveSettings(d, a, input, verifiedOwnerId, cfg, now = Date.now()) {
		if (verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		const s = await getSettings(d, a, cfg), old = s.settings, w = a.workspace.id, m = a.membershipId;
		if (input.version !== old.version) fail(409, "Settings changed. Reload.");
		for (const k of [
			"active",
			"daily_enabled",
			"weekly_enabled"
		]) if (typeof input[k] !== "boolean") fail(400, "Invalid schedule settings.");
		for (const k of ["daily_time", "weekly_time"]) if (typeof input[k] !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input[k])) fail(400, "Choose a valid time.");
		if (!Number.isInteger(input.weekly_day) || input.weekly_day < 0 || input.weekly_day > 6) fail(400, "Choose a valid weekday.");
		if (input.active && !input.daily_enabled && !input.weekly_enabled) fail(400, "Choose at least one report.");
		const ds = old.active && old.daily_enabled && input.active && input.daily_enabled && !s.emailChanged && old.daily_time === input.daily_time;
		const ws = old.active && old.weekly_enabled && input.active && input.weekly_enabled && !s.emailChanged && old.weekly_time === input.weekly_time && old.weekly_day === input.weekly_day;
		const dn = input.active && input.daily_enabled ? ds && old.daily_next || nextCutoff(now, input.daily_time) : null;
		const wn = input.active && input.weekly_enabled ? ws && old.weekly_next || nextCutoff(now, input.weekly_time, input.weekly_day) : null;
		await d.prepare(`INSERT INTO email_report_settings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace_id,membership_id)
 DO UPDATE SET email=excluded.email,active=excluded.active,daily_enabled=excluded.daily_enabled,weekly_enabled=excluded.weekly_enabled,daily_time=excluded.daily_time,weekly_time=excluded.weekly_time,weekly_day=excluded.weekly_day,daily_next=excluded.daily_next,weekly_next=excluded.weekly_next,version=excluded.version,updated_at=excluded.updated_at`).run(w, m, a.user.email, +input.active, +input.daily_enabled, +input.weekly_enabled, input.daily_time, input.weekly_time, input.weekly_day, dn, wn, old.version + 1, iso(now));
		for (const kind of ["daily", "weekly"]) if (!(kind === "daily" ? ds : ws)) await d.prepare("UPDATE email_report_jobs SET status=CASE WHEN attempts>0 THEN 'review' ELSE 'cancelled' END,payload_json=NULL,error='Schedule changed; not retried',updated_at=? WHERE workspace_id=? AND membership_id=? AND kind=? AND status IN ('pending','sending')").run(iso(now), w, m, kind);
		if (s.emailChanged) await d.prepare("UPDATE email_report_jobs SET status=CASE WHEN attempts>0 THEN 'review' ELSE 'cancelled' END,payload_json=NULL,error='Recipient changed',updated_at=? WHERE workspace_id=? AND membership_id=? AND status IN ('pending','sending')").run(iso(now), w, m);
		return getSettings(d, a, cfg);
	}
	async function insertJob(d, s, kind, start, end, id, now) {
		await d.prepare("INSERT INTO email_report_jobs(id,workspace_id,membership_id,email,kind,period_start,period_end,scheduled_for,status,next_attempt_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(id) DO NOTHING").run(id, s.workspace_id, s.membership_id, s.email, kind, start, end, end, iso(now), iso(now), iso(now));
	}
	async function manual(d, a, body, verifiedOwnerId, cfg, now = Date.now()) {
		if (verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		if (!cfg?.ready) fail(503, "Email provider not configured.");
		const kind = body.kind;
		if (![
			"test",
			"manual_daily",
			"manual_weekly"
		].includes(kind) || !validId(body.requestId)) fail(400, "Invalid report request.");
		const w = a.workspace.id, m = a.membershipId, id = hash(JSON.stringify([
			w,
			m,
			body.requestId
		]));
		if (!await d.prepare("SELECT id FROM email_report_jobs WHERE id=?").get(id)) {
			if ((await d.prepare("SELECT count(*) n FROM email_report_jobs WHERE workspace_id=? AND membership_id=? AND created_at>=? AND kind IN ('test','manual_daily','manual_weekly')").get(w, m, iso(now - 6e5))).n >= 3) fail(429, "Wait ten minutes before sending another report.");
			await insertJob(d, {
				workspace_id: w,
				membership_id: m,
				email: a.user.email
			}, kind, iso(now - (kind === "manual_weekly" ? 7 : 1) * DAY), iso(now), id, now);
		}
		return {
			id,
			message: "Email queued. The cloud scheduler will submit it shortly."
		};
	}
	async function enqueue(d, now) {
		await d.prepare("DELETE FROM email_report_jobs WHERE status IN ('accepted','failed','review','cancelled') AND updated_at<?").run(iso(now - 7 * DAY));
		for (const s of await d.prepare("SELECT * FROM email_report_settings WHERE active=1").all()) for (const kind of ["daily", "weekly"]) {
			const col = kind + "_next";
			if (!s[kind + "_enabled"]) continue;
			const interval = (kind === "daily" ? 1 : 7) * DAY;
			let end = s[col];
			if (end && Date.parse(end) < now - 7 * DAY) end = iso(Date.parse(end) + Math.floor((now - Date.parse(end)) / interval) * interval);
			for (let i = 0; i < 8 && end && Date.parse(end) <= now; i++) {
				await insertJob(d, s, kind, iso(Date.parse(end) - interval), end, hash(JSON.stringify([
					s.workspace_id,
					s.membership_id,
					kind,
					end
				])), now);
				end = iso(Date.parse(end) + interval);
			}
			if (end !== s[col]) await d.prepare("UPDATE email_report_settings SET " + col + "=? WHERE workspace_id=? AND membership_id=?").run(end, s.workspace_id, s.membership_id);
		}
	}
	async function report(d, j, a, cfg) {
		if (j.kind === "test") return mail.payload(a.workspace.name, j.email, "Email setup test", [["Connected", ["Dosely cloud reports are configured."]]], cfg);
		const weekly = j.kind.includes("weekly"), args = [
			j.workspace_id,
			j.period_start,
			j.period_end
		], currency = (await d.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(j.workspace_id))?.currency || "GHS";
		const totals = await d.prepare(`WITH e AS (
 SELECT currency,1 sales,0 refunds,total_minor gross,0 refunded,COALESCE(cost_minor,0) cost,CASE WHEN cost_minor IS NULL THEN 1 ELSE 0 END unknown FROM business_sales WHERE workspace_id=? AND created_at>=? AND created_at<?
 UNION ALL SELECT s.currency,0,1,0,s.total_minor,CASE WHEN r.stock_returned=1 THEN -COALESCE(s.cost_minor,0) ELSE 0 END,CASE WHEN r.stock_returned=1 AND s.cost_minor IS NULL THEN 1 ELSE 0 END FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?
 ) SELECT currency,SUM(sales) sales,SUM(refunds) refunds,SUM(gross) gross,SUM(refunded) refunded,SUM(cost) cost,SUM(unknown) unknown FROM e GROUP BY currency`).all(...args, ...args);
		if (!totals.some((t) => t.currency === currency)) totals.push({
			currency,
			sales: 0,
			refunds: 0,
			gross: 0,
			refunded: 0,
			cost: 0,
			unknown: 0
		});
		const exp = await d.prepare("SELECT COALESCE(SUM(CASE WHEN source='operating' THEN amount_minor ELSE 0 END),0) operating,COALESCE(SUM(CASE WHEN source='inventory' THEN amount_minor ELSE 0 END),0) supplier FROM all_business_expenses WHERE workspace_id=? AND created_at>=? AND created_at<?").get(...args);
		const payments = await d.prepare(`WITH e AS (SELECT currency,payment,total_minor v FROM business_sales WHERE workspace_id=? AND created_at>=? AND created_at<? UNION ALL SELECT s.currency,s.payment,-s.total_minor FROM business_refunds r JOIN business_sales s ON s.workspace_id=r.workspace_id AND s.id=r.sale_id WHERE r.workspace_id=? AND r.created_at>=? AND r.created_at<?) SELECT currency,payment,SUM(v) net FROM e GROUP BY currency,payment`).all(...args, ...args);
		const top = weekly ? await d.prepare("SELECT MAX(l.name) name,MAX(l.sku) sku,s.currency,SUM(l.quantity) units,SUM(l.quantity*l.unit_price_minor) gross FROM business_sale_lines l JOIN business_sales s ON s.workspace_id=l.workspace_id AND s.id=l.sale_id WHERE s.workspace_id=? AND s.created_at>=? AND s.created_at<? GROUP BY l.item_id,s.currency ORDER BY gross DESC LIMIT 10").all(...args) : [];
		const sections = [
			["Reporting period", [j.period_start + " to " + j.period_end + " (end exclusive, GMT)."]],
			["Sales summary", totals.flatMap((t) => [
				t.sales + " sales · " + t.refunds + " refunds (" + t.currency + ")",
				"Gross sales: " + money(t.gross, t.currency),
				"Refunds: " + money(t.refunded, t.currency),
				"Net sales: " + money(t.gross - t.refunded, t.currency),
				"Cost of goods sold: " + (t.unknown ? "Incomplete" : money(t.cost, t.currency)),
				...t.currency === currency && !t.unknown ? ["Recorded net result: " + money(t.gross - t.refunded - t.cost - exp.operating, t.currency)] : []
			])],
			["Spending recorded", [
				"Operating expenses: " + money(exp.operating, currency),
				"Supplier payments: " + money(exp.supplier, currency),
				"Supplier payments are cash outflow, not a second cost of goods sold."
			]],
			["Net payment methods", payments.length ? payments.map((p) => p.payment + ": " + money(p.net, p.currency)) : ["No sales."]],
			...weekly ? [["Top products (gross)", top.length ? top.map((p) => p.name + " · " + p.units + " units · " + money(p.gross, p.currency)) : ["No sales."]]] : []
		];
		const alerts = await require_operations().alerts(d, a, { days: 14 });
		sections.push(["Current stock alerts", [
			"Low stock: " + alerts.counts.low,
			"Expired: " + alerts.counts.expired,
			"Expiring within 14 days: " + alerts.counts.soon
		]]);
		return mail.payload(a.workspace.name, j.email, (weekly ? "Weekly sales summary" : "Daily sales summary") + " · " + j.period_end.slice(0, 10), sections, cfg);
	}
	async function runReports(driver, { cfg = mail.config(), send = mail.send, now = Date.now(), limit: count = 5 } = {}) {
		await txWork(driver, (d) => enqueue(d, now));
		if (!cfg.ready) return 0;
		let sent = 0;
		for (let i = 0; i < count; i++) {
			const claimed = await txWork(driver, async (d) => {
				await d.prepare("SELECT dosely_data.refresh_directory()").run();
				const j = await d.prepare("SELECT * FROM email_report_jobs WHERE status IN ('pending','sending') AND next_attempt_at<=? ORDER BY scheduled_for,created_at LIMIT 1").get(iso(now));
				if (!j) return null;
				const u = (await d.prepare("SELECT user_id FROM memberships WHERE id=? AND workspace_id=?").get(j.membership_id, j.workspace_id))?.user_id;
				const a = u ? (await d.prepare("SELECT dosely_data.authorize_actor(?::uuid) actor").get(u))?.actor : null;
				const s = await d.prepare("SELECT * FROM email_report_settings WHERE workspace_id=? AND membership_id=?").get(j.workspace_id, j.membership_id);
				const scheduled = ["daily", "weekly"].includes(j.kind);
				if (!a || a.user.role !== "owner" || a.user.email.toLowerCase() !== j.email.toLowerCase() || scheduled && (!s?.active || !s[j.kind + "_enabled"] || s.email.toLowerCase() !== j.email.toLowerCase()) || j.first_attempt_at && now - Date.parse(j.first_attempt_at) > 828e5) {
					await d.prepare("UPDATE email_report_jobs SET status=?,error=?,payload_json=NULL,updated_at=? WHERE id=?").run(j.attempts ? "review" : "cancelled", "Owner, subscription or retry window changed", iso(now), j.id);
					return { skip: true };
				}
				let payload;
				try {
					payload = j.payload_json ? JSON.parse(j.payload_json) : await report(d, j, a, cfg);
				} catch (e) {
					throw e;
				}
				const attempt = j.attempts + 1;
				await d.prepare("UPDATE email_report_jobs SET status='sending',attempts=?,first_attempt_at=COALESCE(first_attempt_at,?),payload_json=?,next_attempt_at=?,updated_at=? WHERE id=?").run(attempt, iso(now), JSON.stringify(payload), iso(now + 12e4), iso(now), j.id);
				return {
					id: j.id,
					payload,
					attempt
				};
			});
			if (!claimed) break;
			if (claimed.skip) continue;
			let status = "accepted", provider = null, error = null;
			try {
				provider = await send(claimed.payload, claimed.id, cfg);
				sent++;
			} catch (e) {
				status = e instanceof mail.MailError && e.retry ? "pending" : "failed";
				error = e instanceof mail.MailError ? e.code : "Email submission failed";
			}
			await txWork(driver, (d) => d.prepare("UPDATE email_report_jobs SET status=?,provider_id=?,error=?,next_attempt_at=?,updated_at=?,payload_json=CASE WHEN ?::int=1 THEN NULL ELSE payload_json END WHERE id=? AND attempts=? AND status='sending'").run(status, provider, error, iso(now + Math.min(60, 2 ** claimed.attempt) * 6e4), iso(now), +(status !== "pending"), claimed.id, claimed.attempt));
		}
		return sent;
	}
	module.exports = {
		inviteHash,
		txWork,
		limit,
		invited,
		employee,
		nextCutoff,
		getSettings,
		saveSettings,
		manual,
		enqueue,
		report,
		runReports,
		validId,
		hash
	};
}));
// cloud-core/cloudBackup.cjs
var require_cloudBackup = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { Buffer } = __require("node:buffer");
	const { randomBytes, createCipheriv, createDecipheriv, pbkdf2Sync, createHash } = __require("node:crypto");
	const { CatalogueError } = require_catalogue();
	const { txWork } = require_cloudServices();
	const fail = (s, m) => {
		throw new CatalogueError(s, m);
	};
	const tables = [
		"workspaces",
		"users",
		"memberships",
		"workspace_settings",
		"catalogue_categories",
		"catalogue_products",
		"catalogue_items",
		"catalogue_preferences",
		"procurement_suppliers",
		"catalogue_batches",
		"catalogue_stock_movements",
		"catalogue_audit",
		"business_sales",
		"business_sale_lines",
		"business_sale_picks",
		"business_expenses",
		"business_refunds",
		"business_cash_counts",
		"procurement_invoices",
		"procurement_lines",
		"procurement_payments",
		"procurement_supplier_events",
		"supplier_spending",
		"workspace_revision",
		"employee_permissions",
		"security_events",
		"expense_request_refs",
		"business_customers",
		"customer_sale_links",
		"catalogue_barcodes",
		"operations_events",
		"email_report_settings",
		"restock_imports"
	];
	const MAX = 8388608, format = "dosely-cloud-v1";
	const digest = (s) => createHash("sha256").update(s).digest("hex");
	async function snapshot(d, a = null, now = Date.now()) {
		const workspace = await d.prepare("SELECT id,name FROM workspaces").get();
		if (!workspace || a && a.workspace.id !== workspace.id) fail(403, "Pharmacy unavailable.");
		const data = {};
		let size = 0;
		for (const t of tables) {
			const estimate = await d.prepare("SELECT COALESCE(SUM(octet_length(to_jsonb(t)::text)),0) n FROM " + t + " t").get();
			if (size + estimate.n > MAX) fail(413, "Backup exceeds cloud download limit. Use administrator database export.");
			const rows = await d.prepare("SELECT to_jsonb(t)::text record FROM " + t + " t LIMIT 100001").all();
			if (rows.length > 1e5) fail(413, "Backup too large for the cloud download; use the administrator database export.");
			data[t] = rows.map((r) => r.record);
			size += Buffer.byteLength(JSON.stringify(data[t]));
			if (size > MAX) fail(413, "Backup exceeds the cloud download limit. Use administrator database export.");
		}
		const manifest = {
			format,
			workspace,
			createdAt: new Date(now).toISOString(),
			tables: data
		};
		const body = JSON.stringify(manifest);
		return {
			body,
			digest: digest(body),
			summary: {
				workspace,
				createdAt: manifest.createdAt,
				items: data.catalogue_items.length,
				sales: data.business_sales.length,
				expenses: data.business_expenses.length,
				suppliers: data.procurement_suppliers.length
			}
		};
	}
	function keyFor(passphrase, salt) {
		if (typeof passphrase !== "string" || [...passphrase].length < 12 || passphrase.length > 256) fail(400, "Choose a backup passphrase of 12–256 characters.");
		return pbkdf2Sync(passphrase, salt, 31e4, 32, "sha256");
	}
	function seal(snapshot, key, salt = null) {
		const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
		cipher.setAAD(Buffer.from(format));
		const body = Buffer.concat([cipher.update(snapshot.body, "utf8"), cipher.final()]);
		return JSON.stringify({
			format,
			algorithm: "AES-256-GCM",
			kdf: salt ? "PBKDF2-SHA256-310000" : "deployment-key",
			...salt ? { salt: salt.toString("base64") } : {},
			iv: iv.toString("base64"),
			tag: cipher.getAuthTag().toString("base64"),
			ciphertext: body.toString("base64")
		});
	}
	function portable(snapshot, pass) {
		const salt = randomBytes(16);
		return seal(snapshot, keyFor(pass, salt), salt);
	}
	function openBackup(encoded, passOrKey) {
		if (typeof encoded !== "string" || encoded.length > 16777216) fail(400, "Invalid backup size.");
		const x = JSON.parse(encoded);
		if (x.format !== format || x.algorithm !== "AES-256-GCM" || !["PBKDF2-SHA256-310000", "deployment-key"].includes(x.kdf)) fail(400, "Unsupported backup format.");
		const key = x.kdf === "deployment-key" ? Buffer.from(passOrKey, "hex") : keyFor(passOrKey, Buffer.from(x.salt, "base64"));
		const dec = createDecipheriv("aes-256-gcm", key, Buffer.from(x.iv, "base64"));
		dec.setAAD(Buffer.from(format));
		dec.setAuthTag(Buffer.from(x.tag, "base64"));
		const body = Buffer.concat([dec.update(Buffer.from(x.ciphertext, "base64")), dec.final()]).toString("utf8");
		const p = JSON.parse(body);
		if (p.format === format && p.tables && !Object.hasOwn(p.tables, "restock_imports") && Object.keys(p.tables).sort().join() === tables.filter((t) => t !== "restock_imports").sort().join()) p.tables.restock_imports = [];
		if (p.format !== format || Object.keys(p.tables).sort().join() !== tables.slice().sort().join() || !p.workspace?.id) fail(400, "Invalid snapshot.");
		return p;
	}
	const exportQueries = {
		sales: "SELECT invoice,created_at,actor_name,payment,currency,total_minor FROM business_sales ORDER BY created_at DESC",
		stock: "SELECT p.name product_name,i.variant,i.sku,i.price_minor,b.expiry_date,b.quantity AS batch_quantity FROM catalogue_items i JOIN catalogue_products p ON p.id=i.product_id LEFT JOIN catalogue_batches b ON b.item_id=i.id ORDER BY p.name",
		expenses: "SELECT expense_date,category,description,amount_minor,source FROM all_business_expenses ORDER BY expense_date DESC",
		suppliers: "SELECT name,phone,email,address FROM procurement_suppliers ORDER BY name"
	};
	function csvCell(v) {
		let s = String(v ?? "");
		if (/^[\s]*[=+@-]/.test(s) && typeof v !== "number") s = "'" + s;
		return "\"" + s.replace(/"/g, "\"\"") + "\"";
	}
	async function exportCsv(d, type) {
		const sql = exportQueries[type];
		if (!sql) fail(400, "Unknown export type.");
		const rows = await d.prepare(sql + " LIMIT 100001").all();
		if (rows.length > 1e5) fail(413, "Use administrator export for this data volume.");
		const cols = rows.length ? Object.keys(rows[0]) : [];
		return cols.length ? [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n") : "No records\r\n";
	}
	async function autoBackup(driver, storage, hexKey, now = Date.now()) {
		if (!/^[a-f0-9]{64}$/i.test(hexKey || "")) throw new Error("Invalid backup encryption key");
		const name = new Date(now).toISOString().slice(0, 10) + ".doselycloud";
		if (await storage.exists(name)) return false;
		const snap = await txWork(driver, (d) => snapshot(d, null, now));
		await storage.put(name, seal(snap, Buffer.from(hexKey, "hex")));
		for (const old of await storage.list()) if (/^\d{4}-\d{2}-\d{2}\.doselycloud$/.test(old) && old.slice(0, 10) < (/* @__PURE__ */ new Date(now - 12096e5)).toISOString().slice(0, 10)) await storage.remove(old);
		return true;
	}
	module.exports = {
		snapshot,
		portable,
		openBackup,
		exportCsv,
		autoBackup,
		tables,
		digest
	};
}));
// cloud-core/profile.cjs
var require_profile = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { randomUUID, createHash } = __require("node:crypto");
	const { CatalogueError } = require_catalogue(), { validEmail } = require_emailTransport();
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const version = (p) => createHash("sha256").update(JSON.stringify(p)).digest("hex");
	async function getProfile(d, a) {
		if (a.user.role !== "owner") fail(403, "Only the owner can manage pharmacy details.");
		const u = await d.prepare("SELECT full_name,phone FROM users WHERE id=?").get(a.user.id);
		const w = await d.prepare("SELECT name,email,phone,address FROM workspaces WHERE id=?").get(a.workspace.id);
		if (!u || !w) fail(404, "Profile unavailable.");
		const profile = {
			fullName: u.full_name,
			personalPhone: u.phone || "",
			pharmacyName: w.name,
			pharmacyEmail: w.email || "",
			pharmacyPhone: w.phone || "",
			pharmacyAddress: w.address || ""
		};
		return {
			profile,
			version: version(profile)
		};
	}
	function validate(body) {
		const fields = {
			fullName: [2, 120],
			personalPhone: [0, 40],
			pharmacyName: [2, 120],
			pharmacyEmail: [0, 254],
			pharmacyPhone: [0, 40],
			pharmacyAddress: [0, 500]
		};
		const out = {};
		for (const [name, [min, max]] of Object.entries(fields)) {
			if (typeof body[name] !== "string") fail(400, "Complete the profile form.");
			const val = body[name].trim();
			if (val.length < min || val.length > max || /[\x00-\x1f\x7f]/.test(val)) fail(400, "Check the length and format of your profile details.");
			out[name] = val;
		}
		if (out.pharmacyEmail && !validEmail(out.pharmacyEmail)) fail(400, "Enter a valid pharmacy contact email.");
		for (const name of ["personalPhone", "pharmacyPhone"]) if (out[name] && !/^[+0-9() .-]+$/.test(out[name])) fail(400, "Enter a valid telephone number.");
		return out;
	}
	async function saveProfile(d, a, body, verifiedOwnerId) {
		if (a.user.role !== "owner" || verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		const current = await getProfile(d, a);
		if (body.version !== current.version) fail(409, "Profile changed on another device. Reload and try again.");
		const next = validate(body), changed = Object.keys(next).filter((k) => next[k] !== current.profile[k]);
		if (!changed.length) return current;
		const reason = changed.some((k) => String(current.profile[k] || "").trim() !== "") ? typeof body.reason === "string" ? body.reason.trim() : "" : "Profile contact details added";
		if (reason.length < 3 || reason.length > 500) fail(400, "Enter a reason for changing existing profile details (3–500 characters).");
		await d.prepare("SELECT dosely_data.update_owner_profile(?::uuid,?,?,?,?,?,?)").get(a.user.id, next.fullName, next.personalPhone, next.pharmacyName, next.pharmacyEmail, next.pharmacyPhone, next.pharmacyAddress);
		await d.prepare("INSERT INTO security_events VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(), a.workspace.id, a.membershipId, a.user.fullName, a.user.employeeId, "profile_updated", "Owner and pharmacy profile", JSON.stringify({
			changedFields: changed,
			reason
		}), (/* @__PURE__ */ new Date()).toISOString());
		return getProfile(d, a);
	}
	module.exports = {
		getProfile,
		saveProfile
	};
}));
// cloud-core/restockImport.cjs
var require_restockImport = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { randomUUID, createHash } = __require("node:crypto"), cat = require_catalogue();
	const fail = (status, message) => {
		throw new cat.CatalogueError(status, message);
	};
	const columns = [
		"line_reference",
		"product_name",
		"category",
		"variant",
		"sku",
		"quantity",
		"unit_cost",
		"expiry_date",
		"supplier",
		"shelf_location"
	];
	const norm = (v) => String(v ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
	const today = () => (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
	const active = (i) => !i.deleted && !i.product_deleted && !i.category_deleted && !i.archived && !i.category_archived;
	const display = (i) => ({
		id: i.id,
		product_name: i.product_name,
		category: i.category_name,
		variant: i.variant,
		sku: i.sku,
		expiry_policy: i.expiry_policy
	});
	const words = (v) => norm(v).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	function suggestions(items, raw) {
		const tokens = words(raw.product_name), sorted = tokens.slice().sort().join(" ");
		return items.filter(active).map((i) => {
			const t = words(i.product_name);
			return {
				i,
				score: (raw.sku && norm(raw.sku) === norm(i.sku) ? 100 : 0) + (sorted && sorted === t.slice().sort().join(" ") ? 20 : 0) + tokens.filter((x) => t.includes(x)).length + (norm(raw.product_name) && norm(i.product_name).includes(norm(raw.product_name)) ? 4 : 0)
			};
		}).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map((x) => display(x.i));
	}
	function rawInput(input) {
		if (!input || typeof input !== "object" || Array.isArray(input)) fail(400, "Invalid CSV row.");
		return Object.fromEntries(columns.map((k) => {
			const v = input[k] ?? "";
			if (typeof v !== "string" || v.length > 300 || v.includes("\0")) fail(400, "CSV cells must contain text of at most 300 characters.");
			return [k, v.trim()];
		}));
	}
	const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s + "T00:00:00Z")) && (/* @__PURE__ */ new Date(s + "T00:00:00Z")).toISOString().slice(0, 10) === s;
	function evaluate(row, items, suppliers) {
		const r = row.input, issues = [];
		let match = null, quantity = null, cost = null, supplier = null;
		const possible = items.filter((i) => norm(i.product_name) === norm(r.product_name) && norm(i.category_name) === norm(r.category) && norm(i.variant) === norm(r.variant));
		if (!r.line_reference || r.line_reference.length > 100) issues.push("Enter a unique delivery line reference (up to 100 characters).");
		if (!r.product_name) issues.push("Product name is required.");
		if (!r.category) issues.push("Category is required.");
		if (row.selected_id) {
			match = items.find((i) => i.id === row.selected_id) || null;
			if (!match || !possible.some((i) => i.id === match.id) || r.sku && norm(r.sku) !== norm(match.sku)) {
				issues.push("The selected item changed or is no longer available. Choose it again.");
				match = null;
			}
		} else if (r.product_name && r.category) {
			const matches = r.sku ? possible.filter((i) => norm(i.sku) === norm(r.sku)) : possible;
			if (matches.length === 1) match = matches[0];
			else issues.push(matches.length > 1 ? "Multiple exact matches. Select the exact item or SKU." : "No exact product, category, variant and SKU match. Select the correct existing item.");
		}
		if (match) {
			if (!active(match)) issues.push("This product or category is archived or deleted.");
			if (match.available === null) issues.push("Record opening stock in Inventory first.");
			if (match.expiry_policy === "unclassified") issues.push("Set and verify the expiry policy in Inventory first.");
			if (match.expiry_policy === "dated" && (!validDate(r.expiry_date) || r.expiry_date <= today())) issues.push("Enter a valid future expiry date (YYYY-MM-DD).");
			if (match.expiry_policy === "none" && r.expiry_date) issues.push("This item does not use expiry dates. Leave expiry blank.");
		} else if (r.expiry_date && (!validDate(r.expiry_date) || r.expiry_date <= today())) issues.push("Expiry date must be a valid future date (YYYY-MM-DD).");
		if (!/^\d{1,9}$/.test(r.quantity) || Number(r.quantity) < 1 || Number(r.quantity) > 1e8) issues.push("Quantity must be a positive whole number.");
		else quantity = Number(r.quantity);
		try {
			cost = cat.decimal(r.unit_cost, 1e8, "Purchase unit cost");
		} catch (e) {
			issues.push(e.message);
		}
		if (r.supplier) {
			const matches = suppliers.filter((s) => norm(s.name) === norm(r.supplier) && !s.archived);
			if (matches.length !== 1) issues.push("Supplier is not an exact active supplier match. Correct it or leave blank.");
			else supplier = matches[0];
		}
		if (r.shelf_location.length > 100) issues.push("Shelf location must be at most 100 characters.");
		if (match && quantity !== null && match.available !== null && match.available + quantity > 1e8) issues.push("Receipt would exceed the supported stock balance.");
		const signature = match && quantity !== null && cost !== null ? JSON.stringify([
			match.id,
			quantity,
			cost,
			r.expiry_date,
			supplier?.id || "",
			norm(r.shelf_location)
		]) : null;
		return {
			...row,
			selected_id: row.selected_id || match?.id || null,
			match: match ? display(match) : null,
			suggestions: match ? [] : suggestions(items, r),
			quantity,
			cost,
			supplier_id: supplier?.id || "",
			signature,
			issues,
			status: issues.length ? "attention" : "ready"
		};
	}
	function review(rows, items, suppliers) {
		const result = rows.map((r) => ["applied", "skipped"].includes(r.status) ? r : evaluate(r, items, suppliers));
		const refs = /* @__PURE__ */ new Map(), seen = /* @__PURE__ */ new Set(), balances = new Map(items.map((i) => [i.id, i.available]));
		for (const r of result) if (r.status !== "skipped") {
			const key = norm(r.input.line_reference);
			if (key) refs.set(key, (refs.get(key) || 0) + 1);
			if (r.status === "applied" && r.signature) seen.add(r.signature);
		}
		for (const r of result) {
			if (["applied", "skipped"].includes(r.status)) continue;
			if (refs.get(norm(r.input.line_reference)) > 1) r.issues.push("Duplicate delivery line reference. Correct it or discard the duplicate.");
			if (r.signature && seen.has(r.signature)) r.issues.push("Duplicate receipt in this delivery. Discard the duplicate or correct its actual details.");
			if (!r.issues.length) {
				const available = balances.get(r.match.id);
				if (available + r.quantity > 1e8) r.issues.push("Combined receipt quantities would exceed the supported stock balance.");
				else {
					balances.set(r.match.id, available + r.quantity);
					seen.add(r.signature);
				}
			}
			r.status = r.issues.length ? "attention" : "ready";
		}
		return result;
	}
	async function context(d, a) {
		const w = a.workspace.id;
		return {
			items: await d.prepare(`SELECT i.id,i.sku,i.variant,i.expiry_policy,i.version,i.archived,i.deleted,
 p.name AS product_name,p.deleted AS product_deleted,c.name AS category_name,c.deleted AS category_deleted,c.archived AS category_archived,
 balance.available FROM catalogue_items i
 JOIN catalogue_products p ON p.workspace_id=i.workspace_id AND p.id=i.product_id
 JOIN catalogue_categories c ON c.workspace_id=p.workspace_id AND c.id=p.category_id
 LEFT JOIN (SELECT item_id,SUM(delta) available FROM catalogue_stock_movements WHERE workspace_id=? GROUP BY item_id) balance ON balance.item_id=i.id
 WHERE i.workspace_id=? ORDER BY p.name,i.variant`).all(w, w),
			suppliers: await d.prepare("SELECT id,name,archived FROM procurement_suppliers WHERE workspace_id=? ORDER BY name").all(w)
		};
	}
	function detail(record) {
		const { rows_json, content_hash, delivery_key, ...meta } = record;
		return {
			...meta,
			rows: JSON.parse(rows_json)
		};
	}
	async function get(d, a, id) {
		const r = await d.prepare("SELECT * FROM restock_imports WHERE workspace_id=? AND id=?").get(a.workspace.id, id);
		if (!r) fail(404, "Restock delivery not found.");
		return detail(r);
	}
	async function list(d, a, q) {
		const offset = Number(q.offset || 0);
		if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1e6) fail(400, "Invalid page.");
		const result = await d.prepare(`SELECT id,delivery_reference,filename,created_at,created_by,updated_at,version,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='attention') AS attention,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='ready') AS ready,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='applied') AS applied,
 (SELECT count(*) FROM jsonb_array_elements(rows_json::jsonb) r WHERE r->>'status'='skipped') AS skipped
 FROM restock_imports WHERE workspace_id=? ORDER BY updated_at DESC,id LIMIT 51 OFFSET ?`).all(a.workspace.id, offset);
		return {
			imports: result.slice(0, 50),
			more: result.length > 50
		};
	}
	async function attention(d, a, q) {
		const offset = Number(q.offset || 0);
		if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1e6) fail(400, "Invalid page.");
		const result = await d.prepare(`SELECT d.id AS delivery_id,d.delivery_reference,r::text AS row_json
 FROM restock_imports d CROSS JOIN LATERAL jsonb_array_elements(d.rows_json::jsonb) r
 WHERE d.workspace_id=? AND r->>'status'='attention'
 ORDER BY d.updated_at DESC,d.id,(r->>'line')::integer LIMIT 51 OFFSET ?`).all(a.workspace.id, offset);
		return {
			rows: result.slice(0, 50).map(({ row_json, ...meta }) => ({
				...meta,
				row: JSON.parse(row_json)
			})),
			more: result.length > 50
		};
	}
	async function create(d, a, b) {
		const ref = typeof b.deliveryReference === "string" ? b.deliveryReference.trim() : "", key = norm(ref);
		if (!ref || ref.length > 120 || key.length > 240 || ref.includes("\0")) fail(400, "Enter a unique invoice or delivery reference.");
		const previous = await d.prepare("SELECT * FROM restock_imports WHERE workspace_id=? AND delivery_key=?").get(a.workspace.id, key);
		if (previous) return {
			delivery: detail(previous),
			existing: true
		};
		if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 100) fail(400, "Upload 1–100 medicine rows per delivery.");
		const filename = typeof b.filename === "string" ? b.filename.trim().slice(0, 200) : "";
		if (!filename || filename.includes("\0")) fail(400, "Choose a CSV file.");
		const rows = b.rows.map((x, i) => {
			const raw = rawInput(x);
			return {
				id: randomUUID(),
				line: i + 2,
				original: raw,
				input: raw
			};
		});
		const contentHash = createHash("sha256").update(JSON.stringify(rows.map((r) => JSON.stringify(columns.filter((c) => c !== "line_reference").map((c) => norm(r.input[c])))).sort())).digest("hex");
		const same = await d.prepare("SELECT delivery_reference FROM restock_imports WHERE workspace_id=? AND content_hash=? LIMIT 1").get(a.workspace.id, contentHash);
		if (same && b.distinctDelivery !== true) fail(409, "An identical CSV was already saved as " + same.delivery_reference + ". Reuse that reference, or confirm that this is a genuinely separate delivery.");
		const { items, suppliers } = await context(d, a), reviewed = review(rows, items, suppliers), now = (/* @__PURE__ */ new Date()).toISOString(), id = randomUUID();
		await d.prepare("INSERT INTO restock_imports(id,workspace_id,delivery_reference,delivery_key,content_hash,filename,created_at,created_by,updated_at,rows_json) VALUES(?,?,?,?,?,?,?,?,?,?)").run(id, a.workspace.id, ref, key, contentHash, filename, now, a.user.fullName, now, JSON.stringify(reviewed));
		return {
			delivery: await get(d, a, id),
			existing: false
		};
	}
	async function save(d, a, delivery, rows) {
		await d.prepare("UPDATE restock_imports SET rows_json=?,updated_at=?,version=version+1 WHERE workspace_id=? AND id=?").run(JSON.stringify(rows), (/* @__PURE__ */ new Date()).toISOString(), a.workspace.id, delivery.id);
		return { delivery: await get(d, a, delivery.id) };
	}
	async function correct(d, a, id, rowId, b) {
		const delivery = await get(d, a, id);
		if (b.version !== delivery.version) fail(409, "This delivery changed. Reload it before editing.");
		const row = delivery.rows.find((r) => r.id === rowId);
		if (!row) fail(404, "CSV row not found.");
		if (["applied", "skipped"].includes(row.status)) fail(409, "This row has already been finalized.");
		const { items, suppliers } = await context(d, a);
		const reason = typeof b.reason === "string" ? b.reason.trim() : "";
		if (reason.length < 3 || reason.length > 250) fail(400, "Enter a reason for correcting or discarding this imported row.");
		let updated = {
			...row,
			review: {
				by: a.user.fullName,
				employeeId: a.user.employeeId,
				at: (/* @__PURE__ */ new Date()).toISOString(),
				reason
			}
		};
		if (b.discard === true) updated.status = "skipped";
		else {
			const item = items.find((i) => i.id === b.itemId && active(i));
			if (!item) fail(400, "Choose the exact existing product and variant.");
			const input = rawInput(b.input);
			updated = {
				...updated,
				selected_id: item.id,
				input: {
					...input,
					product_name: item.product_name,
					category: item.category_name,
					variant: item.variant,
					sku: item.sku
				}
			};
		}
		return save(d, a, delivery, review(delivery.rows.map((r) => r.id === rowId ? updated : r), items, suppliers));
	}
	async function apply(d, a, id, b) {
		const delivery = await get(d, a, id);
		if (!Array.isArray(b.rowIds) || !b.rowIds.length || b.rowIds.length > 25 || new Set(b.rowIds).size !== b.rowIds.length || b.rowIds.some((id) => !delivery.rows.some((r) => r.id === id))) fail(400, "Select 1–25 reviewed rows.");
		if (b.rowIds.every((id) => delivery.rows.find((r) => r.id === id).status === "applied")) return {
			delivery,
			appliedCount: 0
		};
		if (b.version !== delivery.version) fail(409, "This delivery changed. Reload and review before applying.");
		if (b.rowIds.some((id) => delivery.rows.find((r) => r.id === id).status !== "ready")) fail(409, "Only ready rows can be applied.");
		const { items, suppliers } = await context(d, a), rows = review(delivery.rows, items, suppliers);
		for (const r of rows) if (b.rowIds.includes(r.id) && r.status === "ready" && r.match.id !== delivery.rows.find((x) => x.id === r.id).match.id) {
			r.status = "attention";
			r.issues.push("Item changed since preview. Review and select the correct item again.");
		}
		const versions = new Map(items.map((i) => [i.id, i.version]));
		let appliedCount = 0;
		for (const r of rows) if (b.rowIds.includes(r.id) && r.status === "ready") {
			const i = items.find((x) => x.id === r.match.id);
			const receipt = await cat.receivePurchaseLine(d, a, i.id, {
				version: versions.get(i.id),
				quantity: r.quantity,
				unitCost: r.input.unit_cost,
				expiryDate: r.input.expiry_date,
				expiryPolicy: i.expiry_policy,
				supplierId: r.supplier_id,
				shelfLocation: r.input.shelf_location,
				reason: "Bulk restock: " + delivery.delivery_reference + " / " + r.input.line_reference
			});
			versions.set(i.id, versions.get(i.id) + 1);
			r.status = "applied";
			r.applied = {
				batchId: receipt.batch.id,
				by: a.user.fullName,
				employeeId: a.user.employeeId,
				at: (/* @__PURE__ */ new Date()).toISOString()
			};
			appliedCount++;
		}
		return {
			...await save(d, a, delivery, rows),
			appliedCount
		};
	}
	module.exports = {
		columns,
		review,
		create,
		list,
		attention,
		get,
		correct,
		apply
	};
}));
// cloud-core/dispatch.cjs
var require_dispatch = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { randomUUID } = __require("node:crypto");
	const cat = require_catalogue(), business = require_business(), proc = require_procurement(), ops = require_operations(), sec = require_sharedSecurity(), alerts = require_alerts();
	const { facade } = require_db();
	const services = require_cloudServices(), backup = require_cloudBackup();
	const mail = require_emailTransport(), profile = require_profile();
	const bulk = require_restockImport();
	const { CatalogueError } = cat;
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const management = ["owner", "manager"], all = [...management, "staff"], owner = ["owner"];
	const routes = [];
	function route(method, pattern, roles, fn, status = 200) {
		routes.push({
			method,
			pattern: new RegExp("^" + pattern + "$"),
			roles,
			fn,
			status
		});
	}
	const id = "([^/]{1,100})";
	route("GET", "/api/catalogue/pick-items", all, (d, a, r) => cat.pickItems(d, a));
	route("POST", "/api/catalogue/pick-plan/" + id, all, (d, a, r, x) => cat.pickPlan(d, a, x, r.body.quantity));
	route("GET", "/api/catalogue/restock-imports", management, (d, a, r) => bulk.list(d, a, r.query));
	route("POST", "/api/catalogue/restock-imports", management, (d, a, r) => bulk.create(d, a, r.body), 201);
	route("GET", "/api/catalogue/restock-imports/attention", management, (d, a, r) => bulk.attention(d, a, r.query));
	route("GET", "/api/catalogue/restock-imports/" + id, management, async (d, a, r, x) => ({ delivery: await bulk.get(d, a, x) }));
	route("PUT", "/api/catalogue/restock-imports/" + id + "/rows/" + id, management, (d, a, r, x, y) => bulk.correct(d, a, x, y, r.body));
	route("POST", "/api/catalogue/restock-imports/" + id + "/apply", management, (d, a, r, x) => bulk.apply(d, a, x, r.body));
	route("GET", "/api/catalogue", management, (d, a) => cat.list(d, a));
	route("GET", "/api/catalogue/items/" + id + "/history", management, (d, a, r, x) => cat.itemHistory(d, a, x));
	route("POST", "/api/catalogue/categories", management, (d, a, r) => cat.category(d, a, r.body), 201);
	route("PUT", "/api/catalogue/categories/" + id, management, (d, a, r, x) => cat.category(d, a, r.body, x));
	route("POST", "/api/catalogue/items", management, (d, a, r) => cat.createItem(d, a, r.body), 201);
	route("PUT", "/api/catalogue/items/" + id, management, (d, a, r, x) => cat.updateItem(d, a, x, r.body));
	route("PUT", "/api/catalogue/preferences", owner, (d, a, r) => cat.setPreferences(d, a, r.body));
	route("POST", "/api/catalogue/items/" + id + "/reconcile", owner, (d, a, r, x) => cat.reconcileCount(d, a, x, r.body));
	route("POST", "/api/catalogue/items/" + id + "/stock", management, (d, a, r, x) => cat.stock(d, a, x, r.body));
	route("POST", "/api/catalogue/remove/" + id + "/" + id, owner, (d, a, r, x, y) => cat.remove(d, a, x, y, r.body));
	route("GET", "/api/catalogue/audit", owner, async (d, a) => ({ events: await cat.audit(d, a) }));
	route("GET", "/api/business/summary", all, (d, a, r) => business.summary(d, a, r.query));
	route("GET", "/api/business/sales", all, (d, a, r) => business.sales(d, a, r.query));
	route("GET", "/api/business/sales/" + id, all, (d, a, r, x) => business.invoice(d, a, x));
	route("POST", "/api/business/sales/" + id + "/refund", management, (d, a, r, x) => business.refundSale(d, a, x, r.body), 201);
	route("POST", "/api/business/sales", all, (d, a, r) => business.checkout(d, a, r.body), 201);
	route("GET", "/api/business/cash-counts", management, (d, a, r) => business.cashCounts(d, a, r.query));
	route("POST", "/api/business/cash-counts", management, (d, a, r) => business.recordCashCount(d, a, r.body), 201);
	route("GET", "/api/business/daily-sales", management, (d, a, r) => business.dailySales(d, a, r.query));
	route("GET", "/api/business/expenses", management, (d, a, r) => business.expenses(d, a, r.query));
	route("POST", "/api/business/expenses", management, (d, a, r) => {
		if (!r.body.requestId) fail(400, "Reload Dosely before recording an expense.");
		return business.addExpense(d, a, r.body);
	}, 201);
	route("GET", "/api/procurement/supplier-options", management, (d, a) => proc.supplierOptions(d, a));
	route("GET", "/api/procurement/suppliers/" + id + "/spending", management, (d, a, r, x) => proc.spending(d, a, x, r.query));
	route("POST", "/api/procurement/suppliers/" + id + "/spending", management, (d, a, r, x) => proc.recordSpending(d, a, x, r.body), 201);
	route("GET", "/api/procurement/suppliers", management, (d, a, r) => proc.suppliers(d, a, r.query));
	route("POST", "/api/procurement/suppliers", management, (d, a, r) => proc.saveSupplier(d, a, r.body), 201);
	route("GET", "/api/procurement/suppliers/" + id, management, (d, a, r, x) => proc.supplierDetails(d, a, x));
	route("PUT", "/api/procurement/suppliers/" + id, management, (d, a, r, x) => proc.saveSupplier(d, a, r.body, x));
	route("GET", "/api/procurement/purchases", management, (d, a, r) => proc.purchases(d, a, r.query));
	route("POST", "/api/procurement/purchases", management, (d, a, r) => proc.receive(d, a, r.body), 201);
	route("GET", "/api/procurement/purchases/" + id, management, (d, a, r, x) => proc.invoice(d, a, x));
	route("POST", "/api/procurement/purchases/" + id + "/payments", management, (d, a, r, x) => proc.pay(d, a, x, r.body), 201);
	route("GET", "/api/operations/customers", management, (d, a, r) => ops.customers(d, a, r.query));
	route("POST", "/api/operations/customers", management, (d, a, r) => ops.saveCustomer(d, a, r.body), 201);
	route("GET", "/api/operations/customers/" + id, management, (d, a, r, x) => ops.customerHistory(d, a, x, r.query));
	route("PUT", "/api/operations/customers/" + id, management, (d, a, r, x) => ops.saveCustomer(d, a, r.body, x));
	route("POST", "/api/operations/customer-lookup", all, (d, a, r) => ops.lookupCustomer(d, a, r.body.code));
	route("GET", "/api/operations/alerts", management, (d, a, r) => ops.alerts(d, a, r.query));
	route("GET", "/api/operations/reports", management, (d, a, r) => ops.reports(d, a, r.query));
	route("GET", "/api/alerts", all, (d, a, r) => alerts.getAlerts(d, a, r.query));
	route("POST", "/api/alerts/read", all, (d, a, r) => alerts.markRead(d, a, r.body));
	route("GET", "/api/shared/status", all, async (d, a) => ({
		mode: "cloud",
		role: a.user.role,
		permissions: await sec.access(d, a),
		revision: (await d.prepare("SELECT revision FROM workspace_revision WHERE workspace_id=?").get(a.workspace.id))?.revision || 0,
		serverTime: (/* @__PURE__ */ new Date()).toISOString(),
		currency: (await d.prepare("SELECT currency FROM workspace_settings WHERE workspace_id=?").get(a.workspace.id))?.currency || "GHS"
	}));
	route("GET", "/api/shared/permissions", owner, async (d, a) => ({
		employees: await sec.directory(d, a),
		capabilities: sec.permissions
	}));
	route("GET", "/api/shared/review", owner, (d, a) => sec.review(d, a));
	route("PUT", "/api/shared/permissions/" + id, owner, async (d, a, r, x) => {
		if (r.verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		return { employees: await sec.setAccess(d, a, x, r.body) };
	});
	route("GET", "/api/profile", owner, (d, a) => profile.getProfile(d, a));
	route("PUT", "/api/profile", owner, (d, a, r) => profile.saveProfile(d, a, r.body, r.verifiedOwnerId));
	route("GET", "/api/auth/me", all, async (d, a) => ({
		user: a.user,
		workspace: a.workspace,
		membershipId: a.membershipId,
		mode: "cloud",
		permissions: await sec.access(d, a)
	}));
	route("GET", "/api/cloud-health", all, async () => ({ connected: true }));
	route("GET", "/api/employees", owner, (d, a, r) => services.employee(d, a, "list", {}, r.verifiedOwnerId));
	for (const [endpoint, action] of [
		["refresh", "list"],
		["invite", "invite"],
		["direct-invite", "direct-invite"],
		["update", "update"],
		["cancel", "cancel"],
		["approve", "approve"]
	]) route("POST", "/api/employees/" + endpoint, owner, (d, a, r) => {
		if (r.verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		return services.employee(d, a, action, r.body, r.verifiedOwnerId, r.inviteSecret);
	}, ["invite", "direct-invite"].includes(endpoint) ? 201 : 200);
	route("GET", "/api/notifications", owner, (d, a, r) => services.getSettings(d, a, r.mailConfig));
	route("PUT", "/api/notifications/settings", owner, (d, a, r) => services.saveSettings(d, a, r.body, r.verifiedOwnerId, r.mailConfig));
	route("POST", "/api/notifications/send", owner, (d, a, r) => services.manual(d, a, r.body, r.verifiedOwnerId, r.mailConfig), 202);
	route("POST", "/api/backups/download", owner, async (d, a, r) => {
		if (r.verifiedOwnerId !== a.user.id) fail(403, "Confirm your current owner password.");
		const s = await backup.snapshot(d, a);
		return {
			file: backup.portable(s, r.body.passphrase),
			summary: s.summary
		};
	});
	route("POST", "/api/backups/export", owner, async (d, a, r) => ({ csv: await backup.exportCsv(d, r.body.type) }));
	async function auditDenied(d, a, needed) {
		const subject = needed.join(", ");
		if (!await d.prepare("SELECT 1 FROM security_events WHERE workspace_id=? AND actor_membership_id=? AND event_type='access_denied' AND subject=? AND created_at>=? LIMIT 1").get(a.workspace.id, a.membershipId, subject, (/* @__PURE__ */ new Date(Date.now() - 6e4)).toISOString())) await d.prepare("INSERT INTO security_events VALUES(?,?,?,?,?,?,?,?,?)").run(randomUUID(), a.workspace.id, a.membershipId, a.user.fullName, a.user.employeeId, "access_denied", subject, "Attempted restricted operation", (/* @__PURE__ */ new Date()).toISOString());
	}
	const error = (status, message) => ({
		status,
		body: {
			status: "error",
			message
		}
	});
	async function execute(driver, verifiedUserId, request) {
		if (typeof verifiedUserId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(verifiedUserId)) return error(401, "Sign in first.");
		const method = request.method, path = request.path?.replace(/\/$/, "");
		const r = routes.find((x) => x.method === method && x.pattern.test(path));
		if (!r) return error(404, "Operation not found.");
		let args;
		try {
			args = path.match(r.pattern).slice(1).map(decodeURIComponent);
		} catch {
			return error(400, "Invalid record reference.");
		}
		if (args.some((x) => x.includes("/") || x.includes("\0") || x.length > 100)) return error(400, "Invalid record reference.");
		const body = request.body ?? {}, query = request.query ?? {};
		if (typeof body !== "object" || Array.isArray(body) || typeof query !== "object" || Array.isArray(query)) return error(400, "Invalid request.");
		try {
			return await driver.transaction(async (tx) => {
				await tx.query("SET LOCAL ROLE dosely_backend", []);
				await tx.query("SET LOCAL search_path=dosely_data,pg_catalog", []);
				await tx.query("SET LOCAL lock_timeout='8s'", []);
				await tx.query("SET LOCAL statement_timeout='12s'", []);
				await tx.query("SELECT pg_catalog.pg_advisory_xact_lock(200026)", []);
				const a = (await tx.query("SELECT dosely_data.authorize_actor($1::uuid) AS actor", [verifiedUserId])).rows[0]?.actor;
				if (!a) return error(403, "Your account is not an active member of this pharmacy. If you recently joined, wait for the owner to approve your request.");
				const d = facade(tx), needed = sec.needs(path, method, a.user.role);
				const allowed = await sec.access(d, a);
				if (!r.roles.includes(a.user.role) || !needed.every((p) => allowed.includes(p))) {
					await auditDenied(d, a, needed.length ? needed : ["restricted role"]);
					return error(403, "Your owner has restricted this operation. Ask the owner to review your access.");
				}
				const data = await r.fn(d, a, {
					body,
					query,
					verifiedOwnerId: request.verifiedOwnerId,
					inviteSecret: request.inviteSecret,
					mailConfig: request.mailConfig || mail.config()
				}, ...args);
				return {
					status: r.status,
					body: {
						status: "success",
						...data
					}
				};
			});
		} catch (e) {
			if (e instanceof CatalogueError) return error(e.status, e.message);
			if (e.code === "42501") return error(403, "You are not authorized to perform this operation.");
			if (e.code === "23505") return error(409, "A record with these details already exists. Refresh and try again.");
			if (e.code === "23514") return error(409, "The requested change violates a stock or business record constraint.");
			if ([
				"40001",
				"40P01",
				"55P03",
				"57014"
			].includes(e.code)) return error(503, "Another operation is updating this pharmacy. Retry the same request.");
			if (driver.onError) driver.onError(e);
			const code = typeof e.code === "string" && /^[A-Z0-9]{5}$/.test(e.code) ? e.code : "INTERNAL";
			if ([
				"42P01",
				"42883",
				"42703"
			].includes(code)) return error(503, "Cloud database update required (" + code + "). Check the Dosely deployment.");
			return error(500, "Operation could not be completed (" + code + "). Refresh and check the cloud logs if it persists.");
		}
	}
	module.exports = {
		execute,
		routes: routes.map(({ method, pattern }) => ({
			method,
			pattern: pattern.source
		}))
	};
}));
// cloud-core/http.cjs
var require_http = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	const { Buffer } = __require("node:buffer");
	const { timingSafeEqual } = __require("node:crypto");
	const { execute } = require_dispatch(), services = require_cloudServices(), mail = require_emailTransport();
	const { CatalogueError } = require_catalogue();
	const { autoBackup } = require_cloudBackup();
	const LIMIT = 131072;
	const fail = (status, message) => {
		throw new CatalogueError(status, message);
	};
	const ownerConfirmation = (method, path) => method === "PUT" && (/^\/api\/shared\/permissions\/[^/]+$/.test(path) || path === "/api/notifications/settings" || path === "/api/profile") || method === "POST" && (/^\/api\/employees\/(invite|direct-invite|update|cancel|refresh|approve)$/.test(path) || path === "/api/notifications/send" || path === "/api/backups/download");
	async function parseBody(req) {
		if (!req.body) return {};
		if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers.get("content-type") || "")) fail(415, "Expected JSON.");
		if (Number(req.headers.get("content-length") || 0) > LIMIT) fail(413, "Request too large.");
		const reader = req.body.getReader();
		let length = 0;
		const parts = [];
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				length += value.byteLength;
				if (length > LIMIT) {
					await reader.cancel();
					fail(413, "Request too large.");
				}
				parts.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		let body;
		try {
			body = JSON.parse(Buffer.concat(parts).toString("utf8"));
		} catch {
			fail(400, "Invalid JSON.");
		}
		if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Invalid request.");
		return body;
	}
	function passwordValid(p) {
		return typeof p === "string" && [...p].length >= 15 && Buffer.byteLength(p) <= 72;
	}
	function token(req) {
		return (req.headers.get("authorization") || "").match(/^Bearer ([^\s]{20,8192})$/i)?.[1] || null;
	}
	function createHandler({ driver, auth, origin, mailConfig = mail.config(), send = mail.send, storage, publicOrigin = origin, inviteSecret }) {
		const allowed = new Set(Array.isArray(origin) ? origin : [origin]);
		return async (req) => {
			const url = new URL(req.url), o = req.headers.get("origin");
			const headers = {
				"Content-Type": "application/json; charset=utf-8",
				"Cache-Control": "no-store",
				"Vary": "Origin",
				"X-Content-Type-Options": "nosniff"
			};
			if (o && allowed.has(o)) {
				headers["Access-Control-Allow-Origin"] = o;
				headers["Access-Control-Allow-Headers"] = "authorization, apikey, content-type, x-client-info";
				headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS";
				headers["Access-Control-Max-Age"] = "600";
			}
			const response = (status, body) => new Response(JSON.stringify(body), {
				status,
				headers
			});
			const err = (s, message, code) => response(s, {
				status: "error",
				message,
				...code ? { code } : {}
			});
			if (o && !allowed.has(o)) return err(403, "Origin not allowed.");
			if (req.method === "OPTIONS") return new Response(null, {
				status: 204,
				headers
			});
			if (![
				"GET",
				"POST",
				"PUT"
			].includes(req.method)) return err(405, "Method not allowed.");
			const path = url.pathname.replace(/^\/(?:functions\/v1\/)?dosely-api(?=\/)/, "").replace(/\/$/, "");
			if (!path.startsWith("/api/") || path.length > 300 || url.search.length > 4096) return err(404, "Operation not found.");
			try {
				const body = req.method === "GET" ? {} : await parseBody(req);
				const query = Object.fromEntries(url.searchParams);
				if (path === "/api/release" && req.method === "GET") {
					const release = "bulk-restock-016";
					try {
						const schema = await services.txWork(driver, (d) => d.prepare(`SELECT
      to_regclass('dosely_data.alert_reads') IS NOT NULL AS alert_reads,
      to_regprocedure('dosely_data.complete_enrollment(uuid)') IS NOT NULL AS enrollment,
      to_regprocedure('dosely_data.reconcile_verified_public_requests(uuid)') IS NOT NULL AS approval_recovery,
      position('confirmed_at>i.expires_at' in pg_get_functiondef(to_regprocedure('dosely_data.complete_enrollment(uuid)'))) > 0 AS enrollment_status,
      to_regclass('dosely_data.restock_imports') IS NOT NULL AS bulk_restock`).get());
						const ready = Object.values(schema).every(Boolean);
						return response(ready ? 200 : 503, {
							release,
							ready,
							schema
						});
					} catch {
						return response(503, {
							release,
							ready: false,
							message: "Database connection or permissions unavailable."
						});
					}
				}
				const enrollmentResult = async (id) => (await services.txWork(driver, (d) => d.prepare("SELECT dosely_data.complete_enrollment(?::uuid) result").get(id))).result;
				const registrationMessages = {
					active: "Email verified. Your account is active. You can sign in now.",
					awaiting_approval: "Email verified. Your request is waiting for owner approval.",
					pending: "Your account is awaiting activation. Contact your pharmacy owner.",
					expired: "Your invitation or request has expired. Ask your owner for a new invitation, or apply again as an employee.",
					cancelled: "Your application or invitation was declined or cancelled. Contact your pharmacy owner.",
					suspended: "Your account is suspended. Contact your pharmacy owner.",
					deactivated: "Your account has been deactivated. Contact your pharmacy owner.",
					none: "Your email is verified, but there is no application linked to this account. Apply as an employee or contact your pharmacy owner.",
					unverified: "Your email has not been verified. Open the newest confirmation email and complete verification."
				};
				const registrationResponse = (status, httpStatus = 200) => {
					if (!Object.hasOwn(registrationMessages, status)) return err(503, "Unable to determine your account status. Try signing in again.", "STATUS_UNAVAILABLE");
					if (status === "unverified") return err(409, registrationMessages.unverified, "EMAIL_NOT_VERIFIED");
					return response(httpStatus, {
						status: "success",
						enrollmentStatus: status,
						message: registrationMessages[status]
					});
				};
				if (path === "/api/enrollment/signup" && req.method === "POST") {
					const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "", name = typeof body.fullName === "string" ? body.fullName.trim() : "", phone = typeof body.phone === "string" ? body.phone.trim() : "";
					const invite = body.invite ?? null, code = body.code ?? "";
					if (!mail.validEmail(email) || !passwordValid(body.password) || name.length < 2 || name.length > 120 || !/^[+0-9() .-]{7,40}$/.test(phone) || phone.replace(/[^0-9]/g, "").length < 7 || phone.replace(/[^0-9]/g, "").length > 15) fail(400, "Enter your full name, email, valid phone number and password.");
					if (body.role !== void 0 || invite !== null && (typeof invite !== "string" || !/^[a-f0-9]{64}$/.test(invite)) || typeof code !== "string" || code !== "" && !/^\d{6}$/.test(code)) fail(400, "Invalid invitation details.");
					if (!await services.limit(driver, "enroll-global", 60, 60) || !await services.limit(driver, "enroll-new:" + services.hash(email), 5, 15)) fail(429, "Too many signup attempts. Wait before trying again.");
					const inviteHash = invite ? services.hash(invite) : null, codeHash = invite && code ? services.inviteHash(email, code, inviteSecret) : null;
					const brand = (await services.txWork(driver, (d) => d.prepare("SELECT dosely_data.enrollment_brand(?,?,?) brand").get(email, inviteHash, codeHash))).brand;
					if (!brand) fail(400, "Invitation invalid, expired, or email/code does not match. Use the invitation emailed to you.");
					if (!mailConfig.ready) fail(503, "Email delivery is not configured. Ask the owner.");
					const identity = await auth.enrollmentIdentity(email, body.password);
					if (!identity) fail(409, "Unable to create this account. If you already registered, use your existing password or reset it, then try again.");
					try {
						(await services.txWork(driver, (d) => d.prepare("SELECT dosely_data.prepare_enrollment(?::uuid,?,?,?,?) result").get(identity.id, name, phone, inviteHash, codeHash))).result;
					} catch (e) {
						if ([
							"P0001",
							"23505",
							"42501"
						].includes(e.code)) fail(409, "This account already has access or the invitation is no longer valid. Sign in or contact your owner.");
						throw e;
					}
					if (identity.verified) return registrationResponse((await enrollmentResult(identity.id)).status, 202);
					if (!/^[A-Za-z0-9_-]{32,128}$/.test(identity.tokenHash || "")) fail(503, "Unable to generate a verification link.");
					const link = publicOrigin + "/#verify=" + identity.tokenHash;
					try {
						await send(mail.payload(brand, email, "Verify your Dosely email", [["Confirm your email", ["Open this secure confirmation link: " + link, "Open Dosely and press Verify email to complete registration. If you did not request this account, ignore this email."]]], mailConfig), services.hash(link), mailConfig);
					} catch {
						fail(503, "Email delivery could not be confirmed. Try signing up again later or contact the owner.");
					}
					return response(202, {
						status: "success",
						enrollmentStatus: "email_pending",
						message: "Check your inbox and spam folder. Open the newest verification email and select Verify email."
					});
				}
				if (path === "/api/enrollment/confirm" && req.method === "POST") {
					if (typeof body.tokenHash !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(body.tokenHash)) fail(400, "Invalid email verification link.");
					if (!await services.limit(driver, "verify-global", 120, 60) || !await services.limit(driver, "verify:" + services.hash(body.tokenHash), 5, 15)) fail(429, "Too many attempts. Try again later.");
					const id = await auth.confirmEnrollment(body.tokenHash);
					if (id?.code === "rate_limited") return err(429, "Too many verification attempts. Wait before trying again.", "RATE_LIMITED");
					if (!id) return err(400, "This verification link is invalid, expired or already used. Sign in to check your account status. If your email is not verified, request a fresh link.", "INVALID_VERIFICATION_LINK");
					return registrationResponse((await enrollmentResult(id)).status);
				}
				if (path === "/api/enrollment/register" && req.method === "POST") {
					const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "", code = typeof body.code === "string" ? body.code.trim() : "";
					if (!mail.validEmail(email) || !passwordValid(body.password) || !/^\d{6}$/.test(code)) fail(400, "Enter the invited email, a valid password and the six-digit code.");
					if (!await services.limit(driver, "enroll:" + services.hash(email), 5, 15)) fail(429, "Too many requests. Wait before trying again.");
					const brand = await services.invited(driver, email, code, inviteSecret);
					if (!brand) fail(400, "Invalid or expired invitation for this email.");
					if (!mailConfig.ready) fail(503, "Email delivery is not configured. Ask the owner.");
					const link = await auth.signupLink(email, body.password, brand, publicOrigin + "/confirmed.html");
					if (!link) fail(409, "Registration could not be confirmed. If you already have an account, verify or reset its password, then activate the invitation.");
					try {
						await send(mail.payload(brand, email, "Verify your employee account", [["Confirm your email", ["Open this secure confirmation link: " + link, "Verify your email and submit the original six-digit code before its 15-minute expiry. The owner must then approve your account."]]], mailConfig), services.hash(link), mailConfig);
					} catch {
						fail(503, "Account creation may have succeeded, but email delivery could not be confirmed. Use password recovery or contact the owner before retrying.");
					}
					return response(202, {
						status: "success",
						message: "Check your email, verify it and submit your code within 15 minutes of issue. Then wait for owner approval."
					});
				}
				if (path === "/api/enrollment/activate" && req.method === "POST") {
					const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "", code = typeof body.code === "string" ? body.code.trim() : "";
					if (!mail.validEmail(email) || !passwordValid(body.password) || !/^\d{6}$/.test(code)) fail(400, "Enter the invited email, password and code.");
					if (!await services.limit(driver, "activate:" + services.hash(email), 8, 15)) fail(429, "Too many attempts. Wait before trying again.");
					const result = await auth.activate(email, body.password, services.inviteHash(email, code, inviteSecret));
					if (!result) fail(403, "Invalid or expired invitation, password, or unverified email.");
					if (result.status !== "awaiting_approval") fail(403, "Invitation could not be submitted for approval.");
					return response(202, {
						status: "success",
						enrollmentStatus: "awaiting_approval",
						message: "Request submitted. Your pharmacy owner must approve your account before you can sign in."
					});
				}
				const accessToken = token(req);
				if (!accessToken) return err(401, "Sign in first.");
				const user = await auth.verify(accessToken);
				if (!user?.id || !user.email) return err(401, "Your sign-in session has expired. Sign in again.", "SESSION_EXPIRED");
				if (!user.email_confirmed_at) return err(401, registrationMessages.unverified, "EMAIL_NOT_VERIFIED");
				if (path === "/api/employees/direct-invite" && req.method === "POST" && !mailConfig.ready) fail(503, "Email delivery is not configured.");
				let verifiedOwnerId;
				if (ownerConfirmation(req.method, path)) {
					if (!passwordValid(body.password)) fail(400, "Enter your current owner password.");
					const session = await execute(driver, user.id, {
						method: "GET",
						path: "/api/auth/me"
					});
					if (session.status !== 200 || session.body.user.role !== "owner") fail(403, "Owner access required.");
					if (!await services.limit(driver, "confirm:" + user.id, 12, 5)) fail(429, "Too many confirmation attempts. Wait five minutes.");
					if (!await auth.reauthenticate(user.email, body.password, user.id)) fail(403, "Owner confirmation failed.");
					verifiedOwnerId = user.id;
				}
				delete body.password;
				delete body.verifiedOwnerId;
				let result = await execute(driver, user.id, {
					method: req.method,
					path,
					query,
					body,
					verifiedOwnerId,
					inviteSecret,
					mailConfig
				});
				if (path === "/api/auth/me" && result.status === 403) {
					const completed = await enrollmentResult(user.id);
					if (completed.status === "active") result = await execute(driver, user.id, {
						method: "GET",
						path: "/api/auth/me"
					});
					else return err(401, registrationMessages[completed.status] || "Unable to determine your account status. Contact your owner.", "ENROLLMENT_" + String(completed.status || "none").toUpperCase());
				}
				if (path === "/api/employees/direct-invite" && result.status === 201) {
					const b = result.body, brand = (await execute(driver, user.id, {
						method: "GET",
						path: "/api/auth/me"
					})).body.workspace?.name || "Your pharmacy";
					const link = publicOrigin + "/#invite=" + b.privateToken + (b.invitedRole === "owner" ? "&owner=1" : "");
					try {
						await send(mail.payload(brand, b.invitedEmail, "Your private Dosely invitation", [["Create your account", [
							"Open this private signup link: " + link,
							"Register using the exact email address receiving this message. Your assigned role: " + b.invitedRole + ".",
							b.invitedRole === "owner" ? "Ask the inviting owner for the separate six-digit verification code. Complete email verification within 15 minutes." : "Complete signup and email verification within 24 hours. No further approval is needed."
						]]], mailConfig), services.hash("direct:" + b.invitationId), mailConfig);
						b.message = "Invitation sent. The recipient must use the emailed link.";
					} catch {
						b.warning = "Invitation created but email delivery was not confirmed. Cancel it and send a new invitation.";
					}
					delete b.privateToken;
					delete b.invitedEmail;
					delete b.invitedRole;
				}
				if (path === "/api/employees/invite" && result.status === 201 && result.body.invitationCode) {
					const b = result.body;
					if (mailConfig.ready) try {
						const ws = b.snapshot.workspaceId;
						const brand = (await execute(driver, user.id, {
							method: "GET",
							path: "/api/auth/me"
						})).body.workspace?.name || "Your pharmacy";
						await send(mail.payload(brand, b.invitedEmail, "Employee invitation", [["Join your pharmacy", [
							"Open " + publicOrigin + " and select Join as employee.",
							"Invitation code: " + b.invitationCode,
							"This code expires in 15 minutes. Verify your email and submit the code before it expires. Your owner must approve your account. Keep the code private."
						]]], mailConfig), services.hash("invite:" + ws + ":" + b.invitationId), mailConfig);
						b.message += " Email accepted by provider.";
					} catch {
						b.warning = "Invitation created, but email delivery is not confirmed. Copy and share the code privately.";
					}
					else b.warning = "Email service not configured. Share this invitation code privately.";
					delete b.invitedEmail;
				}
				if (path === "/api/auth/me" && result.status === 200) result.body.mode = "cloud";
				return response(result.status, result.body);
			} catch (e) {
				if (e instanceof CatalogueError) return err(e.status, e.message);
				const code = typeof e.code === "string" && /^[A-Z0-9]{5}$/.test(e.code) ? e.code : "INTERNAL";
				console.error("Dosely HTTP operation failed", req.method, code);
				return err(503, "Cloud request could not be confirmed (" + code + "). Retry the same request if a transaction was pending.");
			}
		};
	}
	function createJobsHandler({ secret, driver, mailConfig = mail.config(), send = mail.send, storage, backupKey }) {
		return async (req) => {
			const header = req.headers.get("authorization") || "", actual = Buffer.from(header), expected = Buffer.from("Bearer " + secret);
			if (req.method !== "POST" || typeof secret !== "string" || secret.length < 32 || actual.length !== expected.length || !timingSafeEqual(actual, expected)) return new Response("Unauthorized", { status: 401 });
			let kind;
			try {
				kind = (await parseBody(req)).kind;
			} catch {
				return new Response("Invalid job", { status: 400 });
			}
			if (!["reports", "backup"].includes(kind)) return new Response("Invalid job", { status: 400 });
			let failed = false, sent = 0, backedUp = false;
			if (kind === "reports") try {
				sent = await services.runReports(driver, {
					cfg: mailConfig,
					send,
					limit: 4
				});
			} catch {
				failed = true;
				console.error("Dosely report worker failed");
			}
			if (kind === "backup" && (!storage || !backupKey)) failed = true;
			if (kind === "backup" && storage && backupKey) try {
				backedUp = await autoBackup(driver, storage, backupKey);
			} catch {
				failed = true;
				console.error("Dosely backup worker failed");
			}
			return new Response(JSON.stringify({
				status: failed ? "error" : "success",
				sent,
				backedUp
			}), {
				status: failed ? 503 : 200,
				headers: {
					"Content-Type": "application/json",
					"Cache-Control": "no-store"
				}
			});
		};
	}
	module.exports = {
		createHandler,
		createJobsHandler,
		passwordValid
	};
}));
// tools/bundle-entry.cjs
var require_bundle_entry = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = {
		...require_http(),
		...require_cloudServices(),
		...require_emailTransport()
	};
}));
export default require_bundle_entry();
export {};
