import React from "react";
import {beforeEach,afterEach,test,expect,vi} from "vitest";
import {render,screen,cleanup,within,fireEvent} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./src/App.jsx";
import Catalogue from "./src/Catalogue.jsx";
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const cat={id:"cat1",name:"Pharmacy",archived:0,deleted:0,version:1};
const product={id:"p1",name:"Paracetamol",category_id:"cat1",deleted:0,version:1};
const old={id:"b1",lot_number:"A-OLD",expiry_kind:"dated",expiry_date:"2090-06-30",quantity:10,status:"valid",days_remaining:20000};
const item={id:"i1",product_id:"p1",product_name:product.name,product_version:1,product_deleted:0,category_id:cat.id,category_name:cat.name,category_archived:0,category_deleted:0,variant:"",sku:"DS-FIRST",cost_minor:3000,markup_bps:6600,price_minor:5000,pricing_mode:"auto",manual_price_minor:null,low_stock_threshold:5,available:10,sellable:10,expired:0,unverified:0,next_expiry:old.expiry_date,expiry_policy:"dated",batches:[old],archived:0,deleted:0,version:1,created_at:"2026-12-25T00:00:00Z"};
const created={id:"add1",action:"item_created",actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:"2026-12-25T00:00:00Z",reason:"New product"};
const opening={id:"s1",action:"stock_opening",actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:"2026-12-25T00:00:00Z",after:{quantity_change:10,expiry_date:old.expiry_date,lot_number:old.lot_number},reason:"Initial stock"};
const receipt={id:"s2",action:"stock_receipt",actor_name:"Test Manager",actor_employee_id:"EMP002",created_at:"2026-12-26T00:00:00Z",after:{quantity_change:30,expiry_date:"2091-01-01",lot_number:"B-NEW"},reason:"Restock"};
let role,data,calls,history,catalogueUnavailable,revision;
beforeEach(()=>{
 role="owner";data={currency:"GHS",preferences:{default_markup_bps:6600,version:1},categories:[cat],products:[product],items:[item]};
 history={created,lastRestock:null,events:[opening,created]};calls=[];catalogueUnavailable=false;revision=1;
 stubFetch(vi.fn(async(url,options)=>{
 const body=options?.body?JSON.parse(options.body):{};calls.push({url,body,method:options?.method||"GET"});
 if(url==="/api/auth/me")return json({user:{id:"u1",fullName:"Test Owner",email:"owner@example.test",role,employeeId:"EMP001"},workspace:{id:"w1",name:"Test shop"},expiresAt:Date.now()+3600000});
 if(url==="/api/cloud-health")return json({status:"unavailable"},503);
 if(url==="/api/procurement/supplier-options")return json({suppliers:[{id:"sp1",name:"Wholesale pharmacy"}]});
 if(url==="/api/catalogue")return catalogueUnavailable?json({message:"Cloud connection unavailable."},503):json({...data,storage:"cloud"});
 if(url==="/api/catalogue/preferences"&&options?.method==="PUT"){
  data={...data,preferences:{default_markup_bps:Math.round(Number(body.defaultMarkup)*100),version:data.preferences.version+1}};revision++;return json(data);
 }
 if(url==="/api/catalogue/categories"&&body.name){data={...data,categories:[...data.categories,{...cat,id:"cat2",name:body.name}]};return json(data,201);}
 if(url.endsWith("/history"))return json(history);
 if(url==="/api/catalogue/pick-items")return json({items:[{...item,available:47,sellable:40,expired:5,unverified:2}]});
 if(url==="/api/catalogue/pick-plan/i1")return json({can_fulfil:body.quantity<=40,requested:body.quantity,sellable:40,expired:5,unverified:2,picks:body.quantity<=40?[{id:"b1",lot_number:"A-OLD",expiry_date:"2090-06-30",quantity:Math.min(body.quantity,10),shelf_location:"A1"},...(body.quantity>10?[{id:"b2",lot_number:"B-NEW",expiry_date:"2091-01-01",quantity:body.quantity-10}]:[])]:[],message:"Insufficient verified, unexpired stock."});
 if(url==="/api/catalogue/items"){
  const v=body.productId?{...item,id:"i2",variant:body.variant,sku:"DS-SECOND",pricing_mode:"manual",price_minor:1250,available:8}: {...item,available:body.openingQuantity};
  data={...data,products:[product],items:[...data.items,v]};return json(data,201);
 }
 if(url==="/api/catalogue/items/i1/stock"){
 if(body.kind==="adjustment"){data={...data,items:data.items.map(i=>i.id==="i1"?{...i,available:body.quantity,sellable:body.quantity,batches:i.batches.map(b=>({...b,quantity:body.quantity})),version:2}:i)};return json(data);}
 const batch={...old,id:"b2",quantity:body.quantity,expiry_date:body.expiryDate,lot_number:body.lotNumber,supplier_name:body.supplierId?"Wholesale pharmacy":null};
 history={...history,lastRestock:receipt,events:[receipt,...history.events]};
 data={...data,items:data.items.map(i=>i.id==="i1"?{...i,available:i.available+body.quantity,sellable:i.sellable+body.quantity,batches:[...i.batches,batch],version:2}:i)};
 return json(data);
 }
 if(url.includes("/remove/"))return json({message:"Stock must be zero."},409);
 return json({message:"Not found"},404);
 }));
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
async function open(u){render(<App/>);await screen.findByRole("heading",{name:"Welcome, Test."});await u.click(screen.getByRole("button",{name:"Inventory",exact:true}));await screen.findByRole("heading",{name:"Inventory"});await screen.findByRole("button",{name:"Add product",exact:true});await screen.findByText(/Cloud inventory connected/);}
const editor=()=>within(document.getElementById("catalogue-editor"));
async function detail(u){await u.click(await screen.findByRole("button",{name:"Paracetamol",exact:true}));await screen.findByRole("heading",{name:"Product information"});}
test("first product: prominent quantity and expiry, owner markup, whole-cedi pricing",async()=>{
 data={...data,products:[],items:[]};const u=userEvent.setup();await open(u);
 await u.click(screen.getByRole("button",{name:"Add product",exact:true}));
 await u.type(editor().getByLabelText("Product name"),product.name);
 expect(editor().getByLabelText("Quantity purchased / in stock")).toBeTruthy();
 expect(editor().getByLabelText("Expiry date")).toBeTruthy();
 await u.type(editor().getByLabelText("Quantity purchased / in stock"),"10");
 expect(editor().queryByLabelText("Lot number on package")).toBeNull();
 fireEvent.change(editor().getByLabelText("Expiry date"),{target:{value:"2090-06-30"}});
 await u.type(editor().getByLabelText("Cost price (GHS)"),"30");
 expect(editor().getByLabelText("Profit markup on cost (%)").value).toBe("66.00");
 expect(editor().getByLabelText("Profit markup on cost (%)").readOnly).toBe(true);
 expect(editor().getByRole("combobox",{name:"Category"}).value).toBe("");
 expect(editor().getByLabelText("SKU / item code").readOnly).toBe(true);
 expect(editor().getByText(/50\.00/)).toBeTruthy();
 await u.click(editor().getByRole("button",{name:"Add product"}));
 // A missing or merely typed category must never send an item write.
 expect(calls.some(c=>c.url==="/api/catalogue/items")).toBe(false);
 expect((await editor().findByRole("alert")).textContent).toContain("Select a category before adding a product.");
 await u.type(editor().getByRole("combobox",{name:"Category"}),"Pharmacy");
 await u.click(editor().getByRole("button",{name:"Add product"}));
 expect(calls.some(c=>c.url==="/api/catalogue/items")).toBe(false);
 await u.click(editor().getByRole("combobox",{name:"Category"}));
 await u.click(await editor().findByRole("option",{name:"Pharmacy"}));
 await u.click(editor().getByRole("button",{name:"Add product"}));
 await screen.findByRole("heading",{name:"Product information"});await screen.findByText("Test Owner · EMP001");
 const body=calls.find(c=>c.url==="/api/catalogue/items").body;
 expect(body.categoryId).toBe(cat.id);expect(body.markupPreferenceVersion).toBe(1);expect(body.reason).toBeUndefined();expect(body.openingQuantity).toBe(10);expect(body.expiryDate).toBe("2090-06-30");expect(body.lotNumber).toBeUndefined();expect(body.sku).toBeUndefined();
});
test("product list has no row actions, product detail has restock and activity history",async()=>{
 const u=userEvent.setup();await open(u);await screen.findByText("DS-FIRST");
 expect(screen.queryByRole("button",{name:"Restock"})).toBeNull();expect(screen.queryByRole("button",{name:"Batches & expiry"})).toBeNull();
 await detail(u);await screen.findByText("Test Owner · EMP001");
 await u.click(screen.getByRole("button",{name:"Restock"}));
 expect(editor().queryByLabelText("Reason for change")).toBeNull();
 await u.type(editor().getByLabelText("Quantity received"),"30");await u.type(editor().getByLabelText("Supplier (optional)"),"whole");await u.click(await screen.findByRole("option",{name:"Wholesale pharmacy"}));
 expect(editor().queryByLabelText("Lot number on package")).toBeNull();
 fireEvent.change(editor().getByLabelText("Expiry date"),{target:{value:"2091-01-01"}});
 expect(editor().getByText("40")).toBeTruthy();
 await u.click(editor().getByRole("button",{name:"Restock"}));
 await screen.findByText("Stock updated successfully.");await screen.findByText("Test Manager · EMP002");expect(calls.find(c=>c.url.endsWith("/stock")).body.supplierId).toBe("sp1");expect(calls.find(c=>c.url.endsWith("/stock")).body.reason).toBeUndefined();
 await u.click(screen.getByRole("button",{name:"Stock history",exact:true}));
 await screen.findByText("+30");expect(screen.getByText("+10")).toBeTruthy();
 expect(screen.getAllByText("30 Jun 2090").length).toBeGreaterThan(0);
 expect(screen.getAllByText("1 Jan 2091").length).toBeGreaterThan(0);
 await u.click(screen.getByRole("button",{name:/Back to inventory/}));
 expect(screen.queryByRole("button",{name:"Restock"})).toBeNull();
});
test("pagination and search reset; previous/next item navigation",async()=>{
 data={...data,products:Array.from({length:13},(_,n)=>({...product,id:"p"+(n+1),name:"Product "+(n+1)})),items:Array.from({length:13},(_,n)=>({...item,id:"i"+(n+1),product_id:"p"+(n+1),product_name:"Product "+(n+1),sku:"SKU-"+(n+1)}))};
 const u=userEvent.setup();await open(u);await screen.findByText("Showing 1–7 of 13 products");
 await u.click(screen.getByRole("button",{name:"Next →",exact:true}));expect(screen.getByText("Showing 8–13 of 13 products")).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Product 11",exact:true}));await screen.findByRole("heading",{name:"Product 11",exact:true});
 await u.click(screen.getByRole("button",{name:"Next item →"}));await screen.findByRole("heading",{name:"Product 12",exact:true});
 await u.click(screen.getByRole("button",{name:"← Previous item"}));await screen.findByRole("heading",{name:"Product 11",exact:true});
 await u.click(screen.getByRole("button",{name:/Back to inventory/}));expect(screen.getByText("Showing 8–13 of 13 products")).toBeTruthy();
 await u.type(screen.getByLabelText("Search catalogue"),"Product 1");expect(screen.getByText("Page 1 of 1")).toBeTruthy();
});
test("variants share a group and manager cannot delete or adjust",async()=>{
 role="manager";data={...data,items:[item,{...item,id:"i2",variant:"Extra strength",sku:"DS-SECOND"}]};
 const u=userEvent.setup();await open(u);
 expect(document.querySelectorAll(".inventory-group").length).toBe(1);
 await u.click(screen.getAllByRole("button",{name:"Paracetamol",exact:true})[0]);
 await screen.findByRole("heading",{name:"Product information"});
 expect(screen.queryByRole("button",{name:"Delete product"})).toBeNull();
 await u.click(screen.getByRole("button",{name:"Extra strength",exact:true}));await screen.findByRole("heading",{name:"Paracetamol · Extra strength",exact:true});
 expect(screen.getByRole("button",{name:"Restock"})).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Stock history",exact:true}));expect(screen.queryByLabelText("Correct stock A-OLD")).toBeNull();
});
test("expired filter and unverified stock accessible inside product history",async()=>{
 data={...data,items:[{...item,expired:5,unverified:2,sellable:3,batches:[{...old,quantity:5,status:"expired",days_remaining:-1},{id:"unknown1",quantity:2,expiry_kind:"unknown",status:"unverified"}]}]};
 const u=userEvent.setup();await open(u);await screen.findByText("DS-FIRST");
 await u.selectOptions(screen.getByLabelText("Filter item status"),"expired");await detail(u);
 await u.click(screen.getByRole("button",{name:"Verify existing stock",exact:true}));
 expect(screen.getByText("Not verified")).toBeTruthy();
 await u.selectOptions(screen.getByLabelText(/Correct stock unverified/),"reconcile");
 expect(editor().getByLabelText("Quantity verified from existing stock")).toBeTruthy();
});

test("owner can directly correct newest quantity, including reducing to zero",async()=>{
 const u=userEvent.setup();await open(u);await detail(u);await u.click(screen.getByRole("button",{name:"Correct quantity",exact:true}));
 const q=editor().getByLabelText("New quantity (actual count)");await u.clear(q);await u.type(q,"0");await u.type(editor().getByLabelText("Reason for change"),"Physical count");await u.click(editor().getByRole("button",{name:"Correct stock count"}));await screen.findByText("Stock updated successfully.");
 const b=calls.find(c=>c.url.endsWith("/stock")).body;expect(b.quantity).toBe(0);expect(b.kind).toBe("adjustment");expect(b.batchId).toBe("b1");
});

test("new category has no reason; existing category edit requires one",async()=>{
 const u=userEvent.setup();await open(u);
 await u.click(screen.getByRole("button",{name:"Add category",exact:true}));
 await u.type(editor().getByLabelText("Category name"),"Cosmetics");
 expect(editor().queryByLabelText("Reason for change")).toBeNull();
 await u.click(editor().getByRole("button",{name:"Add category",exact:true}));
 await screen.findByText("Cosmetics",{exact:true});
 expect(calls.find(c=>c.url==="/api/catalogue/categories").body.reason).toBeUndefined();
 const row=screen.getByText("Cosmetics",{exact:true}).closest("tr");
 await u.click(within(row).getByRole("button",{name:"Edit",exact:true}));
 expect(editor().getByLabelText("Reason for change").required).toBe(true);
});
function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));

test("owner sets the fixed markup once, subsequent new item uses it automatically; manual selling price still available",async()=>{
 data={...data,preferences:{default_markup_bps:null,version:0}};
 const u=userEvent.setup();await open(u);
 await u.click(screen.getByRole("button",{name:"Set default markup",exact:true}));
 await u.type(editor().getByLabelText("Default profit markup on cost (%)"),"35");
 expect(editor().queryByLabelText("Reason for change")).toBeNull();
 await u.click(editor().getByRole("button",{name:"Save pricing default"}));
 await screen.findByText("Default markup saved. Existing prices are unchanged.");
 expect(calls.find(c=>c.url==="/api/catalogue/preferences").body).toEqual({defaultMarkup:"35",version:0});
 await u.click(screen.getByRole("button",{name:"Add product",exact:true}));
 const markup=editor().getByLabelText("Profit markup on cost (%)");
 expect(markup.value).toBe("35.00");expect(markup.readOnly).toBe(true);
 expect(editor().getByRole("combobox",{name:"Category"}).value).toBe("");
 await u.type(editor().getByLabelText("Cost price (GHS)"),"25");
 expect(editor().getByText(/34\.00/)).toBeTruthy();
 await u.selectOptions(editor().getByLabelText("Pricing method"),"manual");
 expect(editor().getByLabelText("Manual selling price (GHS)").readOnly).toBe(false);
 await u.click(editor().getByRole("button",{name:"Close"}));
 await u.click(screen.getByRole("button",{name:"Default markup: 35.00%",exact:true}));
 expect(editor().getByLabelText("Reason for change").required).toBe(true);
});
test("cloud status does not claim local saves or successful refresh during an outage",async()=>{
 const u=userEvent.setup();await open(u);
 expect(screen.queryByText(/Cloud inventory sync not enabled yet/)).toBeNull();
 catalogueUnavailable=true;
 await u.click(screen.getByRole("button",{name:"Reload",exact:true}));
 await screen.findByText(/Cloud inventory unavailable · Showing last confirmed inventory/);
 expect(screen.queryByText(/Cloud inventory connected/)).toBeNull();
 expect(screen.getByRole("button",{name:"Add product",exact:true}).disabled).toBe(true);
 expect(screen.getByText("DS-FIRST")).toBeTruthy();
 catalogueUnavailable=false;
 await u.click(screen.getByRole("button",{name:"Reload",exact:true}));
 await screen.findByText(/Cloud inventory connected/);
 expect(screen.getByRole("button",{name:"Add product",exact:true}).disabled).toBe(false);
});

test("a second device's cloud revision reloads inventory and its pricing default",async()=>{
 const u=userEvent.setup();
 const v=render(<Catalogue role="owner" liveRevision={1}/>);
 await screen.findByText(/Cloud inventory connected/);
 data={...data,preferences:{default_markup_bps:4500,version:2},items:[{...item,available:22,sellable:22}]};
 v.rerender(<Catalogue role="owner" liveRevision={2}/>);
 await screen.findByRole("button",{name:"Default markup: 45.00%",exact:true});
 expect(screen.getByText("22",{exact:true})).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Add product",exact:true}));
 expect(editor().getByLabelText("Profit markup on cost (%)").value).toBe("45.00");
});
