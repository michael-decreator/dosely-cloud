import React from "react";
import {beforeEach,afterEach,test,expect,vi} from "vitest";
import {render,screen,cleanup,within,fireEvent,waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./src/App.jsx";
const json=(d,status=200)=>new Response(JSON.stringify(d),{status,headers:{"Content-Type":"application/json"}});
const today=new Date().toISOString().slice(0,10);
const item={id:"i1",sku:"DS123",variant:"500mg",product_name:"Paracetamol",category_name:"Pharmacy",cost_minor:500,version:1,available:10,expiry_policy:"dated"};
const supplier={id:"sp1",name:"Wholesale pharmacy",phone:"",email:"",address:"",notes:"",archived:0,version:0,purchased_minor:0,paid_minor:0,balance_minor:0};
let role,calls,suppliers,record,failOnce,spending;
beforeEach(()=>{role="owner";calls=[];suppliers=[];spending=[];record=null;failOnce=false;sessionStorage.clear();
 stubFetch(vi.fn(async(url,options)=>{
  const body=options?.body?JSON.parse(options.body):null,path=url.split("?")[0],q=new URLSearchParams(url.split("?")[1]);calls.push({path,body});
  if(path==="/api/auth/me")return json({user:{id:"u1",fullName:"Test Owner",email:"owner@example.test",role,employeeId:"EMP001"},workspace:{id:"w1",name:"Test business"},expiresAt:Date.now()+3600000});
  if(path==="/api/cloud-health")return json({status:"success"});
  if(path==="/api/business/summary")return json({from:q.get("from"),to:q.get("to"),currency:"GHS",today:{total:0,transactions:0},revenue:0,transactions:0,discount:0,daily:[],methods:[],expenses:0,cost:0,gross_profit:0,net_profit:0,expenseDaily:[],low:[],expiry:[],inventory:{}});
  if(path==="/api/catalogue")return json({currency:"GHS",items:[item]});
  if(path==="/api/procurement/suppliers"&&body){suppliers=[{...supplier,...body}];return json({supplier:suppliers[0]},201);}
  if(path==="/api/procurement/suppliers")return json({currency:"GHS",rows:suppliers,count:suppliers.length,pages:1,totals:{active:suppliers.length,purchases:0,paid:0,balance:0}});
  if(path==="/api/procurement/suppliers/sp1/spending"&&body){if(failOnce){failOnce=false;return json({message:"Temporary error"},503);}spending.push({id:"spend1",source:"direct",amount_minor:Number(body.amount)*100,expense_date:body.date,actor_name:"Test Owner",notes:body.notes});return json({id:"spend1"},201);}
  if(path==="/api/procurement/suppliers/sp1/spending")return json({records:spending,spent:spending.reduce((n,r)=>n+r.amount_minor,0),currency:"GHS",count:spending.length,pages:1});
  if(path==="/api/procurement/suppliers/sp1")return json({supplier:suppliers[0],events:[{action:"created",reason:"New supplier",actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:new Date().toISOString()}]});
  if(path==="/api/procurement/purchases"&&body){if(failOnce){failOnce=false;return json({message:"Temporary error"},503);}
   const total=body.lines.reduce((n,l)=>n+l.quantity*Number(l.unitCost)*100,0);
   record={invoice:{id:"p1",supplier_name:"Wholesale pharmacy",reference:body.reference,currency:"GHS",invoice_date:body.invoiceDate,total_minor:total,paid_minor:0,balance_minor:total,actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:new Date().toISOString()},lines:body.lines.map((l,i)=>({id:i,item_name:"Paracetamol 500mg",sku:"DS123",quantity:l.quantity,unit_cost_minor:Number(l.unitCost)*100,expiry_date:l.expiryDate})),payments:[]};return json(record,201);}
  if(path==="/api/procurement/purchases")return json({currency:"GHS",rows:record?[record.invoice]:[],count:record?1:0,pages:1});
  if(path==="/api/procurement/purchases/p1")return json(record);
  if(path==="/api/procurement/purchases/p1/payments"){const amount=Number(body.amount)*100;record={...record,invoice:{...record.invoice,paid_minor:amount,balance_minor:record.invoice.total_minor-amount},payments:[{id:"pay1",amount_minor:amount,payment_method:body.method,payment_date:body.paymentDate,actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:new Date().toISOString()}]};return json(record,201);}
  return json({message:"Not found"},404);
 }));
});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function start(){const u=userEvent.setup();render(<App/>);await screen.findByRole("heading",{name:"Welcome, Test."});return [u,within(screen.getByRole("navigation",{name:"Main navigation"}))];}
test("supplier directory creates a contact and displays who added it",async()=>{
 const [u,nav]=await start();await u.click(nav.getByRole("button",{name:"Suppliers"}));await u.click(screen.getByRole("button",{name:"Add supplier"}));await u.type(screen.getByLabelText("Supplier name"),"Wholesale pharmacy");await u.type(screen.getByLabelText("Phone (optional)"),"0200000000");expect(screen.queryByLabelText("Reason for change")).toBeNull();await u.click(screen.getByRole("button",{name:"Save supplier"}));await screen.findByText("Supplier saved.");await screen.findByText(/Supplier created · New supplier/);
 expect(calls.find(c=>c.body&&c.path.endsWith("/suppliers")).body.phone).toBe("0200000000");
 expect(calls.find(c=>c.body&&c.path.endsWith("/suppliers")).body.reason).toBeUndefined();
 await u.click(screen.getByRole("button",{name:"Edit supplier"}));expect(screen.getByLabelText("Reason for change").required).toBe(true);expect(screen.getByRole("button",{name:"Save supplier"}).disabled).toBe(true);
 await u.type(screen.getByLabelText("Reason for change"),"Correct a number");expect(screen.getByRole("button",{name:"Save supplier"}).disabled).toBe(false);
});
test("simple supplier spending retries same request and updates history",async()=>{
 suppliers=[supplier];const [u,nav]=await start();await u.click(nav.getByRole("button",{name:"Suppliers"}));await u.click(await screen.findByRole("button",{name:"Wholesale pharmacy"}));await screen.findByRole("heading",{name:"Record spending"});await u.type(screen.getByLabelText("Amount spent (GHS)"),"180.50");failOnce=true;await u.click(screen.getByRole("button",{name:"Save spending"}));await screen.findByRole("button",{name:"Retry saved spending"});await u.click(screen.getByRole("button",{name:"Retry saved spending"}));await screen.findByText("Spending recorded in Expenses.");await screen.findByText("Stock purchase",{exact:false});const reqs=calls.filter(c=>c.path.endsWith("/spending")&&c.body);expect(reqs.length).toBe(2);expect(reqs[0].body).toEqual(reqs[1].body);expect(spending.length).toBe(1);
});
test("previous invoice can still be reviewed and settled",async()=>{
 suppliers=[supplier];record={invoice:{id:"p1",supplier_name:supplier.name,reference:"INV100",currency:"GHS",invoice_date:today,total_minor:4000,paid_minor:0,balance_minor:4000,actor_name:"Test Owner",actor_employee_id:"EMP001",created_at:new Date().toISOString()},lines:[{id:"l1",item_name:"Paracetamol",sku:"DS123",quantity:8,unit_cost_minor:500,expiry_date:"2090-06-30"}],payments:[]};
 const [u,nav]=await start();await u.click(nav.getByRole("button",{name:"Suppliers"}));await u.click(screen.getByRole("button",{name:"Previous invoices"}));await u.click(await screen.findByRole("button",{name:"INV100"}));await u.click(screen.getByRole("button",{name:"Record payment",exact:true}));await u.type(screen.getByLabelText("Amount paid (GHS)"),"40");await u.click(screen.getByLabelText(/confirm this payment/));await u.click(screen.getByRole("button",{name:"Save supplier payment"}));await screen.findByText("Supplier payment recorded.");expect(calls.find(c=>c.path.endsWith("/payments")).body.amount).toBe("40");
});
test("staff cannot access suppliers or purchasing navigation",async()=>{role="staff";const [,nav]=await start();expect(nav.queryByRole("button",{name:"Suppliers"})).toBeNull();expect(nav.queryByRole("button",{name:"Purchases"})).toBeNull();});

function stubFetch(fn){vi.stubGlobal("fetch",vi.fn((url,...args)=>fn(String(url).replace("https://example.supabase.co/functions/v1/dosely-api",""),...args)));}

vi.mock("@supabase/supabase-js",()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:{access_token:"synthetic-token-only-for-tests"}},error:null}),signOut:async()=>({error:null}),signInWithPassword:async()=>({error:null})}})}));
