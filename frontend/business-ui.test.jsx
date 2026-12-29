import React from "react";
import {beforeEach,afterEach,test,expect,vi} from "vitest";
import {render,screen,cleanup,within,fireEvent,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./src/App.jsx";
const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{"Content-Type":"application/json"}});
const today=new Date().toISOString().slice(0,10);
const item={id:"i1",sku:"DS123",variant:"500mg",product_name:"Paracetamol",category_name:"Pharmacy",category_id:"c1",price_minor:2500,version:1,sellable:40,available:40,expired:0,unverified:0,low_stock_threshold:5,batches:[{id:"b1",expiry_kind:"dated",expiry_date:"2090-06-30",quantity:10,status:"valid"},{id:"b2",expiry_kind:"dated",expiry_date:"2091-01-01",quantity:30,status:"valid"}],next_expiry:"2090-06-30"};
let role,calls,total,failOnce,lastReceipt,refund,counts,prints;
beforeEach(()=>{
 role="owner";calls=[];total=0;failOnce=false;lastReceipt=null;refund=null;counts=[];prints=[];sessionStorage.clear();localStorage.clear();
 vi.stubGlobal("print",vi.fn(()=>{prints.push(document.querySelector(".dosely-print-sheet")?.textContent);window.dispatchEvent(new Event("afterprint"));}));
 stubFetch(vi.fn(async (url,options)=>{
 const body=options?.body?JSON.parse(options.body):null;calls.push({url,body});
 const path=url.split("?")[0];const q=new URLSearchParams(url.split("?")[1]);
 if(path==="/api/auth/me")return json({user:{id:"u1",fullName:"Test Owner",email:"owner@example.test",role,employeeId:"EMP001"},workspace:{id:"w1",name:"Test business"},expiresAt:Date.now()+3600000});
 if(path==="/api/cloud-health")return json({connected:true});
 if(path==="/api/shared/status")return json({mode:"cloud",role,permissions:role==="staff"?["pos","sales","customerLink"]:["pos","sales","refunds","inventory","stock","suppliers","supplierPayments","expenses","finance","customers","customerLink"],revision:0,currency:"GHS",serverTime:new Date().toISOString()});
 if(path==="/api/business/summary")return json({from:q.get("from"),to:q.get("to"),currency:"GHS",today:{total,transactions:total?1:0},revenue:total,transactions:total?1:0,discount:0,daily:total?[{day:today,revenue:total}]:[],methods:[],expenses:0,cost:0,gross_profit:total,net_profit:total,expenseDaily:[],low:[],expiry:[],inventory:{}});
 if(path==="/api/operations/reports")return json({from:q.get("from"),to:q.get("to"),employee:[{id:"u1",name:"Test Owner",employee:"EMP001",currency:"GHS",sales:1,refunded:0,net:2500}],products:[{id:"i1",name:"Paracetamol",sku:"DS123",currency:"GHS",units:1,refunded_units:0,gross:2500}],hourly:[{hour:"10",currency:"GHS",sales:1,gross:2500}],limit:100});
 if(path==="/api/operations/scan")return body.barcode==="00123"?json({item}):json({message:"Barcode not found."},404);
 if(path==="/api/operations/customer-lookup")return json({customer:{id:"customer1",code:"CU-0123456789AB",name:"Test Customer"}});
 if(path==="/api/catalogue/pick-items")return json({items:[item]});
 if(path==="/api/catalogue/pick-plan/i1"){const qty=body.quantity;return json({item,requested:qty,can_fulfil:qty<=40,sellable:40,picks:qty<=40?[{id:"b1",expiry_date:"2090-06-30",quantity:Math.min(qty,10)},...(qty>10?[{id:"b2",expiry_date:"2091-01-01",quantity:qty-10}]:[])]:[]});}
 if(path==="/api/business/sales"&&body){if(failOnce){failOnce=false;return json({message:"Temporary error"},503);}total=body.lines[0].quantity*2500;lastReceipt={sale:{id:"s1",invoice:"DS-INVOICE",customer:"",payment:body.payment,currency:"GHS",subtotal_minor:total,discount_minor:0,total_minor:total,cash_received_minor:body.payment==="Cash"?Math.round(Number(body.cashReceived)*100):null,change_minor:body.payment==="Cash"?Math.round(Number(body.cashReceived)*100)-total:null,created_at:new Date().toISOString(),actor_name:"Test Owner",actor_employee_id:"EMP001"},lines:[{id:"l1",name:"Paracetamol",quantity:body.lines[0].quantity,unit_price_minor:2500}],refund:null};return json(lastReceipt,201);}
 if(path==="/api/business/sales")return json({rows:lastReceipt?[{...lastReceipt.sale,refunded_at:refund?.created_at,products:lastReceipt.lines,stock_returned:refund?.stock_returned}]:[],count:lastReceipt?1:0,page:1,pages:1});
 if(path==="/api/business/sales/s1")return json({...lastReceipt,refund});
 if(path==="/api/business/sales/s1/refund"){refund={id:"r1",stock_returned:body.returnToStock?1:0,reason:body.reason,actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:new Date().toISOString()};return json({...lastReceipt,refund},201);}
 if(path==="/api/business/cash-counts"&&body){const opening=Number(body.opening)*100,otherIn=Number(body.otherIn)*100,otherOut=Number(body.otherOut)*100,counted=Number(body.counted)*100,expected=opening+2500+otherIn-otherOut;counts=[{id:body.requestId,created_at:new Date().toISOString(),actor_name:"Test Owner",actor_employee_id:"EMP001",opening_minor:opening,cash_sales_minor:2500,cash_refunds_minor:0,other_in_minor:otherIn,other_out_minor:otherOut,expected_minor:expected,counted_minor:counted,variance_minor:counted-expected,notes:body.notes}];return json({counts},201);}
 if(path==="/api/business/cash-counts")return json({day:q.get("day"),currency:"GHS",cash_sales_minor:2500,cash_refunds_minor:0,counts});
 if(path==="/api/business/daily-sales")return json({day:q.get("day"),currency:"GHS",sales:[{actor_name:"Test Staff",actor_employee_id:"EMP003",payment:"Cash",transactions:1,gross:2500}],refunds:[]});
 if(path==="/api/catalogue")return json({items:[item],categories:[{id:"c1",name:"Pharmacy"}],currency:"GHS"});
 if(path.endsWith("/reconcile"))return json({status:"success"});
 if(path==="/api/business/expenses"&&body)return json({id:"ex1"},201);
 if(path==="/api/business/expenses")return json({rows:[],count:0,pages:1,currency:"GHS"});
 return json({message:"Not found"},404);
 }));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function start(){const u=userEvent.setup();render(<App/>);await screen.findByRole("heading",{name:"Welcome, Test."});return u;}
async function addItem(u,quantity="1"){
 await u.type(await screen.findByLabelText("Product / medicine"),"parac");await u.click(await screen.findByRole("option",{name:/Paracetamol/}));await u.clear(screen.getByLabelText("Quantity to add"));await u.type(screen.getByLabelText("Quantity to add"),quantity);await u.click(screen.getByRole("button",{name:"+ Add to cart"}));
}
test("real dashboard navigation, financial report, expenses form and stock count",async()=>{
 const u=await start();await screen.findByText("Recorded net result");expect(screen.queryByText("Local access")).toBeNull();
 const nav=within(screen.getByRole("navigation",{name:"Main navigation"}));await u.click(nav.getByRole("button",{name:"Financial report"}));await screen.findByText("Cost of goods sold");
 await u.click(nav.getByRole("button",{name:"Expenses"}));await screen.findByRole("heading",{name:"Record expense"});await u.type(screen.getByLabelText("Amount (GHS)"),"12");await u.type(screen.getByLabelText("Description"),"Electricity");await u.click(screen.getByRole("button",{name:"Save expense"}));await screen.findByText("Expense recorded.");
 await u.click(nav.getByRole("button",{name:"Stock reconciliation"}));await u.type(await screen.findByLabelText("Product or variant"),"parac");await u.click(await screen.findByRole("option",{name:/Paracetamol/}));await u.selectOptions(screen.getByLabelText("Expiry date to count"),"dated|2090-06-30");fireEvent.change(screen.getByLabelText("Actual quantity"),{target:{value:"8"}});await u.type(screen.getByLabelText("Reason for discrepancy"),"Damaged stock");await u.click(screen.getByRole("button",{name:"Confirm count correction"}));await screen.findByText("Physical count recorded and stock corrected.");
 expect(calls.find(c=>c.url.endsWith("/reconcile")).body.count).toBe(8);
});
test("staff checkout splits expiry, requires confirmation, retries same request and refreshes metrics",async()=>{
 role="staff";const u=await start();expect(calls.some(c=>c.url.startsWith("/api/operations/reports"))).toBe(false);expect(screen.queryByRole("button",{name:"Financial report"})).toBeNull();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));await addItem(u);fireEvent.change(screen.getByLabelText("Quantity Paracetamol · 500mg"),{target:{value:"15"}});
 await screen.findByText("5 × 1 Jan 2091");expect(screen.getByText("10 × 30 Jun 2090")).toBeTruthy();expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(true);
 await u.click(screen.getByRole("checkbox"));expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(true);await u.type(screen.getByLabelText("Cash received (GHS)"),"400");expect(within(screen.getByText("Change to give back").parentElement).getByText("GHS 25.00")).toBeTruthy();failOnce=true;await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByRole("button",{name:"Retry checkout"});await u.click(screen.getByRole("button",{name:"Retry checkout"}));await screen.findByText("Sale completed. Inventory updated.");await screen.findByRole("heading",{name:"Sale receipt"});
 const requests=calls.filter(c=>c.url==="/api/business/sales"&&c.body);expect(requests.length).toBe(2);expect(requests[0].body).toEqual(requests[1].body);expect(requests[1].body.lines[0].picks.map(p=>p.quantity)).toEqual([10,5]);
});
test("cannot complete sale when requested quantity exceeds sellable stock",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));await addItem(u);fireEvent.change(screen.getByLabelText("Quantity Paracetamol · 500mg"),{target:{value:"41"}});await screen.findByText("Only 40 verified units available.");expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(true);
});

test("cash change calculation, insufficient tender, optional calculator and checkout payload",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));
 expect(screen.queryByLabelText(/discount/i)).toBeNull();expect(screen.queryByLabelText(/customer/i)).toBeNull();
 await u.click(screen.getByRole("button",{name:"Calculator",exact:true}));await u.type(screen.getByLabelText("First number"),"50");await u.selectOptions(screen.getByLabelText("Operation"),"−");await u.type(screen.getByLabelText("Second number"),"12.5");await u.click(screen.getByRole("button",{name:"Calculate"}));expect(screen.getByText("37.5")).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Close calculator"}));await addItem(u);await screen.findByText("1 × 30 Jun 2090");await u.click(screen.getByRole("checkbox"));
 const cash=screen.getByLabelText("Cash received (GHS)");await u.type(cash,"24.99");expect(within(screen.getByText("Still due").parentElement).getByText("GHS 0.01")).toBeTruthy();expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(true);
 await u.clear(cash);await u.type(cash,"50");expect(within(screen.getByText("Change to give back").parentElement).getByText("GHS 25.00")).toBeTruthy();
 await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");
 const sale=calls.find(c=>c.url==="/api/business/sales"&&c.body).body;expect(sale.checkoutVersion).toBe(2);expect(sale.cashReceived).toBe("50");expect(sale).not.toHaveProperty("discount");expect(sale).not.toHaveProperty("customer");
 expect(within(screen.getByText("Change",{exact:true})).getByText("GHS 25.00")).toBeTruthy();await u.click(screen.getByRole("button",{name:"Done"}));expect(screen.getByLabelText("Cash received (GHS)").value).toBe("");
});
test("noncash method hides tender and change and completes sale without calculator",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));await addItem(u);await screen.findByText("1 × 30 Jun 2090");await u.click(screen.getByRole("checkbox"));
 await u.type(screen.getByLabelText("Cash received (GHS)"),"50");
 await u.selectOptions(screen.getByLabelText("Payment method"),"Mobile money");expect(screen.queryByLabelText("Cash received (GHS)")).toBeNull();expect(screen.queryByText("Change to give back")).toBeNull();
 await u.selectOptions(screen.getByLabelText("Payment method"),"Cash");expect(screen.getByLabelText("Cash received (GHS)").value).toBe("");await u.selectOptions(screen.getByLabelText("Payment method"),"Card");
 await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");
 const sale=calls.find(c=>c.url==="/api/business/sales"&&c.body).body;expect(sale.payment).toBe("Card");expect(sale).not.toHaveProperty("cashReceived");expect(screen.queryByText("Change",{exact:true})).toBeNull();
});

test("cash checkout without opening calculator, exact cash, readiness and automatic print",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));await addItem(u);await screen.findByText("1 × 30 Jun 2090");expect(screen.getByText("Tick the stock and expiry confirmation above.")).toBeTruthy();
 await u.click(screen.getByRole("checkbox"));expect(screen.getByText("Enter cash received or choose Exact cash received.")).toBeTruthy();
 await u.click(screen.getByRole("button",{name:/Exact cash received/}));expect(screen.getByLabelText("Cash received (GHS)").value).toBe("25.00");expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(false);
 expect(window.print).not.toHaveBeenCalled();
 await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");
 await waitFor(()=>expect(window.print).toHaveBeenCalledTimes(1));expect(prints[0]).toContain("Test business");expect(prints[0]).toContain("DS-INVOICE");expect(prints[0]).not.toContain("Print receipt");
 expect(document.querySelector(".dosely-print-sheet")).toBeNull();
 await u.click(screen.getByRole("button",{name:"Print receipt"}));expect(window.print).toHaveBeenCalledTimes(2);
});
test("cash reconciliation saves actual count and daily sales is accessible by role",async()=>{
 const u=await start();const nav=within(screen.getByRole("navigation",{name:"Main navigation"}));await u.click(nav.getByRole("button",{name:"Cash reconciliation"}));await screen.findByRole("heading",{name:"Record cash count"});
 await u.clear(screen.getByLabelText("Opening cash float (GHS)"));await u.type(screen.getByLabelText("Opening cash float (GHS)"),"100");await u.type(screen.getByLabelText("Actual cash counted (GHS)"),"123");expect(screen.getByText("Cash short")).toBeTruthy();
 await u.type(screen.getByLabelText("Reason or notes (required)"),"Counted cash shortage");await u.click(screen.getByRole("button",{name:"Save cash reconciliation"}));await screen.findByText("Cash reconciliation saved.");
 await screen.findByText("Counted cash shortage");const count=calls.find(x=>x.url==="/api/business/cash-counts"&&x.body);expect(count.body.counted).toBe("123");expect(count.body.salesMinor).toBe(2500);
 await u.click(nav.getByRole("button",{name:"Daily sales"}));await screen.findByRole("heading",{name:"Sales by cashier"});expect(screen.getByText("Test Staff")).toBeTruthy();
});
test("sales receipt can be reopened, printed manually and refunded with reason",async()=>{
 const u=await start();const nav=within(screen.getByRole("navigation",{name:"Main navigation"}));await u.click(nav.getByRole("button",{name:"Point of sale"}));await addItem(u);await screen.findByText("1 × 30 Jun 2090");await u.click(screen.getByRole("checkbox"));await u.click(screen.getByRole("button",{name:/Exact cash received/}));await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");await waitFor(()=>expect(window.print).toHaveBeenCalledTimes(1));
 await u.click(screen.getByRole("button",{name:"Done"}));await u.click(screen.getByRole("button",{name:"Receipts & refunds"}));await u.click(await screen.findByRole("button",{name:"DS-INVOICE"}));await screen.findByRole("button",{name:"Record full refund"});expect(window.print).toHaveBeenCalledTimes(1);
 await u.click(screen.getByRole("button",{name:"Record full refund"}));await u.type(screen.getByLabelText("Refund reason"),"Customer return");await u.click(screen.getByRole("checkbox"));await u.click(screen.getByRole("button",{name:"Confirm full refund"}));await screen.findByText("REFUNDED · GHS 25.00");expect(screen.getByText("Reason: Customer return")).toBeTruthy();expect(calls.find(x=>x.url.endsWith("/refund")).body.confirmed).toBe(true);
});

test("enter quantity before adding, clear and replace cart quantity without removing item",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));await addItem(u,"15");await screen.findByText("5 × 1 Jan 2091");const input=screen.getByLabelText("Quantity Paracetamol · 500mg");
 await u.clear(input);expect(input.value).toBe("");expect(screen.getByRole("button",{name:"Complete sale"}).disabled).toBe(true);await u.type(input,"3");await screen.findByText("3 × 30 Jun 2090");
 await u.click(screen.getByRole("checkbox"));await u.selectOptions(screen.getByLabelText("Payment method"),"Card");await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");
 expect(calls.find(c=>c.url==="/api/business/sales"&&c.body).body.lines[0].quantity).toBe(3);expect(screen.getByRole("button",{name:"Record full refund"})).toBeTruthy();
});

test("POS has no scanner; product selection and optional customer link survive checkout retry",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));
 expect(screen.queryByLabelText("Scan barcode or SKU")).toBeNull();
 await addItem(u);
 await screen.findByText("1 × 30 Jun 2090");
 await u.click(screen.getByRole("button",{name:"+ Link customer (optional)"}));
 await u.type(screen.getByLabelText("Customer code to link"),"CU-0123456789AB");
 await u.click(screen.getByRole("button",{name:"Link",exact:true}));
 await screen.findByText("Test Customer");
 await u.click(screen.getByRole("checkbox"));await u.selectOptions(screen.getByLabelText("Payment method"),"Card");
 failOnce=true;await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByRole("button",{name:"Retry checkout"});await u.click(screen.getByRole("button",{name:"Retry checkout"}));
 await screen.findByText("Sale completed. Inventory updated.");
 const reqs=calls.filter(x=>x.url==="/api/business/sales"&&x.body);
 expect(calls.some(x=>x.url==="/api/operations/scan")).toBe(false);expect(reqs[0].body.checkoutVersion).toBe(3);expect(reqs[0].body.customerId).toBe("customer1");expect(reqs[0].body).toEqual(reqs[1].body);
 await u.click(screen.getByRole("button",{name:"Done"}));expect(screen.queryByText("Test Customer")).toBeNull();
});

test("sales history shows all sold products and quantities, and verified return requires both confirmations",async()=>{
 const u=await start();await u.click(screen.getByRole("button",{name:"Point of sale",exact:true}));
 await addItem(u,"3");await screen.findByText("3 × 30 Jun 2090");await u.click(screen.getByRole("checkbox"));await u.selectOptions(screen.getByLabelText("Payment method"),"Card");
 await u.click(screen.getByRole("button",{name:"Complete sale"}));await screen.findByText("Sale completed. Inventory updated.");
 // Add a second immutable sale line in the test response, to test the list renderer.
 lastReceipt.lines.push({id:"l2",sku:"IBU",name:"Ibuprofen",quantity:2,unit_price_minor:800});
 await u.click(screen.getByRole("button",{name:"Done"}));await u.click(screen.getByRole("button",{name:"Receipts & refunds"}));
 const row=(await screen.findByRole("button",{name:"DS-INVOICE"})).closest("tr");
 expect(within(row).getByText("Paracetamol")).toBeTruthy();expect(within(row).getByText("×3")).toBeTruthy();
 expect(within(row).getByText("Ibuprofen")).toBeTruthy();expect(within(row).getByText("×2")).toBeTruthy();
 await u.click(within(row).getByRole("button",{name:"DS-INVOICE"}));await u.click(await screen.findByRole("button",{name:"Record full refund"}));
 await u.type(screen.getByLabelText("Refund reason"),"Cancelled sale");
 await u.click(screen.getByRole("radio",{name:/Refund \+ return to stock/}));
 await u.click(screen.getByRole("checkbox",{name:/I have issued the full refund/}));
 expect(screen.getByRole("button",{name:"Confirm full refund"}).disabled).toBe(true);
 await u.click(screen.getByRole("checkbox",{name:/All items remained under pharmacy control/}));
 await u.click(screen.getByRole("button",{name:"Confirm full refund"}));await screen.findByText("Original stock quantities restored.");
 expect(calls.find(c=>c.url.endsWith("/refund")).body).toMatchObject({returnToStock:true,stockConfirmed:true,confirmed:true});
});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));
